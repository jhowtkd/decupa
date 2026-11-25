# ADR 0012: Testes, e2e e harness

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## assembly-format

### 0012.1 Formato do projeto vem da primeira fonte de fala com vídeo e fica travado

- **Onde:** `tests/assembly-format.test.ts`
- **Contexto:** Materiais mistos não podem redimensionar o projeto silenciosamente.
- **Decisão:** O projeto novo adota o formato de exibição (rotação incluída) da primeira fonte de fala com vídeo, registra canvasSourceId/canvasManual e só muda por /project/settings, que gera revisão e invalida a prévia (tests/assembly-format.test.ts).
- **Consequências:** Recalcular o formato a cada mídia nova muda o enquadramento de montagens já aprovadas.

## assembly-paid-actions

### 0012.2 Ação principal separa navegação grátis de POST pago

- **Onde:** `tests/redesign-shell.test.ts`
- **Contexto:** Clicar para revisar ou entregar cobrava de novo a preparação (#62).
- **Decisão:** apps/cli/src/app/assembly/page.js: prepareClick decide entre navegar (revisar/entregar, sem custo) e montar/preparar (POST pago); tests/redesign-shell.test.ts fixa isso.
- **Consequências:** Ligar o botão direto ao POST pago volta a cobrar a cada revisão.

## e2e-harness

### 0012.3 Leitura do Projeto no E2E feita fora da página

- **Onde:** `e2e/apoio/bancada.ts`
- **Contexto:** A página mantém uma Reserva de Edição; pedidos feitos por ela interferem no estado que o teste quer observar.
- **Decisão:** `lerProjeto` em e2e/apoio/bancada.ts faz GET direto em `/projects/:id/project` com fetch do Node, nunca pela aba, e as asserções usam esse estado do servidor como verdade em vez do DOM.
- **Consequências:** Ler pela página faz o teste disputar a Reserva e observar o DOM em vez da fonte de verdade.

### 0012.4 Espião de escritas ignora Reserva e auto-prévia

- **Onde:** `e2e/apoio/bancada.ts`
- **Contexto:** Os testes afirmam que certas ações não escrevem no Projeto, mas a aba envia periodicamente a Reserva de Edição e a auto-prévia, que não são edição.
- **Decisão:** `espiarEscritas` em e2e/apoio/bancada.ts registra só pedidos não-GET para `/project`, excluindo `/reservation` e `/project/preview`.
- **Consequências:** Incluir esses caminhos torna falsas as asserções `escritas.toEqual([])` (busca, seleção).

### 0012.5 Texto virtualizado exige rolar até a cena nos helpers

- **Onde:** `e2e/apoio/bancada.ts`
- **Contexto:** O texto do editor é virtualizado por cena; palavras de cenas fora da janela não existem no DOM.
- **Decisão:** `cortadas` em e2e/apoio/bancada.ts chama `scrollIntoViewIfNeeded` em `#cena-<id>` antes de ler `.word.riscado`; o seletor serve às duas variantes (studio e legacy).
- **Consequências:** Sem a rolagem, a leitura devolve lista vazia para cenas fora da janela e o teste passa ou falha por acaso.

### 0012.6 Arraste de cena: alvo antes do meio do bloco seguinte e espera pela revisão

- **Onde:** `e2e/apoio/bancada.ts`
- **Contexto:** A faixa só redesenha depois da resposta do servidor e o ponto de soltura decide a posição final da cena.
- **Decisão:** `arrastarCena` em e2e/apoio/bancada.ts solta a alça logo depois da fronteira de `depoisDe` e antes do meio do bloco `seguinte`; não espera nada, quem chama aguarda a nova revisão com `esperarProjeto`.
- **Consequências:** Mudar o alvo pode inserir a cena na posição errada; ler a faixa sem esperar a revisão gera flakiness.

### 0012.7 Servidor E2E é o CLI real reiniciado na mesma porta

- **Onde:** `e2e/apoio/servidor.ts`
- **Contexto:** Os testes precisam verificar persistência após reinício sem perder a origem do navegador.
- **Decisão:** `Servidor` em e2e/apoio/servidor.ts sobe `decupa serve --projects-root` como processo filho e `reiniciar` reutiliza a porta anterior, mantendo origem e localStorage.
- **Consequências:** Trocar de porta muda a origem e apaga o localStorage, mascarando bugs de persistência.

### 0012.8 Servidor E2E sobe como líder de grupo e é encerrado por grupo

- **Onde:** `e2e/apoio/servidor.ts`
- **Contexto:** Renders filhos do servidor e quedas do worker do Playwright podem deixar processos órfãos ocupando a máquina.
- **Decisão:** e2e/apoio/servidor.ts usa `detached: true` (fora do Windows), mata com `process.kill(-pid)` em `matarGrupo`, arma um handler `process.once('exit')` que derruba os grupos em `vivos` e remove cada PID de `vivos` quando o filho sai, porque o PID pode ser reaproveitado.
- **Consequências:** Sem o grupo, processos de render sobrevivem ao teste; manter PIDs mortos em `vivos` pode matar processo alheio no exit.

### 0012.9 Apoios E2E evitam sintaxe TypeScript não apagável

- **Onde:** `e2e/apoio/servidor.ts`
- **Contexto:** Os apoios também rodam com node --experimental-strip-types, que não suporta parameter properties.
- **Decisão:** `Servidor` em e2e/apoio/servidor.ts declara o campo e atribui no construtor em vez de usar `constructor(private opcoes)`.
- **Consequências:** Usar parameter properties quebra a execução dos apoios fora do runner.

### 0012.10 Ambiente do servidor E2E é mínimo e explícito

- **Onde:** `e2e/apoio/servidor.ts`
- **Contexto:** O servidor herdaria chaves de IA e configuração de quem roda, tornando o teste não reprodutível e potencialmente custoso.
- **Decisão:** `subir` em e2e/apoio/servidor.ts monta `env` só com PATH, HOME/TMPDIR dentro da pasta do teste, LANG, TZ=UTC e as variáveis do teste.
- **Consequências:** Herdar `process.env` faria testes chamarem APIs reais e dependerem da máquina.

### 0012.11 Detecção de prontidão do servidor E2E usa só a saída do processo atual

- **Onde:** `e2e/apoio/servidor.ts`
- **Contexto:** Após reiniciar, o log acumulado ainda contém a linha de pronto do processo anterior.
- **Decisão:** Em `subir` (e2e/apoio/servidor.ts) a regex `PRONTO` roda sobre `deste`, buffer apenas do filho atual, e não sobre `this.saida`.
- **Consequências:** Usar o log acumulado resolve a URL antes do novo servidor subir.

### 0012.12 E2E com auto-prévia pesada sobe o servidor sem motor de render

- **Onde:** `e2e/busca.e2e.ts`
- **Contexto:** A transcrição extensa gera uma timeline de ~4,4 h; a auto-prévia renderizaria tudo e ocuparia a máquina durante o teste.
- **Decisão:** Testes que usam o cenário `extensa` (busca.e2e.ts, desempenho.e2e.ts, ensaios.ensaio.ts) sobem `Servidor` com `semMotor: true`, que aponta `VE_PLUGIN_ROOT` para uma pasta inexistente em e2e/apoio/servidor.ts; a prévia falha na hora.
- **Consequências:** Remover `semMotor` faz o render de horas competir com o teste (timeouts e medidas de latência contaminadas).

### 0012.13 E2E espera estado real em vez de relógio

- **Onde:** `e2e/jornada.e2e.ts`
- **Contexto:** Decodificar vídeo pode demorar em runners lentos; esperas por tempo fixo geram flakiness.
- **Decisão:** Em e2e/jornada.e2e.ts a cobertura da prévia é exercitada com `expect.poll` até `currentTime > 2`, não com `waitForTimeout`.
- **Consequências:** Trocar por sleep fixo torna o teste intermitente em runners lentos.

### 0012.14 Playwright: e2e no CI, ensaios só locais

- **Onde:** `playwright.config.ts`
- **Contexto:** Ensaios são longos e locais; e2e sobem o CLI real sobre Raiz semeada.
- **Decisão:** playwright.config.ts: projetos e2e (*.e2e.ts) e ensaio (*.ensaio.ts, timeout 900s).
- **Consequências:** Incluir ensaios no CI estoura tempo.

### 0012.15 globalTimeout de 25 min abaixo do timeout do job

- **Onde:** `playwright.config.ts`
- **Contexto:** O job do CI tem timeout de 40 min (ci.yml); o Playwright precisa parar antes para gravar relatórios.
- **Decisão:** playwright.config.ts: globalTimeout = 25 min no CI.
- **Consequências:** Subir acima do job perde os relatórios.

### 0012.16 Uma retentativa no CI com relatório de flaky

- **Onde:** `playwright.config.ts`
- **Contexto:** Testes de navegador sobem o CLI real; falhas intermitentes precisam aparecer sem derrubar o job inteiro.
- **Decisão:** playwright.config.ts: retries = 1 só no CI; o teste que só passa na segunda tentativa sai como flaky no relatório.
- **Consequências:** Aumentar as retentativas esconde flakiness; zerar transforma instabilidade em falha de CI.

## e2e-perf

### 0012.17 Latência de interação medida do pointerdown ao primeiro quadro após o click

- **Onde:** `e2e/apoio/medir.ts`
- **Contexto:** O teto de p95 precisa medir entrada → processamento → pintura de forma reproduzível; a Event Timing API tem granularidade de 8 ms e só registra acima de 16 ms.
- **Decisão:** O script `INSTALAR` em e2e/apoio/medir.ts marca o `timeStamp` do pointerdown e fecha a medida num rAF seguido de uma tarefa (MessageChannel) após os handlers do click; a Event Timing é coletada à parte só como conferência.
- **Consequências:** Trocar pela Event Timing perde interações abaixo de 16 ms; remover o rAF+tarefa mede só o handler, sem pintura.

### 0012.18 Instrumentação do navegador injetada como string

- **Onde:** `e2e/apoio/medir.ts`
- **Contexto:** O typecheck do repositório não carrega os tipos do DOM, mas o código roda no navegador.
- **Decisão:** `INSTALAR` em e2e/apoio/medir.ts é uma string passada a `page.addInitScript({ content })`, não uma função TypeScript.
- **Consequências:** Converter para função tipada quebra o typecheck ou exige incluir lib DOM no tsconfig do repositório.

### 0012.19 p95 de interação é relatório no CI e só reprova com gate no ambiente de referência

- **Onde:** `e2e/apoio/resumo-ci.ts`
- **Contexto:** Runners de CI variam muito em CPU; um teto absoluto de 100 ms reprovaria por ruído.
- **Decisão:** e2e/desempenho.e2e.ts faz 5 aquecimentos e 50 medidas por interação, grava JSON em test-results/ e só aplica `expect.soft(p95 <= 100)` com `DECUPA_E2E_P95_GATE=1`; e2e/apoio/resumo-ci.ts publica as medidas no GITHUB_STEP_SUMMARY sem reprovar.
- **Consequências:** Ligar o gate no CI gera falhas por ambiente; mudar aquecimento/amostras altera a comparabilidade da série.

### 0012.20 Trace do Playwright desligado nos testes de medida

- **Onde:** `e2e/desempenho.e2e.ts`
- **Contexto:** O trace grava snapshots do DOM a cada ação, o que entra no tempo medido.
- **Decisão:** e2e/desempenho.e2e.ts e e2e/ensaios.ensaio.ts usam `test.use({ trace: 'off' })`.
- **Consequências:** Religar o trace infla o p95 medido.

### 0012.21 Medida de latência só começa com a prévia pronta

- **Onde:** `e2e/desempenho.e2e.ts`
- **Contexto:** Um render em andamento disputa CPU com o navegador e contamina a latência.
- **Decisão:** O teste da jornada em e2e/desempenho.e2e.ts chama `esperarPreviaAtual` antes de `medirTudo`.
- **Consequências:** Medir antes infla o p95 de forma intermitente.

## e2e-seed

### 0012.22 Transcrição semeada sinteticamente nos cenários E2E

- **Onde:** `e2e/apoio/semear.ts`
- **Contexto:** A preparação real depende de modelos de fala indisponíveis no CI.
- **Decisão:** e2e/apoio/semear.ts gera mídia sintética com FFmpeg lavfi e escreve `Analysis` prontas (`analise`) com palavras espaçadas por igual, rodando fora do runner com --experimental-strip-types.
- **Consequências:** Usar a preparação real no CI exige os modelos; mudanças no formato de `Analysis` precisam ser refletidas em `analise`.

### 0012.23 Cópias sintéticas recebem metadado próprio para ter sha256 distinto

- **Onde:** `e2e/apoio/semear.ts`
- **Contexto:** O Projeto identifica Mídias pelo sha256; cópias idênticas seriam deduplicadas.
- **Decisão:** Em e2e/apoio/semear.ts (`extensa` e `fila`), cada cópia via `-c copy` recebe `-metadata comment=<id>`, o que muda os bytes sem re-encodar.
- **Consequências:** Remover o metadado faz as Mídias colidirem no sha256 e o cenário perde fontes.

## engine-patch

### 0012.24 Transcrição gold com três propriedades que só o patch PT-BR trata

- **Onde:** `tests/engine-gold.test.ts`
- **Contexto:** O patch local do motor muda pontuação terminal, detecção de idioma e léxico de soft filler; sem ele nada quebra, só o corte piora.
- **Decisão:** tests/engine-gold.test.ts: TRANSCRIPT tem ponto final ASCII, acento (para guess_language devolver 'pt') e um 'tá' solto.
- **Consequências:** Simplificar o fixture tira a cobertura do patch sem nenhum teste falhar.

### 0012.25 Teste gold do motor detecta perda silenciosa do patch PT-BR

- **Onde:** `tests/engine-gold.test.ts`
- **Contexto:** Sem o patch o motor devolve language 'en', has_terminal_punct false e soft vazio, e nada disso vira erro.
- **Decisão:** tests/engine-gold.test.ts roda scripts/condense.py index e afirma os três efeitos juntos.
- **Consequências:** Apagar ou pular o teste deixa uma atualização do motor perder o patch sem aviso.

## studio-ui-tests

### 0012.26 Divisão legacy/studio verificada no texto do page.js

- **Onde:** `tests/studio-page-boot.test.ts`
- **Contexto:** page.js tem top-level await e não roda no DOM falso; o studio não pode vazar para a legacy.
- **Decisão:** tests/studio-page-boot.test.ts lê page.js como texto e afirma uma única leitura da meta decupa-editor-ui e imports de studio-* só via STUDIO_MODULOS.
- **Consequências:** Trocar por execução no DOM falso não funciona; afrouxar as asserções deixa o studio vazar para a legacy.

## test-harness

### 0012.27 Testes casam fontes por nome por causa do realpath

- **Onde:** `tests/assembly-delivery.test.ts`
- **Contexto:** source.path é gravado com realpath; no macOS o tmpdir /var vira /private/var, então comparar caminhos crus falha.
- **Decisão:** tests/assembly-delivery.test.ts compara basename(s.path) em vez do caminho completo.
- **Consequências:** Comparar caminho absoluto faz o teste falhar só no macOS.

### 0012.28 Executor fake só grava destino absoluto

1. **Decisão:** tests/assembly-flow.test.ts: o executor fake só grava quando isAbsolute(dest). (`tests/assembly-flow.test.ts`)
   - **Contexto:** ffmpeg -hide_banner -encoders (detecção de hardware) não tem arquivo de saída; o último argumento seria tratado como destino e criaria '-encoders' no cwd.
   - **Consequências:** Remover o filtro suja o cwd do teste com arquivos espúrios.
2. **Decisão:** tests/assembly-flow.test.ts: segundo executor fake também filtra por isAbsolute(dest). (`tests/assembly-flow.test.ts`)
   - **Contexto:** ffmpeg -encoders não tem arquivo de saída e criaria '-encoders' no cwd.
   - **Consequências:** Remover o filtro suja o cwd do teste.

### 0012.29 Fixtures geradas com escrita em temporário e rename

- **Onde:** `tests/fixtures/timeline-reference.ts`
- **Contexto:** Os workers do vitest geram o mesmo arquivo em paralelo.
- **Decisão:** tests/fixtures/timeline-reference.ts: exactReferenceMp4() grava em temporário e renomeia para tests/fixtures/generated/.
- **Consequências:** Escrever direto no destino deixa um worker ler MP4 parcial.

### 0012.30 Proxy longo com MP4 minúsculo de imagem parada

- **Onde:** `tests/fixtures/timeline-reference.ts`
- **Contexto:** Testes precisam de MP4 com duração longa sem custo de encode proporcional à duração.
- **Decisão:** tests/fixtures/timeline-reference.ts: stillDurationMp4() gera MP4 16×16 sem áudio com encode stillimage, cacheado por duração.
- **Consequências:** Trocar por encode normal deixa a suíte lenta para durações longas.

## test-isolation

### 0012.31 Guarda de rede externa em todos os testes

- **Onde:** `tests/no-external-network.ts`
- **Contexto:** Ausência de chave não impede uma regressão de enviar mídia.
- **Decisão:** tests/no-external-network.ts: networkGuard() substitui o fetch global e só libera loopback; provedores usam fetchImpl falso; clientes http/https/undici próprios exigem injeção falsa.
- **Consequências:** Clientes HTTP fora do fetch global escapam do guarda.

### 0012.32 assertClear falha mesmo se o fetch bloqueado for engolido

- **Onde:** `tests/no-external-network.ts`
- **Contexto:** Código pode capturar o erro de rede.
- **Decisão:** tests/no-external-network.ts: assertClear() verifica a lista de tentativas.
- **Consequências:** Depender só da exceção deixa regressões passarem.

### 0012.33 mtimeCached bloqueado para ~/.decupa

- **Onde:** `tests/no-external-network.ts`
- **Contexto:** O cache lê metadados antes do arquivo.
- **Decisão:** tests/no-external-network.ts: mock de config-cache devolve null sob ~/.decupa.
- **Consequências:** Sem o mock a suíte lê configuração real.

### 0012.34 readCredentials ignora o HOME real

- **Onde:** `tests/no-external-network.ts`
- **Contexto:** Credenciais reais poderiam gerar cobrança.
- **Decisão:** tests/no-external-network.ts: mock de credentials devolve null para o HOME real.
- **Consequências:** Remover o mock permite chamadas pagas reais.

### 0012.35 exclude do vitest estende configDefaults e ignora work/

- **Onde:** `vitest.config.ts`
- **Contexto:** Um exclude próprio substitui o padrão do vitest em vez de somar; work/ guarda snapshots históricos com testes antigos.
- **Decisão:** vitest.config.ts: exclude = [...configDefaults.exclude, 'work/**'].
- **Consequências:** Tirar o spread faz o vitest rodar testes de node_modules; tirar work/** roda snapshots antigos.

### 0012.36 vitest zera as variáveis de chave

- **Onde:** `vitest.config.ts`
- **Contexto:** Quem desenvolve exporta chaves; sem zerar, a suíte local pode pagar.
- **Decisão:** vitest.config.ts: test.env zera OPENAI_API_KEY, TYPESAFE_API_KEY, DECUPA_COMPANY_* e demais chaves, a mesma lista que o CI zera mais a configuração de empresa.
- **Consequências:** Remover uma variável permite chamada paga real durante os testes.

### 0012.37 vitest zera DECUPA_EDITOR_UI

- **Onde:** `vitest.config.ts`
- **Contexto:** Com o studio ligado no ambiente, os testes da legacy falhariam.
- **Decisão:** vitest.config.ts: DECUPA_EDITOR_UI vazio no test.env.
- **Consequências:** Remover faz a suíte depender do ambiente de quem roda.
