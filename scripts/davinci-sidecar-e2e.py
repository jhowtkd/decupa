"""Ponta a ponta do feedback contra um servidor Decupa de verdade: faz o papel do Resolve e o da pessoa na janela.

Uso: davinci-sidecar-e2e.py <url> <pasta> <projeto no Resolve> <texto>, com a senha em DECUPA_E2E_SENHA.
<pasta>/midia tem as mídias "do Media Pool". Só fala com o endereço informado.
"""
import json
import os
import sys
import threading
import time
from contextlib import redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from urllib.request import Request, urlopen

spec = spec_from_file_location('sidecar', Path(__file__).with_name('davinci-sidecar.py'))
s = module_from_spec(spec)
spec.loader.exec_module(s)

url, folder, project, text = sys.argv[1], Path(sys.argv[2]), sys.argv[3], sys.argv[4]
s.SENT = folder / 'enviados.json'
bridge = folder / 'ponte'
bridge.mkdir()
desk = s.Desk({'url': url, 'nome': 'Editora de teste', 'senha': os.environ['DECUPA_E2E_SENHA']}, s.http_caller(url), bridge)

request = bridge / f'1795 abrir {project}.csv'
request.write_text('File Name,Clip Directory\n' + ''.join(f'"{media.name}","{media.parent}"\n' for media in sorted((folder / 'midia').iterdir())),
                   encoding='utf-16')
os.utime(request, (time.time() - 60,) * 2)
(bridge / '1795 resolve DaVinci Resolve Studio 21.2.0.csv').write_text('', encoding='utf-16')
with redirect_stdout(sys.stderr):
    desk.tick()
for thread in threading.enumerate():
    if thread is not threading.current_thread():
        thread.join(30)

server = s.window_server(desk, folder / 'janela.json')
threading.Thread(target=server.serve_forever, daemon=True).start()
window = f'http://127.0.0.1:{server.server_port}/{desk.token}/'


def page(path, body=None):
    """O mesmo pedido que davinci-janela.html faz com fetch."""
    with urlopen(Request(window + path, data=None if body is None else json.dumps(body).encode()), timeout=60) as response:
        return json.load(response)


state = page('estado')
assert state['fase'] == 'cortes', state
line = next(line for line in state['cortes']['falas'] if not line['fica'])
context = {'tela': state['fase'], 'projetoResolve': state['projeto'], 'trabalho': state['trabalho'], 'midias': state['midias']}
page('feedback', {'tipo': 'corte', 'texto': text, 'item': line, 'contexto': context})
print(json.dumps({'apontado': line, 'revisao': state['cortes']['revisao']}))
server.shutdown()
