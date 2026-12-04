# ADR 0006: Pipeline de análise, fala e provedores de IA

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## analysis-transports

### 0006.1 Clientes de IA congelados por operação

1. **Decisão:** operationResolver (apps/cli/src/app/analysis-operation.ts) resolve um snapshot de transportes por operação; operações já iniciadas mantêm seus clientes. (`apps/cli/src/app/analysis-operation.ts`)
   - **Contexto:** A configuração de provedor pode mudar pela tela enquanto uma análise roda.
   - **Consequências:** Reler a configuração no meio de uma operação misturaria provedores e chaves numa mesma execução e invalidaria as chaves de cache.
2. **Decisão:** resolveAnalysis (analysis-transports.ts) é capturado uma vez por análise; a próxima análise relê só o arquivo de credenciais. (`apps/cli/src/app/analysis-transports.ts`)
   - **Contexto:** Credenciais podem ser trocadas enquanto uma análise extrai frames ou lê cache.
   - **Consequências:** Reler no meio da análise faria uma mesma análise usar dois modelos e quebraria a modelKey do cache.

### 0006.2 Chaves de API entram nas chaves de cache só como hash

- **Onde:** `apps/cli/src/app/analysis-operation.ts`
- **Contexto:** Tentativas com credenciais diferentes precisam de chaves de cache distintas sem expor a credencial.
- **Decisão:** Em operationResolver, fillerConfigKey/proposalConfigKey são sha256 de [TYPESAFE_API_KEY, DECUPA_TYPESAFE, modelo, modo]; a chave nunca é persistida em claro.
- **Consequências:** Trocar o hash por valores brutos vazaria credenciais para arquivos de cache.

### 0006.3 Resolução de transportes sem rede e erro de chave adiado

- **Onde:** `apps/cli/src/app/analysis-transports.ts`
- **Contexto:** A subida do app não pode falhar nem chamar rede só porque falta uma chave.
- **Decisão:** resolveAppTransports (analysis-transports.ts) apenas resolve configuração; a falta de chave vira erro no textSend da tarefa.
- **Consequências:** Validar a chave na subida bloquearia o primeiro uso, que configura a chave pela tela.

### 0006.4 Provedor de texto inválido falha na subida

- **Onde:** `apps/cli/src/app/analysis-transports.ts`
- **Contexto:** Um valor errado de provedor em env só seria percebido na primeira chamada paga.
- **Decisão:** resolveAssemblyTextProvider é chamado no início de resolveAppTransports e lança antes de qualquer autorização de envio.
- **Consequências:** Mover essa validação para a chamada esconderia erros de configuração até o usuário pagar por uma tentativa.

### 0006.5 Primeira configuração pela tela funciona sem reiniciar

- **Onde:** `apps/cli/src/app/analysis-transports.ts`
- **Contexto:** O usuário configura a chave pela tela depois da subida, quando o cliente de texto já falhou.
- **Decisão:** No textSend de resolveAppTransports, se o cliente não existe, relê só a credencial (loadStored); o env continua o capturado na subida.
- **Consequências:** Reler o env também mudaria o comportamento de processos já configurados por variável.

## cli-shutdown

### 0006.6 killChildren deixa o runtime de fala coerente

- **Onde:** `apps/cli/src/app/speech-runtime.ts`
- **Contexto:** Depois do kill síncrono no exit, chamadas posteriores poderiam usar o cliente morto.
- **Decisão:** `killChildren` em `createServerSpeechRuntime` marca `closed`, limpa o timer e descarta o cliente antes de matar.
- **Consequências:** Sem isso transcrições posteriores reabrem ou usam um processo morto.

## edl-export

### 0006.7 Record e fonte do EDL têm a mesma duração em quadros

- **Onde:** `apps/cli/src/app/edl.test.ts`
- **Contexto:** DaVinci Resolve e Premiere importam o EDL evento a evento; qualquer diferença entre duração de fonte e de record gera buraco ou sobreposição na timeline.
- **Decisão:** `buildEdl` (apps/cli/src/app/edl.ts) calcula a duração em quadros uma vez (round(out×fps) − round(in×fps)) e usa o mesmo valor para avançar o record timecode, encadeando eventos sem buraco.
- **Consequências:** Mudar o arredondamento só de um dos lados quebra a importação na NLE sem erro visível; o teste em edl.test.ts guarda o invariante.

### 0006.8 Origem do clipe via `* FROM CLIP NAME:` no EDL

- **Onde:** `apps/cli/src/app/edl.test.ts`
- **Contexto:** O campo de reel do CMX3600 tem 8 caracteres e `AX` significa sem reel; sem outra indicação a NLE não sabe de que arquivo vieram os cortes.
- **Decisão:** `buildEdl` emite `* FROM CLIP NAME: <sourceName>` logo após cada evento (edl.ts), com `sourceName` padrão igual ao título.
- **Consequências:** Remover a linha faz o EDL abrir, mas o relink de cada corte vira trabalho manual.

### 0006.9 Entrega de cortes em EDL CMX3600

- **Onde:** `apps/cli/src/app/edl.ts`
- **Contexto:** O editor precisa ajustar os cortes na própria NLE; um MP4 renderizado não pode mais ser ajustado.
- **Decisão:** `buildEdl` (edl.ts) gera CMX3600, importável por Premiere e DaVinci sem plugin, com fps inteiros (non-drop) e 29,97 drop-frame; outras taxas fracionárias são recusadas no `probeFps`.
- **Consequências:** Trocar o formato ou aceitar taxas fracionárias não-drop exige outro caminho (OTIO); o timecode drop-frame depende de `framesToDropFrameTimecode`.

### 0006.10 In-points somam o timecode de início da mídia

1. **Decisão:** `buildEdl` recebe `sourceStartFrames` e soma esse valor a todo in/out de fonte (edl.ts); o pipeline obtém o valor via `probeSourceStartSeconds`. (`apps/cli/src/app/edl.ts`)
   - **Contexto:** Câmeras gravam timecode embutido (ex.: 01:00:00:00); a NLE relinka pelo timecode da fonte.
   - **Consequências:** Sem a soma, o relink cai fora da mídia e o clipe fica offline na NLE.
2. **Decisão:** `probeSourceStartSeconds` (pipeline.ts) lê o timecode embutido (0 sem etiqueta) e lança se ilegível. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Material de câmera começa em 01:00:00:00; o EDL da limpeza começava em zero.
   - **Consequências:** Assumir 0 desloca os cortes em silêncio.

### 0006.11 Frame rate fracionário é recusado no EDL

1. **Decisão:** `probeFps` (pipeline.ts) estoura em taxas fracionárias, aceita 29,97 só com `allowDropFrame`, e sugere OTIO para outras taxas racionais. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** Timecode non-drop sobre 29,97 deriva e só aparece no fim da timeline.
   - **Consequências:** Aceitar em silêncio gera EDL dessincronizado.
2. **Decisão:** `probeFps` (pipeline.ts) nomeia o OTIO na mensagem de erro para 23,98 e similares. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** OTIO aceita qualquer taxa racional; o EDL não.
   - **Consequências:** Sem a dica o usuário fica sem saída.
3. **Decisão:** `probeFps` (pipeline.ts) estoura em taxas fracionárias salvo drop-frame permitido. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Timecode non-drop sobre 29,97 deriva e só aparece no fim.
   - **Consequências:** Aceitar gera EDL dessincronizado.

### 0006.12 Taxa média quando r_frame_rate é absurdo

1. **Decisão:** `probeFps` (pipeline.ts) e o probe da montagem caem para `avg_frame_rate` e não convertem 0/0 em NaN. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** Celulares com VFR devolvem `r_frame_rate` 90000/1.
   - **Consequências:** Usar r_frame_rate gera EDL inválido.
2. **Decisão:** `probeFps` (pipeline.ts) cai para `avg_frame_rate` e não converte 0/0 em NaN. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Celulares com VFR devolvem `r_frame_rate` 90000/1.
   - **Consequências:** Usar r_frame_rate gera EDL inválido.

## engine-invocation

### 0006.13 Motor invocado por caminho absoluto e diretório por job

1. **Decisão:** pipeline.ts passa `CLAUDE_PROJECT_DIR=job.workDir` (`envFor`) em toda chamada e invoca motor, wrapper e sidecars por caminho absoluto a partir de `REPO_ROOT`. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** O motor grava `out/` e `.video_agent/` no cwd ou em CLAUDE_PROJECT_DIR; o SKILL manda rodar de dentro de work/<trabalho>.
   - **Consequências:** Sem isso dois vídeos se sobrescrevem e caminhos relativos viram ENOENT de Python incompreensível.
2. **Decisão:** `envFor` (pipeline.ts) passa `CLAUDE_PROJECT_DIR=job.workDir` em toda chamada. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** O motor grava `out/` e `.video_agent/` no cwd ou em CLAUDE_PROJECT_DIR.
   - **Consequências:** Sem isso dois vídeos se sobrescrevem.
3. **Decisão:** `REPO_ROOT` (pipeline.ts) deriva da posição do arquivo e todos os scripts são chamados por caminho absoluto, como em packages/transcript. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** O cwd do processo não é nosso: o SKILL manda rodar de dentro de work/<trabalho>.
   - **Consequências:** Caminho relativo vira ENOENT confuso.

### 0006.14 condense-prep reentra pelo próprio Node

1. **Decisão:** pipeline.ts chama `process.execPath --experimental-strip-types <REPO_ROOT>/apps/cli/src/index.ts condense-prep` com cwd na raiz do repo. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** Subprocesso pnpm acrescenta um binário ao PATH e um processo à árvore que o cancelamento precisa alcançar.
   - **Consequências:** Voltar ao pnpm exige pnpm no PATH e pode deixar processos vivos após cancelar.
2. **Decisão:** pipeline.ts chama `process.execPath --experimental-strip-types .../index.ts condense-prep`. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Subprocesso pnpm acrescenta um binário ao PATH e um processo à árvore que o cancelamento precisa alcançar.
   - **Consequências:** Voltar ao pnpm deixa processos fora do alcance do cancelar.

### 0006.15 index do motor roda com --no-visual-survey

- **Onde:** `apps/cli/src/app/pipeline.test.ts`
- **Contexto:** O survey do motor (cena, contact sheet, movimento) é distinto do sidecar visual_index.py e Limpeza/Montagem passam pelo mesmo runIngest.
- **Decisão:** pipeline.ts chama `condense.py index ... --no-visual-survey`.
- **Consequências:** Ligar o survey duplica trabalho visual caro.

## engine-setup

### 0006.16 Teste do motor usa a instalação real

- **Onde:** `apps/cli/src/app/pipeline-fillers-engine.test.ts`
- **Contexto:** O suporte a drop_filler_spans depende de um patch local no motor pinado.
- **Decisão:** pipeline-fillers-engine.test.ts instala o motor com `installEngine` (scripts/setup.mjs) em vez de fixture.
- **Consequências:** Trocar por fixture deixa de detectar perda do patch.

### 0006.17 Preflight confere o patch PT-BR do motor

1. **Decisão:** `enginePatchError` (pipeline.ts) lê `condense_lang.py` e exige a pontuação e `FILLERS_SOFT_PT`; ilegível também falha. O preflight e o `decupa doctor` usam a função. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** O motor upstream não tem o ponto ASCII em `_TERMINAL_PUNCT` nem os léxicos PT-BR; o gold roda sobre índice congelado e não detecta a regressão.
   - **Consequências:** Sem a checagem, um clone novo do motor degrada o corte sem erro e a suíte segue verde.
2. **Decisão:** `enginePatchError` (pipeline.ts) falha quando não consegue ler o arquivo (fail closed). (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** O motor upstream não tem o ponto ASCII em `_TERMINAL_PUNCT` nem os léxicos PT-BR; o gold roda sobre índice congelado e não detecta a regressão.
   - **Consequências:** Tratar ilegível como ok deixa passar o motor degradado.
3. **Decisão:** `enginePatchError` (pipeline.ts) exige também `FILLERS_SOFT_PT`. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** O patch tem ~110 linhas; restaurar só a pontuação ainda deixa o motor no léxico inglês.
   - **Consequências:** Conferir só a pontuação deixa 'né'/'tipo'/'tá' fora dos soft fillers.
4. **Decisão:** `enginePatchError` (pipeline.ts) confere o patch no runtime, não num teste. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Sem o ponto ASCII em `_TERMINAL_PUNCT`, 37 de 42 unidades viram frase inacabada e o corte muda; o gold roda sobre índice congelado.
   - **Consequências:** Mover para teste deixa a produção degradar com suíte verde.
5. **Decisão:** `enginePatchError` (pipeline.ts) exige `FILLERS_SOFT_PT`. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Sem os léxicos o motor roda o caminho inglês mesmo com a pontuação certa, sem erro visível.
   - **Consequências:** Sem a checagem o corte piora em silêncio.

### 0006.18 Patch local do motor instalado pelo setup

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** O suporte a drop_filler_spans vem de scripts/engine/local-engine.patch.
- **Decisão:** `engineSupportsFillerSpans` (pipeline.ts) só detecta; o setup aplica o patch e avisa quando um motor preservado não o tem.
- **Consequências:** Aplicar o patch em runtime mistura responsabilidades e mascara instalações velhas.

## heavy-work-queue

### 0006.19 Fila de trabalho pesado global, cache por Projeto

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** O cache por conteúdo da fala e a fila global têm papéis distintos.
- **Decisão:** Em `runIngest` (pipeline.ts) a etapa roda dentro de `runHeavy` (fila global) e a transcrição usa `speech.coordinator` (cache do Projeto).
- **Consequências:** Misturar os dois memoriza globalmente ou perde o cache.

## keeplist

### 0006.20 Keep-list validado antes de virar argumento

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Cada faixa vira argumento próprio do `condense.py`; texto livre poderia injetar opções como `--drop-fillers`.
- **Decisão:** `keepListError` (pipeline.ts) exige `u\d+(-u\d+)?` em cada faixa antes de chamar o motor.
- **Consequências:** Sem a validação opções arbitrárias chegam ao argparse do motor.

## llm-providers

### 0006.21 Prompts em modo json_object pedem JSON por escrito

- **Onde:** `apps/cli/src/app/openai-json-mode.test.ts`
- **Contexto:** A OpenAI recusa com 400 pedidos json_object cujas mensagens não contêm 'json'.
- **Decisão:** O perfil openai-reasoning-none/medium sempre manda `response_format: json_object`; todo prompt que passa por ele cita JSON, e openai-json-mode.test.ts simula a recusa.
- **Consequências:** Um prompt novo sem 'json' falha em produção com 400.

## pipeline

### 0006.22 Triagem chamada como biblioteca

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Triagem e pipeline estão no mesmo repo.
- **Decisão:** pipeline.ts importa `runTriage` de ../triage.ts; o contrato é a assinatura TypeScript, não regex sobre stdout.
- **Consequências:** Voltar a subprocesso reintroduz parsing frágil de stdout.

## pipeline-ingest

### 0006.23 Índice visual só na Limpeza

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** A revisão da Limpeza usa o índice MediaPipe; a montagem nunca lê `visual_index.json` e o passo custa ~113 s.
- **Decisão:** `IngestOptions.visual` (pipeline.ts) é ligado por padrão; a montagem passa `visual: false`.
- **Consequências:** Ligar na montagem atrasa a transcrição na tela sem benefício.

### 0006.24 Só a decodificação do proxy visual vai para hardware

1. **Decisão:** `visualProxyArgs` (pipeline.ts) usa `-hwaccel videotoolbox` só na decodificação (padrão no macOS) e libx264 no encode; falha refaz em software, exceto se cancelado. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Codificar com h264_videotoolbox mudava as marcações do MediaPipe; decodificar em hardware mantém o índice e é ~40% mais rápido.
   - **Consequências:** Codificar em hardware altera o índice visual.
2. **Decisão:** `visualProxyArgs` (pipeline.ts) usa `-hwaccel videotoolbox` só na entrada e codifica com libx264 crf 32. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Codificar com h264_videotoolbox mudava 8 de 43 unidades do MediaPipe; decodificar em hardware dá o mesmo índice e é 40% mais rápido.
   - **Consequências:** Codificar em hardware altera as marcações visuais.

### 0006.25 Transcrição vazia na Limpeza é erro e não fica em cache

1. **Decisão:** Com `requireSpeech` (pipeline.ts) transcrição vazia lança `NO_SPEECH_MESSAGE`, não grava `transcript.json` nem cache, e a chave ganha o sufixo `TASK_ID_SPEECH_SUFFIX`; sem a opção, grava índice vazio. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Sem fala não há o que limpar e um vazio em cache se repetiria; na montagem fonte de apoio sem fala é válida.
   - **Consequências:** Guardar o vazio faria cada abertura repetir o erro sem retranscrever.
2. **Decisão:** A chave usa `transcriptTaskId` + `TASK_ID_SPEECH_SUFFIX` quando `requireSpeech` (pipeline.ts). (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Um vazio registrado como concluído por versão anterior venceria a exigência de fala.
   - **Consequências:** Sem o sufixo, o worker nunca é chamado de novo.
3. **Decisão:** Com `requireSpeech`, `runIngest` (pipeline.ts) apaga o transcript vazio e lança `NO_SPEECH_MESSAGE`. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Um `transcript.json` vazio pode vir do CLI de processo único ou de sessão antiga.
   - **Consequências:** Mantê-lo repete o erro sem retranscrever.
4. **Decisão:** Sem `requireSpeech`, `runIngest` (pipeline.ts) grava índice de fala vazio e segue. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Na montagem, fontes de apoio podem não ter fala.
   - **Consequências:** Recusar quebraria montagens com B-roll.

### 0006.26 Derivados publicados via .partial e rename

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Um ffmpeg interrompido deixava um MP4 válido e curto no nome final, reutilizado para sempre.
- **Decisão:** Proxies e derivados (pipeline.ts: `publishPartial`, proxy visual, proxy de triagem, proxy de áudio) são gravados em `*.partial.mp4` e publicados por rename; encoder que não grava nada não publica.
- **Consequências:** Escrever direto no destino reintroduz derivados truncados reaproveitados indefinidamente.

### 0006.27 Chave da transcrição por metadados do conteúdo

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Só o caminho devolveria a transcrição de um arquivo trocado; hashear dezenas de GB é caro.
- **Decisão:** `transcriptTaskId` (pipeline.ts) combina caminho, tamanho, mtime, modelo e idioma.
- **Consequências:** Usar só o caminho reaproveita transcrição errada; hashear o arquivo torna o ingest lento.

### 0006.28 transcript.json é o cache da transcrição

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** A spec promete que re-rodar não re-transcreve.
- **Decisão:** `runIngest` (pipeline.ts) pula a transcrição se `transcript.json` existe.
- **Consequências:** Remover a checagem retranscreve a cada execução.

### 0006.29 Índice visual é opcional

1. **Decisão:** `runVisualIndex` (pipeline.ts) devolve aviso em falha (sidecar ausente, venv dessincronizado, ffmpeg) e só lança em cancelamento. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** O keep-list mecânico funciona sem as flags visuais.
   - **Consequências:** Lançar em falha do visual derruba jobs por um passo opcional.
2. **Decisão:** `runVisualIndex` (pipeline.ts) chama `assertSidecarSynced` antes de gerar proxy e transforma a falha em aviso. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** O keep-list mecânico funciona sem as flags visuais.
   - **Consequências:** Sem a checagem o uv cria `.venv` vazio e o proxy é gerado à toa.

## pipeline-plan

### 0006.30 Replan serializado

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Dois planos em paralelo sobrescrevem o mesmo `condense_plan.json`.
- **Decisão:** O replan passa por fila de uma execução; `FakeExecutor.maxConcurrent` (pipeline.ts) prova nos testes.
- **Consequências:** Paralelizar corrompe o plano.

## pipeline-preflight

### 0006.31 Preflight confere o venv do sidecar

- **Onde:** `apps/cli/src/app/pipeline-sidecar.test.ts`
- **Contexto:** Com `uv run --no-sync`, um venv não sincronizado só falha na etapa com ModuleNotFoundError.
- **Decisão:** O preflight do pipeline roda `uv sync --check` no sidecar antes de iniciar.
- **Consequências:** Sem a checagem, o erro aparece tarde e sem ligação com o setup.

### 0006.32 Sidecars rodam com uv --no-sync e preflight confere o venv

1. **Decisão:** Sidecars (visual_index.py, transcribe.py) rodam com `uv run --no-sync`; `assertSidecarSynced` (pipeline.ts) roda `uv sync --check` antes, salvo sidecars listados em `SIDECAR_FUNCTIONAL_IMPORTS` sob `DECUPA_SIDECAR_CHECK=functional`, validados por import. (`apps/cli/src/app/pipeline.test.ts`)
   - **Contexto:** `uv run` sem `--no-sync` cria/sincroniza um `.venv` em silêncio; com `--no-sync` um venv ausente só falha na etapa com ModuleNotFoundError.
   - **Consequências:** Tirar `--no-sync` instala/cria venvs em runtime; tirar a checagem gera falhas tardias sem ligação com o setup.
2. **Decisão:** `assertSidecarSynced` (pipeline.ts) roda `uv sync --check`, que compara sem criar nem alterar. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** `uv run --no-sync` não instala nada; venv ausente gera ModuleNotFoundError tardio.
   - **Consequências:** Sem a checagem as falhas aparecem tarde e sem ligação com o setup.

### 0006.33 Sidecar de fala validado por import na imagem CPU

1. **Decisão:** `SIDECAR_FUNCTIONAL_IMPORTS` (pipeline.ts) mapeia `fala` → `whisperx`; com `DECUPA_SIDECAR_CHECK=functional` (Dockerfile) a checagem é por import. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Na imagem Docker CPU o torch CUDA é trocado por CPU, deixando o venv da fala intencionalmente fora do uv.lock.
   - **Consequências:** Usar `uv sync --check` na imagem CPU recusaria o sidecar válido.
2. **Decisão:** Com `DECUPA_SIDECAR_CHECK=functional`, `assertSidecarSynced` (pipeline.ts) só testa o import. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Na imagem Docker o build já falha se os imports não resolvem.
   - **Consequências:** Usar a checagem por lock na imagem recusaria o venv modificado.

### 0006.34 Preflight antes do job

1. **Decisão:** `preflight` (pipeline.ts) confere vídeo legível, ffmpeg/ffprobe, uv, sidecar de fala e patch do motor antes do job. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Falta de binário só apareceria minutos depois como stdout truncado.
   - **Consequências:** Sem o preflight erros chegam tarde e opacos.
2. **Decisão:** `preflight` (pipeline.ts) confere `uv` e `services/speech/transcribe.py`. (`apps/cli/src/app/pipeline.ts`)
   - **Contexto:** Há dois modos de fala: CLI de processo único e worker residente no mesmo diretório.
   - **Consequências:** Conferir só o worker deixaria o CLI quebrado.

## pipeline-process

### 0006.35 Encerramento confiável da árvore de processos

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** WhisperX e ffmpeg rodam minutos e podem ignorar SIGTERM; `process.exit` mata timers pendentes.
- **Decisão:** `SpawnExecutor` (pipeline.ts) rastreia filhos em `running` e grupos em `terminating`; `terminateAll` manda SIGTERM sincronamente e espera os grupos com SIGKILL após `graceMs`; `killNow` mata sincronamente no `exit`; no POSIX os filhos são `detached` para matar o grupo, no Windows usa taskkill /T.
- **Consequências:** Remover a contabilidade deixa filhos órfãos que ignoram SIGTERM vivos após cancelar ou sair.

### 0006.36 Saída de processo lida por linha completa

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Chunks de stdout/stderr podem partir uma linha ao meio.
- **Decisão:** `SpawnExecutor.run` (pipeline.ts) mantém resto por stream e só emite `onLine` com linhas completas.
- **Consequências:** Emitir chunks crus mostra meia barra de progresso.

### 0006.37 Teto de retenção só no stderr

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** ffmpeg/WhisperX logam muito no stderr e o motivo do erro fica no fim; o stdout do visual_index vira JSON consumido depois.
- **Decisão:** `SpawnExecutor.run` (pipeline.ts) mantém só a cauda de `STDERR_TAIL_LIMIT` no stderr e não limita o stdout.
- **Consequências:** Limitar o stdout corrompe o visual_index.json.

### 0006.38 Erro de spawn vira código de saída

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** O preflight mapeia código != 0 para mensagens de PATH.
- **Decisão:** `SpawnExecutor.run` (pipeline.ts) resolve `{ code: 1 }` no evento `error` em vez de rejeitar.
- **Consequências:** Rejeitar faria ENOENT cair como erro genérico.

### 0006.39 Cancelamento não é falha de etapa

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Matar um processo pelo cancelar faz a etapa sair com código != 0.
- **Decisão:** Em pipeline.ts, `must`, `runVisualIndex` e o fallback de hardware chamam `throwIfAborted` antes de tratar o código de saída; ffmpeg morto pelo cancelar não é relançado em software.
- **Consequências:** Tratar como falha mostra erro a quem cancelou ou relança trabalho de minutos.

### 0006.40 Todo filho recebe o signal da operação

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** `begin()` da montagem só aborta a operação anterior; não mata tudo.
- **Decisão:** Toda chamada `exec.run` do ingest (pipeline.ts) recebe o `abort` combinado.
- **Consequências:** Sem o signal, `index`/`condense-prep` seguem rodando após cancelar.

## pipeline-proxy

### 0006.41 Proxies preservam aspecto sem letterbox

- **Onde:** `apps/cli/src/app/pipeline-proxy.test.ts`
- **Contexto:** `services/vision/visual_index.py` usa coordenadas normalizadas do MediaPipe e aceita qualquer dimensão.
- **Decisão:** Proxies usam `force_original_aspect_ratio=decrease` sem pad, com teto 270×480 (triagem) e 540×960 (visual) (pipeline.ts, triage.ts; docs/superpowers/specs/ice3-05-proxy-aspect.md).
- **Consequências:** Introduzir letterbox muda as coordenadas normalizadas do índice visual.

### 0006.42 Triagem envia proxy reduzido, nunca o original

- **Onde:** `apps/cli/src/app/pipeline.test.ts`
- **Contexto:** Enviar o original em base64 estoura o limite do provedor (11,2 MB viram 14,9 MB) e volta como erro genérico.
- **Decisão:** `makeTriageProxy` (pipeline.ts) gera proxy a 1 fps, teto 270×480.
- **Consequências:** Mandar o original quebra a triagem com erro opaco.

### 0006.43 Proxy de áudio para a revisão

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** Tocar o original obrigava o navegador a baixar e decodificar o vídeo inteiro (2,7 GB de HEVC 10-bit) para ouvir um trecho.
- **Decisão:** `ensureAudioProxy` (pipeline.ts) gera AAC 128 kb/s no mesmo zero da fonte, com publicação atômica; sem áudio ou com falha, a página usa o original.
- **Consequências:** Tirar o proxy torna o ouvir lento e pesado.

### 0006.44 Proxy de triagem gerado no pipeline

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** O trabalho de gerar proxy precisa ser testável via Executor e visível.
- **Decisão:** `runTriage` (pipeline.ts) gera o proxy com `makeTriageProxy` e o passa à biblioteca, que decide o resto (`ensureLightVideo`).
- **Consequências:** Mover para dentro da biblioteca esconde o trabalho dos testes.

## provider-credentials

### 0006.45 Credenciais: só chave OpenAI/Jev, validadas antes de gravar

1. **Decisão:** `readProviderBody` limita a 16 KiB e exige JSON; `validateProvider` (provider-setup.ts) aceita só `openaiApiKey`, `typesafe`, `typesafeApiKey`; `optionalProviderKey` rejeita erro de colagem (20–400 chars, sem espaços/controles) sem verificar conta nem ecoar a chave. (`apps/cli/src/app/provider-body.ts`)
   - **Contexto:** As telas de chave recebem segredos e não devem aceitar provedor, modelo ou endpoint.
   - **Consequências:** Aceitar campos extras reabre a escolha de provedor/endpoint; ecoar a chave a vaza na resposta.
2. **Decisão:** `validateProvider` (provider-setup.ts) recusa qualquer campo além de `openaiApiKey`, `typesafe`, `typesafeApiKey`. (`apps/cli/src/app/provider-setup.ts`)
   - **Contexto:** Provedores antigos (Z.ai, Gemini, endpoint próprio) foram removidos.
   - **Consequências:** Aceitar campos extras reabre escolha de provedor/modelo/endpoint.
3. **Decisão:** `optionalProviderKey` (provider-validation.ts) só checa formato (20–400 chars, sem espaço/controle) e nunca devolve o valor. (`apps/cli/src/app/provider-validation.ts`)
   - **Contexto:** Validar contra a conta exigiria chamada paga e poderia vazar a chave em erros.
   - **Consequências:** Ecoar ou verificar na conta vaza a chave ou gera custo.

### 0006.46 Consentimento do Jev explícito

- **Onde:** `apps/cli/src/app/provider-setup.ts`
- **Contexto:** O consentimento do Jev não deve valer para uma chave futura informada depois.
- **Decisão:** `validateProvider` (provider-setup.ts) só grava `typesafe: true` quando há chave, e `false` quando desligado explicitamente.
- **Consequências:** Gravar consentimento com formulário vazio ativa o Jev sem decisão do usuário.

### 0006.47 App abre sem chave; 428 só nas rotas de IA

- **Onde:** `apps/cli/src/app/provider-setup.ts`
- **Contexto:** O uso local (ingestão, transcrição, edição) não precisa de chave da OpenAI.
- **Decisão:** Sem chave o app abre; `providerSetup` (provider-setup.ts) só trata a primeira configuração, nunca devolve a chave nem chama o provedor; as rotas de IA (triagem, propostas) respondem 428.
- **Consequências:** Voltar a uma barreira global bloqueia o uso local sem chave.

### 0006.48 POST /provider só faz a primeira configuração

- **Onde:** `apps/cli/src/app/provider-setup.ts`
- **Contexto:** Sobrescrever uma chave existente pela rota antiga seria silencioso.
- **Decisão:** `providerSetup` (provider-setup.ts) responde 409 se já há chave da OpenAI; arquivo de outro provedor conta como sem chave.
- **Consequências:** Permitir sobrescrita troca a chave sem passar pela tela de Configurações.

### 0006.49 Gravação de credenciais serializada por diretório

1. **Decisão:** `saveProviderFields` (provider-store.ts) encadeia gravações por diretório e relê o arquivo dentro da vez antes de mesclar. (`apps/cli/src/app/provider-store.ts`)
   - **Contexto:** As seções OpenAI e Jev salvam campos diferentes do mesmo arquivo, possivelmente ao mesmo tempo.
   - **Consequências:** Ler fora da fila perde campos da outra seção.
2. **Decisão:** `saveProviderFields` (provider-store.ts) usa `readCredentials`, que descarta campos antigos, e cria o arquivo na primeira gravação. (`apps/cli/src/app/provider-store.ts`)
   - **Contexto:** Arquivos antigos podem ter campos de provedores removidos.
   - **Consequências:** Mesclar o arquivo cru regrava segredos de provedores antigos.
3. **Decisão:** A checagem de `assemblyTextProvider` roda dentro do `check` de `saveProviderFields` (provider-visual.ts). (`apps/cli/src/app/provider-visual.ts`)
   - **Contexto:** Uma remoção de chave concorrente não pode autorizar o provedor Sol.
   - **Consequências:** Checar fora da fila permite ativar Sol sem chave.

### 0006.50 Estado das chaves sem segredo

- **Onde:** `apps/cli/src/app/provider-visual.ts`
- **Contexto:** A tela precisa saber o que o transporte usaria sem expor chaves nem gastar chamadas.
- **Decisão:** `keyProviderState` (provider-visual.ts) usa a mesma resolução do transporte (`resolveOpenAi`, `resolveTypeSafe`) sem criar cliente.
- **Consequências:** Divergir da resolução do transporte mostra estado falso.

### 0006.51 Rotas de Configurações exigem Origin

- **Onde:** `apps/cli/src/app/provider-visual.ts`
- **Contexto:** As rotas novas de /settings são usadas só pela tela; a API antiga atende clientes locais.
- **Decisão:** `providerVisual` (provider-visual.ts) responde 403 a métodos não-GET em `/settings*` sem header Origin.
- **Consequências:** Remover a exigência abre CSRF/escrita por clientes não-navegador nas rotas novas.

## server-lifecycle

### 0006.52 Worker de fala fechado de forma síncrona no encerramento

- **Onde:** `apps/cli/src/app/close-speech.test.ts`
- **Contexto:** No Node, o handler de 'exit' só executa código síncrono; nada depois de um await roda.
- **Decisão:** close() do app chama closeSpeech antes do primeiro await (coberto por apps/cli/src/app/close-speech.test.ts).
- **Consequências:** Mover o closeSpeech para depois de um await deixa o worker residente vivo ao sair.

## settings-ui

### 0006.53 Configurações usam só os tokens da bancada

- **Onde:** `apps/cli/src/app/provider-visual.ts`
- **Contexto:** O CSS da bancada tem tokens e estilos; só os tokens servem às Configurações.
- **Decisão:** `settingsTokens` (provider-visual.ts) corta o CSS no marcador `/* == base == */` e lança se ele faltar.
- **Consequências:** Sem o marcador, estilos da bancada vazariam para Configurações.

## speech-runtime

### 0006.54 Executor de conferência separado dos filhos do worker

- **Onde:** `apps/cli/src/app/speech-runtime.ts`
- **Contexto:** Conferir o ambiente do sidecar não deve misturar-se aos filhos que o shutdown mata.
- **Decisão:** `SpeechRuntimeOptions.syncExecutor` só confere o ambiente; os filhos do worker pertencem ao `SpawnExecutor` interno.
- **Consequências:** Usar o mesmo executor mistura ciclos de vida e quebra o kill no exit.

### 0006.55 Fala em CPU por padrão, CUDA só explícito

- **Onde:** `apps/cli/src/app/speech-runtime.ts`
- **Contexto:** Nem toda máquina tem GPU; o perfil de GPU define DECUPA_SPEECH_DEVICE=cuda.
- **Decisão:** `speechDevice` devolve cpu por padrão, aceita só cpu/cuda e o worker cai para CPU com aviso se não houver placa.
- **Consequências:** Assumir CUDA quebra máquinas sem GPU.

### 0006.56 Worker de fala por servidor, cache de transcrição por Projeto

- **Onde:** `apps/cli/src/app/speech-runtime.ts`
- **Contexto:** O processo Python é caro; o cache de transcrição não pode vazar entre pastas.
- **Decisão:** `createServerSpeechRuntime` mantém um worker por servidor, enquanto o coordinator da transcrição é criado por Projeto.
- **Consequências:** Compartilhar o coordinator faz uma Mídia de uma pasta reutilizar transcrição de outra.

### 0006.57 Worker residente confere o venv e só cacheia sucesso

- **Onde:** `apps/cli/src/app/speech-worker.test.ts`
- **Contexto:** A Montagem não passa pelo preflight da Limpeza.
- **Decisão:** `speech.worker` roda `uv sync` antes de transcrever e só memoriza sucesso.
- **Consequências:** Cachear falha deixa o worker quebrado até reiniciar; pular a conferência falha na Montagem.

## srt-export

### 0006.58 Legenda remapeada na timeline do corte

- **Onde:** `apps/cli/src/app/srt.ts`
- **Contexto:** O corte remove tempo entre clipes; tempos da fonte dessincronizam nos pontos de corte.
- **Decisão:** `buildSrt` (apps/cli/src/app/srt.ts) desloca as palavras do WhisperX de cada clipe para a timeline de saída.
- **Consequências:** Usar tempos da fonte gera legendas fora de sincronia.

## test-harness

### 0006.59 Shebang com node absoluto nos fakes de PATH

- **Onde:** `apps/cli/src/app/speech-worker.test.ts`
- **Contexto:** O PATH do teste contém só o fake, então `/usr/bin/env node` não acharia o node.
- **Decisão:** Os fakes em speech-worker.test.ts usam `#!${process.execPath}`.
- **Consequências:** Usar env node faz o teste falhar por ambiente.

## triage-preview

### 0006.60 Telemetria editorial resume a sugestão numa linha

- **Onde:** `apps/cli/src/app/stats.ts`
- **Contexto:** A tela de Limpeza é de leitura; o corte final é da pessoa, não da triagem.
- **Decisão:** `editorialStats` (apps/cli/src/app/stats.ts) soma o que a triagem sugeriu cortar e é apresentada como uma linha, nunca como dashboard.
- **Consequências:** Apresentar como corte final ou dashboard engana o usuário e tira o foco da leitura.

## ts-runtime

### 0006.61 Sem parameter properties em código executado por strip-types

- **Onde:** `apps/cli/src/app/pipeline.ts`
- **Contexto:** `node --experimental-strip-types` recusa `constructor(private x)`; o vitest transpila e não acusa.
- **Decisão:** Classes executadas pela CLI (ex.: `FakeExecutor` em pipeline.ts) declaram campos explícitos.
- **Consequências:** Usar parameter properties deixa a suíte verde e `decupa limpar` morre no import.

## ui-dom-safety

### 0006.62 Aviso de provedor injetado só com texto fixo

- **Onde:** `apps/cli/src/app/provider-visual.ts`
- **Contexto:** `withVisualNotice` interpola o aviso direto no HTML.
- **Decisão:** `withVisualNotice` (provider-visual.ts) só recebe textos fixos de `keyProviderState`, nunca mensagens de trabalho.
- **Consequências:** Passar texto vindo de usuário/provedor abre XSS.

## visual-notice

### 0006.63 Aviso visual mantém o estado inicial na desconexão

- **Onde:** `apps/cli/src/app/visual-notice.js`
- **Contexto:** O aviso inicial vem do servidor e continua válido se o refresh falhar.
- **Decisão:** `refreshVisualNotice` (apps/cli/src/app/visual-notice.js) ignora erro de rede e mantém o banner atual.
- **Consequências:** Limpar o banner em erro esconde o aviso durante desconexões.

## voice-reference

### 0006.64 Voz isolada é referência de análise, nunca saída

- **Onde:** `apps/cli/src/app/pipeline.ts`, `scripts/condense.py`
- **Contexto:** Ruído e música escondem as pausas: o motor não acha silêncio, fecha cortes por aritmética e o fim das palavras não é aparado. A voz isolada resolve a leitura, mas é áudio processado e não pode chegar ao que a pessoa ouve.
- **Decisão:** `runIngest` (pipeline.ts) prepara a referência antes da transcrição e só três leituras a usam: o `detectSilence` que apara o fim das palavras e, no motor, `measure_loudness` e `detect_pauses` de `index` e `plan`, redirecionados por `_use_voice_reference` (condense.py) quando `cutAnalysisEnvFor` passa `DECUPA_CONDENSE_VOICE_REFERENCE`. ASR, alinhamento, snaps da Montagem, prévia, render e pacote leem a mídia original.
- **Consequências:** Entregar a referência a outro leitor põe áudio processado na saída. Redirecionar por patch do motor cria mais um patch para manter; o wrapper já é o ponto versionado. Sem o arquivo da referência, o wrapper para com erro em vez de medir o original, porque misturar as duas leituras no mesmo trabalho desloca os cortes.
- **Falhas locais:** Se o FLAC não puder ser medido antes do índice, a transcrição mede as pausas no original e registra `local-failure`; índice e plano passam a ler a mesma fonte. Se a conversão da resposta para FLAC falhar, o Decupa só nessa situação tenta decodificar o áudio recebido sem gravar saída: se ele decodificar, a falha é local, não da ElevenLabs. Esse diagnóstico não faz outra chamada ao serviço.

### 0006.65 Envio do áudio exige autorização do usuário, além da chave

- **Onde:** `packages/triage/src/company-credentials.ts`, `packages/triage/src/analysis-credentials.ts`
- **Contexto:** A etapa roda dentro da transcrição automática, sem um clique por operação onde pedir confirmação. O envio manda o áudio inteiro a um terceiro e cobra por minuto.
- **Decisão:** `resolveVoiceIsolation` (company-credentials.ts) só habilita com chave e com `voiceIsolation: true` salvo ou `DECUPA_VOICE_ISOLATION` exatamente `1`; outro valor não vazio nega. Variável vazia conta como ausente, como em `resolveTypeSafe`, porque o Compose e a suíte passam variáveis não definidas como vazias, e aí vale a escolha salva pelo usuário. `readAnalysisCredentials` (analysis-credentials.ts) aceita do projeto apenas `voiceIsolation: false`.
- **Consequências:** Habilitar pela presença da chave envia áudio sem consentimento. Aceitar `true` do projeto deixa uma pasta recebida mandar o áudio do usuário para fora e gastar a conta dele.

### 0006.66 Referência guardada pelo conteúdo do áudio enviado

- **Onde:** `apps/cli/src/app/voice-reference.ts`
- **Contexto:** Limpeza e Montagem processam a mesma mídia em pastas diferentes, e cada chamada custa créditos.
- **Decisão:** `prepareVoiceReference` (voice-reference.ts) guarda o FLAC em `<config>/.decupa/voice-reference/<sha256 do WAV enviado>.<VOICE_REFERENCE_MECHANISM>`, liga o arquivo na pasta de trabalho (hard link, com cópia como alternativa) e grava `voice-reference.json` com o resultado. Pedidos simultâneos da mesma entrada dividem uma chamada. Falha do provedor não é guardada; referência desalinhada é guardada como recusada. Entradas sem uso há 30 dias saem. A pasta do cache é criada e conferida antes da chamada paga, e qualquer falha local vira o motivo `local-failure`.
- **Consequências:** Chavear por caminho ou nome paga de novo a mesma mídia. Guardar falha transitória impede nova tentativa; não guardar a recusa paga de novo por um resultado que será descartado. Propagar a falha do cache derruba uma transcrição que o áudio original resolve, e conferir a pasta só depois da chamada paga por um resultado que não dá para guardar. Mudar como a referência é produzida exige trocar `VOICE_REFERENCE_MECHANISM`.

### 0006.67 Linha do tempo conferida antes do uso

- **Onde:** `apps/cli/src/app/voice-reference.ts`, `packages/acoustics/src/offset.ts`
- **Contexto:** Um MP3 sem informações de atraso do codificador pode voltar deslocado: no ensaio com fala sintética, 25 ms reais apareciam como 20 ms com quadros de 10 ms.
- **Decisão:** A duração pode diferir até 100 ms. No arquivo inteiro e em janelas de 60 s, conferimos a correlação dos envelopes de energia (mínimo de 0,5) e o atraso, primeiro em quadros de 10 ms numa busca de ±500 ms. Perto do limite, suavizamos o envelope de 1 ms com uma janela de Hann de 10 ms e interpolamos o pico de correlação na busca de ±40 ms. A estimativa, mais uma margem conservadora de 0,25 ms, deve caber nos 20 ms. Não deslocamos os cortes para compensar o atraso.
- **Consequências:** Sem correspondência global, a referência é descartada. Uma janela sem correspondência local só passa se **cada quadro de 10 ms dos dois sinais** ficar em até −50 dBFS de RMS. A média da janela esconderia uma frase curta ou baixa apagada pelo provedor. Um minuto só com ruído no original pode causar a mesma recusa: antes do ASR não temos como distingui-lo de fala. Nesse caso preferimos o áudio original e mostramos o motivo `timeline`.
- **Após a transcrição:** Mesmo numa janela bem correlacionada, uma pausa da referência que cubra uma palavra inteira reconhecida no original contradiz o ASR. Antes de aparar a transcrição, `silencesForCuts` compara as pausas já medidas com os tempos das palavras; em caso de contradição, registra `missing-speech`, retira a referência do trabalho e mede as pausas no original. O sidecar usa `confidence: null` para tempo interpolado (diferente de um score numérico, inclusive zero). Se uma pausa cobrir esse tempo, confirmamos no original, no piso conservador de −50 dBFS. Só aceitamos a estimativa sem descartar a referência quando ela cabe inteira numa pausa comum aos dois sinais. A varredura do original é feita no máximo uma vez por análise, só nesse caso, sem nova chamada de ASR. A regra não exige que as duas trilhas tenham som em cada quadro: retirar ruído onde não há fala é o resultado esperado. Essa conferência não detecta perda de fonemas nem de fala que o ASR não reconheceu.

### 0006.68 Mídia inteira numa chamada, dentro dos limites documentados

- **Onde:** `apps/cli/src/app/voice-isolator.ts`, `apps/cli/src/app/voice-reference.ts`
- **Contexto:** A API aceita até 1 hora e 500 MB por arquivo. Dividir a mídia cria emendas que precisariam ser realinhadas.
- **Decisão:** O envio é WAV mono de 16 kHz (uma hora ocupa cerca de 115 MB). Acima de `VOICE_ISOLATOR_MAX_SECONDS` ou `VOICE_ISOLATOR_MAX_BYTES` nada é enviado e o motivo fica registrado (`too-long`, `too-large`).
- **Consequências:** Dividir em partes reabre o risco de desalinhamento entre elas; enviar a mídia original pode passar de 500 MB.

### 0006.69 Espera da rede fora da vaga de trabalho pesado

- **Onde:** `apps/cli/src/app/voice-reference.ts`
- **Contexto:** A fila global (0005.3) limita o trabalho pesado local, e a chamada ao provedor pode levar minutos.
- **Decisão:** Só a extração com hash e a decodificação com conferência rodam em `runHeavy`, na etapa `voice-reference`. `isolateVoice` espera fora da vaga, com tempo limite proporcional à duração (mínimo de 2 minutos, 250 ms por segundo de áudio).
- **Consequências:** Esperar a rede dentro da vaga trava transcrições e renders de outros Projetos.

### 0006.70 Falha do provedor vira motivo fixo, sem a resposta dele

- **Onde:** `apps/cli/src/app/voice-isolator.ts`, `apps/cli/src/app/assembly/editor/voz-isolada.js`
- **Contexto:** O corpo de um erro pode ecoar o que foi enviado, e um redirecionamento levaria a chave a outro host.
- **Decisão:** `isolateVoice` (voice-isolator.ts) traduz o status em um motivo fixo, não lê o corpo do erro e recusa redirecionamento. `voiceReferenceLabel` (voz-isolada.js) monta o aviso da Limpeza e da Montagem só com textos fixos, e o trabalho termina pelo áudio original.
- **Consequências:** Propagar a mensagem do provedor pode levar a chave ao log ou à tela; tratar a falha como erro derruba um trabalho que o áudio original resolve.
