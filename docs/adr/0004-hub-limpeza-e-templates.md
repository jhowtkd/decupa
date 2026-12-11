# ADR 0004: Hub, limpeza e templates

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## cleanup-export

### 0004.1 Plano da Limpeza serializado e export sobre snapshot do clique

1. **Decisão:** withPlan = serialQueue() (apps/cli/src/app/cleanup/routes.ts) serializa replan e leitura do plano; cacoetes ficam fora de propósito porque a fila do planejamento já funde keep e cacoetes sobrepostos. (`apps/cli/src/app/cleanup/routes.ts`)
   - **Contexto:** Há um plano publicado por Limpeza; um /keep entre o replan do export e a leitura trocaria o corte entregue.
   - **Consequências:** Sem a fila, o export pode entregar um corte diferente do clicado.
2. **Decisão:** O export MP4 em apps/cli/src/app/cleanup/routes.ts copia o plano do clique para um mkdtemp .decupa-export-*/out/condense_plan.json e renderiza a partir dele. (`apps/cli/src/app/cleanup/routes.ts`)
   - **Contexto:** O arquivo de plano compartilhado pode mudar enquanto o export espera a fila global.
   - **Consequências:** Renderizar do plano compartilhado entrega um corte diferente do pedido.
3. **Decisão:** Em apps/cli/src/app/cleanup/routes.ts o export entra na fila global via serializeMp4Export sem mudar o estágio do job; exports do mesmo Projeto são serializados porque compartilham corte.mp4. (`apps/cli/src/app/cleanup/routes.ts`)
   - **Contexto:** O estágio do job descreve a preparação da Mídia; o export é uma requisição à parte e todos gravam corte.mp4.
   - **Consequências:** Mudar o estágio confunde a tela; exports paralelos corrompem corte.mp4.

### 0004.29 Plano, transcrição remapeada e seleção publicados pela mesma troca

- **Onde:** `apps/cli/src/condense/cleanup-artifacts.ts` e `apps/cli/src/condense/cleanup-planning.ts`.
- **Contexto:** O motor escreve a transcrição antes de terminar. Restaurar só o plano depois de um erro deixava a transcrição nova disponível para o corte anterior. Publicar o plano antes da sessão, por sua vez, deixava a exportação e a retomada partirem de versões diferentes do corte.
- **Decisão:** O motor usa uma pasta por geração como raiz, inclusive para seus caminhos padrão. Ele lê o índice original por um link e recebe as mesmas opções. Os caminhos já usados pelos downloads apontam para a geração corrente. Na primeira troca, esses caminhos passam a apontar para uma cópia dos mesmos artefatos antigos. A seleção e as decisões de cacoetes são preparadas na própria geração. Um único rename publica os quatro artefatos; exportação e retomada leem esse ponteiro. Os caminhos legados continuam apontando para a geração corrente, e a retomada de projetos sem sessão na geração ainda lê o par legado e recupera seu diário, se houver. Falha, cancelamento antes da troca ou descarte durante o cálculo deixam a versão publicada intacta. Falha de gravação é erro no pedido, não confirmação com aviso.
- **Consequências:** Não mudam a URL, o nome, o conteúdo do arquivo nem o caminho devolvido pelo export. Downloads já abertos continuam lendo a geração que abriram; leituras concorrentes com a remoção da geração anterior repetem a abertura se necessário. O CLI de condense chamado diretamente mantém as saídas originais.

## export-gate

### 0004.2 Hash do gate de export sobre o assembly canônico

- **Onde:** `apps/cli/src/app/hub-actions.additional.test.ts`
- **Contexto:** O armazenamento normaliza o Project ao persistir; fixtures podem não estar normalizadas.
- **Decisão:** O hash da referência do gate é calculado sobre `validateProject(base)`, o mesmo formato que o storage persiste.
- **Consequências:** Calcular sobre o objeto cru gera hash divergente e bloqueia exports válidos.

## fillers-audition

### 0004.3 Audição de filler com contexto por lado

- **Onde:** `apps/cli/src/app/fillers-ui.js`
- **Contexto:** Ao ouvir um filler o editor precisa de contexto antes e depois, sem ouvir unidades já descartadas.
- **Decisão:** `fillerAudition` (fillers-ui.js) percorre cada direção com orçamento próprio de 1,5 s, pulando unidades não mantidas e gerando faixas separadas.
- **Consequências:** Um orçamento compartilhado ou faixa contínua reproduziria áudio descartado e distorceria a decisão do editor.

## hub-activity

### 0004.4 Falha ao observar a fila não esconde Projetos

- **Onde:** `apps/cli/src/app/hub-activity.ts`
- **Contexto:** Ler a fila/ocupantes do coordinator pode falhar (arquivo em escrita, permissão).
- **Decisão:** `readCoordinatorActivity` (hub-activity.ts) usa allSettled e devolve `queueUnavailable: true` em vez de lançar ou fingir fila vazia.
- **Consequências:** Lançar apagaria a lista do hub; devolver só `[]` mostraria fila vazia falsa.

### 0004.5 Observação de atividade é só leitura

- **Onde:** `apps/cli/src/app/hub-activity.ts`
- **Contexto:** O hub consulta a atividade de todos os Projetos com frequência.
- **Decisão:** `projectActivity` (hub-activity.ts) só chama `queue`/`holders` do coordinator; nunca `withSlot` nem inicia runtime.
- **Consequências:** Chamar algo que reivindica slot no polling do hub travaria a fila real.

## hub-batch-actions

### 0004.6 Ações em lote: snapshot orienta, rota decide

- **Onde:** `apps/cli/src/app/hub/batch.js`
- **Contexto:** O snapshot de atividade do hub pode ficar obsoleto antes do clique (reserva de edição, revisão nova).
- **Decisão:** `runProjectAction` (hub/batch.js) filtra pelo snapshot, mas revisão, reserva e permissões são revalidadas na rota HTTP; cancelar é idempotente.
- **Consequências:** Confiar só no snapshot permitiria exportar revisão obsoleta ou Projeto reservado.

### 0004.7 Ações em lote executadas em série

- **Onde:** `apps/cli/src/app/hub/page.js`
- **Contexto:** Exportar vários Projetos de uma vez geraria rajada de renders pesados.
- **Decisão:** hub/page.js executa `runProjectAction` em série, registrando cada falha no Projeto correspondente.
- **Consequências:** Paralelizar sobrecarrega a máquina e mistura erros.

## hub-gaveta

### 0004.8 Gaveta Novo Projeto separada do DOM

- **Onde:** `apps/cli/src/app/hub/gaveta.js`
- **Contexto:** Fila de envios, retomada e mensagens precisam de testes rápidos sem navegador.
- **Decisão:** hub/gaveta.js expõe `criarGaveta` como máquina de estado pura; hub/page.js desenha e repassa eventos.
- **Consequências:** Acessar o DOM dentro de gaveta.js quebra os testes em Node.

### 0004.9 Validação autoritativa no servidor

- **Onde:** `apps/cli/src/app/hub/gaveta.js`
- **Contexto:** Só o servidor lê o arquivo de verdade (ffprobe) e o link do Drive.
- **Decisão:** `validarArquivo` e `validarDriveUrl` (hub/gaveta.js) recusam só o trivial; o resto é decidido pelo servidor (422).
- **Consequências:** Duplicar regras no cliente cria divergência e recusa mídias válidas.

### 0004.10 Envios da gaveta em série

1. **Decisão:** `criarGaveta` (hub/gaveta.js) inicia um envio por vez, pela função `proximo`, na ordem de escolha. (`apps/cli/src/app/hub/gaveta.js`)
   - **Contexto:** O progresso de vários envios simultâneos é ilegível e disputa banda.
   - **Consequências:** Paralelizar exige repensar progresso e pausa.
2. **Decisão:** `proximo` (hub/gaveta.js) é o único ponto que inicia envios e respeita pausa e fila de um por vez. (`apps/cli/src/app/hub/gaveta.js`)
   - **Contexto:** O progresso de vários envios simultâneos é ilegível e disputa banda.
   - **Consequências:** Iniciar envios em outro lugar ignora pausa e concorrência.

### 0004.11 Mídia repetida na gaveta é descartada

- **Onde:** `apps/cli/src/app/hub/gaveta.js`
- **Contexto:** O acervo endereça por SHA-256: o mesmo arquivo com outro nome devolve o mesmo id.
- **Decisão:** Na gaveta (hub/gaveta.js), um envio cujo `mediaId` já está na lista é removido com aviso.
- **Consequências:** Manter as duas entradas faria o Fluxo Limpeza recusar o Projeto por ter duas Mídias.

### 0004.12 Criação agendada depende de envios ativos

1. **Decisão:** Em hub/gaveta.js, `pausar` e `fechar` desistem da criação agendada e `criar` recusa agendar com fila pausada. (`apps/cli/src/app/hub/gaveta.js`)
   - **Contexto:** A criação do Projeto pode ser agendada para quando os envios terminarem; envios pausados nunca terminam.
   - **Consequências:** Agendar com fila pausada prometeria um Projeto que nunca é criado.
2. **Decisão:** Em hub/gaveta.js, `criar` agenda a criação enquanto há envios correndo; `pausar` e `fechar` desistem dela. (`apps/cli/src/app/hub/gaveta.js`)
   - **Contexto:** A criação do Projeto pode ser agendada para quando os envios terminarem; envios pausados nunca terminam.
   - **Consequências:** Agendar com fila pausada prometeria um Projeto que nunca é criado.
3. **Decisão:** `fechar` (hub/gaveta.js) pausa envios (retomáveis pelo offset salvo) e desiste da criação agendada. (`apps/cli/src/app/hub/gaveta.js`)
   - **Contexto:** O usuário que fecha a gaveta não quer um Projeto criado depois.
   - **Consequências:** Manter a criação criaria Projetos fantasmas.

## hub-page

### 0004.13 Token de carga evita resposta fora de ordem

- **Onde:** `apps/cli/src/app/hub/page.js`
- **Contexto:** O hub sonda a lista periodicamente; respostas podem chegar fora de ordem.
- **Decisão:** `load` (hub/page.js) incrementa `state.loadToken` e descarta respostas de cargas mais antigas.
- **Consequências:** Remover o token deixa uma resposta lenta sobrescrever dados mais novos.

### 0004.14 Foco e anúncios preservados no re-render da gaveta

1. **Decisão:** hub/page.js guarda `data-foco` antes do render e restaura depois (`focoDentro`/`restaurarFoco`); `definirTexto` só regrava texto que mudou. (`apps/cli/src/app/hub/page.js`)
   - **Contexto:** A lista da gaveta é refeita via innerHTML a cada progresso, o que perde foco e reanuncia alertas.
   - **Consequências:** Sem isso, teclado e leitor de tela perdem a posição e ouvem anúncios repetidos.
2. **Decisão:** `definirTexto` (hub/page.js) só atribui textContent quando muda. (`apps/cli/src/app/hub/page.js`)
   - **Contexto:** Regravar o mesmo texto num live region reanuncia o alerta.
   - **Consequências:** Regravar sempre faz o leitor de tela repetir o alerta a cada progresso.

### 0004.15 Fechamento do dialog com envio em andamento

- **Onde:** `apps/cli/src/app/hub/page.js`
- **Contexto:** O `<dialog>` fecha com Esc disparando `cancel`, sem passar pelos botões.
- **Decisão:** hub/page.js intercepta `cancel` e chama `pedirFechamento` quando há envio em andamento.
- **Consequências:** Sem o handler, Esc fecha sem confirmação.

### 0004.16 Input de arquivo zerado após seleção

- **Onde:** `apps/cli/src/app/hub/page.js`
- **Contexto:** O navegador não dispara `change` ao escolher de novo o mesmo arquivo.
- **Decisão:** hub/page.js zera `fileInput.value` após ler os arquivos.
- **Consequências:** Sem isso o usuário não consegue reenviar um arquivo removido.

## keeplist

### 0004.17 Keep-list preserva a largura do id

- **Onde:** `apps/cli/src/app/keeplist.js`
- **Contexto:** Ids de unidade têm zero-padding variável; aulas longas passam de 999 unidades.
- **Decisão:** `keepListFrom` guarda o id original de fim e `expandKeepList` usa a largura do id recebido (keeplist.js).
- **Consequências:** Reconstruir com padStart(3) gera faixa errada e corta no lugar errado sem erro.

## recipe-analysis-cache

### 0004.18 Migração só de cache visual legado completo

- **Onde:** `apps/cli/src/app/templates/analysis.ts`
- **Contexto:** Caches recipe-v1 podem estar incompletos ou inválidos.
- **Decisão:** `legacyVisual` em `analyzeRecipe` (apps/cli/src/app/templates/analysis.ts) só reaproveita o visual legado se cobre a duração inteira e valida; qualquer erro devolve null para refazer.
- **Consequências:** Migrar cobertura parcial gera receitas com lacunas; propagar o erro impede o reparo.

### 0004.19 Uma chave de cache por etapa da análise

- **Onde:** `apps/cli/src/app/templates/analysis.ts`
- **Contexto:** Trocar o modelo de visão não deve custar outra ASR.
- **Decisão:** `analyzeRecipe` usa `stageWork(etapa, chave)` separado para speech, visual e rules; a chave de rules inclui os hashes das entradas.
- **Consequências:** Uma chave única refaria ASR a cada troca; sem incluir as entradas, regras ficam desatualizadas.

### 0004.20 Regras legadas só para as mesmas entradas

- **Onde:** `apps/cli/src/app/templates/analysis.ts`
- **Contexto:** Uma edição no cache v2 ou troca de modelo exige nova síntese, mesmo havendo recipe-v1.
- **Decisão:** `legacyRules` só reaproveita regras legadas quando hash(speech) e hash(visual) coincidem com os legados e a visão é a padrão.
- **Consequências:** Reaproveitar sem conferir serve regras de outras entradas.

## review

### 0004.21 Revisão inclui unidades descartadas

- **Onde:** `apps/cli/src/app/review.ts`
- **Contexto:** Restaurar uma unidade e mostrar o texto que saiu exigem os dados das descartadas.
- **Decisão:** `buildReview` (review.ts) devolve todas as unidades em ordem de fonte com o estado `kept`.
- **Consequências:** Enviar só as mantidas obriga ida ao servidor para restaurar e deixa marcadores colapsados sem texto.

## review-ui

### 0004.22 Gerações de revisão ignoram respostas obsoletas

- **Onde:** `apps/cli/src/app/review-generation.js`
- **Contexto:** Cliques de keep e polls disparam requisições cujas respostas chegam fora de ordem.
- **Decisão:** `reviewGeneration` (review-generation.js) numera envios e só aplica a resposta mais recente, ignorando polls enquanto há clique pendente.
- **Consequências:** Sem isso a seleção do usuário é desfeita por resposta antiga.

## templates-api

### 0004.23 Referência de receita só via acervo

- **Onde:** `apps/cli/src/app/templates/routes.ts`
- **Contexto:** Aceitar caminho do pedido permitiria ler arquivos arbitrários do servidor.
- **Decisão:** `reference` em `createTemplateRuntime` aceita `mediaId` do acervo; `selectFn` existe só para clientes locais que o injetam; nenhum caminho vem do pedido.
- **Consequências:** Aceitar caminho do cliente abre leitura arbitrária de arquivos.

### 0004.24 Memo do hash da referência por tamanho e mtime

- **Onde:** `apps/cli/src/app/templates/routes.ts`
- **Contexto:** O player faz dezenas de Range requests; hash do vídeo inteiro em cada uma travava a tela.
- **Decisão:** `sameReference` em `createTemplateRuntime` hasheia uma vez e reaproveita enquanto tamanho e mtime não mudam, como `verifySourceIdentity`.
- **Consequências:** Remover o memo trava o player; confiar só no memo sem rehash ao mudar serve referência trocada.

## templates-ui

### 0004.25 Seleção de referência não altera nada até confirmar

- **Onde:** `apps/cli/src/app/templates/page.js`
- **Contexto:** Cancelar ou falhar no envio não pode perder o rascunho.
- **Decisão:** `selectReference` em apps/cli/src/app/templates/page.js só envia o mediaId escolhido à API; cancelar devolve null e o formulário e a receita ficam iguais.
- **Consequências:** Enviar antes da confirmação perde alterações não salvas.

### 0004.26 Acompanhamento da análise sobrevive a ticks perdidos

- **Onde:** `apps/cli/src/app/templates/page.js`
- **Contexto:** Um tick pode cair durante outra ação (`busy`) ou falhar na rede.
- **Decisão:** `schedulePoll` em templates/page.js reagenda enquanto a mesma receita segue em `running`.
- **Consequências:** Sem reagendar, a tela para de atualizar no meio da análise.

## test-harness

### 0004.27 Mocks de módulo em arquivo de teste próprio

- **Onde:** `apps/cli/src/app/templates/routes-hash.test.ts`
- **Contexto:** `vi.mock` vale para o arquivo inteiro.
- **Decisão:** O mock de `@decupa/media` (hashFile) fica em routes-hash.test.ts, separado de routes.test.ts.
- **Consequências:** Juntar os arquivos faz o mock vazar para outros testes.

## ui-dom-safety

### 0004.28 Texto de usuário entra no DOM só por textContent

- **Onde:** `apps/cli/src/app/fillers-ui.js`
- **Contexto:** Transcrição e notas vêm de modelo/usuário e podem conter HTML.
- **Decisão:** fillers-ui.js monta nós com o helper `node`, que usa `textContent`, nunca `innerHTML`.
- **Consequências:** Trocar para innerHTML abre XSS com conteúdo de transcrição.
