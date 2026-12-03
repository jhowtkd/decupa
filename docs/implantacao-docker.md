# Implantação Docker

O compose oficial sobe o Decupa na Raiz de Projetos atrás do Caddy. Somente o
Caddy publica portas; o serviço Decupa fica acessível apenas na rede interna do
compose. Para uma equipe pequena, o perfil Tailscale troca o Caddy pelo
`tailscale serve` e não publica porta nenhuma (veja
[Acesso pela rede Tailscale](#acesso-pela-rede-tailscale)).

Para enviar arquivos diretamente ao Cloudflare R2 e importar para o acervo local,
veja [Upload pelo R2 como passagem](upload-r2.md). Para a VPS baixar direto do
Google Drive a partir de um link, veja [Importação direta do Google Drive](upload-drive.md).

## Primeira subida

```bash
install -m 600 .env.example .env
# edite DECUPA_AUTH_PASSWORD e, para um domínio público, DECUPA_DOMAIN
docker compose build
docker compose up -d
curl https://SEU_DOMINIO/healthz
```

`DECUPA_AUTH_PASSWORD` é obrigatória: o `${VAR:?}` no compose recusa subir sem
ela. A imagem padrão é `cpu`, com PyTorch do índice CPU e sem bibliotecas CUDA.
O servidor usa `decupa serve --projects-root /data/projects`, bind em
`0.0.0.0`, confiança explícita no proxy, `/data/media` como Raiz de Mídias e
nunca abre navegador.

## TLS

`DECUPA_TLS_MODE=auto` usa o HTTPS automático do Caddy para um domínio público;
`internal` usa a CA interna do Caddy (aceite o certificado nos clientes da
LAN). O domínio precisa resolver para a máquina e as portas escolhidas
precisam estar livres. Para acessar a partir do próprio host, mantenha
`DECUPA_DOMAIN=localhost` e use `https://localhost` com a CA local do Caddy.
Se o navegador usar uma porta diferente de 80/443, inclua o domínio com essa
porta em `DECUPA_ALLOWED_HOSTS`.

Com o perfil Tailscale, o HTTPS vem do certificado `.ts.net` do Tailscale e
`DECUPA_TLS_MODE` não se aplica.

### TLS terminado em um proxy no mesmo host

Use Docker Engine 28 ou mais novo e Docker Compose 2.24.4 ou mais novo. No
`.env`, configure, por exemplo:

```dotenv
COMPOSE_FILE=docker-compose.yml:docker-compose.external-tls.yml
DECUPA_DOMAIN=decupa.example.test
DECUPA_HTTP_PORT=8080
```

O override ativa `off` e substitui as portas publicadas: só o HTTP em
`127.0.0.1:8080` fica disponível ao proxy no host. Não publique essa porta
em outra interface. No proxy, encaminhe **apenas** a entrada HTTPS para
`http://127.0.0.1:8080`, preservando o `Host` público; redirecione HTTP para
HTTPS antes de encaminhar. O Caddy marca a requisição interna como HTTPS
pela configuração, independentemente dos cabeçalhos recebidos, e o Decupa
emite o cookie de sessão com `Secure`.

O loopback é a fronteira de confiança: use este modo somente num host em
que os processos locais são confiáveis. Não combine este override com o
perfil Tailscale ou com o proxy compartilhado da VPS. Para usar GPU,
inclua `docker-compose.gpu.yml` antes do override de TLS externo. Configurar
`DECUPA_TLS_MODE=off` sem o override não inicia o Caddy.

## Volumes e bind mounts

Os volumes nomeados são:

- `decupa-cache`: `HF_HOME` e `TORCH_HOME`, incluindo modelos;
- `decupa-config`: `~/.decupa`, credenciais, segredo de sessão, fila e a voz
  isolada guardada por até 30 dias (`voice-reference`, só com a ElevenLabs
  autorizada nas Configurações);
- `decupa-projects`: `/data/projects`;
- `decupa-media`: `/data/media`;
- `caddy-data` e `caddy-config`: certificados e estado do proxy;
- `tailscale-state`: login e certificado do nó, só com o perfil Tailscale.

Para usar um disco local ou NAS, troque os quatro volumes do Decupa no
`docker-compose.yml`, por exemplo `/srv/decupa/projects:/data/projects`.
Defina `DECUPA_UID` e `DECUPA_GID` com o dono desejado antes do build para que
arquivos gravados nos bind mounts pertençam ao usuário correto.

## Pré-baixar modelos

Faça o download explícito dos modelos de fala no cache persistente:

```bash
docker compose run --rm decupa models fetch
```

Esse comando usa o mesmo `HF_HOME`/`TORCH_HOME` do serviço. O primeiro uso sem
essa etapa pode baixar vários gigabytes; os modelos permanecem no volume ao
recriar a imagem.

## GPU NVIDIA

O perfil de GPU troca a imagem pela variante `cuda`, que traz o PyTorch com
CUDA, e reserva a placa para o contêiner. A transcrição usa a placa quando
`DECUPA_SPEECH_DEVICE` é `cuda` (o perfil define isso), e o render usa o
encoder `h264_nvenc` quando a prova do app passa.

### Pré-requisitos no host

- Driver NVIDIA compatível com CUDA 12.8, com `nvidia-smi` funcionando no host.
- `nvidia-container-toolkit` instalado, com o Docker configurado para usá-lo:

```bash
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker
docker run --rm --gpus all ubuntu:24.04 nvidia-smi
```

O último comando precisa listar a placa. Se ele falhar, o `docker compose up`
também falha ao criar o contêiner, porque a reserva de GPU não pode ser atendida.

### Ativação

No `.env` do host, adicione uma linha:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml
```

Os comandos de sempre passam a usar o perfil:

```bash
docker compose build
docker compose up -d
```

O perfil fixa a variante `cuda` (imagem `decupa:cuda`), então `DECUPA_VARIANT`
não muda. Para voltar à CPU, remova a linha de `COMPOSE_FILE`, rode
`docker compose build` (gera `decupa:cpu`) e `docker compose up -d`.

Por que um arquivo de override e não um `profiles: [gpu]`: um perfil liga ou
desliga serviços inteiros. Um `decupa` extra no perfil subiria junto com o
padrão, como dois processos sobre os mesmos volumes, e o Caddy só conhece o
nome `decupa`. O override troca a configuração do único serviço, então a
reserva da placa, a variante e as variáveis de GPU ficam no mesmo contêiner
que o Caddy procura.

### Concorrência

`DECUPA_JOB_CONCURRENCY` continua em `1`. Esse limite vale para transcrição,
render e análise visual, que passam pela mesma fila do host
(`apps/cli/src/app/heavy-work.ts`). O app não escolhe placa por trabalho: a
transcrição usa `cuda` e o NVENC usa a placa padrão. Dois trabalhos pesados ao
mesmo tempo dividiriam a memória da mesma placa. Aumente o valor só depois de
medir a máquina.

### Como conferir que a GPU está em uso

1. Torch com CUDA na imagem:

```bash
docker compose exec decupa /opt/decupa/services/speech/.venv/bin/python \
  -c 'import torch; print(torch.cuda.is_available(), torch.version.cuda)'
```

Na variante `cuda` deve sair `True` seguido da versão CUDA do torch (12.8 com o
lock atual). Na `cpu`, sai `False None`.

2. Encoder compilado no ffmpeg:

```bash
docker compose exec decupa ffmpeg -hide_banner -encoders | grep nvenc
```

Deve listar `h264_nvenc`. Isso só mostra que o encoder existe; a prova de que
ele abre é o passo 3.

3. NVENC aprovado pela prova do app: na primeira prévia ou proxy de cada
Projeto, o app encoda um clipe de 2 segundos e grava o resultado em
`hardware-proof/profile.json`, dentro da pasta do Projeto. A prévia de
referência grava o perfil usado em `preview-cache/*/preview.json`.

```bash
docker compose exec decupa sh -c \
  'find /data/projects -path "*hardware-proof/profile.json" -exec cat {} +'
```

`"profile":"nvenc"` quer dizer que a prova passou. `"profile":"software"`
quer dizer que o encoder não abriu (por exemplo, a capacidade `video` não
chegou ao contêiner) e o app caiu para CPU sem erro visível.

4. Placa ocupada durante um render ou proxy, no host:

```bash
nvidia-smi dmon -s u
```

A coluna `enc` sobe durante o render.

5. Transcrição na placa: se a placa não carregar o modelo, o worker registra
`usando cpu` no log. `docker compose logs decupa | grep "usando cpu"` aponta
esse recuo, mas a ausência da linha não prova uso da placa, porque o app não
registra em qual dispositivo transcreveu. A conferência direta é o `nvidia-smi`
no host: durante a transcrição aparece um processo Python ocupando memória da
placa. O worker encerra após 15 minutos sem uso (`DECUPA_SPEECH_IDLE_MINUTES`)
e a memória volta.

O `decupa doctor` não mostra GPU nem encoder. Trocar o dispositivo não refaz
transcrições já feitas, porque o cache do Projeto não depende dele; para medir,
use um arquivo novo.

A CI só constrói a variante `cuda` (job `build-cuda`). A execução em GPU fica
para uma máquina com placa, pelos passos acima.

## Acesso pela rede Tailscale

O perfil Tailscale deixa o Decupa acessível só pelos aparelhos da rede
Tailscale da equipe (a tailnet), em `https://decupa.<tailnet>.ts.net`. O host
não publica porta nenhuma e não precisa de IP público nem de redirecionamento no
roteador. Quando a rede permite, o vídeo vai direto entre o aparelho e o host,
sem servidor intermediário. O plano gratuito do Tailscale cobre até 6 pessoas.

O perfil sobe um contêiner `tailscale` que entra na tailnet como um nó próprio.
O `tailscale serve` desse nó termina o HTTPS com o certificado do nome `.ts.net`
e repassa as requisições ao `decupa`. O Caddy não sobe. O Funnel, que exporia o
nó na internet, fica desligado: `docker/tailscale/serve.json` não tem
`AllowFunnel`.

### Pré-requisitos na tailnet

No painel do Tailscale:

1. Em **DNS**, ligue o MagicDNS e habilite **HTTPS Certificates**. Anote o nome
   da tailnet, por exemplo `tail1234.ts.net`. Sem HTTPS habilitado, o contêiner
   sobe, mas não aplica o serve, e o log avisa
   `ensure that HTTPS is enabled for your tailnet`.
2. Em **Settings → Keys**, gere uma auth key. Uma chave de uso único basta: só a
   primeira subida usa.
3. Cada pessoa da equipe instala o Tailscale e entra na mesma tailnet.

O certificado do nó é público nos logs de Certificate Transparency. O nome da
tailnet e o do nó ficam visíveis, mas o acesso continua restrito à tailnet.

### Ativação

Se o compose já roda com o Caddy, pare antes de trocar o perfil. Fora do perfil,
o `up` não remove o Caddy em execução, e as portas 80/443 continuariam
publicadas:

```bash
docker compose down
```

No `.env` do host:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.tailscale.yml
DECUPA_DOMAIN=decupa.tail1234.ts.net
DECUPA_ALLOWED_HOSTS=
DECUPA_TAILSCALE_AUTHKEY=tskey-auth-...
```

`DECUPA_DOMAIN` é o nome completo do nó: `DECUPA_TAILSCALE_HOSTNAME` (padrão
`decupa`) seguido do nome da tailnet. O perfil recusa subir sem ele, porque o
Decupa confere esse nome em toda requisição. Com GPU, junte os três arquivos:
`COMPOSE_FILE=docker-compose.yml:docker-compose.gpu.yml:docker-compose.tailscale.yml`.

Esvazie o `DECUPA_ALLOWED_HOSTS` herdado do Caddy, como no bloco acima, para o
compose derivar a lista de `DECUPA_DOMAIN`. Se preferir manter uma lista
explícita, inclua nela o nome `.ts.net` completo do nó.

```bash
docker compose up -d
docker compose exec tailscale tailscale serve status
```

O `serve status` precisa mostrar `https://decupa.tail1234.ts.net (tailnet only)`
repassando para `http://decupa:7788`. Se o nome sair diferente (por exemplo
`decupa-1`, quando `decupa` já existe na tailnet), corrija `DECUPA_DOMAIN` e
rode `docker compose up -d` de novo. O Decupa responde 403 `host não permitido`
quando `DECUPA_DOMAIN` difere do nome do nó ou quando `DECUPA_ALLOWED_HOSTS`
mantém uma lista antiga sem esse nome `.ts.net`.

Depois do primeiro login:

- Apague `DECUPA_TAILSCALE_AUTHKEY` do `.env`. O login fica no volume
  `tailscale-state`, e `TS_AUTH_ONCE` impede um novo login com a chave vencida.
- No painel, em **Machines**, abra o nó e use **Disable key expiry**. Sem isso,
  o nó expira (180 dias por padrão) e o acesso cai até um novo login.

### Conferência

De um aparelho da tailnet:

```bash
curl https://decupa.tail1234.ts.net/healthz
```

`{"ok":true}` confirma de uma vez o serve, o certificado e o `DECUPA_DOMAIN`. O
primeiro acesso pode levar alguns segundos enquanto o certificado é emitido. No
navegador, o login grava o cookie `decupa_session` com `Secure`. Um aparelho
fora da tailnet não resolve o nome.

### Por que o Caddy fica desligado

O `tailscale serve` já faz o papel do Caddy. Ele repassa ao Decupa o `Host`
original, `X-Forwarded-Host`, `X-Forwarded-Proto: https` e o IP do aparelho em
`X-Forwarded-For`, sobrescrevendo o que o cliente mandou. O Decupa confia nesses
cabeçalhos (`DECUPA_TRUST_PROXY=1`) para marcar o cookie como `Secure` e para
bloquear tentativas de senha por IP. Um Caddy no meio não confiaria no contêiner
do Tailscale e trocaria os cabeçalhos pelos dele. O cookie perderia o `Secure`,
e o bloqueio de login passaria a valer para a equipe inteira, como se todos
viessem do mesmo IP.

### Voltar ao Caddy

```bash
docker compose down
```

Tire `docker-compose.tailscale.yml` de `COMPOSE_FILE`, volte `DECUPA_DOMAIN` e
`DECUPA_TLS_MODE` para o domínio público e rode `docker compose up -d`. O volume
`tailscale-state` continua existindo. Se não for usar mais o nó, remova-o no
painel do Tailscale.

## Proxy compartilhado com o AdScale (VPS Contabo)

Na VPS, o Caddy do Decupa também atende o AdScale em `adscaleapp.com`,
encaminhando a `app:3000` pela rede `adscale_default`. É um perfil à parte: sem
ele, o compose, o Caddyfile e o entrypoint se comportam como antes.

**Este perfil substitui o procedimento manual** de acrescentar `adscaleapp.com`
ao `Caddyfile` e as redes ao compose. O site do AdScale passa a ser definido só
em `docker/vps/Caddyfile`, com os mesmos limites de 30 minutos de leitura e
escrita do site do Decupa. Não use os dois ao mesmo tempo: com o bloco manual
no `Caddyfile` base o domínio fica definido duas vezes, o Caddy recusa a
configuração (`ambiguous site definition`) e **o proxy não sobe, para os dois
produtos**. A validação do passo 2 pega esse caso antes da recriação.

O perfil mantém o Caddy em `winefolio_default` após a recriação. Essa rede
externa deve existir pelo Compose do Winefolio. Preserve o bloco de
`bacofolio.com` do Caddyfile local, que aponta para `winefolio-web:3000`.
O Compose base do Decupa pode ser usado sozinho sem as redes externas.

### Ativar e migrar

Todos os comandos rodam no terminal, em `/opt/decupa`, e nesta ordem. O perfil
só é gravado no `.env` no fim, depois que a validação e a recriação passaram.
Os scripts leem `ADSCALE_DOMAIN`, `ADSCALE_UPSTREAM` e `COMPOSE_FILE` do jeito
que o Compose os interpreta (aspas, comentário na linha, `export`, e o ambiente
do shell acima do `.env`); não precisa repetir nada nos comandos.

**1. Se a instalação já tem o bloco manual, retire-o.** O roteiro antigo
escrevia o site em `ADSCALE_HOST`, cujo padrão era
`adscale.45-81-6-225.sslip.io`. A instalação pode então ter o bloco com esse
endereço (o **legado**), com `adscaleapp.com` (o **domínio final**, se o
`ADSCALE_HOST` foi esse) ou com os dois. O script trata os dois nomes sem
confundi-los:

| No `Caddyfile` | O que o script faz | Efeito |
| --- | --- | --- |
| só o legado (`adscale.45-81-6-225.sslip.io`) | retira esse bloco | o endereço sslip deixa de responder; o AdScale passa a responder só no domínio final |
| só o domínio final (`adscaleapp.com`) | retira esse bloco: o perfil o define e os dois juntos o duplicariam | o endereço é o mesmo, agora definido pelo perfil |
| os dois | retira os dois e avisa que havia os dois | idem |
| nenhum dos dois | "nada a remover" | pule para o passo 2 |
| outro `ADSCALE_HOST` usado no roteiro | passe-o: `--host NOME` (pode repetir) | como o legado |

Veja primeiro o que o script retiraria; com `--dry-run` ele não grava nada:

```bash
sh docker/vps/remove-manual-block.sh --dry-run
```

Com "nada a remover" (a mensagem lista os nomes que conferiu), não há bloco.
Com diferença, rode sem `--dry-run`: ele guarda uma cópia do arquivo
(`Caddyfile.bak-<data>`) e o texto do que retirou
(`Caddyfile.bloco-removido-<data>`, a volta do passo "Se a ativação falhar"), e
remove cada bloco inteiro, do endereço até a chave que o fecha, sem tocar no
resto do arquivo (ajustes locais, outros sites, comentários).

```bash
sh docker/vps/remove-manual-block.sh
```

Cada nome só vale se casar EXATAMENTE com o endereço do site e o bloco tiver o
formato do roteiro antigo (`reverse_proxy app:3000`, com no máximo
`transport http` com os dois timeouts). Um comentário que cite o nome, um
subdomínio (`reports.adscaleapp.com`), um curinga ou outro site que use
`app:3000` não são o bloco e ficam como estão. Quando é ambíguo, ele recusa sem
alterar nada e pede edição manual: o endereço lista mais de um nome
(`adscaleapp.com, www.adscaleapp.com`), há mais de um bloco do mesmo nome, um
bloco tem outra diretiva ou outro destino, está escrito numa linha só, ou as
chaves do arquivo não fecham. Se um dos dois blocos recusa, nenhum dos dois é
retirado. Apagar só as linhas que um `grep` mostra deixaria chaves órfãs, e
restaurar o arquivo inteiro do release perderia ajustes locais: use o script.

Se o `docker-compose.yml` da VPS também foi editado à mão para ligar o Caddy a
`adscale_default`, desfaça só essas linhas (o perfil declara a rede), mas
guarde antes uma cópia e, depois, a diferença, que é o que permite voltar sem
perder outros ajustes do arquivo:

```bash
cp -p docker-compose.yml docker-compose.yml.pre-adscale
```

Edite o arquivo, tirando só as linhas do AdScale, e então:

```bash
diff -u docker-compose.yml.pre-adscale docker-compose.yml > docker-compose.yml.desfazer.patch || true
```

(O `diff` sai com 1 quando há diferença; é o esperado.)

**2. Valide e recrie, num único comando encadeado.** A recriação só roda se a
rede existe e a validação termina com `OK`; qualquer falha interrompe a cadeia
antes do `up`. Cole o bloco inteiro:

```bash
sh docker/vps/ensure-adscale-network.sh \
  && sh docker/vps/check-config.sh \
  && files="$(sh docker/vps/resolve.sh files)" \
  && COMPOSE_FILE="$files" docker compose up -d --force-recreate caddy
```

O `resolve.sh` monta o `COMPOSE_FILE` efetivo: o da instalação (do `.env` ou do
shell, por exemplo `docker-compose.yml:docker-compose.gpu.yml`, que continua
valendo) mais `docker-compose.vps.yml`. Por isso a cadeia roda antes de o perfil
estar no `.env` e recria o Caddy com a mesma configuração de CPU ou GPU. Se esse
conjunto incluir `docker-compose.tailscale.yml`, a cadeia recusa antes de criar
rede ou subir qualquer coisa: o Tailscale desliga o Caddy.

O `check-config.sh` roda `caddy validate` no serviço `caddy` com as mesmas
variáveis e montagens da recriação (inclusive de arquivos extras do
`COMPOSE_FILE`, como um volume de certificados), num contêiner descartável, sem
portas e com o armazenamento do Caddy trocado por volumes anônimos: o proxy em
uso não é tocado. Um site referenciando um certificado local que não está
montado, ou um Caddyfile inválido, falha aqui, antes do `up`. Depois ele confere,
em cada produto, a rota do domínio na configuração adaptada: o domínio em uma só
rota, o destino esperado (`decupa:7788`; o do AdScale é `ADSCALE_UPSTREAM`) e os
dois timeouts de 30 minutos nessa mesma rota. Outros sites no Caddyfile, com ou
sem timeouts, não entram na conta. Se falhar, nada foi recriado: corrija e cole
de novo.

**3. Grave o perfil**, para que todo `docker compose` seguinte o use. Primeiro
guarde a linha `COMPOSE_FILE` de agora (o arquivo fica vazio se ela não existe:
é o registro que a volta usa), depois imprima o valor novo e coloque-o no `.env`
da VPS, na linha `COMPOSE_FILE` (troque a linha se ela já existir):

```bash
grep -E '^(export +)?COMPOSE_FILE=' .env > compose-file.pre-adscale || true
sh docker/vps/resolve.sh files
```

A linha fica assim (é conteúdo do arquivo, não um comando; o valor é a saída do
comando acima):

```dotenv
COMPOSE_FILE=docker-compose.yml:docker-compose.vps.yml
```

Até gravá-la, um `docker compose up` sem a variável recriaria o Caddy sem o
AdScale. Com o perfil de GPU, o valor impresso inclui `docker-compose.gpu.yml`.

**4. Confirme:**

```bash
docker compose config | grep -c adscale_default
docker compose ps
```

O primeiro comando deve imprimir um número maior que zero. No `ps`, o `caddy`
precisa estar `running`/`Up` (não reiniciando) e responder pelos dois domínios;
se não estiver, veja a seção a seguir.

### Se a ativação falhar: voltar à configuração anterior

Os passos 1 a 3 mudam arquivos no disco (o `Caddyfile`, talvez o compose e o
`.env`) antes de o proxy ser recriado, então uma falha deixa o disco diferente
do que está no ar. Primeiro veja em que ponto a cadeia do passo 2 parou:

```bash
docker compose ps caddy
```

- **Falhou antes do `up`** (a cadeia terminou com `ERRO:` do `ensure`, da
  validação ou da conferência das rotas, e o `caddy` está `Up` há o mesmo tempo
  de antes): nada foi recriado. O proxy segue no ar com a configuração que já
  tinha carregado (o Caddy não relê o arquivo sozinho), mas ele reiniciaria
  com o disco novo. Corrija a causa e cole o passo 2 de novo, que é o caminho
  normal; ou volte ao disco anterior (A a C abaixo) e pare aqui, sem recriar
  nada.
- **O `up` falhou ou terminou com o proxy ruim** (erro do `docker compose up`, ou
  o `caddy` parado, ausente, reiniciando ou sem responder): o contêiner antigo
  já foi substituído, então o Decupa e o AdScale podem estar fora do ar. Volte
  ao disco anterior (A a C) e recrie com a configuração anterior (D).

Volte só o que mudou, sem restaurar arquivos inteiros (ajustes feitos depois
ficam):

**A. `Caddyfile`:** recoloque o bloco (ou os blocos) retirado no passo 1. O
script usa o `Caddyfile.bloco-removido-<data>` mais recente e recusa, sem
alterar nada, se um desses endereços já existir no arquivo.

```bash
sh docker/vps/restore-manual-block.sh --dry-run
sh docker/vps/restore-manual-block.sh
```

**B. `docker-compose.yml`** (só se você desfez as linhas do AdScale no passo
1): aplique ao contrário a diferença guardada. Com `--dry-run` primeiro, ele
recusa se uma alteração posterior colidir com ela, e então é edição à mão.

```bash
patch --dry-run -R docker-compose.yml < docker-compose.yml.desfazer.patch \
  && patch --no-backup-if-mismatch -R docker-compose.yml < docker-compose.yml.desfazer.patch
```

**C. `.env`** (só se você já gravou o passo 3): tire da linha `COMPOSE_FILE`
só o que a ativação acrescentou, `docker-compose.vps.yml`. **Não reponha a linha
antiga por inteiro nem a apague**: um arquivo posto depois da ativação (um
`late.yml` que liga o Caddy à rede de outro site, por exemplo) sairia junto e o
Caddy seria recriado sem essa rede, sem que `--atual` percebesse. O script compara
o `COMPOSE_FILE` em uso com o que o passo 3 gravou (pelo registro
`compose-file.pre-adscale`), tira só o perfil e mantém as demais entradas e a
ordem delas. A linha só é apagada se não existia antes e o que sobra é a
seleção padrão.

```bash
sh docker/vps/revert-compose-file.sh --dry-run
sh docker/vps/revert-compose-file.sh
```

Se terminar com `PAROU, nada foi alterado` (código 4), o `.env` não foi tocado e
**não se deve recriar o proxy**: a linha não é a que a ativação gravou (ambiente
do shell, comentário na linha, mais de uma linha, o perfil duas vezes) ou, sem o
perfil, o Compose não carrega o que sobra. Edite à mão tirando só
`docker-compose.vps.yml`, confira com `sh docker/vps/resolve.sh atual` e só então
siga para D. Sem o passo 3 gravado, o script diz "nada a reverter".

**Rede:** não remova `adscale_default`. O AdScale pode estar nela, e sem
nenhum contêiner ela é inofensiva; o `ensure-adscale-network.sh` é idempotente.

Se a configuração anterior ligava o Winefolio apenas com `docker network connect`,
declare a rede externa `winefolio_default` e inclua-a nas redes do serviço
`caddy` em um arquivo Compose local mantido em `COMPOSE_FILE` após o passo C.
Confira em `docker compose config` as redes do serviço e o bloco de
`bacofolio.com` no Caddyfile local antes de recriar.

**D. Valide a configuração anterior e só então recrie.** `--atual` valida no
Caddy o que o Compose usa hoje (o `COMPOSE_FILE` do `.env` ou do shell, sem o
perfil da VPS), com as mesmas montagens. Se falhar, nada é recriado. Se o
contêiner antigo ainda está no ar (falha antes do `up`), não há o que recriar:
pare depois da validação. Se ele foi substituído, recrie na mesma cadeia:

```bash
sh docker/vps/check-config.sh --atual
```

```bash
sh docker/vps/revert-compose-file.sh \
  && sh docker/vps/check-config.sh --atual \
  && docker compose up -d --force-recreate caddy
```

(A cadeia repete o C, que não faz nada se já foi feito: se o C parou com
código 4, a recriação também não roda.)

Confirme com `docker compose ps caddy` e pedindo os dois domínios. A
recriação mexe só no `caddy`; o `decupa` e o AdScale não são recriados.

### Origens S3 do AdScale

O perfil pode atender dois hosts HTTPS adicionais no mesmo Caddy. Use a mesma
árvore para `docker-compose.vps.yml` e todos os arquivos de `docker/vps/`.
Instale `docker/vps/Caddyfile` e `docker/vps/adscale-s3.caddy` como arquivos antes
do preflight. Preserve o Caddyfile **local** na raiz, inclusive o Winefolio.

Defina as quatro variáveis juntas no ambiente do Compose do Decupa. Os nomes
abaixo são exclusivos do ensaio interno.

```dotenv
ADSCALE_S3_PRIVATE_HOST=signed.test
ADSCALE_S3_PUBLIC_HOST=assets.test
S3_PRIVATE_BUCKET=private-objects
S3_PUBLIC_BUCKET=public-objects
```

Em produção, os dois nomes devem ser distintos, ter DNS apontando para o
Caddy e permitir emissão e renovação dos certificados HTTPS. Use
`DECUPA_TLS_MODE=auto` e confirme que nenhum cookie da aplicação tem escopo para
esses hosts, inclusive cookies com `Domain` de um domínio pai. O HTTPS com
`DECUPA_TLS_MODE=internal` permite testar antes de publicar o DNS.

No Compose do AdScale, associe ao serviço `seaweed` o alias
`adscale-seaweed-s3` na rede `adscale_default`. Exemplo para um override
aplicado ao Compose do AdScale:

```yaml
services:
  seaweed:
    networks:
      default:
        aliases: [adscale-seaweed-s3]
```

O Caddy usa o alias na porta interna 8333. O endpoint interno da aplicação
continua `http://seaweed:8333`. Configure `S3_BROWSER_ORIGIN` com o HTTPS do host
privado e `S3_PUBLIC_BASE_URL` com o HTTPS do host público seguido pelo bucket
público. Use os mesmos buckets e mantenha `APP_URL` igual à origem HTTPS do
AdScale para CORS. Configure o Inngest e o worker pelo Compose interno. O
`/api/inngest` recebe 404 no host público do app.

O proxy aceita PUT, GET e HEAD pré-assinados para objetos privados e OPTIONS
para o preflight da origem do AdScale. O público aceita GET e HEAD de objetos
do bucket público. O SeaweedFS valida SigV4 e a política de leitura anônima.
O proxy encaminha o caminho, a query pré-assinada, o Host e os cabeçalhos de
conteúdo e Range. Em GET e HEAD nos dois hosts, HTML, XHTML e SVG são entregues como
`attachment` com `X-Content-Type-Options: nosniff`, mesmo quando o
metadado de disposição é inline ou está ausente. Quando o Content-Type é
ausente ou genérico, a extensão HTML, XHTML ou SVG também ativa a proteção.
Outros tipos mantêm a disposição do objeto. Descarta Cookie, Set-Cookie e CORS com credenciais. Use INFO ou
superior e evite ferramentas que registrem a requisição bruta. O Caddy pula o
log de acesso nesses hosts e responde a falhas locais do proxy sem imprimir a
requisição no log de erro em INFO.

Com Decupa, AdScale e Winefolio já no ar, acrescente `--no-deps` ao
`docker compose up` do Caddy no passo 2 e no passo D. Isso restringe a
recriação ao proxy. Após o preflight, confira o upload do navegador, um GET privado assinado, um
GET público com Range, a rejeição de listagem e de acesso externo ao Inngest,
e a saúde de Decupa, AdScale e Winefolio. Repita depois de recriar o Caddy.
Para voltar só os hosts S3, retire as quatro variáveis, rode o preflight e
recrie somente o Caddy. Para desfazer o perfil inteiro, siga A a D acima.
Se o bloco público anterior do AdScale voltar no passo A, mantenha estes
duas linhas dentro do bloco de site antes de validar e recriar no passo D:

```caddyfile
@inngest path /api/inngest /api/inngest/*
respond @inngest 404
```

Na volta, confira os três sites, a rede do Winefolio e o 404 externo de
`/api/inngest`. Alinhe `S3_BROWSER_ORIGIN` e `S3_PUBLIC_BASE_URL` com o estado
do proxy ao reverter.

O ensaio isolado `bash scripts/vps-s3-smoke.sh` usa TLS interno, SeaweedFS e as
versões do AWS SDK fixadas no AdScale #829. O app, Decupa e Winefolio são
representados por ecos HTTP. O aceite de produção deve exercitar o registro
e o worker reais do AdScale.

### Como funciona

- O Caddyfile da VPS importa o Caddyfile base, então o site do Decupa continua
  definido num só lugar. Os modos `auto` e `internal` valem também para o AdScale.
  `ADSCALE_DOMAIN` e `ADSCALE_UPSTREAM` mudam o domínio e o destino (padrões:
  `adscaleapp.com` e `app:3000`).
- O Caddy fica nas redes do Decupa, `adscale_default` e `winefolio_default`. O compose recusa subir
  se `adscale_default` não existe; o script de rede a cria, com os rótulos do
  Compose, e o AdScale a adota depois. Sem o AdScale no ar, o Decupa segue
  normal e o domínio do AdScale responde 502.
- O nome `app` só pode existir em `adscale_default`. Se outra rede ligada ao
  Caddy (por exemplo a de outro app) tiver um serviço `app`, o nome passa a
  resolver para mais de um IP; use então um alias exclusivo em
  `ADSCALE_UPSTREAM`.
- O registro DNS do domínio precisa apontar para a VPS antes de recriar o
  proxy: com `DECUPA_TLS_MODE=auto` o Caddy pede o certificado público.
- Não vale com o perfil Tailscale, que não usa o Caddy.

## Atualização e parada

```bash
docker compose pull caddy
docker compose build --pull decupa
docker compose up -d
docker compose down
```

Com o perfil Tailscale, troque `docker compose pull caddy` por
`docker compose pull tailscale`.

`docker compose down` remove os containers e a rede, mas preserva volumes
nomeados. Faça backup de `decupa-config`, `decupa-projects` e `decupa-media`.

O smoke test reproduzível está em `scripts/docker-smoke.sh`; ele constrói a
variante CPU e exercita todos os pedidos pelo Caddy.

O perfil da VPS (proxy compartilhado com o AdScale) tem o seu em
`scripts/vps-smoke.sh`: roda numa cópia descartável, com um eco no lugar do
Decupa e outro no do AdScale, e exercita o removedor, a cadeia deste documento
(inclusive falhas que a interrompem antes do `up`), a GPU e o Tailscale. Não
está ligado ao CI; rode à mão num motor Docker sem AdScale.

O perfil Tailscale tem o seu em `scripts/tailscale-smoke.sh`: sobe o `decupa` e o
`tailscale` com um Headscale descartável no lugar do control server e pede pela
tailnet a partir de um segundo nó, sem chave real e sem HTTPS.
