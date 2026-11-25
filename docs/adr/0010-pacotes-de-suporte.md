# ADR 0010: Pacotes de suporte (coordinator, cache, media, transcript, acoustics, bench e outros)

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## acoustics

### 0010.1 Envelope de energia descarta o quadro final incompleto

- **Onde:** `packages/acoustics/src/envelope.ts`
- **Contexto:** Consumidores convertem índice de quadro em ms (`frame * hopMs`) e assumem que o envelope não passa da duração do áudio.
- **Decisão:** `energyEnvelope` em packages/acoustics/src/envelope.ts usa janelas não sobrepostas de `hopMs` e `Math.floor(pcm.length / hop)` quadros, descartando o resto, de modo que `rms.length * hopMs` nunca excede a duração real.
- **Consequências:** Arredondar para cima cria um quadro parcial com RMS subestimado e permite que `snapCut` aponte para além do fim do áudio.

### 0010.2 Detecção de silêncio via ffmpeg silencedetect lido do stderr

- **Onde:** `packages/acoustics/src/silence.ts`
- **Contexto:** O filtro `silencedetect` do ffmpeg não tem saída estruturada: escreve eventos `silence_start`/`silence_end` no stderr, mesmo com saída de código 0, e silêncio que vai até o fim do arquivo não gera `silence_end`.
- **Decisão:** `detectSilence` em packages/acoustics/src/silence.ts roda `ffmpeg -v info -vn -af silencedetect -f null -`, extrai os eventos do stderr com `START_RE`/`END_RE`, usa `-vn` para não decodificar vídeo à toa e descarta o silêncio final sem `silence_end`, que é só o rabo da gravação e não um corte candidato.
- **Consequências:** Baixar o nível de log abaixo de info some com os eventos; tirar `-vn` deixa a detecção muito mais lenta em vídeo; incluir o silêncio final cria cortes candidatos espúrios no fim.

### 0010.3 Aparar a última palavra esticada pelo alinhador usando silêncios detectados

- **Onde:** `packages/acoustics/src/trim.ts`
- **Contexto:** O alinhamento forçado estica a última palavra de um segmento sobre o silêncio seguinte (medido: "né?" com 11,15 s, "promessa." com 7,56 s); como não é lacuna entre unidades, o tightening não remove e o silêncio fica dentro do clipe. Um limiar relativo ao pico do span foi tentado e falhou em palavras fracas (respiração passava por fala), e exigir que o silêncio alcançasse o fim do span falhou quando uma respiração partia a pausa em dois.
- **Decisão:** `trimTrailingSilence` em packages/acoustics/src/trim.ts usa intervalos de `detectSilence` (limiar absoluto em dB com duração mínima) e corta no primeiro silêncio que começa dentro do span, mantendo `tailMs` (60 ms) para não decapitar a consoante e nunca encolhendo abaixo de `minDurationMs` (120 ms).
- **Consequências:** Voltar a limiar relativo ou exigir silêncio até o fim do span reintroduz os ~10,6 s de silêncio dentro do corte observados no material real; zerar `tailMs` corta consoantes finais.

## bench-metrics

### 0010.4 Amostragem de recursos percorre só os descendentes do próprio processo

- **Onde:** `packages/bench/src/index.ts`
- **Contexto:** O benchmark precisa medir RSS, CPU e IO de subprocessos (ffmpeg, workers de fala) sem tocar em processos alheios.
- **Decisão:** `sampleProcessTree` em packages/bench/src/index.ts parte de `process.pid` e segue `/proc/<pid>/task/<tid>/children` de todas as threads (um subprocesso pode ser criado por qualquer thread, não só a principal); fora do Linux devolve `self-only`.
- **Consequências:** Varrer `/proc` inteiro ou ler só a thread principal mede processos errados ou perde filhos criados por threads de worker.

### 0010.5 Diário de métricas por operação não grava dados sensíveis

- **Onde:** `packages/bench/src/index.ts`
- **Contexto:** Os diários JSONL ficam em disco e podem ser compartilhados para análise de desempenho.
- **Decisão:** `createOperationMetrics` em packages/bench/src/index.ts grava um JSONL append-only por operação (modo 0o600, ID validado) e os chamadores só emitem metadados — nunca prompts, credenciais, argv ou conteúdo de mídia.
- **Consequências:** Emitir argv ou payloads vaza chaves e conteúdo do cliente para arquivos de telemetria.

### 0010.6 Seguidores de single-flight contam como hit-or-shared

- **Onde:** `packages/bench/src/index.ts`
- **Contexto:** Com single-flight, várias chamadas aguardam um único build; contar cada uma como build inflaria o número de builds.
- **Decisão:** `instrumentCoordinator` em packages/bench/src/index.ts marca `built` só dentro de `build`; seguidores de uma execução viva emitem `outcome: 'hit-or-shared'`. Também descrito em docs/reuse-telemetry.md.
- **Consequências:** Mudar a contagem altera os relatórios de reuso e a comparação com séries anteriores.

### 0010.7 Telemetria de fala mede tempo de aquisição de modelo, não cargas físicas

- **Onde:** `packages/bench/src/index.ts`
- **Contexto:** O worker de fala só reporta linhas de progresso; não diz se o modelo foi carregado do disco ou reutilizado.
- **Decisão:** `instrumentSpeechWorker` em packages/bench/src/index.ts deriva estágios das linhas de progresso (`asr-model-acquire`, etc.) e emite `physicalModelLoads: null`.
- **Consequências:** Interpretar `asr-model-acquire` como carga física gera conclusões erradas sobre modelos residentes.

### 0010.8 Resumo de reuso mede só trabalho duplicado observado, com identidade explícita

- **Onde:** `packages/bench/src/reuse.ts`
- **Contexto:** O relatório de reuso entre Projetos poderia inflar a economia se inferisse identidade por caminho, misturasse tempo de espera com tempo de build ou contasse retentativas locais.
- **Decisão:** `summarizeReuseJournals` em packages/bench/src/reuse.ts só agrupa eventos `cache` com `stage`, `sha256` e `configKey` válidos (`configKey: null` significa que o produtor não consegue afirmar uma configuração reutilizável e o evento é ignorado); `durationMs` é tempo de trabalho em builds e tempo de busca/espera em hits, nunca intercambiáveis; conta uma oportunidade por Projeto adicional e a economia só pelo primeiro build bem-sucedido de cada Projeto além do primeiro.
- **Consequências:** Inferir identidade de caminhos ou somar tempos de hit como economia produz números de reuso fictícios; mudar a regra quebra a comparação com relatórios anteriores (docs/reuse-telemetry.md).

### 0010.9 Falha de telemetria nunca altera o desfecho do trabalho

- **Onde:** `packages/bench/src/reuse.ts`
- **Contexto:** Sinks de métricas são opcionais e podem lançar; o trabalho medido não pode falhar por causa deles.
- **Decisão:** `emitCacheMetric` em packages/bench/src/reuse.ts engole exceções do sink, e `createOperationMetrics` em packages/bench/src/index.ts conta falhas de escrita em `persistenceErrors` em vez de propagá-las.
- **Consequências:** Propagar erros de telemetria derruba transcrições e renders por problema de disco do diário.

## bench-real

### 0010.10 Benchmark real é serial e usa um proxy de telemetria trocado por arquivo

- **Onde:** `packages/bench/src/index.ts`
- **Contexto:** Uma sessão residente é criada uma vez e reutilizada por todos os arquivos, mas cada arquivo tem seu próprio diário de métricas.
- **Decisão:** `runRealBenchmark` em packages/bench/src/index.ts passa à sessão um `Proxy` (`telemetry`) que delega ao `OperationMetrics` ativo; `active` é trocado a cada arquivo, o que só é correto porque a execução é serial.
- **Consequências:** Rodar arquivos em paralelo mistura eventos entre diários; liberar concorrência exige métricas por chamada em vez do proxy.

## cache-publish

### 0010.11 publishAtomic com modo durável e fsync de pasta best-effort

- **Onde:** `packages/cache/src/index.ts`
- **Contexto:** Uma queda de energia logo após publicar pode deixar o arquivo vazio ou truncado se só o rename for feito; no Windows não é possível abrir uma pasta para fsync.
- **Decisão:** `publishAtomic` em packages/cache/src/index.ts, com `durable: true`, faz fsync do temporário antes do rename (`writeSynced`) e fsync da pasta depois (`syncDir`); `syncDir` ignora falhas porque no Windows a pasta não abre para fsync.
- **Consequências:** Remover o fsync do temporário permite arquivo vazio após queda; tornar o fsync de pasta obrigatório quebra no Windows.

## coordinator

### 0010.12 Testes do coordenador sincronizam por eventos e anexam rejeições na hora

- **Onde:** `packages/coordinator/src/coordinator.test.ts`
- **Contexto:** Runners lentos e o Windows expõem corridas: rejeições sem handler viram unhandled e esperas por relógio real passam antes do evento esperado.
- **Decisão:** Em packages/coordinator/src/coordinator.test.ts, `watchAbandoned` anexa o handler de `AbandonedError` imediatamente; o teste de execução abandonada espera a nova execução tomar a vaga por uma Promise (`freshTookOver`) em vez de 80 ms de relógio; os testes de ordem usam lease de 200 ms porque 40 ms fazia um waiter vivo parecer morto em máquina carregada.
- **Consequências:** Voltar a esperas por tempo fixo ou leases curtos torna os testes intermitentes em CI lento e no Windows.

### 0010.13 projectId é só metadado de observação no coordenador

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** O hub mostra quem ocupa e quem espera vaga por Projeto, mas o single-flight precisa deduplicar o mesmo trabalho entre Projetos.
- **Decisão:** Em packages/coordinator/src/index.ts, `projectId` em `CoordinatorRunOptions`/`CoordinatorSlotOptions` só é gravado em waiters e slots para `queue()`/`holders()`; não entra na identidade (`id`) nem no single-flight, e `coordinatorForProject` apenas o injeta sem mudar chave, prioridade, lease ou cancelamento.
- **Consequências:** Incluir `projectId` na identidade quebra a deduplicação entre Projetos que compartilham a mesma mídia.

### 0010.14 Single-flight não memoriza falhas

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** Memorizar uma falha transitória faria todos os seguidores e chamadas futuras falharem sem tentar de novo.
- **Decisão:** Em packages/coordinator/src/index.ts, `run` grava a tarefa como `failed` e entrega o erro só ao executor; seguidores reentram na fila e podem executar o build de novo.
- **Consequências:** Memorizar falhas propaga erros transitórios (rede, disco) para todo o lote.

### 0010.15 Prioridade interativa ultrapassa um lote uma única vez, com marcador em disco

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** Interações precisam passar à frente de lotes, mas lotes não podem sofrer starvation, inclusive entre processos diferentes.
- **Decisão:** `afterClaim` em packages/coordinator/src/index.ts marca com `bypassed: true` os waiters `batch` ultrapassados por um `interactive`; `rank` passa a tratá-los como interativos, então novas interações respeitam o FIFO deles. O marcador fica em `waiters.json`, não num contador privado.
- **Consequências:** Guardar o marcador em memória deixa lotes de outros processos sem garantia de progresso.

### 0010.16 Fila de waiters do coordenador: vivacidade, leitura e reentrada

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** A fila em `waiters.json` é compartilhada entre processos; leituras transitórias falhas, timers atrasados e arquivos perdidos já fizeram waiters vivos sumirem ou perderem o lugar.
- **Decisão:** Em packages/coordinator/src/index.ts: `localWaiters` marca waiters deste processo como vivos por definição (a expiração por heartbeat vale só para outros processos); `readWaitersText` trata só ENOENT como fila vazia e repete outros erros (EBUSY/EPERM do Windows); waiters antigos sem `seenAt` usam `at`; `refreshWaiter` reinsere o waiter perdido com a ordem original; seguidores de uma tarefa `running` saem da fila e só voltam a disputar no próximo poll, preservando instante e prioridade.
- **Consequências:** Devolver `[]` em erro de leitura faz quem leu regravar a fila sozinho e apagar os outros; expirar waiters locais por heartbeat faz um processo lento perder o lugar.

### 0010.17 Trava do coordenador registra pid e host e é vencida com dupla conferência

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** Um `.lock` órfão deixado por processo morto travava para sempre toda transcrição seguinte.
- **Decisão:** Em packages/coordinator/src/index.ts, `withLock` grava `<pid> <host>`; `lockIsStale` vence a trava quando o dono local morreu (`pidAlive`, com EPERM contando como vivo, pois é processo de outro usuário) ou quando é mais velha que `staleLockMs` (dono em outra máquina, PID ilegível ou reusado); `clearStaleLock` confere inode e mtime de novo antes de apagar.
- **Consequências:** Tratar EPERM como morto rouba trava viva; apagar sem a segunda conferência pode levar a trava nova de outro processo.

### 0010.18 Nome de arquivo de tarefa limitado e com fallback por sha256

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** NAME_MAX é 255 bytes e o nome ainda recebe `.json` e o sufixo temporário de `publishAtomic`; ids longos (caminhos) estourariam o limite.
- **Decisão:** `taskFileName` em packages/coordinator/src/index.ts usa `encodeURIComponent(id)` até `MAX_ENCODED_TASK_ID` (200) e, acima disso, `sha256=<hex>` (`=` nunca sai de encodeURIComponent, então não colide com id curto); `readTask` também procura o nome antigo sem resumo para não perder tarefas gravadas antes do limite.
- **Consequências:** Aumentar o limite reintroduz ENAMETOOLONG; remover a leitura do nome antigo refaz transcrições já concluídas.

### 0010.19 Erro de limpeza não substitui o desfecho do build

- **Onde:** `packages/coordinator/src/index.ts`
- **Contexto:** Depois do build, marcar a tarefa como falha e liberar a vaga pode falhar (lock, disco); esse erro não deve mascarar o erro ou resultado real.
- **Decisão:** Em `run` (packages/coordinator/src/index.ts) a limpeza pós-build é envolvida em `.catch(() => undefined)`; a lease expirada libera a vaga se a limpeza falhar.
- **Consequências:** Propagar o erro de limpeza esconde a causa real da falha do build.

## core-interval

### 0010.20 Intervalos de tempo são meio-abertos em ms inteiros

- **Onde:** `packages/core/src/interval.ts`
- **Contexto:** Várias camadas (silêncio, cortes, métricas) trocam intervalos e precisam concordar sobre fronteiras.
- **Decisão:** `Interval` em packages/core/src/interval.ts é `[startMs, endMs)` em milissegundos inteiros.
- **Consequências:** Tratar `endMs` como inclusivo gera erros de um quadro/ms em fusões, sobreposições e métricas de fronteira.

## goldedit-align

### 0010.21 Alinhamento bruto→editado por NCC com cursor monotônico e correção de meia janela

- **Onde:** `packages/goldedit/src/align.ts`
- **Contexto:** Para derivar o gabarito de cortes a partir de um par bruto/editado é preciso localizar onde cada trecho do editado está no bruto, com erro de fronteira próximo de zero.
- **Decisão:** `alignEdited` em packages/goldedit/src/align.ts casa janelas do editado contra o bruto por NCC (busca grosseira de `searchStepSamples` + refino amostra a amostra), com cursor que só anda para frente; um salto do cursor vira trecho removido. `windowMs` = 200 ms é o valor calibrado e `hopMs` deve dividir `windowMs`; saltos internos recebem a correção `+windowMs/2` (o ponto detectado atrasa meia janela), mas a primeira janela não; a cauda é calculada a partir de `rawEnd`, não do cursor, que aponta para o próximo hop.
- **Consequências:** Remover a correção ou aplicá-la à primeira janela desloca todos os cortes em windowMs/2; um hop que não divide a janela deixa viés residual; usar o cursor como fim do áudio casado gera um corte final fantasma. Verificado empiricamente: erro 0 ms em fixture sintético para janelas de 200, 300 e 400 ms.

## media-ffmpeg

### 0010.22 Extração de áudio com seek de saída e PCM direto em memória

- **Onde:** `packages/media/src/audio.test.ts`
- **Contexto:** O snap e o alinhamento tratam o primeiro sample do PCM como t=0 do recorte; seek de entrada do ffmpeg para em keyframe e desloca o áudio. Containers AAC declaram duração menor que o decodificado por causa do padding de quadro.
- **Decisão:** `extractAudioArgs` em packages/media/src/audio.ts põe `-ss` depois de `-i` (seek de saída, preciso); `readPcm` decodifica s16le mono direto para memória com `maxBuffer` de 1 GiB (1 h a 16 kHz ≈ 115 MB). Os testes aceitam a duração do container com tolerância para o padding de AAC (130 quadros de 1024 amostras ≈ 3,019 s num clip de 3,000 s).
- **Consequências:** Mover `-ss` para antes de `-i` desalinha cortes e snap; reduzir `maxBuffer` quebra arquivos longos; exigir duração exata nos testes falha pelo padding do AAC.

## media-probe

### 0010.23 Leitura de metadados do ffprobe: timecode, rotação e limites de execução

- **Onde:** `packages/media/src/probe.ts`
- **Contexto:** Câmeras e celulares gravam timecode em lugares diferentes (tag do vídeo, trilha `tmcd`, container), o ffmpeg ≥5 inverte o sinal de `rotation` no Display Matrix, e um ffprobe travado ou com JSON gigante não pode segurar o render.
- **Decisão:** Em packages/media/src/probe.ts: `readTimecode` procura a tag do stream de vídeo, depois de qualquer stream (trilha `tmcd` de MOV) e por fim do container, devolvendo null para lixo; `readRotation` lê `side_data_list` ou a tag legada `rotate`, normaliza e devolve null para valores que não são múltiplos de 90; `probe` roda com `timeout: 30_000` e `maxBuffer` de 64 MiB.
- **Consequências:** Mudar a ordem de busca perde o timecode de MOV de câmera; aceitar rotações arbitrárias muda o formato da entrega; sem timeout um ffprobe travado bloqueia o render.

## metrics

### 0010.24 Fronteiras sem par contam como unmatched, fora dos percentis

- **Onde:** `packages/metrics/src/boundary.ts`
- **Contexto:** Uma fronteira da verdade sem predição próxima produziria um erro arbitrário que distorce p50/p90.
- **Decisão:** `boundaryError` em packages/metrics/src/boundary.ts conta como `unmatched` toda fronteira sem par dentro de `toleranceMs` (padrão 500 ms) e calcula percentis só sobre as pareadas.
- **Consequências:** Incluir as sem par infla os percentis; ignorar `unmatched` esconde recall ruim.

### 0010.25 Predição e verdade vazias valem pontuação perfeita

- **Onde:** `packages/metrics/src/intervals.ts`
- **Contexto:** Cenas sem cortes esperados nem preditos precisam pontuar sem dividir por zero e sem penalizar o acerto.
- **Decisão:** `scoreIntervals` em packages/metrics/src/intervals.ts devolve precisão, recall e IoU 1 quando ambos são vazios e 0 para o lado vazio quando só um é.
- **Consequências:** Trocar a convenção muda médias de lote que incluem cenas sem corte.

## speech-align

### 0010.26 Alinhamento forçado nunca inventa tempo

- **Onde:** `packages/transcript/src/transcribe.ts`
- **Contexto:** Alinhamento forçado sozinho não prova que a fala existe no áudio; o alinhador pode deixar palavras sem vínculo.
- **Decisão:** `validateAlignmentCoverage` em packages/transcript/src/transcribe.ts exige que as palavras alinhadas cubram o texto pedido, em ordem e com tempos válidos, e falha nomeando o trecho sem vínculo; `alignText` soma a origem temporal do recorte exatamente uma vez; `Transcript.unaligned` (types.ts) guarda textos sem tempo, nunca com tempo inventado.
- **Consequências:** Aceitar alinhamento parcial ou preencher tempos cria cortes em lugares onde a fala não existe; somar a origem duas vezes desloca todo o trecho.

## speech-sidecar

### 0010.27 Sidecar de fala: contrato validado num único ponto e venv conferido antes do uv run

- **Onde:** `packages/transcript/src/transcribe.ts`
- **Contexto:** O stdout do sidecar Python é o único ponto em que texto vira dado; `uv run --no-sync` sem venv cria um `.venv` vazio no repositório e falha com ModuleNotFoundError.
- **Decisão:** Em packages/transcript/src/transcribe.ts, `parseSidecarOutput` valida `language`/`words` para todos os chamadores; `assertSpeechEnvSynced` roda `uv sync --locked --check --offline` antes de cada `uv run --no-sync`, sem cache de propósito (custa ~100 ms frente a segundos de transcrição), e transforma a falha em mensagem que manda rodar `node scripts/setup.mjs`. A chave padrão da tarefa (`taskId`) é o caminho: um task `completed` com a mesma chave devolve a transcrição antiga, então quem troca o conteúdo no mesmo caminho precisa passar uma chave que mude junto.
- **Consequências:** Validar só em alguns chamadores deixa passar stdout poluído; tirar a conferência do venv volta a criar `.venv` vazio e tracebacks; reutilizar `taskId` com conteúdo novo devolve transcrição velha.

## speech-worker

### 0010.28 Worker de fala residente: um pedido por vez e cancelamento encerra o processo

- **Onde:** `packages/transcript/src/client.ts`
- **Contexto:** O WhisperX só confere cancelamento entre etapas e uma etapa (transcrição de vídeo longo) leva minutos; GPU não deve ser escolhida implicitamente.
- **Decisão:** `createResidentSpeechClient` em packages/transcript/src/client.ts mantém um `worker.py --serve` para vários arquivos (o `transcribe.py` segue como CLI de processo único), envia pedidos um por vez e, ao cancelar ou estourar o watchdog, mata o processo inteiro; o próximo pedido sobe um worker novo. `device` só é `cuda` quando o operador pede via DECUPA_SPEECH_DEVICE; sem ele o worker usa CPU.
- **Consequências:** Enviar cancelamento ao worker em vez de matá-lo deixa a tarefa cancelada rodando por minutos; paralelizar pedidos no mesmo processo quebra o modelo de cancelamento; escolher GPU sozinho pode estourar a VRAM de quem não pediu.

## trace

### 0010.29 Falha do coletor de trace nunca interrompe a edição

- **Onde:** `packages/trace/src/index.ts`
- **Contexto:** O tracer envolve operações de edição; um sink com erro não pode derrubá-las.
- **Decisão:** `silentEmit` em packages/trace/src/index.ts sanitiza o evento e engole exceções síncronas e rejeições do `sink.emit`.
- **Consequências:** Propagar o erro faz problemas de telemetria quebrarem a edição do usuário.

## transcript-metrics

### 0010.30 Erro de fronteira de palavra medido só sobre ataques

- **Onde:** `packages/transcript/src/tokens.ts`
- **Contexto:** Marcação humana confiável é de ataque; o final de palavra é difuso (decaimento, aspiração, coarticulação). Comparar ataques contra todas as fronteiras casaria a marca com o final da palavra anterior em pausas.
- **Decisão:** `wordOnsets` em packages/transcript/src/tokens.ts devolve só os `startMs` ordenados e sem repetição para comparação com o gabarito; `wordBoundaries` existe à parte para quem precisa de ataques e finais.
- **Consequências:** Usar `wordBoundaries` contra marcação de ataque subestima o erro de alinhamento.

## transcript-model

### 0010.31 Confiança nula em token indica tempo estimado

- **Onde:** `packages/transcript/src/types.ts`
- **Contexto:** Nem toda palavra tem tempo medido pelo alinhador; consumidores precisam distinguir tempo medido de estimado.
- **Decisão:** `TranscriptToken.confidence` em packages/transcript/src/types.ts é `null` quando o tempo foi estimado, e não um valor numérico baixo.
- **Consequências:** Trocar `null` por 0 ou outro número faz tempos estimados serem tratados como medidos (e vice-versa).

## transcript-tempfiles

### 0010.32 WAV temporário da fala apagado também no process.exit

- **Onde:** `packages/transcript/src/transcribe.ts`
- **Contexto:** O `finally` de quem cria o WAV cobre sucesso e erro, mas o shutdown do CLI chama `process.exit` com a extração ou o sidecar rodando; um WAV de uma hora passa de 100 MB e ficaria em /tmp.
- **Decisão:** `tempAudioDir` em packages/transcript/src/transcribe.ts registra cada pasta em `liveAudioDirs` e arma uma vez um handler `process.on('exit')` que apaga as que sobraram com `rmSync` dentro de try/catch — uma exceção ali trocaria o código de saída (EBUSY no Windows com ffmpeg segurando o WAV).
- **Consequências:** Remover o hook deixa WAVs de centenas de MB em /tmp a cada interrupção; deixar o rmSync lançar muda o código de saída do CLI. Coberto por exit-audio.test.ts.

## typesafe-budget

### 0010.33 Prazos limitados a 2^31-1 ms

- **Onde:** `packages/typesafe/src/budget.ts`
- **Contexto:** Timers do Node acima de 2^31-1 ms disparam em 1 ms.
- **Decisão:** packages/typesafe/src/budget.ts: duration() lança RangeError fora de [0, 2^31-1].
- **Consequências:** Aceitar valores maiores faz o prazo expirar imediatamente.

### 0010.34 withDeadline usa race além do AbortSignal

- **Onde:** `packages/typesafe/src/budget.ts`
- **Contexto:** Alguns adaptadores de fetch ignoram o signal e nunca resolvem.
- **Decisão:** packages/typesafe/src/budget.ts: withDeadline() rejeita por timer/race independentemente do trabalho respeitar o abort.
- **Consequências:** Depender só do abort deixa a decisão pendurada.

### 0010.35 Rejeitar antes de abortar

- **Onde:** `packages/typesafe/src/budget.ts`
- **Contexto:** O transporte pode responder ao abort com AbortError genérico, mascarando o timeout.
- **Decisão:** packages/typesafe/src/budget.ts: fail() chama reject(error) antes de controller.abort(error).
- **Consequências:** Inverter a ordem troca o erro de prazo por AbortError.

### 0010.36 TypeSafeBudget compartilhado, sem reset, reservando chamada antes do trabalho

- **Onde:** `packages/typesafe/src/budget.ts`
- **Contexto:** Proposta, reparo JSON e lotes de decisão dividem o mesmo teto de tempo e chamadas.
- **Decisão:** packages/typesafe/src/budget.ts: relógio inicia no primeiro run/withinTime e não reinicia; run/runCalls reservam uma chamada antes; transportes com retry chamam onAttempt a cada fetch.
- **Consequências:** Criar instâncias por etapa ou não chamar onAttempt estoura o teto real.

### 0010.37 Mesma instância de TypeSafeBudget por operação

- **Onde:** `packages/typesafe/src/index.ts`
- **Contexto:** O teto só vale se todos os pedidos compartilharem a instância.
- **Decisão:** packages/typesafe/src/index.ts: opção budget do cliente.
- **Consequências:** Instâncias separadas multiplicam o teto.

## typesafe-client

### 0010.38 Corte do Jev só com noul > 0.51

- **Onde:** `packages/typesafe/src/index.ts`
- **Contexto:** Um empate não pode autorizar corte.
- **Decisão:** packages/typesafe/src/index.ts: CUT_NOUL_MIN = 0.51 com comparação estrita noul > CUT_NOUL_MIN.
- **Consequências:** Trocar para >= autoriza corte no limiar.

### 0010.39 Razão de falha segura, sem detalhes do transporte

- **Onde:** `packages/typesafe/src/index.ts`
- **Contexto:** Mensagens do transporte podem conter detalhes internos.
- **Decisão:** packages/typesafe/src/index.ts: decisionFailure() mapeia erros para razões fixas.
- **Consequências:** Repassar error.message pode vazar detalhes.

### 0010.40 Falha do logger é engolida

- **Onde:** `packages/typesafe/src/index.ts`
- **Contexto:** Log é acessório e já redigido.
- **Decisão:** packages/typesafe/src/index.ts: logLine com this.redact(line) dentro de try/catch vazio.
- **Consequências:** Propagar o erro interrompe a decisão por falha de log.
