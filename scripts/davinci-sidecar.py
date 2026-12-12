"""Sidecar do Decupa para o DaVinci Resolve. Roda fora do Resolve.

Workspace > Scripts > Decupa, no Resolve, abre a janela do Decupa com as mídias
do Media Pool. Na janela a pessoa pede os cortes, vê o que fica e o que sai e
aplica na timeline. O Resolve gratuito só executa Lua, sem rede nem janela
própria: o script do menu entrega a lista de mídias num CSV, fica à espera e
executa o Lua de cortes que o sidecar gravar. Ele só cria timeline nova; nunca
altera as existentes nem salva o projeto.

Com "projeto" na configuração, o sidecar também entrega no menu o script de
cada revisão daquele projeto com aprovação final.

`--instalar` cria o app Decupa em ~/Applications e o abre junto com a sessão do
macOS; `--remover` desfaz.
"""
import csv
import hashlib
import io
import json
import math
import os
import platform
import plistlib
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from collections import deque
from fractions import Fraction
from functools import lru_cache
from http.cookiejar import CookieJar
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import HTTPCookieProcessor, Request, build_opener, urlopen

WINDOWS = sys.platform == 'win32'
TOOL_OPTIONS = {'creationflags': subprocess.CREATE_NO_WINDOW} if WINDOWS else {}
if WINDOWS:
    import davinci_windows as win
else:
    import fcntl

CONFIG = (Path(os.environ['LOCALAPPDATA']) / 'Decupa Resolve' if WINDOWS else Path.home() / '.config' / 'decupa') / 'resolve.json'
CONFIG_HELP = (
    'Conecte pela janela do Decupa.' if WINDOWS else
    f'Conecte pela janela do Decupa, ou crie o arquivo {CONFIG} com {{"url": "https://endereco-do-decupa", "nome": "Seu nome", "senha": "..."}} '
    'e proteja-o com chmod 600. "nome" é o mesmo do login no Decupa; "senha" só é necessária se o servidor '
    'pedir login; "projeto" (id), opcional, põe no menu do Resolve os cortes aprovados daquele projeto.'
)
# Em Utility o item aparece no primeiro nível de Workspace > Scripts em qualquer página do Resolve.
SCRIPTS = (Path(os.environ['APPDATA']) / 'Blackmagic Design/DaVinci Resolve/Support' if WINDOWS else
           Path.home() / 'Library/Application Support/Blackmagic Design/DaVinci Resolve') / 'Fusion/Scripts/Utility'
POLL_SECONDS = 10
# A ponte com o Resolve gratuito: o Lua grava CSVs aqui (ExportMetadata) e lê daqui arquivos .lua (loadfile).
BRIDGE = CONFIG.parent / 'ponte'
PAGE = Path(__file__).with_name('davinci-janela.html')
AGENT = Path.home() / 'Library/LaunchAgents/com.decupa.resolve.plist'
APP = Path.home() / 'Applications/Decupa.app'
LOG = CONFIG.parent / 'decupa.log'
# Trava de cópia única; guarda o pid de quem está rodando.
LOCK = CONFIG.parent / 'decupa.lock'
# Endereço da janela (token e porta), guardado para ela voltar a funcionar quando o Decupa reinicia.
WINDOW = CONFIG.parent / 'janela.json'
# Etapas da preparação no servidor, na ordem (rail.js).
STAGES = ('media', 'audio', 'visual', 'proposal', 'preview')
STAGE_LABELS = ('preparando os vídeos', 'ouvindo as falas', 'olhando as imagens', 'sugerindo os cortes', 'montando a prévia')
# shortcut: só extensões que o ffmpeg do servidor lê com certeza; ampliar quando alguém precisar de outra.
MEDIA = {'.mp4', '.mov', '.m4v', '.mkv', '.mxf', '.avi', '.wav', '.mp3', '.m4a'}
AUDIO = {'.wav', '.mp3', '.m4a'}
LOG_MISSING_POOL_PATH = re.compile(
    r'(mídia ausente: fonte \S+ em )(?:(?!\): mídia ausente: fonte \S+ em ).)*?'
    r'[/\\]pool[/\\][0-9a-f]{64}(?=; (?:\S+ \([^\r\n]*?\): |retome ou exclua a fonte para prosseguir)|\.?\Z)',
    re.IGNORECASE | re.DOTALL)
LOG_MEDIA_PATH = re.compile(
    r'(?<=ffprobe falhou em )(?s:.+?)(?=\.?\Z)|'
    r"""(?<![\w/\\])(?:file://)?(?=[a-z]:[/\\]|[/\\]|[\w.%~+-]+[/\\])(?:(?!; )[^"<>\r\n])*?"""
    + r'(?:(?<![\w.])\.tmp[/\\][\w-]+[/\\]data|(?<!\w)pool[/\\][0-9a-f]{64}|'
    + '|'.join(map(re.escape, sorted(MEDIA))) + r')\b(?![/\\])', re.IGNORECASE)
# Qual mídia do servidor corresponde a cada original já enviado em versão leve (sha256 do original -> id).
SENT = CONFIG.parent / 'enviados.json'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


@lru_cache(maxsize=1)
def plugin_version():
    def blob(path):
        data = path.read_bytes()
        return hashlib.sha1(b'blob %d\0' % len(data) + data, usedforsecurity=False).hexdigest()[:12]
    return f'helper {blob(Path(__file__))}, janela {blob(PAGE)}'


def rate(value):
    return value['num'] / value['den']


def safe_url(url):
    """Endereço que pode levar a senha: https, ou http só neste computador."""
    return re.fullmatch(r'https://[^\s"\\]+|http://(127\.0\.0\.1|localhost)(:\d+)?(/[^\s"\\]*)?', url)


def read_config(path=CONFIG):
    require(path.is_file(), CONFIG_HELP)
    config = json.loads(path.read_text())
    require(isinstance(config, dict) and safe_url(str(config.get('url', ''))), CONFIG_HELP)
    # A senha fica em texto puro: recuse arquivo legível por outros usuários.
    if WINDOWS:
        require(not config.get('senha'), 'Remova a senha em texto puro e conecte pela janela do Decupa.')
    else:
        require(not config.get('senha') or path.stat().st_mode & 0o077 == 0, f'Proteja a senha: chmod 600 "{path}"')
    return config


def write_private(path, data):
    """Grava JSON legível só pelo dono, inteiro ou nada."""
    partial = path.with_suffix('.tmp')
    with open(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as file:
        json.dump(data, file)
    partial.replace(path)


def keychain_get(url):
    """Senha guardada nas Chaves do macOS para este endereço; None se não houver."""
    if WINDOWS:
        return win.password(CONFIG.parent, url)
    done = subprocess.run(['security', 'find-generic-password', '-s', 'Decupa', '-a', url, '-w'], capture_output=True, text=True)
    try:
        return bytes.fromhex(done.stdout.strip()).decode() if done.returncode == 0 else None
    except ValueError:
        return None


def keychain_set(url, password):
    if WINDOWS:
        win.password(CONFIG.parent, url, password)
        return
    # Em hexadecimal: o comando `security` devolve acentos de outro jeito e se perde com aspas (medido em 2026-11-25).
    # Pela entrada padrão, e não como argumento: argumentos de comando ficam visíveis a outros usuários do Mac.
    done = subprocess.run(['security', '-i'], input=f'add-generic-password -U -s Decupa -a "{url}" -w {password.encode().hex()}\n',
                          capture_output=True, text=True)
    require(done.returncode == 0 and keychain_get(url) == password, 'Não consegui guardar a senha nas Chaves do macOS.')


def load_config(path=CONFIG):
    """Configuração pronta para usar; None enquanto a pessoa não conectou pela janela."""
    try:
        config = read_config(path)
        if not config.get('senha'):
            config['senha'] = keychain_get(config['url'].rstrip('/'))
    except (RuntimeError, ValueError):
        return None
    except OSError:
        if not WINDOWS:
            raise
        return None
    return config


def save_account(url, name, password, path=CONFIG):
    """Guarda a conexão: endereço e nome no arquivo, senha nas Chaves do macOS."""
    try:
        kept = {key: value for key, value in json.loads(path.read_text()).items() if key == 'projeto'}
    except (OSError, ValueError, AttributeError):
        kept = {}
    if password:
        keychain_set(url, password)
    path.parent.mkdir(parents=True, exist_ok=True)
    write_private(path, {'url': url, 'nome': name, **kept})


def http_caller(base):
    opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def call(path, body=None, data=None, method=None, headers=None, timeout=60):
        """body vira JSON; data são bytes crus (partes de upload)."""
        if body is not None:
            data, headers = json.dumps(body).encode(), {'content-type': 'application/json'}
        request = Request(base.rstrip('/') + path, data=data, method=method, headers={'accept': 'application/json', **(headers or {})})
        try:
            with opener.open(request, timeout=timeout) as response:
                return response.read()
        except HTTPError as exc:
            if exc.code == 401:
                raise PermissionError('O Decupa recusou o acesso. Confira a senha em "Conta", na janela do Decupa.') from exc
            try:
                detail = ': ' + str(json.loads(exc.read())['error'])
            except Exception:
                detail = ''
            raise RuntimeError(f'O Decupa respondeu {exc.code} em {path}{detail}.') from exc
    return call


def tracks_of(assembly, kind):
    return [t for t in assembly['tracks'] if t['kind'].lower() == kind]


def handoff(project):
    """Mesma regra de buildHandoff (handoff.ts): a nota cobre todos os clipes da cena."""
    clips = [c for t in project['assembly']['tracks'] for c in t['clips']]
    notes = []
    for scene in project.get('scenes') or []:
        own = [c for c in clips if c['sceneId'] == scene['id']]
        if not own:
            continue
        start = min(c['startFrame'] for c in own)
        end = max(c['startFrame'] + c['durationFrames'] for c in own)
        notes += [{**note, 'startFrame': start, 'durationFrames': end - start} for note in scene.get('animationNotes') or []]
    return notes


def build_plan(project):
    """O que o script Lua precisa para montar a timeline; toda a conta de quadros fica aqui."""
    assembly = project['assembly']
    timeline_rate = rate(assembly['fps'])
    sources = {s['id']: s for s in assembly['sources']}
    used = {c['sourceId'] for t in assembly['tracks'] for c in t['clips']}
    # shortcut: o Resolve casa a mídia pelo nome do arquivo; trocar pelo sha256 se nomes repetidos virarem rotina.
    names = sorted(sources[i]['name'] for i in used)
    repeated = sorted({n for n in names if names.count(n) > 1})
    require(not repeated, 'A montagem usa arquivos diferentes com o mesmo nome: ' + ', '.join(repeated))
    clips = []
    for kind, media_type in (('video', 1), ('audio', 2)):
        for index, track in enumerate(tracks_of(assembly, kind), 1):
            for clip in sorted(track['clips'], key=lambda c: c['startFrame']):
                source = sources[clip['sourceId']]
                require(source.get('included') is not False,
                        f'O material excluído “{source["name"]}” ainda está na pista {track["name"]}. '
                        'Retire seus clipes da timeline ou inclua o material novamente.')
                # Medido no Resolve 21.1.1: quadros na taxa da mídia de origem, fim exclusivo.
                source_rate = rate(source.get('fps') or assembly['fps'])
                start = round(clip['sourceStartSeconds'] * source_rate)
                clips.append({
                    'source': source['name'], 'startFrame': start,
                    'endFrame': start + round(clip['durationFrames'] * source_rate / timeline_rate),
                    'mediaType': media_type, 'trackIndex': index,
                    'record': clip['startFrame'], 'duration': clip['durationFrames'],
                })
    # Marcadores no mesmo quadro são combinados: o Resolve aceita um por quadro.
    by_frame = {}
    for note in handoff(project):
        by_frame.setdefault(note['startFrame'], []).append(note)
    return {
        'name': f'Decupa {assembly["name"]} r{project["revision"]}',
        'fps': f'{timeline_rate:g}', 'rate': timeline_rate,
        'width': str(assembly['width']), 'height': str(assembly['height']),
        'sources': names, 'clips': clips,
        # O mesmo nome pode estar no Resolve com os acentos em outra forma (NFC/NFD), e o Lua não converte.
        'alias': {n: sorted({n, unicodedata.normalize('NFC', n), unicodedata.normalize('NFD', n)}) for n in names},
        # Arquivo exato de cada fonte, quando se sabe (a janela sabe); ver Desk.apply.
        'paths': {},
        'tracks': {kind: len(tracks_of(assembly, kind)) for kind in ('video', 'audio')},
        'markers': [{
            'frame': frame,
            'note': '\n'.join(f"{n['destination']}: {n['description']}" for n in notes),
            'duration': max(n['durationFrames'] for n in notes),
            'custom': json.dumps([n['id'] for n in notes]),
        } for frame, notes in sorted(by_frame.items())],
    }


def lua(value):
    """Literal Lua. Textos vêm do servidor e viram código: tudo é escapado caractere a caractere."""
    if value is None:
        return 'nil'
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, (int, float)):
        require(math.isfinite(value), 'número inválido na montagem')
        return repr(value)
    if isinstance(value, str):
        return '"' + ''.join(
            '\\' + ch if ch in '\\"' else '\\%03d' % ord(ch) if ord(ch) < 32 or ord(ch) == 127 else ch for ch in value) + '"'
    if isinstance(value, dict):
        return '{' + ', '.join(f'[{lua(k)}] = {lua(v)}' for k, v in value.items()) + '}'
    return '{' + ', '.join(lua(v) for v in value) + '}'


LUA_TEMPLATE = r'''-- Gerado pelo sidecar do Decupa. Cria uma timeline nova; nunca altera as existentes nem salva o projeto.
-- Sem janela no Resolve gratuito: o resultado e os erros aparecem em Workspace > Console.
local plan = __PLAN__

local project = resolve:GetProjectManager():GetCurrentProject()
if not project then error('Decupa: abra um projeto no Resolve antes de aplicar.', 0) end
local pool = project:GetMediaPool()

local byName = {}
local function path_key(path)
  if plan.windows and path then
    return (path:gsub('\\', '/'):gsub('^%a:', string.upper))
  end
  return path
end
local function scan(folder)
  for _, clip in ipairs(folder:GetClipList() or {}) do
    local name = clip:GetClipProperty('File Name')
    if name and name ~= '' then
      byName[name] = byName[name] or {}
      byName[name][clip:GetClipProperty('File Path')] = clip
    end
  end
  for _, sub in ipairs(folder:GetSubFolderList() or {}) do scan(sub) end
end
scan(pool:GetRootFolder())

local items, missing, repeated = {}, {}, {}
for _, name in ipairs(plan.sources) do
  local found, exact = {}, nil
  for _, alias in ipairs(plan.alias[name]) do
    for path, clip in pairs(byName[alias] or {}) do
      found[#found + 1] = clip
      -- Com o arquivo exato informado, a mesma mídia importada duas vezes não é ambiguidade.
      if plan.paths[name] and plan.paths[name][path_key(path)] then exact = clip end
    end
  end
  items[name] = exact or found[1]
  if #found == 0 or (plan.requirePaths and not exact) then missing[#missing + 1] = name
  elseif #found > 1 and not exact then repeated[#repeated + 1] = name end
end
if #missing > 0 then error('Decupa: importe no Media Pool antes de aplicar: ' .. table.concat(missing, ', '), 0) end
if #repeated > 0 then error('Decupa: há arquivos diferentes com o mesmo nome no Media Pool: ' .. table.concat(repeated, ', '), 0) end

local timeline = pool:CreateEmptyTimeline(plan.name)
if not timeline then error('Decupa: a timeline "' .. plan.name .. '" já existe; renomeie ou apague a anterior para aplicar de novo.', 0) end

local function check(ok, message) if not ok then error(message, 0) end end
local sized
local ok, failure = pcall(function()
  check(project:SetCurrentTimeline(timeline), 'falha ao abrir a timeline nova')
  timeline:SetSetting('useCustomSettings', '1')
  timeline:SetSetting('timelineFrameRate', plan.fps)
  check(math.abs(tonumber(timeline:GetSetting('timelineFrameRate')) - plan.rate) < .01, 'o Resolve não aceitou ' .. plan.fps .. ' fps nesta timeline')
  local wide = timeline:SetSetting('timelineResolutionWidth', plan.width)
  sized = timeline:SetSetting('timelineResolutionHeight', plan.height) and wide
  for kind, wanted in pairs(plan.tracks) do
    while timeline:GetTrackCount(kind) < wanted do check(timeline:AddTrack(kind), 'falha ao criar faixa de ' .. kind) end
  end
  local start = timeline:GetStartFrame()
  local infos = {}
  for i, clip in ipairs(plan.clips) do
    infos[i] = {mediaPoolItem = items[clip.source], startFrame = clip.startFrame, endFrame = clip.endFrame,
      mediaType = clip.mediaType, trackIndex = clip.trackIndex, recordFrame = start + clip.record}
  end
  local placed = pool:AppendToTimeline(infos)
  check(placed and #placed == #infos, 'o Resolve não colocou todos os clipes')
  -- Confere cada corte no lugar: posição e duração na timeline.
  for mediaType, kind in ipairs({'video', 'audio'}) do
    for index = 1, plan.tracks[kind] do
      local expected, found = {}, {}
      for _, clip in ipairs(plan.clips) do
        if clip.mediaType == mediaType and clip.trackIndex == index then expected[#expected + 1] = clip end
      end
      for _, item in ipairs(timeline:GetItemListInTrack(kind, index) or {}) do found[#found + 1] = item end
      table.sort(found, function(a, b) return a:GetStart() < b:GetStart() end)
      check(#found == #expected, 'quantidade de clipes diferente na faixa de ' .. kind .. ' ' .. index)
      for i, clip in ipairs(expected) do
        check(found[i]:GetStart() - start == clip.record, 'posição de corte diferente')
        check(found[i]:GetDuration() == clip.duration, 'duração de clipe diferente')
      end
    end
  end
  for _, marker in ipairs(plan.markers) do
    check(timeline:AddMarker(marker.frame, 'Yellow', 'Animação pendente', marker.note, marker.duration, marker.custom), 'falha ao criar marcador')
  end
end)
if not ok then
  -- A timeline incompleta fica para inspeção, mas não pode passar por boa.
  timeline:SetName(plan.name .. ' (falhou)')
  error('Decupa: ' .. tostring(failure) .. '. A timeline "' .. plan.name .. ' (falhou)" ficou no projeto; apague-a.', 0)
end
resolve:OpenPage('edit')
print('Decupa: timeline "' .. plan.name .. '" criada: ' .. #plan.clips .. ' clipes, ' .. #plan.markers .. ' marcadores.'
  .. (sized and '' or ' Ajuste a resolução da timeline para ' .. plan.width .. 'x' .. plan.height .. '.'))
'''


def lua_script(plan):
    script = LUA_TEMPLATE.replace('__PLAN__', lua(plan))
    return script.replace('\nlocal project =', '\n' + WIN_RESOLVE + 'local project =', 1) if WINDOWS else script


def followed(config, projects):
    """O projeto fixado na configuração ou, sem ele, todos os do servidor."""
    # A reserva de edição não serve de filtro: ficou vazia no servidor real com o editor aberto (medido em 2026-11-24).
    # shortcut: lê todos os projetos a cada passada; filtrar por pessoa ou data quando o servidor tiver dezenas.
    return [p['id'] for p in projects if config.get('projeto') in (None, '', p['id'])]


def sync(config, call, folder):
    """Uma passada: entrega o script de cada revisão aprovada ainda não entregue."""
    written, problems = [], []
    for project_id in followed(config, json.loads(call('/api/projects'))):
        try:
            project = json.loads(call(f'/projects/{quote(project_id, safe="")}/project'))['project']
            if project.get('finalApprovedRevision') != project['revision']:
                continue
            stem = 'Decupa - ' + re.sub(r'[^\w .-]', '_', project['assembly']['name']).strip()
            target = folder / f'{stem} r{project["revision"]}.lua'
            if target.exists():
                continue
            script = lua_script(build_plan(project))
            # Revisões anteriores do mesmo projeto saem do menu; só arquivos que o sidecar gerou.
            for old in folder.iterdir():
                if (old.name.startswith(stem + ' r') and re.fullmatch(r'\d+\.lua', old.name[len(stem) + 2:])
                        and (not WINDOWS or win.owns(old, LUA_TEMPLATE.partition('\n')[0]))):
                    win.replace(old) if WINDOWS else old.unlink()
            # Grava inteiro e renomeia: o Resolve nunca lista um script pela metade.
            partial = target.with_suffix('.tmp')
            partial.write_text(script, encoding='utf-8')
            partial.replace(target)
            written.append(target)
        except Exception as exc:
            problems.append(f'{project_id}: {exc}')
    return written, problems


DECUPA_LUA = r'''-- Instalado pelo sidecar do Decupa. Abre a janela do Decupa com as mídias selecionadas no Media Pool
-- (sem seleção, as da pasta aberta) e fica à espera do pedido de aplicar os cortes.
-- O Resolve gratuito não tem rede nem janela própria: os recados saem no nome de um CSV e entram por loadfile.
-- Só cria timeline nova, e só quando a janela pede; nunca altera as existentes nem salva o projeto.
__HOST__
local project = resolve:GetProjectManager():GetCurrentProject()
if not project then error('Decupa: abra um projeto no Resolve.', 0) end
local pool = project:GetMediaPool()
-- Timelines também aparecem no Media Pool, mas não têm arquivo: uma timeline selecionada não conta como escolha.
local function media(list)
  local found = {}
  for _, clip in ipairs(list or {}) do
    if (clip:GetClipProperty('File Path') or '') ~= '' then found[#found + 1] = clip end
  end
  return found
end
local clips = media(pool:GetSelectedClips())
if #clips == 0 then clips = media(pool:GetCurrentFolder():GetClipList()) end
if #clips == 0 then error('Decupa: não há mídias na pasta aberta do Media Pool.', 0) end
local name, session = project:GetName(), __SESSION__
local base = __BRIDGE__ .. '/' .. session .. ' '
local load_base = __LOAD_BRIDGE__ .. '/' .. session .. ' '
local function say(text)
  text = text:gsub(__INVALID_NAME__, '_')
  -- Corta sem partir um caractere acentuado ao meio: o nome do arquivo precisa ser UTF-8 válido.
  if #text > 150 then text = text:sub(1, 150):gsub('[\192-\255][\128-\191]*$', '') end
  return pool:ExportMetadata(base .. text .. '.csv', clips)
end
if not say('abrir ' .. name) then error(__START_ERROR__, 0) end
local known, product = pcall(function() return resolve:GetProductName() .. ' ' .. resolve:GetVersionString() end)
if known then pcall(say, 'resolve ' .. product) end
print('Decupa: janela aberta. Este script fica à espera dos cortes; pode continuar editando.')
local started, turn = os.time(), 1
-- shortcut: a espera dura 12 h; depois disso é preciso abrir o Decupa de novo pelo menu.
while os.time() - started < 12 * 3600 do
  bmd.wait(1)
__CHECK_HELPER__
  -- Um clique mais novo no menu assume a janela: esta espera termina.
  local newest = loadfile(__LOAD_BRIDGE__ .. '/atual.lua')
__CHECK_NEWEST__
  local apply = __CLAIM_REQUIRED__loadfile(load_base .. 'aplicar ' .. turn .. '.lua')
  if apply then
    say('recebido ' .. turn)
    local current = resolve:GetProjectManager():GetCurrentProject()
    local ok, problem = false, 'volte ao projeto "' .. name .. '" no Resolve para aplicar.'
    if current and current:GetName() == name then ok, problem = pcall(apply) end
    say('feito ' .. turn .. ' ' .. (ok and 'ok' or tostring(problem)))
    turn = turn + 1
  end
end
'''

WIN_RESOLVE = """if (not resolve or type(resolve) == 'boolean') and type(Resolve) == 'function' then resolve = Resolve() end
if not resolve or type(resolve) == 'boolean' then
  error('Decupa: esta edição ou versão não oferece a API do Resolve neste menu. Use o Resolve Studio.', 0)
end
"""
WIN_START_ERROR = 'Decupa: abra Decupa para Resolve pelo menu Iniciar. Se já estiver aberto, confira o registro do Decupa.'


def menu_script(bridge):
    root = lua(bridge.as_posix() if WINDOWS else str(bridge))
    loader = win.lua_file_path(bridge) if WINDOWS else root
    active = f"{loader} .. '/ativo.lua'"
    host = WIN_RESOLVE + f"""if type(loadfile) ~= 'function' or not bmd or type(bmd.createuuid) ~= 'function' then
  error('Decupa: esta edição ou versão não oferece todas as funções Lua da ponte. Use o Resolve Studio.', 0)
end
local alive = loadfile({active})
if not alive then error({lua(WIN_START_ERROR)}, 0) end
local instance = alive()""" if WINDOWS else ''
    check = f'  local active = loadfile({active})\n  if not active or active() ~= instance then break end' if WINDOWS else ''
    newest = """  local current, closed
  if newest then current, closed = newest() end
  if closed and closed[session] then break end""" if WINDOWS else '  if newest and newest() > session then break end'
    parts = {
        '__HOST__': host, '__BRIDGE__': root, '__LOAD_BRIDGE__': loader, '__CHECK_HELPER__': check,
        '__SESSION__': "bmd.createuuid():lower():gsub('[{}%-]', '')" if WINDOWS else 'os.time()',
        '__CHECK_NEWEST__': newest,
        '__CLAIM_REQUIRED__': 'current == session and ' if WINDOWS else '',
        '__INVALID_NAME__': lua(r'[%c/\:<>"|?*]' if WINDOWS else r'[%c/\:]'),
        '__START_ERROR__': lua(WIN_START_ERROR if WINDOWS else
                               'Decupa: o Decupa não está rodando neste Mac. Abra-o e tente de novo.'),
    }
    return re.sub(r'__[A-Z_]+__', lambda match: parts[match[0]], DECUPA_LUA)


def requested_files(text):
    """Arquivos de mídia de um pedido (CSV de metadados do Resolve). Timelines vêm sem pasta e ficam de fora."""
    rows = csv.DictReader(io.StringIO(text))
    # O Resolve grava o mesmo caminho com os acentos em formas diferentes (NFC/NFD): uma forma só, para não repetir a mídia.
    paths = [str(Path(r['Clip Directory']) / r['File Name']) if WINDOWS else
             str(Path(unicodedata.normalize('NFC', r['Clip Directory'])) / unicodedata.normalize('NFC', r['File Name']))
             for r in rows if r.get('Clip Directory') and r.get('File Name')]
    files = [p for p in map(Path, dict.fromkeys(paths)) if p.suffix.lower() in MEDIA]
    missing = [f.name for f in files if not f.is_file()]
    require(not missing, 'Não encontrei no disco: ' + ', '.join(missing) + '. O disco está conectado?')
    return files


def put_part(url, block):
    """Parte enviada direto ao R2 pela URL assinada; sem os cookies do Decupa."""
    with urlopen(Request(url, data=block, method='PUT', headers={'content-type': 'application/octet-stream'}), timeout=900):
        pass


def sha256_of(path):
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for block in iter(lambda: file.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def matching_paths(project, files, hashes):
    assembly = project['assembly']
    sources = {src['id']: src for src in assembly['sources']}
    used = {c['sourceId'] for t in assembly['tracks'] for c in t['clips']}
    try:
        sent = json.loads(SENT.read_text())
    except (OSError, ValueError):
        sent = {}
    if not isinstance(sent, dict):
        sent = {}

    local = {}
    for source_id in used:
        source = sources.get(source_id, {})
        name, digest = source.get('name'), source.get('sha256')
        if not isinstance(name, str) or not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest):
            return {}
        name = unicodedata.normalize('NFC', name)
        if name in local:
            return {}
        for path in files:
            if unicodedata.normalize('NFC', path.name) != name:
                continue
            key = str(path) if WINDOWS else path
            if key not in hashes:
                try:
                    hashes[key] = sha256_of(path)
                except OSError:
                    hashes[key] = None
            original = hashes[key]
            if original and (original == digest or sent.get(original) == digest):
                local[name] = path
                break
        else:
            return {}
    return local


def tool(name):
    # Iniciado fora do terminal, o sidecar não herda o PATH do Homebrew.
    if WINDOWS:
        return next((str(binary) for entry in os.get_exec_path() if Path(entry).is_absolute()
                     and (binary := Path(entry) / (name + '.exe')).is_file()), None)
    return shutil.which(name) or shutil.which(name, path='/opt/homebrew/bin:/usr/local/bin')


def video_facts(path):
    """Resolução, taxa, quadros e duração do vídeo; None quando o arquivo não informa tudo isso."""
    out = subprocess.run([tool('ffprobe'), '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                          'stream=width,height,r_frame_rate,nb_frames,duration', '-of', 'json', str(path)],
                         capture_output=True, text=True, **TOOL_OPTIONS).stdout
    try:
        stream = json.loads(out)['streams'][0]
        return {'size': sorted((int(stream['width']), int(stream['height']))), 'rate': Fraction(stream['r_frame_rate']),
                'frames': int(stream['nb_frames']), 'seconds': float(stream['duration'])}
    except (ValueError, KeyError, IndexError, ZeroDivisionError):
        return None


def light_copy(path, folder):
    """Versão leve só para o envio: mesma resolução e os mesmos quadros, bitrate baixo. None = envie o original.

    A resolução e a taxa não mudam porque o servidor tira delas o formato da montagem, e os cortes
    voltam em quadros da mídia original. Medido em 2026-11-24: 763 MB viraram 162 MB em 62 s.
    """
    if path.suffix.lower() in AUDIO or not (tool('ffmpeg') and tool('ffprobe')):
        return None
    facts = video_facts(path)
    if not facts or facts['seconds'] <= 0:
        return None
    target = min(8_000_000, int(facts['size'][0] * facts['size'][1] * facts['rate'] * 0.035))
    if path.stat().st_size * 8 / facts['seconds'] < 2 * target:
        return None  # já é leve: recodificar não compensa
    light = folder / (path.stem + '.leve.mp4')
    done = subprocess.run([tool('ffmpeg'), '-nostdin', '-v', 'error', '-y', '-i', str(path), '-map', '0:v:0', '-map', '0:a?',
                           '-c:v', 'libx264' if WINDOWS else 'h264_videotoolbox', '-b:v', str(target),
                           '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
                           '-c:a', 'aac', '-b:a', '128k', '-map_metadata', '0', '-movflags', '+faststart', str(light)],
                          **TOOL_OPTIONS)
    result = video_facts(light) if done.returncode == 0 else None
    # Qualquer diferença de quadros deslocaria os cortes no Resolve: nesse caso vai o original.
    if (not result or (result['size'], result['rate'], result['frames']) != (facts['size'], facts['rate'], facts['frames'])
            or abs(result['seconds'] - facts['seconds']) * facts['rate'] >= 1 or light.stat().st_size >= path.stat().st_size):
        light.unlink(missing_ok=True)
        return None
    return light


def upload(call, path, name, sha256=None, put=put_part, wait=time.sleep):
    """Mesmo protocolo do navegador (media-upload.js). O servidor não recebe de novo a mídia que já tem."""
    size = path.stat().st_size
    state = json.loads(call('/api/uploads', {'nome': name, 'tamanho': size, 'sha256': sha256 or sha256_of(path)}))
    if state.get('mediaId'):
        return state['mediaId']
    endpoint, part, r2 = f'/api/uploads/{state["id"]}', state['tamanhoParte'], state.get('transporte') == 'r2'
    with path.open('rb') as file:
        for number, start in enumerate(range(0, size, part), 1):
            block = file.read(part)
            if r2:
                put(json.loads(call(endpoint + '/parts', {'numero': number}))['url'], block)
            else:
                # A última parte só responde depois que o servidor valida o arquivo inteiro.
                call(endpoint, data=block, method='PATCH', timeout=900,
                     headers={'content-range': f'bytes {start}-{start + len(block) - 1}/{size}'})
    if r2:
        call(endpoint + '/complete', method='POST')
    for _ in range(900):
        state = json.loads(call(endpoint))
        if state.get('mediaId'):
            return state['mediaId']
        require(state.get('estado') != 'failed', f'o servidor não aceitou {name}: {state.get("error") or "falha na importação"}')
        wait(2)
    raise RuntimeError(f'o servidor não terminou de conferir {name}')


def send_media(call, files, step=lambda done: None):
    """Sobe as mídias que o servidor ainda não tem, em versão leve quando compensa. Devolve os ids, na ordem."""
    on_server = {m['id'] for m in json.loads(call('/api/media'))}
    sent = json.loads(SENT.read_text()) if SENT.is_file() else {}
    media = []
    with tempfile.TemporaryDirectory() as folder:
        for path in files:
            step(len(media))
            original = sha256_of(path)
            known = original if original in on_server else sent.get(original)
            if known not in on_server:
                light = light_copy(path, Path(folder))
                # A versão leve sobe com o nome do original: é por ele que o Resolve casa a mídia na volta.
                known = upload(call, light or path, path.name, None if light else original)
                if light:
                    light.unlink()
                    sent[original] = known
                    SENT.write_text(json.dumps(sent))
            media.append(known)
    return media


def media_seconds(path):
    if not tool('ffprobe'):
        return None
    out = subprocess.run([tool('ffprobe'), '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', str(path)],
                         capture_output=True, text=True, **TOOL_OPTIONS).stdout
    try:
        return float(out)
    except ValueError:
        return None


def thumbnail(path):
    """Um quadro do vídeo em JPEG; None para áudio ou sem ffmpeg."""
    if path.suffix.lower() in AUDIO or not tool('ffmpeg'):
        return None
    return subprocess.run([tool('ffmpeg'), '-nostdin', '-v', 'error', '-ss', '1', '-i', str(path), '-frames:v', '1',
                           '-vf', 'scale=-2:120', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'],
                          capture_output=True, **TOOL_OPTIONS).stdout or None


def cut_view(project):
    """O que a tela de cortes mostra: quanto fica, a faixa fica/sai de cada mídia e as falas."""
    assembly = project['assembly']
    fps = rate(assembly['fps'])
    # Faixa principal: 1ª de vídeo e 1ª de áudio juntas (montagem só de áudio tem a de vídeo vazia); a mesma tomada conta uma vez.
    main = tracks_of(assembly, 'video')[:1] + tracks_of(assembly, 'audio')[:1]
    clips = list({(c['sourceId'], c['sourceStartSeconds']): c for track in main for c in track['clips']}.values())
    kept = {}
    for clip in clips:
        kept.setdefault(clip['sourceId'], []).append((clip['sourceStartSeconds'], clip['sourceStartSeconds'] + clip['durationFrames'] / fps))
    strip, before = [], 0
    for source in assembly['sources']:
        if source['id'] not in kept:
            continue
        before += source['durationSeconds']
        parts, at = [], 0
        for start, end in sorted(kept[source['id']]):
            # Trechos colados (menos de um quadro de distância) aparecem como um só.
            if parts and start - at < 1 / fps:
                parts[-1][1] += max(0, end - at)
            else:
                parts += [[False, start - at], [True, end - start]]
            at = max(at, end)
        strip += parts + [[False, source['durationSeconds'] - at]]
    spans = [span for analysis in project.get('analyses') or [] for span in analysis.get('speech') or [] if span['sourceId'] in kept]
    order = [s['id'] for s in assembly['sources']]
    hashes = {s['id']: s.get('sha256') for s in assembly['sources']}
    spans.sort(key=lambda span: (order.index(span['sourceId']), span['start']))
    return {
        'nome': assembly['name'], 'revisao': project['revision'], 'cortes': len(clips),
        'antes': before, 'depois': sum(c['durationFrames'] for c in clips) / fps,
        'faixa': [{'fica': fica, 'peso': round(seconds, 3)} for fica, seconds in strip if seconds > 0],
        # Uma fala fica quando o meio dela está num trecho mantido.
        'falas': [{'texto': span['text'], 'fica': any(a <= (span['start'] + span['end']) / 2 < b for a, b in kept[span['sourceId']]),
                   'id': span.get('id'), 'fonte': span['sourceId'], 'sha256': hashes[span['sourceId']],
                   'inicio': span['start'], 'fim': span['end']}
                  for span in spans],
    }


def print_log(message):
    try:
        print(message, flush=True)
    except OSError:
        pass


class Desk:
    """A janela do Decupa: uma sessão por vez, aberta pelo script "Decupa" do Resolve."""

    def __init__(self, config, call, bridge, show=lambda: None, wait=time.sleep, dial=http_caller):
        self.config, self.call, self.bridge, self.show, self.wait, self.dial = config, call, bridge, show, wait, dial
        self.token = secrets.token_urlsafe(16)
        self.seen = self.checked = 0
        self.resolve = None
        self.handled_requests = set()
        self.closed_sessions = deque(maxlen=64)
        self.thumbs = threading.Lock()  # um ffmpeg por vez: a janela pede todas as miniaturas de uma vez
        self.s = {'fase': 'espera'}

    def log(self, s, message, error=None):
        forms = {form for secret in (self.token, (self.config or {}).get('senha')) if secret
                 for form in (secret, quote(secret, safe=''), json.dumps(secret)[1:-1],
                              json.dumps(secret, ensure_ascii=False)[1:-1])}
        pattern = '|'.join(map(re.escape, sorted(forms, key=len, reverse=True)))

        def clean(value):
            return re.sub(pattern, '[oculto]', value) if pattern else value

        if error is not None:
            error = LOG_MISSING_POOL_PATH.sub(r'\1[oculto]', error)
            error = clean(error)
            response = re.match(r'O Decupa respondeu \d+ em /\S+?(?=: |$)', error)
            prefix = response[0] if response else ''
            if response:
                error = error[response.end():]
            for path in sorted(map(str, s.get('arquivos', [])), key=len, reverse=True):
                for form in ('NFC', 'NFD'):
                    local = unicodedata.normalize(form, path)
                    for escaped in (repr(local)[1:-1], local, quote(local)):
                        error = error.replace(clean(escaped), '[oculto]')
            message += ': ' + ' '.join((prefix + LOG_MEDIA_PATH.sub('[oculto]', error)).splitlines())
        name = ' '.join(clean(s.get('projeto', '')).splitlines())
        print_log(f'[{time.strftime("%H:%M:%S")}] "{name}": {message}')

    def log_stage(self, s, stage):
        self.log(s, f'{STAGE_LABELS[stage]} ({stage + 1}/{len(STAGES)}).')

    def api(self, *args, **kwargs):
        """Chamada ao servidor. A sessão expira: um 401 refaz o login uma vez."""
        try:
            return self.call(*args, **kwargs)
        except PermissionError:
            if not self.config.get('senha'):
                raise
            self.call('/login', {'senha': self.config['senha'], 'nome': self.config.get('nome') or 'Resolve'})
            return self.call(*args, **kwargs)

    def view(self):
        self.seen = time.time()
        if not self.config:
            return {'fase': 'configurar'}
        shown = ('fase', 'projeto', 'midias', 'etapa', 'detalhe', 'erro', 'cortes', 'aviso', 'endereco', 'aplicar', 'retomado')
        s = self.s
        view = {**{key: s[key] for key in shown if key in s}, 'conta': {'url': self.config['url'], 'nome': self.config.get('nome') or ''}}
        if s.get('id'):
            view['trabalho'] = {'id': s['id'], 'revisao': (s.get('cortes') or {}).get('revisao')}
        return view

    def connect(self, url, name, password):
        """Tela de conexão: confere o acesso no servidor antes de guardar qualquer coisa."""
        url, name = url.strip().rstrip('/'), name.strip()
        require(safe_url(url), 'O endereço precisa começar com https:// e não ter espaços.')
        busy = self.s.get('fase') == 'decupando' or (self.s.get('aplicar') or {}).get('estado') == 'aplicando'
        require(not busy, 'Espere o Decupa terminar antes de trocar de conta.')
        call = self.dial(url)
        try:
            if password:
                call('/login', {'senha': password, 'nome': name or 'Resolve'})
            require(isinstance(json.loads(call('/api/projects')), list), 'Esse endereço não parece ser um Decupa.')
        except PermissionError:
            raise RuntimeError('O Decupa recusou a entrada. Confira a senha.') from None
        except (OSError, ValueError):
            raise RuntimeError('Não consegui falar com o Decupa nesse endereço.') from None
        save_account(url, name, password)
        if url != ((self.config or {}).get('url') or '').rstrip('/'):
            # Ids de projeto são de cada servidor: os cortes do anterior não valem aqui.
            self.s = {k: v for k, v in self.s.items() if k in ('sessao', 'projeto', 'turno', 'miniaturas', 'arquivos', 'midias')}
            self.s['fase'] = 'midias' if self.s.get('arquivos') else 'espera'
        self.config, self.call = {**(self.config or {}), 'url': url, 'nome': name, 'senha': password or None}, call

    def open(self, request):
        """Um clique em Workspace > Scripts > Decupa: começa a sessão com as mídias que o Resolve listou."""
        session, _, name = request.stem.split(' ', 2)
        previous = self.s.get('sessao')
        for old in self.bridge.iterdir():
            if not old.name.startswith(session + ' ') and (not WINDOWS or old.name not in ('ativo.lua', 'atual.lua')):
                if WINDOWS:
                    if not win.request_name(old.name):
                        win.discard(old)
                else:
                    old.unlink()  # sobra de sessões anteriores
        # "abrindo" desde já: a janela não pode mostrar a lista antes de as mídias serem lidas.
        self.s = s = {'fase': 'abrindo', 'sessao': session, 'projeto': name, 'turno': 0, 'miniaturas': {}}
        try:
            require(bool(win.request_name(request.name)) if WINDOWS else session.isdigit(), 'pedido do Resolve com nome inesperado')
            # Avisa os scripts de cliques anteriores, ainda à espera no Resolve, de que podem encerrar.
            partial = self.bridge / 'atual.tmp'
            if WINDOWS:
                if previous and previous != session:
                    self.closed_sessions.append(previous)
                partial.write_text(f'return {lua(session)}, {lua(dict.fromkeys(self.closed_sessions, True))}', encoding='ascii')
                win.replace(partial, self.bridge / 'atual.lua')
            else:
                partial.write_text(f'return {int(session)}')
                partial.replace(self.bridge / 'atual.lua')
            s['arquivos'] = requested_files(request.read_text(encoding='utf-16'))
            require(s['arquivos'], 'A pasta aberta no Media Pool não tem vídeo nem áudio. Selecione as mídias e abra o Decupa de novo.')
            s['midias'] = [{'nome': f.name, 'segundos': media_seconds(f)} for f in s['arquivos']]
            if self.config:
                threading.Thread(target=self.resume, args=(s,), daemon=True).start()
            else:
                s['fase'] = 'midias'  # sem conexão ainda: a janela pede a conta e depois mostra as mídias
            print_log(f'Janela aberta para "{name}": {len(s["arquivos"])} mídia(s).')
        except Exception as exc:
            error = str(exc)
            context = s.copy()
            s.update(fase='erro', erro=error, arquivos=[])
            self.log(context, 'erro ao abrir a janela', error)
        if WINDOWS:
            win.discard(request)
        else:
            request.unlink()

    def resume(self, s):
        """Cortes já prontos deste projeto do Resolve: a janela retoma, em vez de decupar (e pagar a análise) de novo."""
        try:
            hashes = {}
            same = [p for p in json.loads(self.api('/api/projects')) if p['nome'] == s['projeto'] and p.get('fluxo') == 'montagem']
            # shortcut: olha só os 3 mais recentes com o mesmo nome; listar para escolher quando alguém precisar de um mais antigo.
            for found in sorted(same, key=lambda p: p.get('atualizadoEm') or 0, reverse=True)[:3]:
                address = f'/projects/{quote(found["id"], safe="")}/'
                project = json.loads(self.api(address + 'project'))['project']
                if (project.get('preparation') or {}).get('status') in ('ready', 'attention') and matching_paths(project, s['arquivos'], hashes):
                    s.update(id=found['id'], endereco=self.config['url'].rstrip('/') + address, cortes=cut_view(project), retomado=True)
                    self.checked = time.time()  # acabou de ler: a releitura periódica espera a vez
                    break
        except Exception:
            pass  # sem resposta do servidor agora: segue pela lista de mídias
        s['fase'] = 'cortes' if s.get('retomado') else 'midias'

    def restart(self):
        """Da tela de cortes de volta à lista de mídias, para decupar de novo."""
        require(self.s.get('fase') == 'cortes' and (self.s.get('aplicar') or {}).get('estado') != 'aplicando', 'Nada para recomeçar agora.')
        self.s['fase'] = 'midias'

    def thumbnail(self, index):
        s = self.s
        with self.thumbs:
            if index not in s['miniaturas']:
                s['miniaturas'][index] = thumbnail(s['arquivos'][index])
        return s['miniaturas'][index]

    def start(self, indices):
        s = self.s
        require(self.config, 'Conecte ao Decupa primeiro.')
        require(s.get('arquivos') and s['fase'] in ('midias', 'erro'), 'Abra o Decupa pelo Resolve: Workspace > Scripts > Decupa.')
        files = [s['arquivos'][i] for i in sorted({i for i in indices if isinstance(i, int) and 0 <= i < len(s['arquivos'])})]
        require(files, 'Escolha pelo menos uma mídia.')
        s.update(enviados=files, fase='decupando', etapa=0, detalhe='', erro=None, aplicar=None, aviso=None, retomado=False)
        threading.Thread(target=self.work, args=(s, files), daemon=True).start()

    def work(self, s, files):
        """Do clique em "Decupar" até os cortes sugeridos. Mexe só na sessão em que começou."""
        try:
            self.log_stage(s, s['etapa'])
            media = send_media(self.api, files, lambda done: s.update(detalhe=f'{done + 1} de {len(files)}'))
            # Tentar de novo com as mesmas mídias reaproveita o projeto desta sessão, em vez de criar outro no servidor.
            if s.get('criado', {}).get('midias') != media:
                s['criado'] = {**json.loads(self.api('/project/new', {'nome': s['projeto'], 'fluxo': 'montagem', 'midias': media})), 'midias': media}
            s.update(id=s['criado']['id'], endereco=self.config['url'].rstrip('/') + s['criado']['url'], detalhe='')
            base = f'/projects/{quote(s["id"], safe="")}/project'
            revision = json.loads(self.api(base))['project']['revision']
            self.api(base + '/prepare', {'baseRevision': revision, 'request': '', 'modelOptIn': True, 'visualOptIn': True})
            while True:
                self.wait(3)
                state = json.loads(self.api(base))
                preparation, operation = state['project'].get('preparation') or {}, state.get('operation') or {}
                completed = preparation.get('status') in ('ready', 'attention')
                stopped = preparation.get('status') in ('interrupted', 'cancelled') or operation.get('stage') in ('error', 'cancelled')
                if preparation.get('stage') in STAGES:
                    stage = STAGES.index(preparation['stage'])
                    if stage != s['etapa']:
                        if not (completed or stopped):
                            s['etapa'] = stage
                        self.log_stage(s, stage)
                if completed:
                    break
                require(not stopped, preparation.get('error') or operation.get('error') or 'A preparação parou no Decupa.')
            if preparation['status'] == 'attention':
                s['aviso'] = 'O Decupa terminou com ressalvas. Confira em "Revisar em detalhe" antes de aplicar.'
            self.checked = time.time()
            s.update(cortes=cut_view(state['project']), fase='cortes')
        except Exception as exc:
            error = str(exc)
            s.update(fase='erro', erro=error)
            self.log(s, 'erro na preparação', error)
        else:
            self.log(s, 'preparação concluída com ressalvas.' if preparation['status'] == 'attention' else 'preparação concluída.')

    def apply(self):
        """Grava o Lua de cortes da revisão atual; o script à espera no Resolve executa."""
        s = self.s
        require(s.get('fase') == 'cortes', 'Ainda não há cortes para aplicar.')
        require((s.get('aplicar') or {}).get('estado') != 'aplicando', 'O Resolve ainda está aplicando.')
        project = json.loads(self.api(f'/projects/{quote(s["id"], safe="")}/project'))['project']
        resumed = s.get('retomado')
        if resumed:
            local = matching_paths(project, s['arquivos'], {})
            if not local:
                s['fase'] = 'midias'
                for key in ('id', 'endereco', 'cortes', 'aplicar', 'retomado'):
                    s.pop(key, None)
                raise RuntimeError('Não consegui confirmar a identidade das mídias. Selecione as mídias para decupar de novo.')
        else:
            # Só as mídias enviadas nesta decupagem; nome repetido sem envio que desempate fica sem caminho e o Lua recusa.
            chosen = s.get('enviados') or s['arquivos']
            names = [unicodedata.normalize('NFC', f.name) for f in chosen]
            local = {name: f for name, f in zip(names, chosen) if names.count(name) == 1}
        plan = build_plan(project)
        if resumed or WINDOWS:
            plan['requirePaths'] = True
        if WINDOWS:
            plan['windows'] = True
        plan['paths'] = {name: {path: True for path in (
            (win.path_key(local[key]),) if WINDOWS else tuple(unicodedata.normalize(form, str(local[key])) for form in ('NFC', 'NFD')))}
            for name in plan['sources'] for key in [unicodedata.normalize('NFC', name)] if key in local}
        s['turno'] += 1
        target = self.bridge / f'{s["sessao"]} aplicar {s["turno"]}.lua'
        partial = target.with_suffix('.tmp')
        partial.write_text(lua_script(plan), encoding='utf-8')
        partial.replace(target)
        s.update(cortes=cut_view(project), aplicar={'estado': 'aplicando', 'desde': time.time(), 'timeline': plan['name']})
        self.log(s, 'aplicação dos cortes solicitada.')

    def feedback(self, kind, text, item=None, context=None):
        require(self.config, 'Conecte ao Decupa primeiro.')
        if not isinstance(context, dict):
            view = self.view()
            context = {'tela': view['fase'], 'projetoResolve': view.get('projeto'), 'trabalho': view.get('trabalho'), 'midias': view.get('midias')}
        body = {'tipo': kind, 'texto': text, 'item': item, 'contexto': {
            **{key: context.get(key) for key in ('tela', 'projetoResolve', 'trabalho', 'midias')},
            'versoes': {'plugin': plugin_version(), 'resolve': self.resolve, 'sistema': platform.platform()},
        }}
        try:
            self.api('/api/feedback', body)
        except PermissionError:
            raise
        except OSError:
            raise RuntimeError('Não consegui falar com o Decupa agora. Seu texto continua aqui: tente enviar de novo.') from None

    def said(self, word):
        """O que o Lua respondeu ao pedido de aplicar em curso (texto depois de "<sessão> <palavra> <turno>")."""
        prefix = f'{self.s["sessao"]} {word} {self.s["turno"]}'
        found = [p.stem[len(prefix):].strip() for p in self.bridge.glob('*.csv') if p.stem == prefix or p.stem.startswith(prefix + ' ')]
        return found[0] if found else None

    def tick(self):
        """Uma passada: sessão nova pedida pelo Resolve, resposta do aplicar, cortes editados no navegador."""
        for told in self.bridge.glob('* resolve *.csv'):
            version = re.fullmatch(r'[0-9a-f]+ resolve (.+)\.csv', told.name)
            if version:
                self.resolve = version[1]
                win.discard(told) if WINDOWS else told.unlink(missing_ok=True)
        if WINDOWS:
            available = {(p.stat().st_mtime_ns, p) for p in self.bridge.glob('* abrir *.csv') if win.request_name(p.name)}
            self.handled_requests.intersection_update(available)
            ready = sorted(item for item in available - self.handled_requests if time.time_ns() - item[0] >= 1_000_000_000)
            self.handled_requests.update(ready)
            requests = [p for _, p in ready]
        else:
            requests = sorted(p for p in self.bridge.glob('* abrir *.csv') if time.time() - p.stat().st_mtime >= 1)
        if requests:
            for older in requests[:-1]:
                if WINDOWS:
                    self.closed_sessions.append(older.name.partition(' ')[0])
                    win.discard(older)
                else:
                    older.unlink()
            self.open(requests[-1])
            # Com a janela já aberta (ela pede o estado a cada segundo), basta ela mostrar a sessão nova.
            if time.time() - self.seen > 5:
                self.show()
        s = self.s
        job = s.get('aplicar') or {}
        if job.get('estado') == 'aplicando':
            done = self.said('feito')
            if done is not None:
                job.update(estado='aplicado' if done == 'ok' else 'falhou', erro=None if done == 'ok' else done.removeprefix('Decupa_ ').strip())
            elif self.said('recebido') is None and time.time() - job['desde'] > 10:
                job.update(estado='falhou', erro='O Resolve não respondeu. Abra o Decupa de novo por Workspace > Scripts > Decupa e aplique outra vez.')
        # shortcut: relê o projeto inteiro a cada 20 s para refletir a revisão feita no navegador; trocar por algo mais leve se pesar.
        if s['fase'] == 'cortes' and job.get('estado') != 'aplicando' and time.time() - self.checked > 20:
            self.checked = time.time()
            try:
                s['cortes'] = cut_view(json.loads(self.api(f'/projects/{quote(s["id"], safe="")}/project'))['project'])
            except Exception:
                pass  # o servidor pode estar ocupado; a tela segue com o último resultado


def window_server(desk, saved=WINDOW):
    """Servidor local da janela. Só atende neste computador, e só com o token do endereço."""
    port = 0
    try:
        address = json.loads(saved.read_text())
        desk.token, port = str(address['token']), int(address['porta'])
    except (OSError, ValueError, KeyError, TypeError):
        pass  # primeira vez, ou arquivo estragado: endereço novo
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body, kind='application/json'):
            self.send_response(status)
            self.send_header('content-type', kind)
            self.send_header('content-length', str(len(body)))
            self.send_header('cache-control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def route(self):
            # O token impede que outra página aberta no navegador comande o sidecar.
            token, _, path = self.path.lstrip('/').partition('/')
            if not secrets.compare_digest(token.encode(), desk.token.encode()):
                return self.reply(404, b'')
            try:
                if self.command == 'GET' and path == '':
                    return self.reply(200, PAGE.read_bytes(), 'text/html; charset=utf-8')
                if self.command == 'GET' and path == 'estado':
                    return self.reply(200, json.dumps(desk.view()).encode())
                if self.command == 'GET' and path.startswith('miniatura/'):
                    image = desk.thumbnail(int(path.partition('/')[2]))
                    return self.reply(200, image, 'image/jpeg') if image else self.reply(404, b'')
                if self.command == 'POST' and path in ('decupar', 'aplicar', 'recomecar', 'conectar', 'feedback'):
                    size = int(self.headers.get('content-length') or 0)
                    require(0 <= size <= (256 * 1024 if path == 'feedback' else 65536), 'pedido grande demais')
                    body = json.loads(self.rfile.read(size) or b'{}')
                    {'decupar': lambda: desk.start(body.get('indices') or []), 'aplicar': desk.apply, 'recomecar': desk.restart,
                     'conectar': lambda: desk.connect(str(body.get('url') or ''), str(body.get('nome') or ''), str(body.get('senha') or '')),
                     'feedback': lambda: desk.feedback(body.get('tipo'), body.get('texto'), body.get('item'), body.get('contexto'))}[path]()
                    return self.reply(200, b'{}')
                self.reply(404, b'')
            except Exception as exc:
                self.reply(400, json.dumps({'error': str(exc)}).encode())
        do_GET = do_POST = route
    try:
        server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    except OSError:
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)  # porta guardada ocupada por outro programa
    # O token é o que protege a janela: o arquivo nasce legível só pelo dono.
    write_private(saved, {'token': desk.token, 'porta': server.server_port})
    return server


def show_window(url):
    if WINDOWS:
        try:
            os.startfile(url)
        except OSError:
            notify('Não consegui abrir o navegador padrão. Confira os aplicativos padrão do Windows.')
        return
    # Janela própria, sem barra de navegador, quando há Chrome; senão, o navegador padrão.
    chrome = Path('/Applications/Google Chrome.app')
    subprocess.run(['open', '-na', str(chrome), '--args', f'--app={url}'] if chrome.exists() else ['open', url], check=False)


def notify(message):
    print(message, flush=True)
    if WINDOWS:
        return
    try:
        subprocess.run(['osascript', '-e', 'on run a', '-e', 'display notification (item 1 of a) with title "Decupa"',
                        '-e', 'end run', message], check=False)
    except OSError:
        pass


def stop_running():
    """Encerra a cópia do Decupa que estiver rodando: quem segura a trava."""
    if not LOCK.exists():
        return
    with LOCK.open('r+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)  # trava livre: ninguém rodando, e o pid gravado é velho
        except OSError:
            try:
                os.kill(int(lock.read()), signal.SIGTERM)
            except (ValueError, ProcessLookupError):
                pass  # quem segura a trava acabou de abri-la e ainda não gravou o pid


def autostart(on):
    """Instala (ou remove) o app Decupa em ~/Applications e o abre junto com a sessão do macOS."""
    domain = f'gui/{os.getuid()}'
    subprocess.run(['launchctl', 'bootout', domain, str(AGENT)], capture_output=True)
    AGENT.unlink(missing_ok=True)
    shutil.rmtree(APP, ignore_errors=True)
    stop_running()
    if not on:
        return
    # Um applet, e não o python solto nem um app de shell: no login o macOS nega Downloads e discos externos
    # a esses dois (medido em 2026-11-25); ao applet ele dá o acesso como a qualquer app.
    command = f'exec {shlex.quote(sys.executable)} -u {shlex.quote(str(Path(__file__).resolve()))} >> {shlex.quote(str(LOG))} 2>&1'
    quoted = '"' + command.replace('\\', '\\\\').replace('"', '\\"') + '"'
    APP.parent.mkdir(parents=True, exist_ok=True)
    LOG.parent.mkdir(parents=True, exist_ok=True)  # o shell não cria a pasta do registro
    # O "try" evita a caixa de erro do AppleScript quando o Decupa é encerrado.
    subprocess.run(['osacompile', '-o', str(APP), '-e', 'try', '-e', f'do shell script {quoted}', '-e', 'end try'], check=True, capture_output=True)
    info = APP / 'Contents/Info.plist'
    # Sem ícone no Dock; a identidade e a assinatura local são como o macOS reconhece o app e lembra o acesso dado.
    info.write_bytes(plistlib.dumps({**plistlib.loads(info.read_bytes()), 'LSUIElement': True, 'CFBundleIdentifier': AGENT.stem}))
    subprocess.run(['codesign', '--force', '-s', '-', str(APP)], capture_output=True)
    AGENT.parent.mkdir(parents=True, exist_ok=True)
    with AGENT.open('wb') as file:
        # -W espera o app sair, e o KeepAlive o reabre: o script do Resolve gratuito não consegue abrir nem avisar
        # quando o Decupa está fechado (medido em 2026-11-25), então ele precisa estar sempre aberto.
        plistlib.dump({'Label': AGENT.stem, 'ProgramArguments': ['/usr/bin/open', '-W', '-g', '-n', str(APP)],
                       'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 30}, file)
    subprocess.run(['launchctl', 'bootstrap', domain, str(AGENT)], check=True)


def main(stopped=lambda: False):
    try:
        config = load_config()
        if WINDOWS:
            require((SCRIPTS / 'Decupa.lua').is_file(), 'Reinstale o Decupa para registrar o script no Resolve.')
            BRIDGE.mkdir(parents=True, exist_ok=True)
        else:
            LOCK.parent.mkdir(parents=True, exist_ok=True)
            lock = LOCK.open('a+')
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                print('O Decupa já está rodando neste Mac.')
                return 0
            lock.truncate(0)
            lock.write(str(os.getpid()))
            lock.flush()
            require(SCRIPTS.parent.is_dir(), f'Pasta de scripts do Resolve não encontrada: {SCRIPTS.parent}')
            SCRIPTS.mkdir(exist_ok=True)
            (SCRIPTS.parent / 'Edit' / 'Decupa.lua').unlink(missing_ok=True)  # onde o item ficava antes: só aparecia na página Edit
            BRIDGE.mkdir(parents=True, exist_ok=True)
            (SCRIPTS / 'Decupa.lua').write_text(menu_script(BRIDGE), encoding='utf-8')
    except Exception as exc:
        print(exc, file=sys.stderr)
        return 1
    desk = Desk(config, http_caller(config['url']) if config else None, BRIDGE)
    server = window_server(desk)
    url = f'http://127.0.0.1:{server.server_port}/{desk.token}/'
    desk.show = lambda: show_window(url)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    last, polled, pinned = None, 0, ''
    print('Decupa pronto. No Resolve: Workspace > Scripts > Decupa. Ctrl+C encerra.', flush=True)
    if WINDOWS:
        active = BRIDGE / 'ativo.tmp'
        active.write_text('return ' + lua(secrets.token_hex(16)), encoding='ascii')
        win.replace(active, BRIDGE / 'ativo.lua')
    if not config:
        desk.show()  # primeira vez: a janela abre na tela de conexão
    while not stopped():
        failure = ''
        try:
            desk.tick()
            if desk.config and desk.config.get('projeto') and time.time() - polled > POLL_SECONDS:
                polled = time.time()
                written, problems = sync(desk.config, desk.api, SCRIPTS)
                for path in written:
                    notify(f'Cortes prontos. No Resolve: Workspace > Scripts > {path.stem}')
                pinned = '; '.join(problems)
        except Exception as exc:
            failure = str(exc)
        status = failure or pinned
        if status != last and (status or last):
            print(status or 'Conexão normalizada.', file=sys.stderr, flush=True)
        last = status
        time.sleep(1)
    server.shutdown()
    server.server_close()
    return 0


if __name__ == '__main__':
    try:
        if WINDOWS:
            LOG.parent.mkdir(parents=True, exist_ok=True)
            with LOG.open('a', encoding='utf-8', buffering=1) as log:
                sys.stdout = sys.stderr = log
                try:
                    if sys.argv[1:2] in (['--instalar'], ['--remover']):
                        install = sys.argv[1] == '--instalar'
                        if install:
                            BRIDGE.mkdir(parents=True, exist_ok=True)
                        win.register(SCRIPTS, DECUPA_LUA.partition('\n')[0], LUA_TEMPLATE.partition('\n')[0],
                                     (Path(sys.argv[2]), menu_script(BRIDGE)) if install else None)
                    else:
                        with win.session() as stopped:
                            if stopped is not None:
                                try:
                                    sys.exit(main(stopped))
                                finally:
                                    win.replace(BRIDGE / 'ativo.lua')
                except Exception as exc:
                    print(exc)
                    sys.exit(1)
            sys.exit(0)
        if sys.argv[1:] in (['--instalar'], ['--remover']):
            autostart(sys.argv[1] == '--instalar')
            print(f'App instalado em {APP}: abre sozinho ao ligar o Mac. Registro em {LOG}.' if sys.argv[1] == '--instalar' else 'App do Decupa removido.')
            sys.exit(0)
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
