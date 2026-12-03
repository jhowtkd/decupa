# ADR 0011: Scripts de setup, start, render e provas

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## assembly-proof

### 0011.1 Prova decodifica o MP4 em 1px RGB por frame

- **Onde:** `scripts/assembly-proof.ts`
- **Contexto:** Render pode concluir com fronteira de composição errada.
- **Decisão:** scripts/assembly-proof.ts: assertFrames() compara total de frames e primeiro frame azul.
- **Consequências:** Verificar só sucesso do render deixa passar fronteiras erradas.

## concat-copy

### 0011.2 Segmentos de teste normalizados como o corte duro do motor

- **Onde:** `scripts/concat-copy.test.ts`
- **Contexto:** A concatenação por cópia só vale para o formato que o motor gera.
- **Decisão:** scripts/concat-copy.test.ts: segment() gera libx264 + AAC 48 kHz estéreo.
- **Consequências:** Fixture diferente prova algo que produção não faz.

### 0011.3 Concat por cópia preserva pacotes; só keyframes iniciais ganham SPS/PPS

- **Onde:** `scripts/concat-copy.test.ts`
- **Contexto:** Precisa provar ausência de reencode.
- **Decisão:** scripts/concat-copy.test.ts compara pacotes da saída com as fontes.
- **Consequências:** Reencode silencioso passaria se só a duração fosse checada.

## credentials-provisioning

### 0011.4 Teste de provisionamento sem segredos

- **Onde:** `scripts/provision-provider.test.ts`
- **Contexto:** O filho não pode herdar segredos nem o HOME real.
- **Decisão:** scripts/provision-provider.test.ts: env com variáveis de sistema do Windows e HOME/USERPROFILE temporários.
- **Consequências:** Herdar o ambiente grava credenciais reais.

## davinci-delivery

### 0011.5 Ponte DaVinci só em POSIX

- **Onde:** `scripts/davinci-delivery.test.ts`
- **Contexto:** Usa fcntl e python3.
- **Decisão:** scripts/davinci-delivery.test.ts: describe.skipIf(win32).
- **Consequências:** Rodar no Windows falha no import.

## segment-cut

### 0011.6 Teste usa o comando do _cut_segment do motor

- **Onde:** `scripts/segment-cut.test.ts`
- **Contexto:** scripts/segment_cut.py reescreve o comando do motor.
- **Decisão:** scripts/segment-cut.test.ts: ENGINE_CMD replica _cut_segment.
- **Consequências:** Se o motor mudar, o teste deve mudar junto.

### 0011.7 Motor falso chama run_proc global

- **Onde:** `scripts/segment-cut.test.ts`
- **Contexto:** segment_cut.install troca engine.run_proc.
- **Decisão:** scripts/segment-cut.test.ts: FAKE_ENGINE._cut_segment chama run_proc do módulo.
- **Consequências:** Chamar outra função faz o teste passar sem provar o wrapper.

## segment-timing

### 0011.8 Cortes acumulam atraso de B-frames/priming

- **Onde:** `scripts/segment-timing.test.ts`
- **Contexto:** Cada corte acrescenta ~23 ms.
- **Decisão:** scripts/segment-timing.test.ts prova que sem start_at_zero a dessincronia passa de 2 quadros.
- **Consequências:** Remover a correção volta a dessincronizar.

## setup-script

### 0011.9 Setup repetível sem alterar ferramentas globais

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Setup reexecutável e sem efeitos colaterais.
- **Decisão:** scripts/setup.mjs não executa ao ser importado.
- **Consequências:** Instalar ferramentas globais quebra o ambiente do usuário.

### 0011.10 installEngine nunca força

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Motor local pode ter alterações.
- **Decisão:** scripts/setup.mjs: installEngine() reporta e preserva motor incompatível.
- **Consequências:** Usar force/reset apaga trabalho.

### 0011.11 Clone do motor em diretório temporário

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Clone incompleto bloquearia retomada.
- **Decisão:** scripts/setup.mjs: clone em mkdtemp e rename.
- **Consequências:** Clonar direto deixa destino quebrado.

### 0011.12 installEngineOrKeep preserva motor modificado

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Setup não pode travar.
- **Decisão:** scripts/setup.mjs: installEngineOrKeep().
- **Consequências:** Tornar fatal impede o setup.

### 0011.13 findNpmCli sem shell

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Instalações variam.
- **Decisão:** scripts/setup.mjs: findNpmCli().
- **Consequências:** Usar shell script quebra no Windows.

### 0011.14 NODE_MIN = 22.12

- **Onde:** `scripts/setup.mjs`
- **Contexto:** Vite 8 e oxlint exigem 22.12.
- **Decisão:** scripts/setup.mjs: NODE_MIN.
- **Consequências:** Divergir de engines confunde o usuário.

### 0011.15 Dependências Python travadas

- **Onde:** `scripts/setup.mjs`
- **Contexto:** requirements.txt só dá faixas.
- **Decisão:** scripts/setup.mjs: installEnginePython().
- **Consequências:** Remover o lock torna o setup não reprodutível.

### 0011.16 Guard de execução via realpath

1. **Decisão:** scripts/setup.mjs e scripts/start.mjs comparam com realpath. (`scripts/setup.mjs`)
   - **Contexto:** Node resolve o módulo via realpath.
   - **Consequências:** Sem realpath o guard falha por symlink.
2. **Decisão:** scripts/start.mjs repete o padrão. (`scripts/start.mjs`)
   - **Contexto:** Node resolve via realpath.
   - **Consequências:** Sem realpath o guard falha.

### 0011.17 Testes comparam com realpath do tmpdir

- **Onde:** `scripts/setup.test.ts`
- **Contexto:** No macOS /var aponta para /private/var.
- **Decisão:** scripts/setup.test.ts usa realRoot.
- **Consequências:** Comparar com o caminho cru falha no macOS.

## start-launcher

### 0011.18 Launcher sem shell e sem flags pagas

- **Onde:** `scripts/start.mjs`
- **Contexto:** Caminhos com espaços e consentimento de custo.
- **Decisão:** scripts/start.mjs: startArgs().
- **Consequências:** Usar shell quebra caminhos.

### 0011.19 sidecarSynced com uv sync --check

- **Onde:** `scripts/start.mjs`
- **Contexto:** uv run --no-sync cria venv vazio em silêncio.
- **Decisão:** scripts/start.mjs: sidecarSynced().
- **Consequências:** Checar só a existência deixa passar venv vazio.

### 0011.20 Launcher checa sidecars antes de subir

- **Onde:** `scripts/start.mjs`
- **Contexto:** Sem isso a falha só aparecia no primeiro vídeo.
- **Decisão:** scripts/start.mjs: main().
- **Consequências:** Remover adia a falha.

### 0011.21 CLI no grupo foreground

- **Onde:** `scripts/start.mjs`
- **Contexto:** O Ctrl+C precisa chegar ao CLI.
- **Decisão:** scripts/start.mjs: spawn sem detached.
- **Consequências:** Usar detached quebra o Ctrl+C.

### 0011.22 Launcher ignora SIGINT

1. **Decisão:** scripts/start.mjs: process.on('SIGINT', noop). (`scripts/start.mjs`)
   - **Contexto:** Repassar entregava dois SIGINT.
   - **Consequências:** Repassar volta a sair com 1.
2. **Decisão:** scripts/start.test.ts: encerraNoSinal(). (`scripts/start.test.ts`)
   - **Contexto:** Repassar fazia o CLI sair com 1.
   - **Consequências:** Mudar o repasse volta a falhar.

### 0011.23 Repasse de SIGTERM/SIGHUP

- **Onde:** `scripts/start.mjs`
- **Contexto:** libuv não implementa SIGHUP no Windows.
- **Decisão:** scripts/start.mjs: forwarded.
- **Consequências:** Repassar SIGHUP no Windows lança ENOSYS.

### 0011.24 Root de teste temporário

- **Onde:** `scripts/start.test.ts`
- **Contexto:** Placeholder em work/ seria executado por enginePython().
- **Decisão:** scripts/start.test.ts: launcherRoot().
- **Consequências:** Escrever em work/ quebra o motor local.

### 0011.25 Ambiente isolado com PATH vazio

- **Onde:** `scripts/start.test.ts`
- **Contexto:** O teste não pode abrir navegador nem ler chaves.
- **Decisão:** scripts/start.test.ts: ambienteIsolado().
- **Consequências:** Herdar PATH abre navegador.

### 0011.26 Launcher detached no teste

- **Onde:** `scripts/start.test.ts`
- **Contexto:** kill(-pid) imita o terminal.
- **Decisão:** scripts/start.test.ts: spawnLauncher().
- **Consequências:** Sem grupo próprio o kill atinge o vitest.

### 0011.27 Teste espera por /healthz

- **Onde:** `scripts/start.test.ts`
- **Contexto:** O projeto vive sob /projects/:id/.
- **Decisão:** scripts/start.test.ts: esperarServidor().
- **Consequências:** Sondar outra rota falha no modo Raiz.

## strip-types-smoke

### 0011.28 Smoke do runtime strip-types

- **Onde:** `scripts/smoke-strip-types.mjs`
- **Contexto:** vitest aceita construções que strip-only recusa.
- **Decisão:** scripts/smoke-strip-types.mjs.
- **Consequências:** Remover deixa o CI verde com CLI quebrado.

## visual-proof

### 0011.29 Subamostragem determinística

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** O ensaio mede rede, não extração.
- **Decisão:** scripts/visual-analysis-proof.ts: sampleFrames().
- **Consequências:** Fabricar timestamps invalida a medição.

### 0011.30 Teto de 60 s por execução

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Trava de custo antes de chamadas.
- **Decisão:** scripts/visual-analysis-proof.ts: SAMPLE_CAP_SECONDS.
- **Consequências:** Remover permite gasto alto.

### 0011.31 Cache na cópia do piloto

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Medição comparável.
- **Decisão:** scripts/visual-analysis-proof.ts: runDescribeArm().
- **Consequências:** Usar cache de produção distorce a medição.

### 0011.32 Spans restritos aos segundos enviados

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** O modelo pode inventar.
- **Decisão:** scripts/visual-analysis-proof.ts: constrainSpansToSampled().
- **Consequências:** Remover marca como observado o que não foi visto.

### 0011.33 Janela com tentativa única

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Medição limpa.
- **Decisão:** scripts/visual-analysis-proof.ts: requestSampledWindow().
- **Consequências:** Reparo distorce custo.

### 0011.34 Sparse sem gravar produção

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Ensaio isolado.
- **Decisão:** scripts/visual-analysis-proof.ts: runSparse().
- **Consequências:** Gravar contamina o projeto.

### 0011.35 Two-pass por incerteza

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Detalhar só janelas incertas.
- **Decisão:** scripts/visual-analysis-proof.ts: runTwoPass().
- **Consequências:** Mudar a regra muda o custo.

### 0011.36 --out precisa ser caminho livre

- **Onde:** `scripts/visual-analysis-proof.ts`
- **Contexto:** Proteger project.json.
- **Decisão:** scripts/visual-analysis-proof.ts: lstat antes de tudo.
- **Consequências:** Sem lstat um link sobrescreve o projeto.

### 0011.37 Até quatro requests por janela

- **Onde:** `scripts/visual-proof-metrics.ts`
- **Contexto:** Reparo JSON e retry.
- **Decisão:** scripts/visual-proof-metrics.ts: estimateCalls().
- **Consequências:** Subestimar engana a autorização.

## davinci-sidecar

### 0011.38 Testes simulam o Resolve e preservam as provas do instalador

- **Onde:** `scripts/davinci-sidecar.test.ts`
- **Contexto:** O helper fala com o Resolve por uma ponte Lua e com o servidor do Decupa por HTTP. O CI não tem Resolve instalado.
- **Decisão:** `scripts/davinci-sidecar.test.ts` chama `scripts/davinci-sidecar-check.py`, que usa servidor falso e pula no Linux os testes do applet e do ffmpeg com VideoToolbox. `scripts/davinci-sidecar-e2e.py` simula a ponte contra um servidor Decupa. O workflow `resolve-windows` exercita o Lua com Resolve simulado e o helper do instalador.
- **Consequências:** O envio de feedback e a integração via instalador são verificáveis no CI sem material real. A homologação no Resolve real continua separada.
