"""Offline behavior checks; never talks to Resolve or to a real server."""
import errno
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path, PureWindowsPath
from unittest.mock import patch
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location('sidecar', Path(__file__).with_name('davinci-sidecar.py'))
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)


def project(revision=3, approved=3, name='Entrevista'):
    clips = [
        {'id': 'c1', 'sceneId': 's1', 'sourceId': 'a', 'sourceStartSeconds': 10, 'startFrame': 0, 'durationFrames': 48},
        {'id': 'c2', 'sceneId': 's2', 'sourceId': 'b', 'sourceStartSeconds': 2.5, 'startFrame': 48, 'durationFrames': 24},
    ]
    return {
        'revision': revision, 'finalApprovedRevision': approved,
        'scenes': [{'id': 's1', 'animationNotes': [{'id': 'n1', 'description': 'Lower third', 'destination': 'Resolve'}]}, {'id': 's2'}],
        'assembly': {
            'name': name, 'fps': {'num': 24, 'den': 1}, 'width': 1080, 'height': 1920,
            'sources': [{'id': 'a', 'name': 'a.mp4', 'fps': {'num': 24, 'den': 1}, 'durationSeconds': 20},
                        {'id': 'b', 'name': 'b.mp4', 'fps': {'num': 48, 'den': 1}, 'durationSeconds': 10},
                        {'id': 'unused', 'name': 'a.mp4', 'fps': None, 'durationSeconds': 5}],
            'tracks': [{'kind': 'Video', 'name': 'V1', 'clips': clips}, {'kind': 'Video', 'name': 'V2', 'clips': []},
                       {'kind': 'Audio', 'name': 'A1', 'clips': clips[:1]}],
        },
    }


def server(projects, listing):
    calls = []
    def call(path, body=None):
        calls.append(path)
        if path == '/api/projects':
            return json.dumps(listing)
        return json.dumps({'project': projects[path]})
    return call, calls


class FullLog(io.StringIO):
    def __init__(self, line):
        super().__init__()
        self.line = line
        self.failures = 0

    def write(self, text):
        if self.line in text:
            self.failures += 1
            raise OSError(errno.ENOSPC, 'Sem espaço no disco')
        return super().write(text)


class Checks(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        # Nenhum teste lê ou grava o registro de envios de verdade.
        real = s.SENT; self.addCleanup(setattr, s, 'SENT', real)
        s.SENT = self.folder / 'enviados.json'
        # Nem toca no Decupa que estiver rodando neste Mac.
        real_lock = s.LOCK; self.addCleanup(setattr, s, 'LOCK', real_lock)
        s.LOCK = self.folder / 'decupa.lock'

    def test_plan_counts_frames_at_the_source_rate_with_exclusive_end(self):
        plan = s.build_plan(project())
        # Fonte b roda a 48 fps numa timeline de 24: 24 quadros de timeline = 48 de origem.
        self.assertEqual([(c['source'], c['startFrame'], c['endFrame'], c['record'], c['duration'], c['trackIndex'], c['mediaType']) for c in plan['clips']],
                         [('a.mp4', 240, 288, 0, 48, 1, 1), ('b.mp4', 120, 168, 48, 24, 1, 1), ('a.mp4', 240, 288, 0, 48, 1, 2)])
        self.assertEqual((plan['name'], plan['fps'], plan['width'], plan['height']), ('Decupa Entrevista r3', '24', '1080', '1920'))
        self.assertEqual(plan['sources'], ['a.mp4', 'b.mp4'])
        accent = project(); accent['assembly']['sources'][1]['name'] = 'caf\u00e9.mp4'
        self.assertEqual(s.build_plan(accent)['alias'], {'a.mp4': ['a.mp4'], 'caf\u00e9.mp4': ['cafe\u0301.mp4', 'caf\u00e9.mp4']})
        self.assertEqual(plan['tracks'], {'video': 2, 'audio': 1})
        self.assertEqual(plan['markers'], [{'frame': 0, 'note': 'Resolve: Lower third', 'duration': 48, 'custom': '["n1"]'}])
        ntsc = project(); ntsc['assembly']['fps'] = {'num': 30000, 'den': 1001}
        self.assertEqual(s.build_plan(ntsc)['fps'], '29.97')

    def test_plan_refuses_two_used_sources_with_one_name(self):
        twice = project(); twice['assembly']['sources'][1]['name'] = 'a.mp4'
        with self.assertRaisesRegex(RuntimeError, 'mesmo nome: a.mp4'):
            s.build_plan(twice)

    def test_manual_apply_blocks_excluded_support_until_the_clip_is_removed(self):
        draft = project(approved=None)
        tracks = draft['assembly']['tracks']
        tracks[1]['clips'].append(tracks[0]['clips'].pop())
        draft['assembly']['sources'][1]['included'] = False
        call, _ = server({'/projects/apoio/project': draft}, [])
        desk = s.Desk({'url': 'https://decupa.exemplo'}, call, self.folder)
        desk.s = {'fase': 'cortes', 'id': 'apoio', 'sessao': 'sessao', 'turno': 0, 'arquivos': []}
        with self.assertRaisesRegex(RuntimeError, r'b\.mp4.*pista V2.*Retire seus clipes da timeline'):
            desk.apply()
        self.assertEqual(list(self.folder.glob('*.lua')), [])
        self.assertEqual(desk.s['turno'], 0)

        tracks[1]['clips'].clear()
        desk.apply()
        self.assertNotIn('b.mp4', (self.folder / 'sessao aplicar 1.lua').read_text())

    def test_lua_literals_cannot_break_out_of_strings(self):
        hostile = 'x"]] os.exit() --\\\n\x00é'
        self.assertEqual(s.lua(hostile), '"x\\"]] os.exit() --\\\\\\010\\000é"')
        self.assertEqual(s.lua({'a': [1, 2.5, True, None]}), '{["a"] = {1, 2.5, true, nil}}')
        with self.assertRaisesRegex(RuntimeError, 'número inválido'):
            s.lua(float('nan'))
        script = s.lua_script(s.build_plan(project(name=hostile)))
        self.assertNotIn('__PLAN__', script)
        self.assertIn('["name"] = "Decupa x\\"]] os.exit() --\\\\\\010\\000é r3"', script)

    def test_sync_delivers_only_approved_revisions(self):
        listing = [{'id': 'meu'}, {'id': 'de outra'}, {'id': 'pendente'}]
        call, calls = server({'/projects/meu/project': project(), '/projects/de%20outra/project': project(name='Outra'),
                              '/projects/pendente/project': project(approved=2, name='Pendente')}, listing)
        # Com "projeto" na configuração, só ele é lido.
        written, problems = s.sync({'projeto': 'de outra'}, call, self.folder)
        self.assertEqual((problems, [p.name for p in written]), ([], ['Decupa - Outra r3.lua']))
        self.assertEqual(calls, ['/api/projects', '/projects/de%20outra/project'])
        config = {'nome': 'Ana'}
        written, problems = s.sync(config, call, self.folder)
        self.assertEqual(problems, [])
        self.assertEqual([p.name for p in written], ['Decupa - Entrevista r3.lua'])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()), ['Decupa - Entrevista r3.lua', 'Decupa - Outra r3.lua'])
        # A mesma revisão não é entregue duas vezes.
        self.assertEqual(s.sync(config, call, self.folder), ([], []))

    def test_new_revision_replaces_only_its_own_older_scripts(self):
        for name in ['Decupa - Entrevista r3.lua', 'Decupa - Entrevista r2 r1.lua', 'Outro script.lua']:
            (self.folder / name).write_text('-- antigo')
        call, _ = server({'/projects/meu/project': project(revision=4, approved=4)}, [{'id': 'meu', 'reserva': {'nome': 'Ana'}}])
        written, _ = s.sync({'nome': 'Ana'}, call, self.folder)
        self.assertEqual([p.name for p in written], ['Decupa - Entrevista r4.lua'])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()),
                         ['Decupa - Entrevista r2 r1.lua', 'Decupa - Entrevista r4.lua', 'Outro script.lua'])

    def test_one_broken_project_does_not_block_the_others(self):
        broken = project(name='Quebrado'); broken['assembly']['sources'][1]['name'] = 'a.mp4'
        call, _ = server({'/projects/q/project': broken, '/projects/meu/project': project()},
                         [{'id': 'q', 'reserva': {'nome': 'Ana'}}, {'id': 'meu', 'reserva': {'nome': 'Ana'}}])
        written, problems = s.sync({'nome': 'Ana'}, call, self.folder)
        self.assertEqual([p.name for p in written], ['Decupa - Entrevista r3.lua'])
        self.assertEqual(len(problems), 1)
        self.assertIn('q: A montagem usa arquivos diferentes com o mesmo nome', problems[0])
        # Nome de projeto com barra não escapa da pasta de scripts.
        call, _ = server({'/projects/meu/project': project(name='../fora')}, [{'id': 'meu', 'reserva': {'nome': 'Ana'}}])
        written, _ = s.sync({'nome': 'Ana'}, call, self.folder)
        self.assertEqual(written[0].parent, self.folder)

    def test_send_media_uploads_only_what_the_server_lacks(self):
        for name, content in (('a.mp4', b'aaaa'), ('b.wav', b'0123456789'), ('c.mov', b'cc'), ('notas.txt', b'x'),
                              ('d.mp4', b'dddd'), ('e.mp4', b'eeee'), ('f.mp4', b'original pesado')):
            (self.folder / name).write_bytes(content)
        rows = [('a.mp4', self.folder), ('Timeline 1', ''), ('b.wav', self.folder), ('notas.txt', self.folder),
                ('c.mov', self.folder), ('a.mp4', self.folder), ('d.mp4', self.folder), ('e.mp4', self.folder), ('f.mp4', self.folder)]
        sha = lambda content: s.hashlib.sha256(content).hexdigest()
        # d: o original já está no servidor; e: já foi enviado em versão leve; f: ganha versão leve agora.
        s.SENT.write_text(json.dumps({sha(b'eeee'): 'ee', sha(b'cc'): 'sumiu do servidor'}))
        def light_copy(path, folder):
            if path.name != 'f.mp4':
                return None
            light = folder / 'f.leve.mp4'; light.write_bytes(b'leve')
            return light
        real_light = s.light_copy; self.addCleanup(setattr, s, 'light_copy', real_light)
        s.light_copy = light_copy
        request = self.folder / '1795 Aula: é.csv'
        # O Resolve grava o CSV em UTF-16 com BOM.
        request.write_text('File Name,Clip Directory,Frames\n' + ''.join(f'"{n}","{d}",1\n' for n, d in rows), encoding='utf-16')
        calls, puts = [], []
        def call(path, body=None, data=None, method=None, headers=None, timeout=60):
            calls.append((method, path, body, data, (headers or {}).get('content-range')))
            if path == '/api/media':
                return json.dumps([{'id': sha(b'dddd')}, {'id': 'ee'}])
            if path == '/api/uploads':
                return json.dumps({'a.mp4': {'mediaId': 'aa', 'deduplicado': True}, 'b.wav': {'id': 'u1', 'offset': 0, 'tamanhoParte': 4},
                                   'f.mp4': {'mediaId': sha(b'leve')},
                                   'c.mov': {'id': 'u2', 'offset': 0, 'tamanhoParte': 8, 'transporte': 'r2'}}[body['nome']])
            if path.endswith('/parts'):
                return json.dumps({'url': 'https://r2.exemplo/parte'})
            if path in ('/api/uploads/u1', '/api/uploads/u2') and method is None:
                return json.dumps({'mediaId': {'u1': 'bb', 'u2': 'cc'}[path[-2:]]})
            return json.dumps({'id': 'p', 'url': '/projects/p/'})
        s.upload.__defaults__ = (None, lambda url, block: puts.append((url, block)), lambda seconds: None)
        self.addCleanup(setattr, s.upload, '__defaults__', (None, s.put_part, s.time.sleep))
        steps = []
        media = s.send_media(call, s.requested_files(request.read_text(encoding='utf-16')), steps.append)
        self.assertEqual(media, ['aa', 'bb', 'cc', sha(b'dddd'), 'ee', sha(b'leve')])
        self.assertEqual(steps, [0, 1, 2, 3, 4, 5])
        created = [c[2] for c in calls if c[1] == '/api/uploads']
        self.assertEqual(created[0], {'nome': 'a.mp4', 'tamanho': 4, 'sha256': sha(b'aaaa')})
        # O que o servidor já tem não gera envio; a versão leve sobe com o nome do original e fica registrada.
        self.assertEqual([c['nome'] for c in created], ['a.mp4', 'b.wav', 'c.mov', 'f.mp4'])
        self.assertEqual(created[-1], {'nome': 'f.mp4', 'tamanho': 4, 'sha256': sha(b'leve')})
        self.assertEqual(json.loads(s.SENT.read_text())[sha(b'original pesado')], sha(b'leve'))
        # Envio direto: partes do tamanho que o servidor pediu, com o intervalo exato.
        self.assertEqual([(c[3], c[4]) for c in calls if c[0] == 'PATCH'],
                         [(b'0123', 'bytes 0-3/10'), (b'4567', 'bytes 4-7/10'), (b'89', 'bytes 8-9/10')])
        # R2: URL assinada por parte e conclusão explícita.
        self.assertEqual(puts, [('https://r2.exemplo/parte', b'cc')])
        self.assertIn(('POST', '/api/uploads/u2/complete', None, None, None), calls)

    def request(self, bridge, name, rows, age=60):
        """Um pedido como o Resolve grava: CSV de metadados em UTF-16, com o recado no nome."""
        path = bridge / name
        path.write_text('File Name,Clip Directory\n' + ''.join(f'"{n}","{d}"\n' for n, d in rows), encoding='utf-16')
        os.utime(path, (s.time.time() - age,) * 2)

    def test_window_session_goes_from_resolve_media_to_applied_cuts(self):
        (self.folder / 'a.mp4').write_bytes(b'aaaa')
        bridge = self.folder / 'ponte'; bridge.mkdir()
        ready = {'project': {**project(), 'preparation': {'status': 'ready', 'stage': 'preview'}}}
        states = iter([{'project': {'revision': 1}},
                       {'project': {'revision': 1, 'preparation': {'status': 'running', 'stage': 'audio'}}, 'operation': {'stage': 'preparing'}}])
        calls, listing = [], []
        def call(path, body=None, **_):
            calls.append((path, body))
            fixed = {'/api/media': [], '/api/uploads': {'mediaId': 'aa'}, '/project/new': {'id': 'p 1', 'url': '/projects/p%201/'}, '/api/projects': listing}
            return json.dumps(fixed[path] if path in fixed else {} if path.endswith('/prepare') else next(states, ready))
        shown = []
        desk = s.Desk({'url': 'https://decupa.exemplo/'}, call, bridge, show=lambda: shown.append(1), wait=lambda seconds: None)
        # Pedido recém-gravado espera a passada seguinte: o Resolve pode estar escrevendo.
        self.request(bridge, '1790 abrir Sumiu.csv', [('fora.mp4', self.folder)], age=0)
        desk.tick()
        self.assertEqual(desk.s, {'fase': 'espera'})
        self.request(bridge, '1790 abrir Sumiu.csv', [('fora.mp4', self.folder)])
        desk.tick()
        self.assertEqual((desk.view()['fase'], desk.view()['erro']), ('erro', 'Não encontrei no disco: fora.mp4. O disco está conectado?'))
        self.assertEqual(shown, [1])

        (bridge / '1700 feito 1 ok.csv').write_text('sobra de outra sessão')
        other = self.folder / 'B'; other.mkdir(); (other / 'a.mp4').write_bytes(b'bbbb')
        self.request(bridge, '1795 abrir Aula_ é.csv', [('a.mp4', self.folder), ('a.mp4', other), ('Timeline 1', '')])
        desk.tick()
        self.settle()
        view = desk.view()
        self.assertEqual((view['fase'], view['projeto'], view['midias']), ('midias', 'Aula_ é', [{'nome': 'a.mp4', 'segundos': None}] * 2))
        # A janela já estava aberta (pediu o estado há pouco): não abre outra. A sessão anterior é encerrada.
        self.assertEqual(shown, [1])
        self.assertEqual([(p.name, p.read_text()) for p in bridge.iterdir() if p.is_file()], [('atual.lua', 'return 1795')])
        with self.assertRaisesRegex(RuntimeError, 'pelo menos uma'):
            desk.start([7, 'x'])

        desk.start([0])
        self.settle()
        view = desk.view()
        self.assertEqual((view['fase'], view['etapa'], view['endereco']), ('cortes', 1, 'https://decupa.exemplo/projects/p%201/'))
        self.assertEqual((view['cortes']['antes'], view['cortes']['depois']), (30, 3))
        self.assertIn(('/project/new', {'nome': 'Aula_ é', 'fluxo': 'montagem', 'midias': ['aa']}), calls)
        self.assertIn(('/projects/p%201/project/prepare', {'baseRevision': 1, 'request': '', 'modelOptIn': True, 'visualOptIn': True}), calls)

        desk.apply()
        script = (bridge / '1795 aplicar 1.lua').read_text()
        self.assertIn('Decupa Entrevista r3', script)
        # O arquivo exato que a pessoa escolheu vai junto: a mesma mídia duas vezes no Media Pool não trava o aplicar.
        self.assertIn(f'["paths"] = {{["a.mp4"] = {{["{self.folder}/a.mp4"] = true}}}}', script)
        with self.assertRaisesRegex(RuntimeError, 'ainda está aplicando'):
            desk.apply()
        desk.tick()
        self.assertEqual(desk.view()['aplicar']['estado'], 'aplicando')
        (bridge / '1795 recebido 1.csv').write_text('')
        (bridge / '1795 feito 1 Decupa_ a timeline já existe.csv').write_text('')
        desk.tick()
        self.assertEqual((desk.s['aplicar']['estado'], desk.s['aplicar']['erro']), ('falhou', 'a timeline já existe'))
        desk.apply()
        (bridge / '1795 feito 2 ok.csv').write_text('')
        desk.tick()
        self.assertEqual((desk.s['aplicar']['estado'], desk.s['aplicar']['timeline']), ('aplicado', 'Decupa Entrevista r3'))
        # Sem o script à espera no Resolve, a janela avisa em vez de esperar para sempre.
        desk.apply()
        desk.s['aplicar']['desde'] -= 11
        desk.tick()
        self.assertIn('O Resolve não respondeu', desk.s['aplicar']['erro'])

    def preparation_desk(self, *preparations):
        media = self.folder / 'Material privado' / 'a.mp4'
        media.parent.mkdir(exist_ok=True)
        media.write_bytes(b'aaaa')
        bridge = self.folder / 'ponte'
        bridge.mkdir(exist_ok=True)
        states = iter([{'revision': 1}, *[{**project(), 'preparation': p} for p in preparations]])
        fixed = {'/api/projects': [], '/api/media': [], '/api/uploads': {'mediaId': 'aa'},
                 '/project/new': {'id': 'p', 'url': '/projects/p/'}, '/projects/p/project/prepare': {}}
        def call(path, body=None, **_):
            if path in fixed:
                return json.dumps(fixed[path])
            return json.dumps({'project': next(states, {**project(), 'preparation': preparations[-1]})})
        desk = s.Desk({'url': 'https://decupa.exemplo', 'senha': 'segredo da Ana'}, call, bridge, wait=lambda seconds: None)
        self.request(bridge, '1795 abrir Vinocrático.csv', [(media.name, media.parent)])
        return desk, media

    def preparation_log(self, output, desk, media):
        log = output.getvalue()
        for private in (desk.config['senha'], desk.token, str(media.parent)):
            self.assertNotIn(private, log)
        lines = [line for line in log.splitlines() if not line.startswith('Janela aberta para "Vinocrático":')]
        for line in lines:
            self.assertRegex(line, r'^\[\d{2}:\d{2}:\d{2}\] "Vinocrático": ')
        return [line.split('] ', 1)[1] for line in lines]

    def test_preparation_logs_each_stage_once_and_the_completion_and_apply(self):
        stages = [{'status': 'running', 'stage': stage} for stage in ('media', 'audio', 'visual', 'proposal', 'preview') for _ in range(2)]
        for status, ending in (('ready', 'preparação concluída.'), ('attention', 'preparação concluída com ressalvas.')):
            with self.subTest(status=status):
                desk, media = self.preparation_desk(*stages, {'status': status, 'stage': 'preview'})
                output = io.StringIO()
                with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
                    desk.tick(); self.settle()
                    desk.start([0]); self.settle()
                    self.assertEqual(desk.view()['fase'], 'cortes')
                    desk.apply()
                    desk.tick()
                self.assertEqual(self.preparation_log(output, desk, media), [
                    '"Vinocrático": preparando os vídeos (1/5).',
                    '"Vinocrático": ouvindo as falas (2/5).',
                    '"Vinocrático": olhando as imagens (3/5).',
                    '"Vinocrático": sugerindo os cortes (4/5).',
                    '"Vinocrático": montando a prévia (5/5).',
                    f'"Vinocrático": {ending}',
                    '"Vinocrático": aplicação dos cortes solicitada.',
                ])

    def test_preparation_logs_server_error_without_private_data(self):
        failed = {'status': 'interrupted'}
        desk, media = self.preparation_desk({'status': 'running', 'stage': 'audio'}, failed)
        other_paths = ('/srv/lote privado/proxy.wav', r'D:\Mídia privada\original.mov')
        failed['error'] = (f'Falha ao ler {media}; token {desk.token}; senha {desk.config["senha"]}.\n'
                           f'Entradas: "{other_paths[0]}" e {other_paths[1]}.')
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
            desk.tick(); self.settle()
            desk.start([0]); self.settle()
        self.assertEqual((desk.view()['fase'], desk.view()['erro']), ('erro', failed['error']))
        for path in other_paths:
            self.assertNotIn(path, output.getvalue())
        lines = self.preparation_log(output, desk, media)
        self.assertEqual(lines[:2], ['"Vinocrático": preparando os vídeos (1/5).', '"Vinocrático": ouvindo as falas (2/5).'])
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[2].startswith('"Vinocrático": erro na preparação: Falha ao ler '))

    def test_open_logs_error_without_private_data(self):
        desk, media = self.preparation_desk({'status': 'ready'})
        failure = OSError(13, 'Acesso negado', str(media))
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'media_seconds', side_effect=failure):
            desk.tick()
        self.assertEqual((desk.view()['fase'], desk.view()['erro']), ('erro', str(failure)))
        lines = self.preparation_log(output, desk, media)
        self.assertEqual(len(lines), 1)
        self.assertTrue(lines[0].startswith('"Vinocrático": erro ao abrir a janela: [Errno 13] Acesso negado: '))

    def test_open_logs_file_not_found_without_escaped_windows_path(self):
        desk, media = self.preparation_desk({'status': 'ready'})
        local = PureWindowsPath(r"D:\Mídias d'Ana\a.mp4")
        failure = FileNotFoundError(errno.ENOENT, 'Arquivo não encontrado', str(local))
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'requested_files', return_value=[local]), patch.object(s, 'media_seconds', side_effect=failure):
            desk.tick()
        self.assertEqual(self.preparation_log(output, desk, media),
                         ['"Vinocrático": erro ao abrir a janela: [Errno 2] Arquivo não encontrado: "[oculto]"'])

    def test_preparation_logs_error_without_json_escaped_password(self):
        failed = {'status': 'interrupted'}
        desk, media = self.preparation_desk(failed)
        password = desk.config['senha'] = r'segredo"com\barra'
        escaped = json.dumps(password)[1:-1]
        encoded = s.quote(password, safe='')
        failed['error'] = f'Falha no acesso: {{"senha": "{escaped}"}}; senha {password}; URL {encoded}.'
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
            desk.tick(); self.settle()
            desk.start([0]); self.settle()
        self.assertEqual(desk.view()['erro'], failed['error'])
        self.assertEqual(self.preparation_log(output, desk, media)[-1],
                         '"Vinocrático": erro na preparação: Falha no acesso: {"senha": "[oculto]"}; senha [oculto]; URL [oculto].')

    def test_preparation_logs_error_without_json_escaped_password_with_accent(self):
        failed = {'status': 'interrupted'}
        desk, media = self.preparation_desk(failed)
        password = desk.config['senha'] = r'ségredo"com\barra'
        failed['error'] = 'Falha no acesso: ' + json.dumps({'senha': password}, ensure_ascii=False)
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
            desk.tick(); self.settle()
            desk.start([0]); self.settle()
        self.assertEqual(self.preparation_log(output, desk, media)[-1],
                         '"Vinocrático": erro na preparação: Falha no acesso: {"senha": "[oculto]"}')

    def assert_missing_media_log(self, path):
        prefix = 'análise necessária pendente nas fontes: a (a.mp4): mídia ausente: fonte a em '
        suffix = '; retome ou exclua a fonte para prosseguir'
        desk, media = self.preparation_desk({'status': 'interrupted', 'error': prefix + path + suffix})
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
            desk.tick(); self.settle()
            desk.start([0]); self.settle()
        self.assertEqual(self.preparation_log(output, desk, media)[-1],
                         f'"Vinocrático": erro na preparação: {prefix}[oculto]{suffix}')
        parts = PureWindowsPath(path).parts if '\\' in path else Path(path).parts
        for part in parts[1:] if path.startswith('/') else parts:
            self.assertNotIn(part, output.getvalue())

    def test_preparation_logs_missing_media_without_pool_path(self):
        self.assert_missing_media_log('/srv/Mídias privadas/pool/' + 'a1' * 32)

    def test_preparation_logs_two_missing_sources_without_pool_paths(self):
        first = 'análise necessária pendente nas fontes: a (a.mp4): mídia ausente: fonte a em '
        second = '; b (b.mp4): mídia ausente: fonte b em '
        suffix = '; retome ou exclua a fonte para prosseguir'
        path_a = '/srv/Cliente Alfa; Evento 2026/pool/' + 'a1' * 32
        path_b = '/srv/Backups.mp4 (Cliente Alfa)/pool/' + 'b2' * 32
        error = first + path_a + second + path_b + suffix
        desk, media = self.preparation_desk({'status': 'interrupted', 'error': error})
        output = io.StringIO()
        with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
            desk.tick(); self.settle()
            desk.start([0]); self.settle()
        self.assertEqual(self.preparation_log(output, desk, media)[-1],
                         f'"Vinocrático": erro na preparação: {first}[oculto]{second}[oculto]{suffix}')

    def test_preparation_logs_missing_media_without_pool_path_with_apostrophe(self):
        self.assert_missing_media_log("/srv/Mídias d'Ana/pool/" + 'a1' * 32)

    def test_preparation_logs_missing_media_without_pool_path_with_media_extension_in_folder(self):
        self.assert_missing_media_log('/srv/Backups.mp4/pool/' + 'a1' * 32)

    def test_preparation_logs_missing_media_without_windows_path_with_apostrophe(self):
        self.assert_missing_media_log(r"D:\Mídias d'Ana\Cópias.mov\original.mxf")

    def test_preparation_logs_missing_media_without_tmp_path_with_apostrophe(self):
        self.assert_missing_media_log("/srv/Mídias d'Ana/.tmp/00000000-0000-4000-8000-000000000001/data")

    def test_preparation_logs_upload_422_without_server_path(self):
        upload_id = '00000000-0000-4000-8000-000000000001'
        route = f'/api/uploads/{upload_id}'
        for path in (f'/srv/Mídias privadas/.tmp/{upload_id}/data',
                     f"/srv/Mídias d'Ana/.tmp/{upload_id}/data",
                     fr'D:\Mídias privadas\.tmp\{upload_id}\data',
                     '/srv/Mídias privadas/proxy.mp4'):
            with self.subTest(path=path):
                desk, media = self.preparation_desk({'status': 'ready'})
                cause = f'ffprobe falhou em {path}'
                def open_http(request, **_):
                    if request.get_method() == 'PATCH' and request.selector == route:
                        raise HTTPError(request.full_url, 422, 'Unprocessable Entity', {},
                                        io.BytesIO(json.dumps({'error': cause}).encode()))
                    responses = {'/api/projects': [], '/api/media': [],
                                 '/api/uploads': {'id': upload_id, 'tamanhoParte': 100}}
                    return io.BytesIO(json.dumps(responses[request.selector]).encode())
                output = io.StringIO()
                with redirect_stdout(output), patch.object(s, 'tool', return_value=None), patch.object(s, 'build_opener') as opener:
                    opener.return_value.open.side_effect = open_http
                    desk.call = s.http_caller(desk.config['url'])
                    desk.tick(); self.settle()
                    desk.start([0]); self.settle()
                prefix = f'O Decupa respondeu 422 em {route}: ffprobe falhou em '
                self.assertEqual((desk.view()['fase'], desk.view()['erro']), ('erro', prefix + path + '.'))
                self.assertEqual(self.preparation_log(output, desk, media)[-1],
                                 f'"Vinocrático": erro na preparação: {prefix}[oculto].')

    def test_log_cleans_secrets_across_the_http_detail_separator(self):
        desk, _ = self.preparation_desk({'status': 'ready'})
        password = desk.config['senha'] = 'rota: detalhe privado'
        output = io.StringIO()
        with redirect_stdout(output):
            desk.log({'projeto': 'Vinocrático'}, 'erro na preparação', f'O Decupa respondeu 422 em /api/{password}.')
        self.assertNotIn(password, output.getvalue())

    def test_open_keeps_its_result_when_stdout_fails(self):
        failure = OSError(errno.EACCES, 'Acesso negado')
        for error, line in ((None, 'Janela aberta para'), (failure, 'erro ao abrir a janela')):
            with self.subTest(line=line):
                desk, _ = self.preparation_desk({'status': 'ready'})
                output = FullLog(line)
                with redirect_stdout(output), patch.object(s, 'media_seconds', return_value=None, side_effect=error):
                    desk.tick(); self.settle()
                self.assertEqual(desk.view()['fase'], 'erro' if error else 'midias')
                self.assertEqual(desk.view().get('erro'), str(error) if error else None)
                self.assertFalse(list(desk.bridge.glob('*.csv')))
                self.assertEqual(output.failures, 1)

    def test_preparation_and_apply_keep_their_results_when_stdout_fails(self):
        ready = {'status': 'ready'}
        failed = {'status': 'interrupted', 'error': 'O servidor interrompeu a preparação.'}
        for state, line in ((ready, 'preparando os vídeos'), (ready, 'preparação concluída'),
                            (failed, 'erro na preparação'), (ready, 'aplicação dos cortes solicitada')):
            with self.subTest(line=line):
                desk, media = self.preparation_desk(state)
                output = FullLog(line)
                with redirect_stdout(output), patch.object(s, 'tool', return_value=None), patch.object(desk, 'call', wraps=desk.call) as call:
                    desk.tick(); self.settle()
                    desk.s.update(fase='decupando', etapa=0, enviados=[media])
                    desk.work(desk.s, [media])
                    self.assertIn('/projects/p/project/prepare', [args[0] for args, _ in call.call_args_list])
                    self.assertEqual(desk.view()['fase'], 'erro' if state == failed else 'cortes')
                    self.assertEqual(desk.view().get('erro'), state.get('error'))
                    if line == 'aplicação dos cortes solicitada':
                        desk.apply()
                        self.assertEqual(desk.view()['aplicar']['estado'], 'aplicando')
                        self.assertTrue((desk.bridge / '1795 aplicar 1.lua').is_file())
                self.assertEqual(output.failures, 1)

    def test_preparation_logs_stage_received_with_the_final_status(self):
        for status, phase, ending in (('ready', 'cortes', 'preparação concluída.'),
                                      ('interrupted', 'erro', 'erro na preparação: Prévia indisponível.')):
            with self.subTest(status=status):
                final = {'status': status, 'stage': 'preview'}
                if phase == 'erro':
                    final['error'] = 'Prévia indisponível.'
                desk, media = self.preparation_desk({'status': 'running', 'stage': 'proposal'}, final)
                output = io.StringIO()
                with redirect_stdout(output), patch.object(s, 'tool', return_value=None):
                    desk.tick(); self.settle()
                    desk.start([0]); self.settle()
                self.assertEqual((desk.view()['fase'], desk.view()['etapa']), (phase, 3))
                self.assertEqual(self.preparation_log(output, desk, media), [
                    '"Vinocrático": preparando os vídeos (1/5).',
                    '"Vinocrático": sugerindo os cortes (4/5).',
                    '"Vinocrático": montando a prévia (5/5).',
                    f'"Vinocrático": {ending}',
                ])

    def settle(self):
        for thread in s.threading.enumerate():
            if thread is not s.threading.current_thread():
                thread.join(5)

    def test_reopening_resumes_cuts_that_are_already_prepared(self):
        (self.folder / 'a.mp4').write_bytes(b'aaaa'); (self.folder / 'b.mp4').write_bytes(b'bbbb')
        bridge = self.folder / 'ponte'; bridge.mkdir()
        ready = {'project': {**project(), 'preparation': {'status': 'ready'}}}
        for source in ready['project']['assembly']['sources'][:2]:
            source['sha256'] = s.sha256_of(self.folder / source['name'])
        projects = {'/projects/velho/project': ready, '/projects/sem%20cortes/project': {'project': {**project(), 'preparation': {'status': 'interrupted'}}}}
        listing = [{'id': 'velho', 'nome': 'Aula', 'fluxo': 'montagem', 'atualizadoEm': 1},
                   {'id': 'sem cortes', 'nome': 'Aula', 'fluxo': 'montagem', 'atualizadoEm': 2},
                   {'id': 'outro', 'nome': 'Outra aula', 'fluxo': 'montagem', 'atualizadoEm': 3},
                   {'id': 'limpeza', 'nome': 'Aula', 'fluxo': 'limpeza', 'atualizadoEm': 4}]
        calls = []
        def call(path, body=None, **_):
            calls.append(path)
            return json.dumps(listing if path == '/api/projects' else projects[path])
        desk = s.Desk({'url': 'https://decupa.exemplo/'}, call, bridge)
        self.request(bridge, '1795 abrir Aula.csv', [('a.mp4', self.folder), ('b.mp4', self.folder)])
        desk.tick(); self.settle()
        view = desk.view()
        # O mais recente com o mesmo nome não tinha cortes: vale o anterior. Outros nomes e fluxos nem são lidos.
        self.assertEqual((view['fase'], view['retomado'], view['endereco'], view['cortes']['depois']),
                         ('cortes', True, 'https://decupa.exemplo/projects/velho/', 3))
        self.assertEqual(calls, ['/api/projects', '/projects/sem%20cortes/project', '/projects/velho/project'])
        desk.apply()
        self.assertIn('Decupa Entrevista r3', (bridge / '1795 aplicar 1.lua').read_text())
        with self.assertRaisesRegex(RuntimeError, 'Nada para recomeçar'):
            desk.restart()
        desk.s['aplicar']['estado'] = 'aplicado'
        desk.restart()
        self.assertEqual(desk.view()['fase'], 'midias')
        # Projeto do Resolve com o mesmo nome, mas sem b.mp4: é outro trabalho, não retoma.
        self.request(bridge, '1797 abrir Aula.csv', [('a.mp4', self.folder)])
        desk.tick(); self.settle()
        self.assertEqual((desk.s['fase'], 'cortes' in desk.s), ('midias', False))
        # Servidor fora do ar ao abrir: a janela segue pela lista de mídias.
        listing = None
        self.request(bridge, '1800 abrir Aula.csv', [('a.mp4', self.folder)])
        desk.tick(); self.settle()
        self.assertEqual((desk.s['fase'], 'cortes' in desk.s), ('midias', False))

    def test_reopening_refuses_same_named_media_from_a_different_batch(self):
        bridge = self.folder / 'ponte'; bridge.mkdir()
        first = self.folder / 'lote 1'; first.mkdir()
        second = self.folder / 'lote 2'; second.mkdir()
        for folder, content in ((first, b'take 1'), (second, b'take 2')):
            (folder / 'a.mp4').write_bytes(b'vinheta')
            (folder / 'b.mp4').write_bytes(content)
        ready = {**project(), 'preparation': {'status': 'ready'}}
        for source in ready['assembly']['sources'][:2]:
            source['sha256'] = s.sha256_of(first / source['name'])
        call, _ = server({'/projects/p/project': ready}, [{'id': 'p', 'nome': 'Aula', 'fluxo': 'montagem'}])
        desk = s.Desk({'url': 'https://decupa.exemplo'}, call, bridge)

        self.request(bridge, '1795 abrir Aula.csv', [('a.mp4', first), ('b.mp4', first)])
        desk.tick(); self.settle()
        self.assertEqual(desk.view()['fase'], 'cortes')

        self.request(bridge, '1796 abrir Aula.csv', [('a.mp4', second), ('b.mp4', second)])
        desk.tick(); self.settle()
        self.assertEqual(desk.view()['fase'], 'midias')
        self.assertNotIn('cortes', desk.view())
        with self.assertRaisesRegex(RuntimeError, 'Ainda não há cortes'):
            desk.apply()
        self.assertEqual(list(bridge.glob('* aplicar *.lua')), [])

    def test_reopening_uses_registered_proxy_and_applies_only_to_the_verified_paths(self):
        bridge = self.folder / 'ponte'; bridge.mkdir()
        original = self.folder / 'b.mp4'; original.write_bytes(b'original pesado')
        (self.folder / 'a.mp4').write_bytes(b'aaaa')
        other = self.folder / 'outro'; other.mkdir(); (other / 'b.mp4').write_bytes(b'outro original')
        proxy_hash = s.hashlib.sha256(b'leve').hexdigest()
        s.SENT.write_text(json.dumps({s.sha256_of(original): proxy_hash}))
        ready = {**project(), 'preparation': {'status': 'ready'}}
        first, second = ready['assembly']['sources'][:2]
        first['sha256'], second['sha256'] = s.sha256_of(self.folder / 'a.mp4'), proxy_hash
        call, _ = server({'/projects/p/project': ready}, [{'id': 'p', 'nome': 'Aula', 'fluxo': 'montagem'}])
        desk = s.Desk({'url': 'https://decupa.exemplo'}, call, bridge)

        self.request(bridge, '1795 abrir Aula.csv', [('a.mp4', self.folder), ('b.mp4', other), ('b.mp4', self.folder)])
        desk.tick(); self.settle()
        self.assertEqual((desk.view()['fase'], desk.view()['retomado']), ('cortes', True))
        desk.apply()
        script = (bridge / '1795 aplicar 1.lua').read_text()
        self.assertIn('["requirePaths"] = true', script)
        self.assertIn(f'["b.mp4"] = {{["{original}"] = true}}', script)
        self.assertNotIn(str(other / 'b.mp4'), script)

        desk.s['aplicar']['estado'] = 'aplicado'
        original.write_bytes(b'outro original')
        with self.assertRaisesRegex(RuntimeError, 'identidade'):
            desk.apply()
        self.assertEqual(desk.view()['fase'], 'midias')
        self.assertNotIn('cortes', desk.view())
        self.assertFalse((bridge / '1795 aplicar 2.lua').exists())

    def test_reopening_refuses_legacy_cuts_without_a_hash_for_each_used_source(self):
        bridge = self.folder / 'ponte'; bridge.mkdir()
        (self.folder / 'a.mp4').write_bytes(b'aaaa')
        (self.folder / 'b.mp4').write_bytes(b'bbbb')
        ready = {**project(), 'preparation': {'status': 'ready'}}
        ready['assembly']['sources'][0]['sha256'] = s.sha256_of(self.folder / 'a.mp4')
        tracks = ready['assembly']['tracks']
        tracks[1]['clips'].append(tracks[0]['clips'].pop())
        call, _ = server({'/projects/p/project': ready}, [{'id': 'p', 'nome': 'Aula', 'fluxo': 'montagem'}])
        desk = s.Desk({'url': 'https://decupa.exemplo'}, call, bridge)

        self.request(bridge, '1795 abrir Aula.csv', [('a.mp4', self.folder), ('b.mp4', self.folder)])
        desk.tick(); self.settle()
        self.assertEqual(desk.view()['fase'], 'midias')
        self.assertNotIn('cortes', desk.view())

    def test_cut_view_shows_what_stays_and_what_goes(self):
        cut = project()
        cut['assembly']['tracks'][0]['clips'].append(
            {'id': 'c3', 'sceneId': 's1', 'sourceId': 'a', 'sourceStartSeconds': 12, 'startFrame': 72, 'durationFrames': 24})
        cut['analyses'] = [{'speech': [{'id': 'a:s2', 'sourceId': 'a', 'start': 10.5, 'end': 11.5, 'text': 'fica'}, {'sourceId': 'a', 'start': 0, 'end': 4, 'text': 'sai'},
                                       {'sourceId': 'unused', 'start': 0, 'end': 1, 'text': 'fonte fora da montagem'}]}]
        view = s.cut_view(cut)
        self.assertEqual((view['antes'], view['depois'], view['cortes'], view['revisao']), (30, 4, 3, 3))
        # Fonte a: 10–12 s e 12–13 s colados viram um trecho só; fonte b: 2,5–3,5 s.
        self.assertEqual([(part['fica'], part['peso']) for part in view['faixa']],
                         [(False, 10), (True, 3), (False, 7), (False, 2.5), (True, 1), (False, 6.5)])
        self.assertEqual(view['falas'], [{'texto': 'sai', 'fica': False, 'id': None, 'fonte': 'a', 'sha256': None, 'inicio': 0, 'fim': 4},
                                         {'texto': 'fica', 'fica': True, 'id': 'a:s2', 'fonte': 'a', 'sha256': None, 'inicio': 10.5, 'fim': 11.5}])
        tracks = cut['assembly']['tracks']
        tracks[2]['clips'], tracks[0]['clips'] = tracks[0]['clips'], []
        self.assertEqual({k: s.cut_view(cut)[k] for k in ('antes', 'depois', 'cortes', 'faixa')}, {k: view[k] for k in ('antes', 'depois', 'cortes', 'faixa')})

    def test_feedback_goes_with_the_session_context_and_the_text_survives_a_failed_send(self):
        (self.folder / 'a.mp4').write_bytes(b'aaaa'); (self.folder / 'b.mp4').write_bytes(b'bbbb')
        bridge = self.folder / 'ponte'; bridge.mkdir()
        ready = {'project': {**project(), 'preparation': {'status': 'ready'},
                             'analyses': [{'speech': [{'id': 'a:s1', 'sourceId': 'a', 'start': 0, 'end': 4, 'text': 'sai'}]}]}}
        for source in ready['project']['assembly']['sources'][:2]:
            source['sha256'] = s.sha256_of(self.folder / source['name'])
        failures, logins, sent = [OSError('rede fora'), PermissionError('sessão expirada')], [], []
        def call(path, body=None, **_):
            if path == '/api/feedback':
                if failures:
                    raise failures.pop(0)
                sent.append(body)
            if path == '/login':
                logins.append(body)
            return json.dumps([{'id': 'velho', 'nome': 'Aula resolve 2', 'fluxo': 'montagem'}] if path == '/api/projects' else ready)
        desk = s.Desk({'url': 'https://decupa.exemplo', 'nome': 'Ana', 'senha': 'segredo da Ana'}, call, bridge)
        with self.assertRaisesRegex(RuntimeError, 'Conecte ao Decupa primeiro'):
            s.Desk(None, call, bridge).feedback('outro', 'sem conta')
        self.request(bridge, '1795 abrir Aula resolve 2.csv', [('a.mp4', self.folder), ('b.mp4', self.folder)])
        self.request(bridge, '1795 resolve DaVinci Resolve Studio 21.2.0.csv', [], age=0)
        desk.tick(); self.settle()
        self.assertEqual((desk.resolve, desk.view()['projeto'], [p.name for p in bridge.iterdir()]),
                         ('DaVinci Resolve Studio 21.2.0', 'Aula resolve 2', ['atual.lua']))
        server = s.window_server(desk, self.folder / 'janela.json')
        s.threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        line = desk.view()['cortes']['falas'][0]
        report = {'tipo': 'corte', 'texto': 'Esse trecho devia ter ficado.', 'item': line}
        def post():
            return s.urlopen(s.Request(f'http://127.0.0.1:{server.server_port}/{desk.token}/feedback', data=json.dumps(report).encode(), method='POST'))
        with self.assertRaises(s.HTTPError) as away:
            post()
        self.assertEqual((away.exception.code, json.load(away.exception)['error'], sent),
                         (400, 'Não consegui falar com o Decupa agora. Seu texto continua aqui: tente enviar de novo.', []))
        post()
        self.assertEqual(logins, [{'senha': 'segredo da Ana', 'nome': 'Ana'}])
        self.assertRegex(s.plugin_version(), r'^helper [0-9a-f]{12}, janela [0-9a-f]{12}$')
        self.assertEqual(sent, [{**report, 'contexto': {
            'versoes': {'plugin': s.plugin_version(), 'resolve': 'DaVinci Resolve Studio 21.2.0', 'sistema': s.platform.platform()},
            'tela': 'cortes', 'projetoResolve': 'Aula resolve 2', 'trabalho': {'id': 'velho', 'revisao': 3},
            'midias': [{'nome': 'a.mp4', 'segundos': None}, {'nome': 'b.mp4', 'segundos': None}]}}])
        self.assertEqual(line, {'texto': 'sai', 'fica': False, 'id': 'a:s1', 'fonte': 'a',
                                'sha256': s.sha256_of(self.folder / 'a.mp4'), 'inicio': 0, 'fim': 4})
        for private in ('segredo da Ana', desk.token, str(self.folder)):
            self.assertNotIn(private, json.dumps(sent))

    def test_window_only_answers_whoever_has_the_token(self):
        desk = s.Desk({'url': 'https://decupa.exemplo'}, None, self.folder)
        saved = self.folder / 'janela.json'
        first = s.window_server(desk, saved)
        token, port = desk.token, first.server_port
        self.assertEqual((json.loads(saved.read_text()), saved.stat().st_mode & 0o077), ({'token': token, 'porta': port}, 0))
        # Com a porta guardada ocupada, o Decupa sobe em outra; liberada, volta ao mesmo endereço e a janela aberta revive.
        desk = s.Desk({'url': 'https://decupa.exemplo'}, None, self.folder)
        busy = s.window_server(desk, saved)
        self.assertEqual((desk.token, busy.server_port != port), (token, True))
        busy.server_close(); first.server_close()
        saved.write_text(json.dumps({'token': token, 'porta': port}))
        desk = s.Desk({'url': 'https://decupa.exemplo'}, None, self.folder)
        server = s.window_server(desk, saved)
        self.assertEqual((desk.token, server.server_port), (token, port))
        s.threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f'http://127.0.0.1:{server.server_port}/'
        with self.assertRaises(s.HTTPError) as refused:
            s.urlopen(base + 'errado/estado')
        self.assertEqual(refused.exception.code, 404)
        self.assertEqual(json.load(s.urlopen(base + desk.token + '/estado')), {'fase': 'espera', 'conta': {'url': 'https://decupa.exemplo', 'nome': ''}})
        self.assertIn(b'<title>Decupa</title>', s.urlopen(base + desk.token + '/').read())
        with self.assertRaises(s.HTTPError) as early:
            s.urlopen(s.Request(base + desk.token + '/decupar', data=b'{"indices": [0]}', method='POST'))
        self.assertIn('Abra o Decupa pelo Resolve', json.load(early.exception)['error'])

    @unittest.skipUnless(sys.platform == 'darwin' and s.tool('ffmpeg') and s.tool('ffprobe'), 'precisa do ffmpeg com videotoolbox')
    def test_light_copy_keeps_every_frame_and_skips_what_is_already_light(self):
        heavy, small = self.folder / 'pesado.mp4', self.folder / 'pequeno.mp4'
        for path, rate in ((heavy, '12M'), (small, '300k')):
            subprocess.run([s.tool('ffmpeg'), '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30000/1001',
                            '-f', 'lavfi', '-i', 'sine', '-t', '2', '-c:v', 'h264_videotoolbox', '-b:v', rate, '-c:a', 'aac', str(path)], check=True)
        light = s.light_copy(heavy, self.folder)
        self.assertLess(light.stat().st_size, heavy.stat().st_size / 2)
        before, after = s.video_facts(heavy), s.video_facts(light)
        self.assertEqual((after['size'], after['rate'], after['frames']), (before['size'], before['rate'], before['frames']))
        self.assertEqual(before['rate'], s.Fraction(30000, 1001))
        self.assertIsNone(s.light_copy(small, self.folder))
        (self.folder / 'som.wav').write_bytes(b'x')
        self.assertIsNone(s.light_copy(self.folder / 'som.wav', self.folder))

    def test_decupa_script_has_the_bridge_path_as_a_lua_string(self):
        script = s.menu_script(Path('/Users/a "b"/ponte'))
        self.assertIn('local base = "/Users/a \\"b\\"/ponte" .. \'/\' .. session', script)
        self.assertNotIn('__BRIDGE__', script)

    @unittest.skipUnless(sys.platform == 'darwin', 'o app é um applet do macOS')
    def test_install_creates_the_app_and_login_agent_and_remove_undoes_it(self):
        real = (s.AGENT, s.APP, s.subprocess.run, s.read_config)
        self.addCleanup(lambda: (setattr(s, 'AGENT', real[0]), setattr(s, 'APP', real[1]), setattr(s.subprocess, 'run', real[2]), setattr(s, 'read_config', real[3])))
        ran = []
        s.AGENT, s.APP, s.read_config = self.folder / 'LaunchAgents' / 'com.decupa.resolve.plist', self.folder / 'Apps é "x"' / 'Decupa.app', lambda: {}
        # O applet é compilado de verdade; launchctl não roda: o teste não liga nada neste Mac.
        s.subprocess.run = lambda command, **kw: ran.append(command[0]) or (real[2](command, **kw) if command[0] != 'launchctl' else None)
        s.autostart(True)
        info = s.plistlib.loads((s.APP / 'Contents/Info.plist').read_bytes())
        self.assertEqual((info['LSUIElement'], info['CFBundleIdentifier']), (True, 'com.decupa.resolve'))
        source = real[2](['osadecompile', str(s.APP)], capture_output=True, text=True).stdout
        self.assertIn(f"-u {s.shlex.quote(str(Path(s.__file__).resolve()))} >> ", source)
        agent = s.plistlib.loads(s.AGENT.read_bytes())
        self.assertEqual((agent['Label'], agent['ProgramArguments'], agent['RunAtLoad'], agent['KeepAlive']),
                         ('com.decupa.resolve', ['/usr/bin/open', '-W', '-g', '-n', str(s.APP)], True, True))
        self.assertEqual(ran, ['launchctl', 'osacompile', 'codesign', 'launchctl'])
        s.autostart(False)
        self.assertFalse(s.AGENT.exists() or s.APP.exists())

    def test_connecting_checks_the_server_then_keeps_the_password_out_of_the_file(self):
        path, chain = self.folder / 'resolve.json', {}
        real = (s.save_account, s.keychain_get, s.keychain_set)
        self.addCleanup(lambda: (setattr(s, 'save_account', real[0]), setattr(s, 'keychain_get', real[1]), setattr(s, 'keychain_set', real[2])))
        s.keychain_get, s.keychain_set = chain.get, chain.__setitem__
        s.save_account = lambda url, name, password: real[0](url, name, password, path)
        self.assertIsNone(s.load_config(path))
        calls = []
        def dial(url):
            def call(route, body=None, **_):
                calls.append((url, route, body))
                if url.endswith('fora'):
                    raise OSError('sem rede')
                if route == '/login' and body['senha'] != 'certa':
                    raise PermissionError('401')
                return '{"pagina": "outro site"}' if url.endswith('outro') else '[]'
            return call
        desk = s.Desk(None, None, self.folder, dial=dial)
        self.assertEqual(desk.view(), {'fase': 'configurar'})
        with self.assertRaisesRegex(RuntimeError, 'Conecte ao Decupa primeiro'):
            desk.start([0])
        for url, password, message in (('decupa.exemplo', 'certa', 'começar com https://'), ('http://decupa.exemplo', 'certa', 'começar com https://'), ('https://decupa.exemplo', 'errada', 'Confira a senha'),
                                       ('https://fora', 'certa', 'Não consegui falar'), ('https://outro', 'certa', 'não parece ser um Decupa')):
            with self.assertRaisesRegex(RuntimeError, message):
                desk.connect(url, 'Ana', password)
        self.assertFalse(path.exists() or chain or desk.config)
        path.write_text(json.dumps({'url': 'https://velho', 'senha': 'antiga', 'projeto': 'p1'})); path.chmod(0o600)
        desk.connect(' https://decupa.exemplo/ ', ' Ana ', 'certa')
        self.assertEqual(calls[-2:], [('https://decupa.exemplo', '/login', {'senha': 'certa', 'nome': 'Ana'}), ('https://decupa.exemplo', '/api/projects', None)])
        # A senha vai para as Chaves; o arquivo fica só com endereço e nome (e o projeto fixado, se havia).
        self.assertEqual((json.loads(path.read_text()), path.stat().st_mode & 0o077, chain),
                         ({'url': 'https://decupa.exemplo', 'nome': 'Ana', 'projeto': 'p1'}, 0, {'https://decupa.exemplo': 'certa'}))
        self.assertEqual(desk.view(), {'fase': 'espera', 'conta': {'url': 'https://decupa.exemplo', 'nome': 'Ana'}})
        self.assertEqual(s.load_config(path)['senha'], 'certa')
        desk.s = {'fase': 'decupando', 'arquivos': [self.folder / 'a.mp4'], 'midias': [{'nome': 'a.mp4'}]}
        with self.assertRaisesRegex(RuntimeError, 'Espere o Decupa terminar'):
            desk.connect('https://novo.exemplo', 'Ana', 'certa')
        desk.s.update(fase='cortes', id='p1', cortes={}, endereco='https://decupa.exemplo/projects/p1/')
        desk.connect('https://novo.exemplo', 'Ana', 'certa')
        self.assertEqual(desk.s, {'fase': 'midias', 'arquivos': [self.folder / 'a.mp4'], 'midias': [{'nome': 'a.mp4'}]})

    def test_retrying_reuses_the_project_created_in_this_session(self):
        (self.folder / 'a.mp4').write_bytes(b'aaaa')
        ready = {'project': {**project(), 'preparation': {'status': 'ready'}}}
        calls, fail = [], [True]
        def call(path, body=None, **_):
            calls.append(path)
            if path.endswith('/prepare') and fail and fail.pop():
                raise RuntimeError('O Decupa respondeu 428 em /prepare: Configure a chave da OpenAI primeiro.')
            fixed = {'/api/media': [], '/api/uploads': {'mediaId': 'aa'}, '/project/new': {'id': 'p', 'url': '/projects/p/'}}
            return json.dumps(fixed.get(path, ready))
        desk = s.Desk({'url': 'https://decupa.exemplo'}, call, self.folder, wait=lambda seconds: None)
        desk.s = {'fase': 'midias', 'projeto': 'Aula', 'arquivos': [self.folder / 'a.mp4']}
        desk.start([0]); self.settle()
        self.assertEqual((desk.s['fase'], desk.s['erro']), ('erro', 'O Decupa respondeu 428 em /prepare: Configure a chave da OpenAI primeiro.'))
        desk.start([0]); self.settle()
        self.assertEqual((desk.s['fase'], calls.count('/project/new'), calls.count('/projects/p/project/prepare')), ('cortes', 1, 2))

    def test_stop_running_only_signals_whoever_holds_the_lock(self):
        killed = []
        real = s.os.kill; self.addCleanup(setattr, s.os, 'kill', real)
        s.os.kill = lambda pid, sig: killed.append(pid)
        s.stop_running()  # sem trava: nada a fazer
        s.LOCK.write_text('4242')
        s.stop_running()  # pid velho, trava livre: não mata ninguém
        self.assertEqual(killed, [])
        with s.LOCK.open('a+') as held:
            s.fcntl.flock(held, s.fcntl.LOCK_EX | s.fcntl.LOCK_NB)
            s.stop_running()
        self.assertEqual(killed, [4242])
        s.LOCK.write_text('')
        with s.LOCK.open('a+') as held:
            s.fcntl.flock(held, s.fcntl.LOCK_EX | s.fcntl.LOCK_NB)
            s.stop_running()
        self.assertEqual(killed, [4242])

    def test_config_refuses_readable_password(self):
        path = self.folder / 'resolve.json'
        with self.assertRaisesRegex(RuntimeError, 'crie o arquivo'):
            s.read_config(path)
        path.write_text(json.dumps({'url': 'https://decupa.exemplo', 'senha': 's'})); path.chmod(0o644)
        with self.assertRaisesRegex(RuntimeError, 'chmod 600'):
            s.read_config(path)
        path.chmod(0o600)
        self.assertEqual(s.read_config(path)['url'], 'https://decupa.exemplo')


if __name__ == '__main__':
    unittest.main()
