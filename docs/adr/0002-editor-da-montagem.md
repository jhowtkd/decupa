# ADR 0002: Editor da montagem (front-end)

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## assembly-tests

### 0002.1 Testes esperam o singleFlight soltar

- **Onde:** `apps/cli/src/app/assembly/editor/briefing.test.ts`
- **Contexto:** O 202 resolve na mesma volta do event loop.
- **Decisão:** briefing.test.ts aguarda a chamada com vi.waitFor antes do 2º clique.
- **Consequências:** Sem a espera o teste mede a trava do singleFlight, não a regra de produto.

## canvas-format

### 0002.2 Folga de 1% para reconhecer proporções

- **Onde:** `apps/cli/src/app/assembly/editor/format.js`
- **Contexto:** Resoluções arredondadas para pares não batem exatamente com 16:9 etc.
- **Decisão:** formatRatio (format.js) aceita diferença relativa < 0.01 contra PROPORCOES.
- **Consequências:** Exigir igualdade mostraria razões estranhas; folga maior confundiria proporções vizinhas.

## delivery-verification

### 0002.3 Entrega exige aprovação da revisão atual

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** A UI e o servidor precisam concordar sobre quando a entrega é liberada.
- **Decisão:** renderDelivery (contexto.js) trava a entrega sem aprovação da revisão atual; export.ts recusa exportar sem aprovação (exportApproved).
- **Consequências:** Relaxar só um dos lados gera botões que falham ou exports sem aprovação.

### 0002.4 Conferência é manual e por revisão

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** Exportar não prova que a importação no Resolve deu certo.
- **Decisão:** verificacao.json é por revisão; renderDelivery/verifyView não herdam confirmação e só /project/verify-import confirma.
- **Consequências:** Confirmar no export ou herdar entre revisões libera entregas não conferidas.

### 0002.5 Links da entrega só para export da revisão aprovada

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Mostrar links antes do export gera 404.
- **Decisão:** deliveryFormats (rail.js) exige finalApprovedRevision === revision e verificacao.revision igual; legendas indisponíveis só removem .vtt/.srt.
- **Consequências:** Bloquear a entrega por falha de legenda impede MP4/OTIO.

## editor-a11y

### 0002.6 Ícones decorativos e sem emoji

- **Onde:** `apps/cli/src/app/assembly/editor/icons.js`
- **Contexto:** Leitores de tela e consistência visual.
- **Decisão:** ICON (icons.js) gera SVG com aria-hidden; o rótulo ou aria-label carrega o significado; a UI não usa emoji nem glifo unicode.
- **Consequências:** Usar emoji ou ícone sem rótulo quebra acessibilidade e o padrão visual.

### 0002.7 Atualizações não roubam foco

1. **Decisão:** mountActivity (progress.js) atualiza conteúdo sem substituir controles. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** Atualizações frequentes de progresso recriariam controles.
   - **Consequências:** Recriar controles faz o foco do teclado pular.
2. **Decisão:** renderScenes (rail.js) usa sameSceneNav e paintSceneCurrent para atualizar sem recriar. (`apps/cli/src/app/assembly/editor/rail.js`)
   - **Contexto:** Recriar a lista de cenas tira o foco do link.
   - **Consequências:** Recriar sempre faz o foco pular.

### 0002.8 Bloco de legenda agrupada usa title

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia-legenda-agrupada.test.ts`
- **Contexto:** aria-label em span genérico não é anunciado.
- **Decisão:** legendaHtml (sequencia.js) põe o intervalo em title e não usa aria-label.
- **Consequências:** Usar aria-label em span gera markup inválido.

### 0002.9 Alças de cena fora do slider

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Botões dentro do slider não são vistos pelo leitor de tela.
- **Decisão:** alcasDasCenas (sequencia.js) cria camada separada com uma parada de Tab.
- **Consequências:** Pôr as alças dentro do slider esconde-as.

## editor-ai-adjust

### 0002.10 Ajuste com IA trava no clique

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** Ajuste é trabalho longo e o servidor cancela o anterior quando chega outro.
- **Decisão:** paintAdjust/adjustButtonView (contexto.js) travam o botão enquanto requestAdjust está em voo.
- **Consequências:** Liberar o botão leva a cancelamentos e cobranças repetidas.

## editor-api

### 0002.11 Poller do projeto sem consultas sobrepostas

- **Onde:** `apps/cli/src/app/assembly/editor/api.js`
- **Contexto:** refresh pode notificar o estado, que chama schedule de novo.
- **Decisão:** createProjectPoller (editor/api.js) guarda timer e inflight e só agenda quando ambos estão livres.
- **Consequências:** Sem a guarda, cada notificação criaria timers paralelos.

## editor-briefing

### 0002.12 Briefing salvo antes de preparar

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Edições durante a chamada de salvar ficariam de fora.
- **Decisão:** createBriefingDraft.flush (rail.js) repete o save enquanto houve edição durante a chamada.
- **Consequências:** Sem o laço, o prepare roda com briefing desatualizado.

### 0002.13 Sem duração alvo enviado como 0

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** O campo numérico mantém um valor sugerido.
- **Decisão:** O read do briefing (rail.js) envia targetSeconds 0 quando noTarget está marcado.
- **Consequências:** Enviar o valor do campo mudaria a montagem para 60 s.

### 0002.14 Fechar o briefing não descarta

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Fechar por engano não pode perder o texto.
- **Decisão:** closeBriefing só fecha; discardBriefing chama briefing.discard.
- **Consequências:** Descartar no fechar perde edições.

## editor-cacoetes

### 0002.15 Exceções de cacoete não saem por ação em lote

- **Onde:** `apps/cli/src/app/assembly/editor/cacoetes.js`
- **Contexto:** Ações em lote poderiam desfazer exceções escolhidas uma a uma.
- **Decisão:** Em cacoetes.js, 'Cortar todos' só inclui itens com state 'signal'.
- **Consequências:** Incluir exceções no lote apaga escolhas explícitas do usuário.

## editor-error-handling

### 0002.16 Erros de rede exibidos pelo api.call

1. **Decisão:** Callers como createProjectPoller, mountActivity.retry e soltar() em sequencia.js engolem a exceção depois que api.call a exibiu. (`apps/cli/src/app/assembly/editor/api.js`)
   - **Contexto:** api.call já apresenta erros no status da página.
   - **Consequências:** Tratar de novo duplica mensagens; se api.call deixar de exibir, esses catch passam a esconder falhas.
2. **Decisão:** mountActivity engole a exceção do retry. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** retry() já atualiza o erro no estado.
   - **Consequências:** Se retry parar de gravar o erro, a falha some.
3. **Decisão:** soltar() (sequencia.js) engole a exceção. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** api.call mostra o erro na pílula.
   - **Consequências:** Se call parar de exibir, a falha some.

## editor-montage

### 0002.17 montage.js espelha words.ts

1. **Decisão:** montage.js reimplementa funções de words.ts sem DOM nem estado global. (`apps/cli/src/app/assembly/editor/montage.js`)
   - **Contexto:** Cliente e servidor precisam calcular as mesmas palavras e tempos.
   - **Consequências:** Alterar words.ts sem espelhar aqui gera divergência entre editor e render.
2. **Decisão:** effectiveWords (montage.js) substitui correções aligned e devolve array compartilhado que não pode ser alterado. (`apps/cli/src/app/assembly/editor/montage.js`)
   - **Contexto:** O catálogo efetivo é compartilhado entre chamadas pelo cache.
   - **Consequências:** Mutar o retorno corrompe o cache de todas as chamadas.

### 0002.18 Cache por identidade do objeto de projeto

- **Onde:** `apps/cli/src/app/assembly/editor/montage.js`
- **Contexto:** Recalcular catálogos a cada render é caro.
- **Decisão:** memo (montage.js) usa WeakMap por objeto de projeto; cada resposta do servidor é um objeto novo e nunca é mutado.
- **Consequências:** Mutar o projeto no cliente devolve dados velhos do cache.

### 0002.19 Intervalos fundidos só quando se sobrepõem

- **Onde:** `apps/cli/src/app/assembly/editor/montage.js`
- **Contexto:** Fundir intervalos encostados mudaria quais palavras contam como retidas.
- **Decisão:** disjointRanges (montage.js) funde apenas quando range.start < last.end.
- **Consequências:** Fundir intervalos que só encostam altera a contagem de palavras omitidas.

### 0002.20 Palavra corrigida detectada pelo ID ':c:'

- **Onde:** `apps/cli/src/app/assembly/editor/montage.js`
- **Contexto:** O cliente precisa saber se uma palavra veio de correção.
- **Decisão:** buildTakeWords marca corrected = word.id.includes(':c:'), formato gerado em words.ts.
- **Consequências:** Mudar o formato do ID em words.ts apaga a marca de correção no editor.

### 0002.21 Empate de início resolvido por ordem estável

- **Onde:** `apps/cli/src/app/assembly/editor/montage.js`
- **Contexto:** Palavras podem começar no mesmo instante.
- **Decisão:** buildWordTimes ordena spans com sort estável; no empate vence a última na ordem da montagem.
- **Consequências:** Trocar por ordenação instável muda a palavra acesa no playhead.

## editor-playback-coverage

### 0002.22 Assistido medido pela reprodução real

1. **Decisão:** cobertura.js (mountCobertura) usa HTMLMediaElement.played, ignora seek para frente, zera ao voltar ou trocar src e instala listeners uma vez por elemento; publica 'watched' e 'watchCoverage' no estado. (`apps/cli/src/app/assembly/editor/cobertura.js`)
   - **Contexto:** A aprovação exige que a prévia tenha sido assistida, e seek/troca de src não podem contar.
   - **Consequências:** Instalar listeners por render duplica contagem; ler da posição permite aprovar com seek.
2. **Decisão:** mountStage (contexto.js) só lê 'watched'/'watchCoverage'; os listeners do player pertencem a mountCobertura. (`apps/cli/src/app/assembly/editor/contexto.js`)
   - **Contexto:** Vários módulos leem o estado de reprodução.
   - **Consequências:** Adicionar listeners aqui duplica a contagem de cobertura.
3. **Decisão:** playback.js guarda a cobertura própria e credita só a interseção do avanço com played; quem o alimenta é cobertura.js (o comentário ainda cita contexto.js). (`apps/cli/src/app/assembly/editor/playback.js`)
   - **Contexto:** HTMLMediaElement.played não zera quando se volta.
   - **Consequências:** Ler direto de played permitiria aprovar após voltar.

### 0002.23 Assistido revogado quando a duração muda

- **Onde:** `apps/cli/src/app/assembly/editor/cobertura.js`
- **Contexto:** Metadados podem mudar a duração após o assistido ser marcado.
- **Decisão:** settleWatched (cobertura.js) marca quando cobre e chama resetWatched quando deixa de cobrir.
- **Consequências:** Sem revogar, uma prévia mais longa ficaria aprovável sem ter sido vista.

### 0002.24 Velocidade vale por trecho, sem retroagir

1. **Decisão:** cobertura.js chama readPlayback no ratechange antes de a nova velocidade valer. (`apps/cli/src/app/assembly/editor/cobertura.js`)
   - **Contexto:** O teto de avanço por leitura depende da velocidade em vigor.
   - **Consequências:** Sem isso, mudar para 16× creditaria retroativamente um salto.
2. **Decisão:** playbackReading usa coverage.rate (anterior) no teste de STEP. (`apps/cli/src/app/assembly/editor/playback.js`)
   - **Contexto:** Mudar para 16× não pode justificar retroativamente um salto.
   - **Consequências:** Usar a velocidade atual permite fraudar a cobertura.

### 0002.25 Teto de avanço por leitura (STEP = 2 s)

- **Onde:** `apps/cli/src/app/assembly/editor/playback.js`
- **Contexto:** timeupdate chega a cada 15–250 ms, ~1 s em aba de fundo.
- **Decisão:** STEP = 2 em playback.js, multiplicado pela velocidade em vigor.
- **Consequências:** Teto menor perde cobertura em abas de fundo; maior permite recreditar saltos sem evento.

### 0002.26 Folga nas bordas (EDGE = 0,25 s)

- **Onde:** `apps/cli/src/app/assembly/editor/playback.js`
- **Contexto:** O primeiro e o último timeupdate caem até 250 ms do 0 e da duração.
- **Decisão:** EDGE = 0.25 em playback.js é usada por coverageComplete.
- **Consequências:** Sem folga a prévia nunca fica completa.

### 0002.27 Assistido exige trecho contínuo do início ao fim

- **Onde:** `apps/cli/src/app/assembly/editor/playback.js`
- **Contexto:** A soma de trechos poderia atingir a duração com buracos.
- **Decisão:** coverageComplete (playback.js) exige um span com a <= EDGE e b >= duração − EDGE.
- **Consequências:** Usar a soma permite aprovar sem ver um trecho.

## editor-preparation

### 0002.28 Etapa da execução vem da operação corrente

- **Onde:** `apps/cli/src/app/assembly/editor/progress.js`
- **Contexto:** Uma preparação concluída guarda a última etapa.
- **Decisão:** activityView (progress.js) usa a etapa da preparação só se running/interrompida/cancelada.
- **Consequências:** Usar a etapa guardada mostra uma etapa antiga em nova análise.

### 0002.29 Cancelado prevalece sobre falha anterior

1. **Decisão:** sourceProgress (rail.js) mostra 'Cancelada' e põe a falha no detalhe. (`apps/cli/src/app/assembly/editor/rail.js`)
   - **Contexto:** Uma etapa pode falhar antes de o usuário cancelar.
   - **Consequências:** Mostrar erro após cancelar confunde.
2. **Decisão:** sourceProgress trata prep cancelado + analysis error como cancelado. (`apps/cli/src/app/assembly/editor/rail.js`)
   - **Contexto:** Preparação de prévia não tem entradas em sources.
   - **Consequências:** Sem o caso, o erro antigo reaparece.

### 0002.30 Preparação ocupada inclui operação 'preparing'

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** O 202 chega antes de o servidor gravar 'running'.
- **Decisão:** preparationBusy (rail.js) considera operation.stage em BUSY_STAGES.
- **Consequências:** Sem isso, um novo prepare reinicia e cobra de novo.

### 0002.31 Navegação nunca dispara chamada paga

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** A ação principal mistura navegação e chamadas pagas.
- **Decisão:** primaryAction (rail.js) devolve stage para revisar/entregar; só montar/preparar chamam /project/prepare.
- **Consequências:** Misturar dispara cobrança ao navegar.

### 0002.32 Mídia nova exige preparar antes de revisar

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** A montagem existente ignora fontes sem análise.
- **Decisão:** primaryAction devolve 'preparar' se alguma fonte incluída não está em prep.sources.
- **Consequências:** Revisar mostraria uma montagem sem a mídia nova.

### 0002.33 Preparação ready sem cenas leva a montar

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Desfazer 'Preparar' deixa preparação ready e zero cenas.
- **Decisão:** primaryAction só manda revisar com cenas.
- **Consequências:** Sem o caso, o botão leva a uma revisão vazia.

### 0002.34 Preparação paga: um pedido por vez

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Montar, Preparar e Retomar são a mesma chamada paga.
- **Decisão:** prepareMontage (rail.js) usa singleFlight, recusa com preparationBusy e confirma com prepareNeedsConfirm.
- **Consequências:** Sem a guarda, cliques rápidos cobram duas vezes.

## editor-preview

### 0002.35 Prévia anterior visível durante o render

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** Re-renderizar a prévia deixaria o player vazio por segundos (comportamento V4 do spec do editor).
- **Decisão:** renderPreview em contexto.js mantém o src anterior e mostra chips 'prévia N' e 'atualizando → rev'.
- **Consequências:** Limpar o src ao renderizar volta a piscar o player e perde a posição.

### 0002.36 Prévia obsoleta reagenda via evento do bootstrap

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** O agendamento automático de prévia mora no bootstrap page.js.
- **Decisão:** refreshPreviewAction recebe onStale que dispara 'decupa:schedule-preview'; assembly/page.js escuta e chama scheduleAutoPreview.
- **Consequências:** Renomear o evento ou mover scheduleAutoPreview quebra a retomada silenciosamente.

### 0002.37 Atualizar prévia: um render por vez, 409 sem loop

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** Prévia obsoleta (409) poderia disparar um novo render em ciclo.
- **Decisão:** refreshPreviewAction (contexto.js) usa singleFlight e, em 409/erro, reconcilia e chama onStale uma vez.
- **Consequências:** Repetir o render no 409 cria loop de renders pagos/pesados.

## editor-reservation

### 0002.38 Diálogos de leitura liberados na Reserva

- **Onde:** `apps/cli/src/app/assembly/editor/progress.js`
- **Contexto:** Sem a Reserva, controles de edição ficam desabilitados.
- **Decisão:** mountActivity marca o gatilho e o diálogo com data-edit-reservation-dialog.
- **Consequências:** Sem o atributo, a Atividade fica inacessível sem a Reserva.

## editor-review-approval

### 0002.39 Aprovação exige prévia atual, não prévia assistida até o fim

- **Onde:** `apps/cli/src/app/assembly/editor/watched.js`
- **Contexto:** Exigir que a prévia seja assistida até o fim bloquearia aprovações legítimas; não exigir nada permitiria aprovar uma prévia desatualizada.
- **Decisão:** watchedState (apps/cli/src/app/assembly/editor/watched.js) libera canApprove sempre que previewRevision === revision; 'assistida' (ended na revisão da prévia) só muda o rótulo e, sem ela, a UI pede confirmação antes de aprovar.
- **Consequências:** Tornar 'assistida' obrigatória muda o fluxo de aprovação; remover a confirmação deixa aprovar sem ver. A menção a 'Task 9' no comentário é referência de plano e pode ser removida.

## editor-review-gate

### 0002.40 Gate de aprovação da prévia

1. **Decisão:** O onclick de approveFinal (contexto.js) exige canApprove, pede window.confirm sem watched e envia watchedRevision = previewRevision; o back-end rejeita divergência. (`apps/cli/src/app/assembly/editor/contexto.js`)
   - **Contexto:** Aprovar deve corresponder à revisão que a pessoa viu.
   - **Consequências:** Enviar só baseRevision permitiria aprovar uma prévia diferente da vista.
2. **Decisão:** progress.js é só exibição; o gate está em watchedState (watched.js) e no servidor. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** progress.js poderia ser confundido com a regra de aprovação.
   - **Consequências:** Colocar regra em progress.js duplicaria e divergiria do gate.

### 0002.41 Anel nunca 100% sem assistido

1. **Decisão:** UNWATCHED_MAX = 0.99 em progress.js. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** Arredondamento poderia mostrar 100% sem cobertura completa.
   - **Consequências:** Remover o teto mostra 100% sem o gate liberar.
2. **Decisão:** watchProgress devolve 'falta assistir um trecho' quando clock(seen) === clock(duration). (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** Arredondamento do relógio mostraria tempos iguais com buraco.
   - **Consequências:** Remover leva a rótulo que parece vista inteira.

### 0002.42 Progresso pelos segundos cobertos

- **Onde:** `apps/cli/src/app/assembly/editor/progress.js`
- **Contexto:** Seek para frente não pode contar como visto.
- **Decisão:** watchProgress (progress.js) usa segundos cobertos e diz 'X de Y vistos'.
- **Consequências:** Usar a posição mais distante mostra progresso falso.

### 0002.43 Aprovação e cobertura são estados distintos

1. **Decisão:** reviewView (progress.js) mostra 'Prévia aprovada' sem preencher o anel quando a aprovação foi por exceção. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** A aprovação persiste no servidor; a cobertura só vale na sessão.
   - **Consequências:** Inferir cobertura da aprovação mostra 100% falso.
2. **Decisão:** approveButtonView mostra 'Aprovada' sem cadeado quando finalApprovedRevision === revision. (`apps/cli/src/app/assembly/editor/progress.js`)
   - **Contexto:** Após reload o assistido some mas a aprovação continua.
   - **Consequências:** Usar só o gate local trava uma versão já aprovada.

## editor-rhythm

### 0002.44 Ritmo proposto localmente, sem chamada paga

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** A escolha de perfil de ritmo precisa ser auditável antes da prévia.
- **Decisão:** O painel de ritmo em mountContexto compara pausas e oferece amostra antes/depois sem chamar modelo pago.
- **Consequências:** Usar IA aqui geraria custo em cada ajuste de ritmo.

### 0002.45 Proposta de ritmo dispensada não reabre

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** O polling reentrega a mesma proposta a cada ciclo.
- **Decisão:** dismissedRhythm em mountContexto guarda o id dispensado; rhythmDialogView não abre automaticamente para ele.
- **Consequências:** Sem guardar, o diálogo reabre a cada poll.

### 0002.46 Amostra de ritmo não recarrega no meio da escuta

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** Atribuir o mesmo src a um <audio> reinicia o carregamento.
- **Decisão:** paintRhythm só atribui el.src quando difere do atual.
- **Consequências:** Atribuir sempre interrompe a amostra a cada repintura.

## editor-state

### 0002.47 Deduplicar sets idênticos de project/operation no store

- **Onde:** `apps/cli/src/app/assembly/editor/state.js`
- **Contexto:** O polling devolve o mesmo projeto repetidas vezes; cada set notificaria assinantes que recriam mídia, timeline e campos em edição.
- **Decisão:** Em `state.js` (`createState().set`), as chaves project, operation, undoRevision, redoRevision e brollCandidates guardam um snapshot JSON e ignoram o set quando ele é idêntico ao anterior.
- **Consequências:** Remover a deduplicação faz cada poll recriar player e faixa e apagar o que a pessoa digita; novas chaves pesadas devem entrar na lista.

### 0002.48 Revisão nova invalida o "assistido"

- **Onde:** `apps/cli/src/app/assembly/editor/state.js`
- **Contexto:** A entrega exige que a prévia atual tenha sido assistida até o fim; uma edição gera outra prévia.
- **Decisão:** Em `state.js`, quando a revisão do projeto muda, `watched` volta a `{revision: null, ended: false}` e é notificado.
- **Consequências:** Sem isso uma aprovação valeria para conteúdo que ninguém assistiu; a trava da Entrega depende desse reset.

## editor-studio-bancada

### 0002.49 Etapas do studio são vistas por atributo, sem mover nós

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** Trocar de etapa não pode interromper o vídeo nem disparar processamento pago.
- **Decisão:** `studio-bancada.js` só altera `body[data-stage]`, `[data-rail]` e `[data-inspector]`, lidos pelo `studio.css`; nenhum nó sai do lugar, então o `<video id="previewPlayer">` único segue tocando, e nada no módulo chama a API.
- **Consequências:** Mover ou recriar nós ao trocar de etapa reinicia o player; chamar a API ao navegar quebra a garantia de que navegar nunca cobra.

### 0002.50 Larguras mínimas por etapa para fixar rail e inspector

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** Painéis fixos espremem texto e vídeo em telas estreitas, e a necessidade varia por etapa.
- **Decisão:** `PAINEIS` em `studio-bancada.js` define onde cada painel existe e o breakpoint para fixar (rail: Edição ≥1100px, padrão recolhido para a transcrição ficar na borda; inspector: Edição ≥1400px, Revisão ≥1024px porque não há texto ao lado). Abaixo disso o painel vira gaveta.
- **Consequências:** Mudar os números altera quando o layout vira gaveta; `studio-bancada.test.ts` fixa 1024/1100/1400.

### 0002.51 Preferência local relida antes de cada gravação

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** Várias abas gravam a mesma chave `decupa.studio.bancada.v1` no localStorage.
- **Decisão:** `writePreferencia` relê o storage e aplica uma única mudança (etapa de um projeto, escolha de um painel ou zoom); falha do storage (cota, modo privado) é engolida.
- **Consequências:** Gravar o objeto em memória sobrescreve o que outra aba gravou; deixar a exceção subir quebra a bancada em modo privado.

### 0002.52 Etapa inicial decidida na primeira resposta do projeto

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** Antes da primeira resposta não se sabe se há material, e a pessoa pode navegar antes disso.
- **Decisão:** Em `mountBancada`, sem etapa gravada a primeira resposta decide (`etapaDerivada`); com etapa gravada, projeto sem material volta a Materiais. `decidir` segura a gravação da preferência até lá, e navegar antes vence a decisão.
- **Consequências:** Gravar antes da decisão persiste uma etapa provisória; ignorar a navegação manual faz a tela pular sozinha.

### 0002.53 Gaveta sem fundo fecha quando o foco sai

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** A gaveta cobre controles sem um backdrop que bloqueie a interação.
- **Decisão:** Em `mountBancada`, o `focusout` de uma gaveta aberta a fecha, exceto quando o destino é o próprio botão (o clique fecha) ou o painel está empilhado no fluxo.
- **Consequências:** Sem isso o foco de teclado cai em controles cobertos pela gaveta.

### 0002.54 Decisão de etapa inicial adiada para microtask

- **Onde:** `apps/cli/src/app/assembly/editor/studio-bancada.js`
- **Contexto:** `state.js` troca a etapa quando a transcrição chega, comparando a etapa que leu antes de notificar.
- **Decisão:** A assinatura de project em `mountBancada` decide a etapa inicial em `queueMicrotask`, depois de `set("project")` terminar, para a troca feita por `state.js` vencer.
- **Consequências:** Decidir de forma síncrona faz as duas trocas competirem e a etapa final depender da ordem dos assinantes.

## editor-studio-busca

### 0002.55 Busca sobre o modelo editorial, não sobre o DOM

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** O texto é virtualizado: só parte das cenas está no DOM.
- **Decisão:** `studio-busca.js` indexa cenas, takes e material fora da montagem a partir do projeto; abrir, digitar e navegar não chamam a API nem mudam a seleção; o resultado vai pela chave "busca" e `texto.js` revela a ocorrência (monta a cena, abre a zona omitida, rola).
- **Consequências:** Buscar no DOM perde ocorrências em cenas desmontadas; mexer na seleção ao buscar destrói o trabalho da pessoa.

### 0002.56 Cache global de termos normalizados

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** Normalizar (NFD, sem acento e pontuação) cada palavra a cada indexação é caro, e o vocabulário falado se repete muito.
- **Decisão:** `termoDe` em `studio-busca.js` memoriza a normalização num Map limitado a `MAX_TERMOS = 50_000`.
- **Consequências:** Sem o teto o cache cresce sem limite em sessões longas; sem o cache a reindexação fica lenta em projetos grandes.

### 0002.57 Material fora da montagem conta uma vez, na cena mais próxima

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** Cada zona omitida lista a Mídia inteira menos a fala da própria cena, então a mesma palavra aparece em toda zona.
- **Decisão:** `construirIndice` conta só o que nenhum take usa, uma vez, na zona da cena cujo take da Mídia está mais perto no tempo (`cenaMaisPerto`), em sequências que param onde um take começa.
- **Consequências:** Indexar zona por zona multiplica ocorrências pelo número de cenas; deixar a frase atravessar material usado acha frases que não existem no texto.

### 0002.58 Chave de conteúdo do índice de busca

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** Cada resposta traz um objeto de projeto novo mesmo sem mudar o texto (poll, prévia).
- **Decisão:** `chaveDeConteudo` usa id, revisão e status das correções/análises: cenas e cortes só mudam com revisão nova, e o que muda na mesma revisão aparece no status e na contagem.
- **Consequências:** Usar a identidade do objeto reconstrói o índice a cada poll; omitir correções/análises deixa a busca com texto velho.

### 0002.59 Botão Buscar marcado com data-busca para seguir ativo no Modo Leitura

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** O Modo Leitura desabilita controles de edição, mas buscar só lê.
- **Decisão:** O toggle de busca recebe `data-busca`, que a lógica de Modo Leitura usa para não desabilitá-lo.
- **Consequências:** Remover o atributo desliga a busca para quem não tem a Reserva de Edição.

### 0002.60 Ctrl/Cmd+F interceptado só com foco no texto visível

- **Onde:** `apps/cli/src/app/assembly/editor/studio-busca.js`
- **Contexto:** A busca do navegador não enxerga as cenas virtualizadas.
- **Decisão:** `mountBusca` intercepta Ctrl/Cmd+F quando o foco está no cartão do texto e ele está visível; com o texto escondido (Entrega ocupa o cartão) o atalho fica com o navegador.
- **Consequências:** Interceptar sempre rouba a busca do navegador nas outras etapas; não interceptar faz a pessoa não achar palavras fora da janela virtualizada.

## editor-studio-formato

### 0002.61 Formato do studio preserva lado menor e fps, sem reenquadrar

- **Onde:** `apps/cli/src/app/assembly/editor/studio-formato.js`
- **Contexto:** Mudar a proporção altera o canvas de render e entrega; o render não reenquadra e a legenda do monitor não vai para o MP4.
- **Decisão:** `studio-formato.js` mostra a resolução de saída mantendo o lado menor e o fps atual (enviado no POST project/settings) e avisa as duas limitações antes de aplicar; é o único diálogo de formato do studio (`abrirFormato`), e o `#formatDialog` fica para a legacy.
- **Consequências:** Enviar sem fps ou com outro lado de referência muda a resolução sem aviso; remover os avisos esconde as faixas escuras e a legenda ausente no MP4.

### 0002.62 Medidas de saída sempre pares

- **Onde:** `apps/cli/src/app/assembly/editor/studio-formato.js`
- **Contexto:** O servidor exige largura e altura pares.
- **Decisão:** `par()` em `studio-formato.js` arredonda para o par mais próximo, no mínimo 2.
- **Consequências:** Medidas ímpares são recusadas pelo servidor.

## editor-studio-legendas

### 0002.63 Legenda segue a revisão do vídeo carregado

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** O player único pode estar mostrando uma prévia antiga; recriá-lo ou trocar o src interromperia a reprodução.
- **Decisão:** `studio-legendas.js` põe um `<track>` no `#previewPlayer` conforme o `data-rev` do vídeo carregado (não a revisão atual), nunca recria o player nem toca no src, e usa GET project/subtitles, o mesmo gerador da exportação.
- **Consequências:** Usar a revisão atual mostra legenda que não corresponde ao vídeo; tocar no src reinicia a prévia.

### 0002.64 Assinatura da legenda inclui correções e análises

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** Correção que termina de alinhar e análise refeita mudam as palavras sem subir a revisão.
- **Decisão:** `assinaturaLegenda` combina revisão, status das correções e key/wordsStatus das análises.
- **Consequências:** Usar só a revisão deixa a legenda velha depois de uma correção em segundo plano.

### 0002.65 Cache de legenda por revisão; revisão passada é imutável

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** Revisões passadas não mudam, mas a atual pode mudar dentro da mesma revisão.
- **Decisão:** O cache de `mountLegendas` guarda o pedido por revisão e, enquanto ela é a atual, a assinatura com que foi feito.
- **Consequências:** Sem a assinatura a revisão atual não se atualiza; sem o cache cada troca de vídeo refaz o pedido.

### 0002.66 Cache de legendas limitado a 6 revisões

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** Bastam a atual, a da prévia e alguma recém-passada.
- **Decisão:** `buscar` em `mountLegendas` remove as entradas mais antigas quando o cache passa de 6.
- **Consequências:** Sem limite o cache cresce com a sessão; limite menor refaz pedidos ao alternar prévia e atual.

### 0002.67 Track novo ligado explicitamente

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** O navegador cria o `<track>` recém-inserido com o modo desligado.
- **Decisão:** `colocarTrack` define `track.mode = "showing"`; a pessoa ainda pode desligar pelo player.
- **Consequências:** Sem isso a legenda não aparece.

### 0002.68 Troca de vídeo detectada por loadstart, emptied e observador de data-rev

- **Onde:** `apps/cli/src/app/assembly/editor/studio-legendas.js`
- **Contexto:** O vídeo muda por src novo, por src removido ou só pelo atributo data-rev.
- **Decisão:** `mountLegendas` escuta `loadstart` e `emptied` e usa MutationObserver no `data-rev` onde o navegador o tem.
- **Consequências:** Ouvir só um dos sinais deixa a legenda presa à revisão anterior.

## editor-studio-materiais

### 0002.69 Manifesto decupa.materiais.v1 separado do decupa.uploads.v1

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** O `File` não sobrevive a uma recarga, mas a fila precisa mostrar o que concluiu, o que ficou parcial e o que nunca começou.
- **Decisão:** `studio-fila.js` é um modelo sem DOM; grava por projeto o manifesto `decupa.materiais.v1` (estado e impressões) e deixa a retomada dos bytes com `decupa.uploads.v1` de `media-upload.js`. O envio anda um por vez, na ordem da escolha.
- **Consequências:** Fundir os dois storages quebra a retomada; enviar em paralelo conflita com a impressão como identidade do parcial.

### 0002.70 Manifesto relido antes de gravar

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** Outra aba pode gravar outro projeto no mesmo `decupa.materiais.v1`.
- **Decisão:** `gravarManifesto` relê o storage, troca só as entradas do projeto e engole falhas do storage.
- **Consequências:** Gravar a cópia em memória apaga projetos gravados por outra aba.

### 0002.71 TypeError do fetch tratado como queda de conexão

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** O fetch rejeita com `TypeError` quando a requisição nem chega ao servidor.
- **Decisão:** `quedaDeConexao` em `studio-fila.js` reconhece a queda por `erro.name === "TypeError"` e a fila para esperando o Retomar.
- **Consequências:** Tratar como erro comum marca o item como falho em vez de pausar a fila.

### 0002.72 Contrato dos transportes injetados em criarFila

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** A fila precisa funcionar no modo equipe (ResumableMediaUpload + POST project/media) e no local (POST project/import) sem conhecer o transporte.
- **Decisão:** `criarFila` recebe `enviar`, `adicionar`, `pausar`, `cancelar`, `parcial` e `fontes`; pausa chega como `UploadPausedError`, Reserva perdida como erro com `dono`, queda de conexão como `TypeError`; no local, retomar recomeça o arquivo.
- **Consequências:** Transportes que sinalizam erro de outro jeito fazem a fila marcar erro em vez de pausar ou parar.

### 0002.73 Limpeza do parcial bloqueia novo envio da mesma impressão

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** Cancelar apaga no servidor o parcial identificado pela impressão do arquivo.
- **Decisão:** `criarFila` mantém o Set `cancelando`; `proximo()` não inicia envio cuja chave ainda está em limpeza.
- **Consequências:** Iniciar antes da limpeza terminar faz o novo envio retomar ou perder o parcial errado.

### 0002.74 Nada é gravado antes da restauração do manifesto

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** A fila só conhece o manifesto depois da primeira resposta do projeto.
- **Decisão:** A gravação em `criarFila` retorna cedo enquanto `restaurada` é falso.
- **Consequências:** Gravar antes apaga o manifesto salvo da sessão anterior.

### 0002.75 proximo() é o único ponto que inicia envios

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** Pausa, envio um por vez e espera do primeiro projeto precisam valer em todos os caminhos.
- **Decisão:** Só `proximo()` em `criarFila` chama `iniciar`, respeitando `pausado`, `ativo` e `restaurada` (o envio precisa da revisão e das fontes).
- **Consequências:** Iniciar envios em outro lugar fura a pausa ou envia em paralelo.

### 0002.76 Fila para sozinha ao perder conexão ou Reserva

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** Sem conexão ou sem Reserva de Edição os próximos envios falhariam igual.
- **Decisão:** `pararSozinha` pausa o item e a fila com o motivo e espera o Retomar, que só associa o item já no acervo.
- **Consequências:** Seguir para o próximo item gera uma cascata de erros e perde a ordem.

### 0002.77 Rejeição tardia de pausa respeita a retomada

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** A rejeição do envio pausado chega quando a requisição em voo volta, possivelmente depois de a pessoa já ter retomado.
- **Decisão:** Ao receber a pausa, o item volta a `aguardando` se a fila já não está pausada.
- **Consequências:** Sem isso o item fica preso em `pausado` com a fila andando.

### 0002.78 Impressão do arquivo é a identidade do parcial

- **Onde:** `apps/cli/src/app/assembly/editor/studio-fila.js`
- **Contexto:** `decupa.uploads.v1` identifica o parcial pela impressão (nome, tamanho, data).
- **Decisão:** Dois arquivos com a mesma impressão não sobem juntos: o repetido fica visível como linha à parte, sem envio e fora do manifesto.
- **Consequências:** Enviar os dois faz um retomar o parcial do outro e corromper o upload.

### 0002.79 POST local abortável; servidor limpa o .part

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** Pausar e Remover no modo local precisam interromper o POST de um arquivo grande.
- **Decisão:** `importar` em `studio-materiais.js` usa `AbortController`; o servidor apaga o `.part` do que não chegou inteiro.
- **Consequências:** Sem o abort o arquivo segue subindo depois de removido; sem a limpeza no servidor sobram .part órfãos.

### 0002.80 409 com dono no import local não é repetido

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** O 409 de Reserva perdida não se resolve reconciliando a revisão.
- **Decisão:** `importar` repassa o corpo a `onConflitoDeReserva` e lança erro com `dono` para a fila parar, sem retry.
- **Consequências:** Repetir manda o arquivo inteiro de novo para outro 409.

### 0002.81 dono no erro do modo equipe para a fila

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** No modo equipe `api.call` já leva o 409 com dono à UI da Reserva.
- **Decisão:** O transporte `adicionar` lança `httpError` com `dono`, que a fila usa para parar.
- **Consequências:** Sem o dono a fila trata como erro de item e segue enviando.

### 0002.82 Cancelar espera o POST de criação do upload

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** Ao cancelar, o POST que cria a sessão pode ainda estar em voo, sem id para apagar.
- **Decisão:** O transporte `cancelar` aguarda `vivo.inicio` e só então cancela pelo `uploadId`, limpando sessão e `decupa.uploads.v1`.
- **Consequências:** Cancelar sem esperar deixa sessão órfã no servidor e entrada velha no storage.

### 0002.83 Região viva só recebe texto quando ele muda

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** Regravar o mesmo texto numa região aria-live faz o leitor de tela reanunciar a cada progresso.
- **Decisão:** `definirTexto` compara antes de atribuir `textContent`.
- **Consequências:** Remover a comparação inunda o leitor de tela durante o envio.

### 0002.84 Botões da linha só recriados quando as ações mudam

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.js`
- **Contexto:** O progresso redesenha a linha com frequência e o foco de teclado pode estar nos botões.
- **Decisão:** `linha()` compara a assinatura das ações (`data-acoes`) e devolve o foco ao botão da mesma ação.
- **Consequências:** Recriar sempre derruba o foco de teclado a cada progresso.

## editor-studio-renomear

### 0002.85 Renomear avisa que sobe a revisão e zera prévia e aprovação

- **Onde:** `apps/cli/src/app/assembly/editor/studio-renomear.js`
- **Contexto:** POST project/rename sobe a revisão, zera prévia e aprovação e não grava passo de desfazer.
- **Decisão:** `studio-renomear.js` mostra esses efeitos (`efeitosDeRenomear`) antes de confirmar, com os valores do projeto aberto, e o resultado depois, sem mudar o servidor.
- **Consequências:** Renomear sem aviso faz a pessoa perder aprovação e desfazer sem saber.

### 0002.86 Três 409 distintos no renomear

- **Onde:** `apps/cli/src/app/assembly/editor/studio-renomear.js`
- **Contexto:** O mesmo 409 tem três causas: Reserva perdida (dono), envio local segurando alterações (409 sintético do call(), revisão igual) e revisão que andou (o call() reconcilia).
- **Decisão:** `mensagemDeRecusa` distingue por `body.dono` e pela comparação da revisão antes e depois.
- **Consequências:** Tratar todos iguais mostra a mensagem errada ou pede reconfirmação sem motivo.

## editor-studio-revisao

### 0002.87 Painel da Revisão só lê estado

- **Onde:** `apps/cli/src/app/assembly/editor/studio-revisao.js`
- **Contexto:** O cartão de aprovação é o único lugar de aprovar, e o rastreio da reprodução mora em cobertura.js.
- **Decisão:** `studio-revisao.js` lê "watched", "watchCoverage" e a revisão do player; nunca toca no player nem chama a API, e o CSS o mostra só na Revisão.
- **Consequências:** Aprovar ou controlar o player daqui duplica as regras do gate de entrega.

### 0002.88 Cobertura vale só para a prévia exibida e a sessão

- **Onde:** `apps/cli/src/app/assembly/editor/studio-revisao.js`
- **Contexto:** A cobertura medida pertence a uma revisão e a esta sessão; o original não conta.
- **Decisão:** `blocosDaRevisao` só mostra cobertura quando `coverage.revision` é a revisão exibida e o player não está no modo Original.
- **Consequências:** Mostrar cobertura de outra revisão sugere que a prévia atual foi assistida.

### 0002.89 Painel da Revisão não recalcula fora da etapa

- **Onde:** `apps/cli/src/app/assembly/editor/studio-revisao.js`
- **Contexto:** A cobertura muda a cada timeupdate.
- **Decisão:** `mountRevisao` só repinta na etapa Revisão e repinta ao entrar nela.
- **Consequências:** Repintar sempre custa trabalho a cada quadro durante a reprodução.

## editor-support-form

### 0002.90 Formulário de apoio não reverte durante a edição

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** O polling traz projetos novos enquanto a pessoa digita.
- **Decisão:** supportEdit.touched/key em mountContexto (contexto.js) só repopula ao trocar cena/apoio ou sem edição.
- **Consequências:** Repopular sempre apaga o que foi digitado antes de Aplicar.

## editor-templates

### 0002.91 Relatório da receita lido do payload, sem nova análise

- **Onde:** `apps/cli/src/app/assembly/editor/templates.js`
- **Contexto:** Abrir o painel não pode disparar análise paga.
- **Decisão:** `renderReport` em `templates.js` lê o `templateReport` gravado no aceite, direto do projeto.
- **Consequências:** Gerar o relatório ao abrir o painel cobraria a cada abertura.

## editor-test-harness

### 0002.92 Stub de fetch instalado depois de installDom

- **Onde:** `apps/cli/src/app/assembly/editor/studio-materiais.test.ts`
- **Contexto:** `installDom` troca o fetch global.
- **Decisão:** Nos testes de `studio-materiais.test.ts` o fetch falso é instalado depois de `montar()`/`installDom`.
- **Consequências:** Instalar antes faz o teste usar o fetch do DOM falso e passar ou falhar pelo motivo errado.

## editor-tests

### 0002.93 DOM falso compartilhado fora do include do vitest

- **Onde:** `apps/cli/src/app/assembly/editor/fake-dom.test-helper.ts`
- **Contexto:** O DOM mínimo é compartilhado pelos testes de fiação e não é suíte.
- **Decisão:** fake-dom.test-helper.ts usa um nome que não casa com o padrão de include do vitest.
- **Consequências:** Renomear para *.test.ts faria o vitest executá-lo como suíte vazia/falha.

### 0002.94 Referência ingênua independente em montage-hot.test

- **Onde:** `apps/cli/src/app/assembly/editor/montage-hot.test.ts`
- **Contexto:** Comparar a otimização com ela mesma não detecta regressões.
- **Decisão:** montage-hot.test.ts reescreve o algoritmo antigo sem reusar funções de montage.js.
- **Consequências:** Reusar effectiveWords no oráculo esconderia bugs compartilhados.

### 0002.95 Testes de sequencia.js reimportam o módulo

1. **Decisão:** sequencia-*.test.ts usam vi.resetModules e importam de novo. (`apps/cli/src/app/assembly/editor/sequencia-arraste.test.ts`)
   - **Contexto:** sequencia.js liga o atalho global uma vez por módulo (undoKeyBound).
   - **Consequências:** Sem reimportar, o atalho de um teste vaza para o próximo.
2. **Decisão:** sequencia-redo.test.ts reimporta o módulo em cada teste. (`apps/cli/src/app/assembly/editor/sequencia-redo.test.ts`)
   - **Contexto:** O atalho é ligado uma vez por módulo.
   - **Consequências:** Sem isso, o estado global vaza entre testes.

## editor-text-menu

### 0002.96 Seleção mista mantida+removida não oferece 'tirar'

- **Onde:** `apps/cli/src/app/assembly/editor/texto.test.ts`
- **Contexto:** Uma seleção que mistura trechos mantidos e removidos torna 'tirar' ambíguo: cortaria só metade e 'restaurar' devolveria a outra.
- **Decisão:** O menu de ações do texto (actionsOf, testado em apps/cli/src/app/assembly/editor/texto.test.ts) omite 'tirar' quando a seleção mistura mantidos e removidos, oferecendo só ouvir/preservar/corrigir.
- **Consequências:** Reintroduzir 'tirar' na mistura exige definir a semântica parcial; caso contrário o usuário corta só parte da seleção sem perceber.

## editor-texto-gestos

### 0002.97 Foco volta ao acionador só ao fechar por teclado

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** A rolagem pode ter desmontado a cena do acionador.
- **Decisão:** Ao fechar por teclado, `attachMenu` remonta a cena (`prose.ensure`) e devolve o foco; fechar por clique ou atualização não rola a leitura de volta.
- **Consequências:** Remontar sempre arrasta a leitura; nunca remontar perde o foco de teclado.

### 0002.98 click com detail 0 tratado como Enter

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Ativação por teclado ou tecnologia assistiva gera click sem ponteiro (`detail === 0`).
- **Decisão:** O handler de click em `mountTexto` desvia `detail === 0` para o caminho do Enter (seleciona e abre barra ou menu).
- **Consequências:** Tratar como clique de ponteiro faz o leitor de tela restaurar ou buscar em vez de abrir ações.

### 0002.99 Todo pointerdown zera a supressão de click

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Um arraste pode terminar fora do #texto, sem click para consumir a supressão.
- **Decisão:** `suppressClick = false` no início de cada gesto em `mountTexto`.
- **Consequências:** Sem isso o próximo clique legítimo é engolido.

### 0002.100 Alvo do fim do arraste via elementFromPoint

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** No touch há captura implícita e `event.target` continua na âncora.
- **Decisão:** O fim do arraste usa `document.elementFromPoint` quando disponível, com fallback para a palavra mais próxima.
- **Consequências:** Usar `event.target` faz o arraste por toque selecionar só a primeira palavra.

### 0002.101 Menu de correção sobrevive à reconciliação enquanto as palavras valem

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** A reconciliação de conflito muda outras partes do documento.
- **Decisão:** No render de `mountTexto` o menu só fecha se a seleção se perdeu ou se a assinatura mudou sem formulário de correção aberto.
- **Consequências:** Fechar sempre descarta a correção digitada que poderia ser reenviada.

## editor-texto-menu

### 0002.102 Regras do menu flutuante para seleção mista

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Uma seleção pode misturar palavras mantidas e removidas, protegidas ou não.
- **Decisão:** `menuActionsFor` em `texto.js`: base ouvir/tirar/preservar/corrigir; tirar vira restaurar quando tudo está removido; preservar vira liberar quando tudo está protegido; mistura mantida+removida omite tirar (metade cortaria, metade voltaria); zona omitida vira ouvir/incluir.
- **Consequências:** Oferecer tirar numa seleção mista produz um resultado ambíguo.

### 0002.103 Barra da seleção do studio age sobre um take

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Um gesto envia uma ação, as ações de palavra valem para um take, e o servidor não corta trecho preservado.
- **Decisão:** `selectionBarActions` só oferece Ouvir para seleção entre trechos e só oferece cada ação quando ela se aplica a alguma ocorrência (`barActionWords`).
- **Consequências:** Oferecer ações entre takes gera POSTs que o servidor recusa ou aplica parcialmente.

### 0002.104 Propor ajuste de fala é pago e single-flight

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** "Propor ajuste" chama um serviço pago.
- **Decisão:** `speechProposalAction` usa `singleFlight`: um pedido por vez, botão travado com rótulo de andamento, liberado no sucesso ou no erro (inclusive o 409 de outra proposta em voo).
- **Consequências:** Sem a trava, cliques repetidos cobram várias propostas.

### 0002.105 Chip de apoio é localizador, não alça

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** O apoio muda por pedido em linguagem natural, não por edição direta.
- **Decisão:** Clicar no chip em `mountTexto` só seleciona a cena (o contexto opera sobre ela); não faz seek nem edição.
- **Consequências:** Transformar o chip em alça cria um segundo caminho de edição de apoio.

### 0002.106 Limites da barra no layout empilhado (≤900px)

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Abaixo de 900px o layout empilha e a página rola, então o #texto pode estar parcialmente fora da janela.
- **Decisão:** `barAnchor` recorta os limites pelo viewport (`window.innerHeight`).
- **Consequências:** Mudar o breakpoint no CSS sem ajustar aqui faz a barra ancorar fora da tela.

### 0002.107 aria-disabled em vez de disabled durante ação em voo

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Desabilitar o botão que tem o foco joga o foco para o body.
- **Decisão:** `renderBar` marca `aria-disabled="true"` nos botões enquanto `barBusy`.
- **Consequências:** Usar `disabled` perde o foco de teclado a cada ação.

### 0002.108 Barra lê antes de escrever e mede só quando muda

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Rolar com seleção reposiciona a barra a cada quadro.
- **Decisão:** `paintBar` lê as posições antes de escrever e só mede a barra quando o conteúdo ou a largura mudam.
- **Consequências:** Medir sempre força layout síncrono e trava a rolagem.

## editor-texto-render

### 0002.109 Assinatura do documento ignora metadados

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Sets de projeto que só atualizam prévia ou revisão chegam o tempo todo.
- **Decisão:** `docSignature` usa modo e ids/textos/flags de palavra; revisão, prévia e seleção não entram, então o render pula o rebuild.
- **Consequências:** Incluir metadados reconstrói o documento e perde scroll, foco e reprodução.

### 0002.110 Apoios entram na assinatura do documento

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Trocar o apoio muda `scene.support` sem tocar palavras.
- **Decisão:** `docSignature` inclui visualId, offset e duração dos apoios.
- **Consequências:** Sem isso o chip continua mostrando o apoio antigo.

### 0002.111 Catálogo omitido só na assinatura local das zonas abertas

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** O catálogo omitido é grande e só aparece com a zona aberta.
- **Decisão:** A assinatura compartilhada (`sourceDocSignature`, em WeakMap) inclui só metadados e contagem; o catálogo entra na assinatura local das zonas abertas.
- **Consequências:** Pôr o catálogo na assinatura global faz qualquer mudança remontar todas as cenas.

### 0002.112 Foco segue a posição quando o realinhamento troca IDs

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Realinhar omitidos abertos troca IDs sem mudar a assinatura visível.
- **Decisão:** O render atualiza a foto e só as regiões cuja assinatura local mudou, e restaura o foco por `focusSnapshot` (posição editorial).
- **Consequências:** Restaurar por ID perde o foco a cada realinhamento.

## editor-texto-selecao

### 0002.113 Serialização da chave de seleção compartilhada

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Texto, contexto e busca precisam endereçar a mesma ocorrência.
- **Decisão:** `selectionKey` em `texto.js` gera `cena\0take\0palavra`; zona omitida usa take vazio; é a mesma serialização do contexto.
- **Consequências:** Mudar o formato num módulo só quebra seleção, contexto e busca.

### 0002.114 Custo da seleção proporcional ao que ela cita

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Varrer o projeto inteiro por seleção levava segundos em projetos grandes (200 cenas, 20 Mídias).
- **Decisão:** `citedOf` extrai os takes e zonas citados; `pruneSelection`, `selectedTake` e `selectedFlags` só percorrem esses.
- **Consequências:** Voltar a varrer tudo reintroduz a lentidão medida em `texto-selecao-citada.test.ts`.

### 0002.115 Reconciliação da seleção pelo envelope de mídia

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** O alinhamento de uma correção troca os IDs das palavras do intervalo; Incluir leva palavra da zona para um take.
- **Decisão:** `reconcileSelection` mantém o que segue no catálogo e troca o que sumiu pelas palavras novas dentro do envelope de mídia (do menor início ao maior fim, por grupo e Mídia), no mesmo take ou, vindo de zona, na zona ou num take da mesma cena; palavra que já existia fora da seleção não entra.
- **Consequências:** Reconciliar por ID perde a seleção depois de toda correção.

## editor-texto-virtualizacao

### 0002.116 Teste reproduz o desfoco do Chromium ao reordenar cascas

- **Onde:** `apps/cli/src/app/assembly/editor/texto-u2.test.ts`
- **Contexto:** O Chromium desfoca a palavra ativa ao mover uma filha da região .measure, e o DOM falso não faz isso.
- **Decisão:** `texto-u2.test.ts` sobrescreve `insertBefore` para desfocar como o Chromium, cobrindo a restauração de foco de `sceneDocument`.
- **Consequências:** Remover a simulação deixa a regressão de foco sem cobertura.

### 0002.117 Virtualização por cascas permanentes

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Projetos grandes não cabem inteiros no DOM, mas rail e faixa usam os ids das cenas.
- **Decisão:** `sceneDocument` mantém uma casca por cena com os ids; só a cena visível e as vizinhas têm conteúdo, as outras ocupam a altura medida; a seleção segue sendo a Set do estado, inclusive para ocorrências fora do DOM.
- **Consequências:** Remover as cascas quebra as âncoras do rail e da faixa; guardar a seleção no DOM a perde ao desmontar.

### 0002.118 Assinatura descartada ao desmontar a cena

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** A assinatura pode conter o catálogo omitido inteiro.
- **Decisão:** Ao desmontar, `sceneDocument` faz `entry.signature = null`; a remontagem recalcula.
- **Consequências:** Reter a assinatura fora do DOM mantém o catálogo vivo na memória.

### 0002.119 toggle de details ouvido em captura

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** O evento toggle não propaga.
- **Decisão:** `sceneDocument` registra `toggle` com captura no root para delegar também aos details novos.
- **Consequências:** Sem captura as zonas montadas depois não respondem.

### 0002.120 Foco capturado antes de reordenar as cascas

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** No navegador, `insertBefore` pode desfocar a subárvore movida.
- **Decisão:** O update de `sceneDocument` guarda a palavra ativa (cena e chave) antes de reordenar e a restaura depois, inclusive em mover cena e desfazer.
- **Consequências:** Sem isso o foco de teclado some ao mover cena.

### 0002.121 Zona omitida aberta na hora no reveal

- **Onde:** `apps/cli/src/app/assembly/editor/texto.js`
- **Contexto:** Desmontada, a zona abre no mount; montada, o toggle nativo chega depois.
- **Decisão:** `reveal` abre e preenche a zona diretamente e atualiza a assinatura; o toggle posterior não refaz.
- **Consequências:** Depender do toggle deixa a ocorrência revelada sem conteúdo no momento da rolagem.

## editor-timeline

### 0002.122 Waveform desenhada em passada linear

1. **Decisão:** bucketizeSegments (sequencia.js) usa ponteiro único e exige inBlock ordenado e sem sobreposição. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Buscar o segmento por pixel é O(largura × segmentos).
   - **Consequências:** Entrada fora de ordem gera buckets errados.
2. **Decisão:** planSceneWave resolve perBucket por fonte antes do loop; dentro só aritmética. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** O desenho da onda acontecia a cada render.
   - **Consequências:** Pôr Map.get ou leitura de layout no loop degrada o render.

### 0002.123 Largura lembrada da faixa escondida

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Escondida, a faixa mede 0 e não agruparia legendas.
- **Decisão:** larguraTrilha (sequencia.js) guarda vistaLembrada.
- **Consequências:** Sem isso, milhares de spans são montados ao voltar à Edição.

### 0002.124 Régua posicionada por tempo

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** space-between distribuiria marcas por índice.
- **Decisão:** rulerTicks e o render da régua posicionam marcas em % do tempo.
- **Consequências:** Usar space-between desalinha régua e blocos.

### 0002.125 Redesenho preserva vista e foco

1. **Decisão:** renderStudio guarda o centro e o foco antes de replaceChildren. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Zoom e revisão nova recriam a faixa.
   - **Consequências:** Sem isso, a vista pula e o foco se perde.
2. **Decisão:** paint(playhead, acompanhar) só segue com acompanhar. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Redesenho e zoom não devem rolar a faixa.
   - **Consequências:** Seguir sempre faz a vista pular.

### 0002.126 Falas estreitas agrupadas

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Milhares de spans < 1 px pesavam em cada quadro.
- **Decisão:** legendaHtml agrupa via agruparCues com cortes de cena.
- **Consequências:** Desfazer o agrupamento volta a travar a página.

### 0002.127 Peaks buscados fora do api.call

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** A waveform é enfeite; sua resposta não pode apagar erros nem sincronizar o projeto.
- **Decisão:** peaksFor (sequencia.js) usa fetch direto com cache por mount.
- **Consequências:** Usar api.call faz a onda apagar erros reais.

### 0002.128 Hidratação de onda com token

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Um fetch lento pode pintar um projeto velho.
- **Decisão:** waveGen descarta a hidratação que perdeu a corrida.
- **Consequências:** Sem o token, a onda errada aparece.

### 0002.129 Revelar canvas antes de medir

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Canvas escondido tem clientWidth 0.
- **Decisão:** drawSceneWave põe hidden=false antes de medir.
- **Consequências:** Medir antes nunca desenha.

### 0002.130 Clique após scrub ignorado

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** O navegador dispara click depois do pointerup.
- **Decisão:** scrubMoved faz o click ser ignorado.
- **Consequências:** Sem isso, o fim do scrub vira um seek.

### 0002.131 Seleção pelo alvo original

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Com setPointerCapture o click vai para a faixa.
- **Decisão:** O pointerdown seleciona a cena pelo bloco original.
- **Consequências:** Selecionar no click perde o bloco.

### 0002.132 Redesenho de ondas em cache

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** A faixa escondida não desenhou a onda.
- **Decisão:** redrawCachedWaves não faz pedidos nem toca no waveGen.
- **Consequências:** Mexer no waveGen descarta hidratações em voo.

## editor-timeline-drag

### 0002.133 Arraste de cena é gesto exclusivo

1. **Decisão:** gesto em mountSequencia bloqueia redesenho, seguir playhead e atalhos de histórico. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Redesenhos e atalhos no meio do gesto quebram o estado.
   - **Consequências:** Permitir redesenho perde a posição do bloco.
2. **Decisão:** render() cancela o gesto de teclado se gesto.alca.disabled. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Uma alça desabilitada (Reserva perdida) pode não disparar focusout.
   - **Consequências:** Sem isso, o gesto fica preso.
3. **Decisão:** escapeDoGesto é registrado em captura e chama stopPropagation. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** Esc também fecha gaveta e menu.
   - **Consequências:** Sem a captura, Esc fecha outra coisa.

### 0002.134 Rolagem na borda limitada

1. **Decisão:** rolarNaBorda usa gesto.maxRolagem medido no pegar. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** O bloco deslocado alarga scrollWidth.
   - **Consequências:** Medir durante o gesto puxa a vista para o vazio.
2. **Decisão:** pegarComPonteiro usa trilhas.offsetWidth − clientWidth. (`apps/cli/src/app/assembly/editor/sequencia.js`)
   - **Contexto:** A última marca da régua transborda no 1×.
   - **Consequências:** Usar scrollWidth permite rolar além.

## editor-ui-shell

### 0002.135 Diálogo de formato do studio aberto por data-acao

- **Onde:** `apps/cli/src/app/assembly/editor/contexto.js`
- **Contexto:** O studio tem um único diálogo de formato em studio-formato.js.
- **Decisão:** mountContexto marca #editFormat com data-acao='formato'; studio-formato.js abre com qualquer [data-acao='formato']; a legacy usa mountLegacyFormat.
- **Consequências:** Renomear o atributo deixa o botão sem ação, sem erro.

### 0002.136 Texto da legenda fora do MP4 centralizado em rail.js

- **Onde:** `apps/cli/src/app/assembly/editor/rail.js`
- **Contexto:** Monitor, diálogo de formato e Entrega precisam da mesma frase.
- **Decisão:** LEGENDA_FORA_DO_MP4 fica em rail.js porque ele roda em legacy e studio e não importa studio-*.
- **Consequências:** Mover para studio-* quebra a legacy.

## editor-undo

### 0002.137 Desfazer exige foto confirmada

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** A pilha do servidor pode mudar entre o GET e o clique.
- **Decisão:** undoView (sequencia.js) só libera quando top.revision === undoRevision.
- **Consequências:** Liberar sem confirmar desfaz o passo errado.

### 0002.138 Desfazer e refazer em série

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Cada pedido parte da revisão que o anterior deixou.
- **Decisão:** redoEdit e undoEdit checam o busy() um do outro.
- **Consequências:** Pedidos paralelos geram 409.

### 0002.139 Desfazer no cabeçalho do texto

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Quem edita pelo texto espera o desfazer ali.
- **Decisão:** placeUndo (sequencia.js) põe #undo no cabeçalho do texto.
- **Consequências:** Mover o botão quebra o fluxo de edição pelo texto.

### 0002.140 Atalho de histórico só com botões visíveis

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Ctrl+Z por hábito fora da Edição cria revisão invisível.
- **Decisão:** historyShown checa getClientRects de #undoSlot.
- **Consequências:** Sem a checagem, a aprovação cai sem aviso.

### 0002.141 Atalho de histórico ignora campos editáveis

- **Onde:** `apps/cli/src/app/assembly/editor/sequencia.js`
- **Contexto:** Ctrl+Z em campo de texto é o desfazer nativo.
- **Decisão:** O keydown global ignora foco em campos editáveis.
- **Consequências:** Sem isso, o atalho desfaz a montagem ao digitar.

## media-upload

### 0002.142 Teste do upload R2 sem mock do cliente

- **Onde:** `apps/cli/src/app/assembly/editor/media-upload-r2.test.js`
- **Contexto:** Mockar fetch inteiro esconderia bugs do cliente de upload.
- **Decisão:** media-upload-r2.test.js usa fetch real para o control-plane e intercepta só https://r2.test/.
- **Consequências:** Mockar tudo deixa de testar o caminho real de requisições.

### 0002.143 fetch embrulhado em arrow function

- **Onde:** `apps/cli/src/app/assembly/editor/media-upload.js`
- **Contexto:** No Chrome, chamar o fetch nativo como método de outro objeto lança 'Illegal invocation'.
- **Decisão:** ResumableMediaUpload e DriveMediaImport usam fetchImpl = (url, init) => fetch(url, init).
- **Consequências:** Passar fetch direto quebra o upload no navegador.

### 0002.144 Retry de importação não reenvia o arquivo

- **Onde:** `apps/cli/src/app/assembly/editor/media-upload.js`
- **Contexto:** Uma importação que falhou já tem o objeto completo no R2.
- **Decisão:** ResumableMediaUpload.start pula o envio de partes quando estado é 'failed' e repete só a importação.
- **Consequências:** Reenviar gasta banda e tempo do usuário com arquivos grandes.

### 0002.145 Importação do Drive executada no servidor

- **Onde:** `apps/cli/src/app/assembly/editor/media-upload.js`
- **Contexto:** O navegador não deve intermediar o download do Google Drive.
- **Decisão:** DriveMediaImport só acompanha; pausar solta a espera e a retomada reanexa pelo id salvo; só remover/cancelar aborta.
- **Consequências:** Abortar no pause perderia downloads longos.
