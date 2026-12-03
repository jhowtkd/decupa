import csv
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import winreg
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from lupa.luajit21 import LuaError, LuaRuntime

LOCAL, ROAMING = (Path(os.environ[key]) for key in ('LOCALAPPDATA', 'APPDATA'))
APP = LOCAL / 'Programs' / 'Decupa Resolve'
DATA = LOCAL / 'Decupa Resolve'
UTILITY = ROAMING / 'Blackmagic Design/DaVinci Resolve/Support/Fusion/Scripts/Utility'
PROGRAMS = ROAMING / 'Microsoft/Windows/Start Menu/Programs'
SHORTCUT = 'Decupa para Resolve.lnk'
REGISTRY = r'Software\Microsoft\Windows\CurrentVersion\App Paths\Resolve.exe'
ARGS = ('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
MENU = UTILITY / 'Decupa.lua'
REVISION = UTILITY / 'Decupa - Teste r1.lua'
UNRELATED = UTILITY / 'Decupa - Teste r2.lua'
PROJECT = 'Entrevista São José'
FIXTURE_PASSWORD = secrets.token_urlsafe(24) + ' ç'


def run(path, *args, **kwargs):
    return subprocess.run([str(path), *args], timeout=90, **kwargs).returncode


def eventually(action, check):
    for _ in range(150):
        try:
            value = action()
            if check(value):
                return value
        except (OSError, ValueError):
            pass
        time.sleep(0.15)
    raise AssertionError('A resposta esperada do helper não chegou.')


def api(url, route='estado', body=None, timeout=2):
    data = None if body is None else json.dumps(body).encode()
    with urlopen(Request(url + route, data=data, headers={'Content-Type': 'application/json'}), timeout=timeout) as response:
        return json.load(response)


def window():
    saved = json.loads((DATA / 'janela.json').read_text())
    return f'http://127.0.0.1:{saved["porta"]}/{saved["token"]}/'


class Server(BaseHTTPRequestHandler):
    feedback = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path == '/api/feedback' and self.headers.get('Cookie') == 'sessao=fixture':
            self.feedback.append(body)
            self.reply({'id': 'fixture'})
            return
        if self.path != '/login' or body.get('senha') != FIXTURE_PASSWORD:
            self.send_error(401)
            return
        self.send_response(200)
        self.send_header('Set-Cookie', 'sessao=fixture; Path=/')
        self.end_headers()
        self.wfile.write(b'{}')

    def do_GET(self):
        if self.headers.get('Cookie') != 'sessao=fixture':
            self.send_error(401)
            return
        if self.path == '/api/projects':
            self.reply([{'id': 'p', 'nome': PROJECT, 'fluxo': 'montagem'}])
        elif self.path == '/projects/p/project':
            self.reply({'project': self.project})
        else:
            self.send_error(404)

    def reply(self, data):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())


RESOLVE = b'''
created = 0
local clip, pool, project, owner, timeline = {}, {}, {}, {}, {}
local placed, settings = {}, {}
function clip:GetClipProperty(key)
  if key == 'File Name' then return media_name end
  return resolve_path
end
function pool:GetSelectedClips() return {} end
function pool:GetCurrentFolder() return pool end
function pool:GetRootFolder() return pool end
function pool:GetClipList() return {clip} end
function pool:GetSubFolderList() return {} end
function pool:ExportMetadata(path, clips)
  assert(clips[1] == clip)
  return emit(path)
end
function pool:CreateEmptyTimeline(name)
  created = created + 1
  assert(name == 'Decupa ' .. project_name .. ' r1')
  return timeline
end
function pool:AppendToTimeline(infos)
  assert(#infos == 1 and infos[1].mediaPoolItem == clip)
  local item = infos[1]
  assert(item.startFrame == 24 and item.endFrame == 48 and item.recordFrame == 100)
  placed = {{GetStart=function() return 100 end, GetDuration=function() return 24 end}}
  return placed
end
function timeline:SetSetting(key, value) settings[key] = value; return true end
function timeline:GetSetting(key) return settings[key] end
function timeline:GetTrackCount() return 1 end
function timeline:GetStartFrame() return 100 end
function timeline:GetItemListInTrack() return placed end
function project:SetCurrentTimeline(value) return value == timeline end
function project:GetMediaPool() return pool end
function project:GetName() return project_name end
function owner:GetProjectManager() return owner end
function owner:GetCurrentProject() return project end
function owner:OpenPage(page) assert(page == 'edit') end
function owner:GetProductName() return 'DaVinci Resolve Studio' end
function owner:GetVersionString() return '21.2.0' end
function Resolve() return owner end
bmd = {
  wait = wait,
  createuuid = function() return createuuid() end,
}
os.time = function() return session_time() end
'''


def exercise_menu(url, media, *, wrong_path=False, overlap=False, session):
    files, finished = [], False
    session_clock = session
    request_id, pending_id = uuid.uuid4(), uuid.uuid4()
    pending_seen = 0
    pointer = DATA / 'ponte' / 'atual.lua'

    def selected(identity):
        try:
            return pointer.read_text().startswith(f'return "{identity.hex}", ')
        except OSError:
            return False

    def emit(raw):
        nonlocal finished
        path = Path(raw.decode())
        assert path.parent == DATA / 'ponte'
        with path.open('w', encoding='utf-16', newline='') as file:
            csv.writer(file).writerows([['File Name', 'Clip Directory'], [media.name, str(media.parent)]])
        if overlap and not files:
            later = time.time() + 60
            os.utime(path, (later, later))
            queued = path.with_name(path.name.replace(request_id.hex, pending_id.hex, 1))
            queued.write_bytes(path.read_bytes())
            earlier = time.time() - 3
            os.utime(queued, (earlier, earlier))
        files.append(path)
        finished = ' feito ' in path.name
        return True

    def wait(_seconds):
        nonlocal session_clock, pending_seen
        if finished:
            session_clock += 12 * 3600
        if overlap and selected(pending_id):
            pending_seen += 1
            if pending_seen == 2:
                earlier = time.time() - 2
                os.utime(files[0], (earlier, earlier))
        time.sleep(0.05)

    lua = LuaRuntime(encoding=None)
    actual = (media.parent / 'outro lote' / media.name) if wrong_path else media
    bindings = dict(project_name=PROJECT.encode(), media_name=media.name.encode(), resolve_path=(actual.drive.lower() + actual.as_posix()[2:]).encode(),
                    emit=emit, wait=wait, session_time=lambda: session_clock,
                    createuuid=lambda: ('{' + str(request_id).upper() + '}').encode())
    for key, value in bindings.items():
        lua.globals()[key.encode()] = value
    lua.execute(RESOLVE)
    entry = MENU.read_bytes()
    with ThreadPoolExecutor(1) as pool:
        action = pool.submit(lua.execute, entry)
        try:
            def pending_state():
                if action.done():
                    action.result()
                    raise AssertionError('O Lua da sessão encerrou antes de receber os cortes.')
                return api(url)

            state = eventually(pending_state, lambda value: value.get('fase') == 'cortes' and selected(request_id))
            assert state['retomado'] and state['midias'][0]['nome'] == media.name
            if overlap:
                assert pending_seen >= 2 and f'["{pending_id.hex}"] = true' in pointer.read_text()
            api(url, 'feedback', {'tipo': 'interface', 'texto': 'Relato de teste ç'}, timeout=30)
            report = Server.feedback.pop()
            versions = report['contexto']['versoes']
            assert (report['tipo'], report['texto'], report['contexto']['trabalho']) == ('interface', 'Relato de teste ç', {'id': 'p', 'revisao': 1})
            assert versions['resolve'] == 'DaVinci Resolve Studio 21.2.0' and versions['sistema'].startswith('Windows')
            assert versions['plugin'].startswith('helper ') and FIXTURE_PASSWORD not in json.dumps(report)
            api(url, 'aplicar', {})
            action.result(15)
            assert any(' aplicar ' in p.name for p in (DATA / 'ponte').glob('*.lua'))
            assert any(' recebido ' in p.name for p in files)
            expected = 'falhou' if wrong_path else 'aplicado'
            result = eventually(lambda: api(url), lambda value: value.get('aplicar', {}).get('estado') == expected)
            if wrong_path:
                assert 'importe no Media Pool' in result['aplicar']['erro']
            assert lua.globals().created == (0 if wrong_path else 1)
        finally:
            session_clock += 12 * 3600


def check_profile(helper, folder):
    local = folder / 'Perfil João'
    staged = folder / 'Decupa.lua'
    env = dict(os.environ, LOCALAPPDATA=str(local), APPDATA=str(folder / 'Roaming de teste'))
    assert run(helper, '-B', str(APP / 'davinci-sidecar.py'), '--instalar', str(staged), env=env) == 0
    bridge = local / 'Decupa Resolve' / 'ponte'
    (bridge / 'ativo.lua').write_text('return "instancia"', encoding='ascii')
    lua = LuaRuntime(encoding=None)
    lua.execute(b'bmd = {createuuid = function() end}; '
                b'resolve = {GetProjectManager = function() error("ponte-acessivel") end}')
    try:
        lua.execute(staged.read_bytes())
    except LuaError as exc:
        assert 'ponte-acessivel' in str(exc)
    else:
        raise AssertionError('O Lua não leu o arquivo da ponte no perfil com acentos.')


def check(old, new, folder):
    assert not APP.exists() and not DATA.exists() and not MENU.exists(), 'Use um runner Windows descartável.'
    assert run(new, *ARGS) != 0 and not APP.exists()
    fake = folder / 'Resolve simulado é.exe'
    fake.touch()
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REGISTRY) as key:
        winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(fake))
    try:
        UTILITY.mkdir(parents=True, exist_ok=True)
        MENU.write_text('-- script alheio')
        assert run(old, *ARGS) != 0 and MENU.read_text() == '-- script alheio'
        MENU.unlink()
        assert run(old, *ARGS) == 0
        assert MENU.is_file() and (APP / 'pythonw.exe').is_file()
        startup = PROGRAMS / 'Startup' / SHORTCUT
        assert startup.is_file() and (PROGRAMS / SHORTCUT).is_file()
        UNRELATED.write_text('-- script alheio')
        REVISION.write_bytes(b'-- Gerado pelo sidecar do Decupa. Cria uma timeline nova; nunca altera as existentes nem salva o projeto.\n')

        media = folder / 'Mídia de teste ç.mp4'
        media.write_bytes(b'fixture sem material real')
        clip = {'sourceId': 'a', 'sceneId': 's', 'startFrame': 0, 'durationFrames': 24, 'sourceStartSeconds': 1}
        fps = {'num': 24, 'den': 1}
        source = {'id': 'a', 'name': media.name, 'fps': fps, 'durationSeconds': 8, 'sha256': hashlib.sha256(media.read_bytes()).hexdigest()}
        Server.project = {'revision': 1, 'preparation': {'status': 'ready'}, 'assembly': {
            'name': PROJECT, 'sources': [source], 'width': 1920, 'height': 1080, 'fps': fps,
            'tracks': [{'kind': 'Video', 'name': 'V1', 'clips': [clip]}],
        }}
        with ThreadingHTTPServer(('127.0.0.1', 0), Server) as fake_server, ThreadPoolExecutor(1) as pool:
            pool.submit(fake_server.serve_forever)
            try:
                os.startfile(startup)
                url = eventually(window, lambda candidate: api(candidate)['fase'] == 'configurar')
                base = f'http://127.0.0.1:{fake_server.server_port}'
                account = {'url': base, 'nome': 'Operador ç', 'senha': FIXTURE_PASSWORD}
                api(url, 'conectar', account)
                config = (DATA / 'resolve.json').read_bytes()
                assert b'senha' not in config and len(list(DATA.glob('*.dpapi'))) == 1

                helper = APP / 'pythonw.exe'
                check_profile(helper, folder)
                assert run(APP / 'python.exe', '-c',
                           'import ssl, urllib.request; assert urllib.request.HTTPSHandler and ssl.OPENSSL_VERSION') == 0
                assert run(helper, '-B', str(APP / 'davinci-sidecar.py')) == 0
                assert api(url)['conta']['nome'] == 'Operador ç'
                first_session = int(time.time())
                exercise_menu(url, media, session=first_session)
                locked = DATA / 'ponte' / '1 abrir pedido antigo.csv'
                with locked.open('w') as pending:
                    pending.write('fixture mantida aberta')
                    pending.flush()
                    later = time.time() + 60
                    os.utime(locked, (later, later))
                    exercise_menu(url, media, wrong_path=True, overlap=True, session=first_session - 120)
                    assert locked.is_file()
                media.write_bytes(b'outro arquivo com o mesmo nome')
                try:
                    api(url, 'aplicar', {})
                except HTTPError as exc:
                    assert exc.code == 400 and 'identidade' in json.load(exc)['error']
                else:
                    raise AssertionError('O helper aceitou cortes de mídia homônima com conteúdo diferente.')

                stale = MENU.read_bytes() + b'\n-- build antigo\n'
                MENU.write_bytes(stale)
                assert run(new, *ARGS) == 0
                try:
                    api(url)
                except OSError as exc:
                    assert not isinstance(exc, HTTPError)
                else:
                    raise AssertionError('Helper da versão anterior continuou atendendo.')
                assert MENU.read_bytes() != stale and not REVISION.exists() and UNRELATED.is_file()
                assert set(PROGRAMS.rglob(SHORTCUT)) == {startup, PROGRAMS / SHORTCUT}
                assert len(list(APP.glob('unins*.exe'))) == 1
                assert (DATA / 'resolve.json').read_bytes() == config
                os.startfile(startup)
                url = eventually(window, lambda candidate: api(candidate)['conta']['nome'] == 'Operador ç')
                media.write_bytes(b'fixture sem material real')
                exercise_menu(url, media, session=int(time.time()) + 20)
                assert run(new, *ARGS) == 0
                next(DATA.glob('*.dpapi')).write_bytes(b'credencial de teste ilegivel')
                shutil.rmtree(DATA / 'ponte')
                os.startfile(startup)
                url = eventually(window, lambda candidate: api(candidate)['fase'] == 'configurar')
                eventually(lambda: (DATA / 'ponte' / 'ativo.lua').is_file(), bool)
                api(url, 'conectar', account)
                REVISION.write_bytes(b'-- Gerado pelo sidecar do Decupa. Cria uma timeline nova; nunca altera as existentes nem salva o projeto.\n')
                assert run(next(APP.glob('unins*.exe')), *ARGS) == 0
                eventually(APP.exists, lambda exists: not exists)
                assert not MENU.exists() and not REVISION.exists() and UNRELATED.read_text() == '-- script alheio'
                assert not list(PROGRAMS.rglob(SHORTCUT))
                assert (DATA / 'resolve.json').read_bytes() == config
                assert media.read_bytes() == b'fixture sem material real'
            finally:
                fake_server.shutdown()
    finally:
        if APP.exists():
            uninstaller = next(APP.glob('unins*.exe'), None)
            if uninstaller:
                run(uninstaller, *ARGS)
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REGISTRY)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='Decupa Instalação ç ') as sandbox:
        try:
            check(*(Path(arg).resolve() for arg in sys.argv[1:]), Path(sandbox))
        except Exception:
            if (DATA / 'decupa.log').is_file():
                print((DATA / 'decupa.log').read_text(encoding='utf-8'), file=sys.stderr)
            raise
