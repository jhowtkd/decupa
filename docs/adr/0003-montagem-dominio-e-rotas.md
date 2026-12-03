# ADR 0003: Montagem: domínio, preparação e rotas

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## ai-key-gate

### 0003.1 Gate da chave de IA só nas rotas que invocam modelo

1. **Decisão:** Em apps/cli/src/app/assembly/routes.ts, AssemblyDeps.isTextConfigured ausente significa gate aberto (testes diretos do runtime); server.ts sempre o fornece. requireTextConfigured responde 428 só em prepare/adjust/propose/speech-proposal/template-proposal, e uma proposta local pronta em /propose passa sem chave, com o 428 antes de qualquer mutação ou 409. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O app deve funcionar sem chave da OpenAI para leitura, edição local, análise de fala, prévia e entrega (R3.1 sem-chave).
   - **Consequências:** Exigir a chave em outras rotas bloqueia o uso sem chave; esquecer de passar isTextConfigured em produção desliga o gate.
2. **Decisão:** requireTextConfigured (apps/cli/src/app/assembly/routes.ts) responde 428 só em prepare/adjust/propose/speech-proposal/template-proposal; leitura, edição local, análise de fala, prévia e entrega passam sem chave. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** R3.1 sem-chave: o app deve funcionar sem chave para tudo que não chama IA.
   - **Consequências:** Aplicar o gate a outras rotas quebra o uso sem chave.
3. **Decisão:** Em apps/cli/src/app/assembly/routes.ts /propose só chama requireTextConfigured quando body.proposal não é objeto; o 428 é emitido antes da mutação e do 409. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** /propose aceita tanto proposta pronta quanto geração via modelo.
   - **Consequências:** Exigir chave para proposta local bloqueia edição sem chave.

## analysis-cache

### 0003.2 Identidade de cache compartilhada entre derivados da análise

- **Onde:** `apps/cli/src/app/assembly/analysis-metrics.ts`
- **Contexto:** Preparação, ASR automático e templates leem os mesmos derivados.
- **Decisão:** analysisMetricConfigKey (analysis-metrics.ts) usa cacheConfigKey({version:'analysis-v2', key}) para todos esses consumidores.
- **Consequências:** Divergir a chave em um consumidor duplicaria transcrições e quebraria o reaproveitamento.

### 0003.3 Métrica observa só a chamada de análise

- **Onde:** `apps/cli/src/app/assembly/analysis-metrics.ts`
- **Contexto:** Falhas ao salvar depois da análise não podem emitir um segundo evento de métrica.
- **Decisão:** analyzeSourceWithMetrics envolve apenas a chamada de análise; erros de gravação posteriores ficam fora.
- **Consequências:** Ampliar o try para o salvamento contaria a mesma análise duas vezes.

### 0003.4 Etiqueta fixa da chave de cache de transcrição

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** A chave de cache de transcrição inclui uma etiqueta que parece nome de modelo.
- **Decisão:** ANALYSIS_KEY_TAG = 'glm-5.3-flash' em analysis.ts é constante e não reflete o modelo em uso.
- **Consequências:** Atualizar a etiqueta para o modelo atual invalidaria o cache e refaria a transcrição de todos os vídeos já analisados.

## assembly-analysis

### 0003.5 Coordenador global só para transcrição

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** Transcrição é pesada (GPU/CPU) e precisa ser serializada entre projetos; a análise não.
- **Decisão:** AnalyzeOptions.heavyCoordinator (analysis.ts) é global e usado só na transcrição; a análise segue com coordinator por projeto.
- **Consequências:** Usar o global para toda a análise serializaria projetos sem necessidade; usar o por projeto na transcrição sobrecarregaria a máquina.

### 0003.6 Palavras sem tempo válido rejeitam a leitura

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** Seria tentador estimar tempos de palavras dividindo o texto do segmento.
- **Decisão:** wordsFromTranscript (analysis.ts) lê segments[].words[], gera IDs posicionais com sourceId, hash e índice e lança erro quando falta intervalo válido.
- **Consequências:** Estimar tempos geraria cortes em lugares errados; mudar o formato do ID quebra correções e cache.

### 0003.7 Folga de 1 ms no fim das palavras do ASR

1. **Decisão:** wordsFromTranscript usa slack = 0.001: excesso até 1 ms é limitado à duração; acima disso continua erro. (`apps/cli/src/app/assembly/analysis.ts`)
   - **Contexto:** durationMs é round(s*1000) e o ASR termina palavras 0,1–1 ms além da duração arredondada.
   - **Consequências:** Remover a folga rejeita transcrições reais; aumentá-la esconde erros de alinhamento.
2. **Decisão:** spansFromIndex limita o fim à duração e descarta unidades que começam no fim ou depois. (`apps/cli/src/app/assembly/analysis.ts`)
   - **Contexto:** Unidades de fala podem terminar alguns ms após a duração arredondada.
   - **Consequências:** Sem o filtro surgiriam spans sem mídia no catálogo.

### 0003.8 Análise da montagem sem índice visual

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** A análise da montagem só usa fala; o índice MediaPipe e o proxy a 4 fps atrasariam a transcrição.
- **Decisão:** Em analysis.ts a chamada de ingestão passa { visual: false } e o campo visual sai sempre vazio.
- **Consequências:** Religar visual atrasaria a transcrição na tela sem nenhum consumidor do resultado.

## assembly-approval

### 0003.9 Aprovação final exige prévia assistida da revisão atual e independe da aprovação estrutural

- **Onde:** `apps/cli/src/app/assembly/revisions.ts`
- **Contexto:** A aprovação final humana deve garantir que o MP4 aprovado é exatamente o da revisão atual.
- **Decisão:** approveFinal (apps/cli/src/app/assembly/revisions.ts) exige previewArtifact da revisão atual, nenhuma lacuna aberta, takes com fonte válida e watchedRevision igual à atual; não exige aprovação estrutural.
- **Consequências:** Afrouxar as checagens permite aprovar uma revisão nunca assistida; acoplar à aprovação estrutural bloquearia fluxos que não passam por ela.

## assembly-canvas

### 0003.10 Troca de formato é transição de revisão atômica

1. **Decisão:** applyCanvas (apps/cli/src/app/assembly/routes.ts) converte o apoio com rescaleSupport para o fps novo, faz bump e recompila; se compileScenes falhar, nada é salvo. withCanvasPolicy aplica a mesma transição quando a primeira fonte com vídeo muda fps/tamanho. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** A fala é guardada em segundos, mas o apoio é guardado em quadros; trocar o fps sem converter desloca o apoio.
   - **Consequências:** Salvar sem recompilar deixa formato novo com clipes no fps antigo; não converter o apoio o desloca no tempo.
2. **Decisão:** rescaleSupport (apps/cli/src/app/assembly/scenes.ts) converte pelas pontas com arredondamento, preservando ordem e sem sobreposição; apoio sem duração no fps novo sai da cena. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Offset e duração do apoio estão em quadros da montagem.
   - **Consequências:** Converter offset e duração separadamente pode criar sobreposições.

### 0003.11 Canvas definido pela primeira fonte com vídeo, nunca sobrescrevendo escolha manual

1. **Decisão:** Assembly.canvasSourceId (apps/cli/src/app/assembly/types.ts): null = decidido sem fonte (manual ou legado sem vídeo), undefined = ainda não escolhido (a próxima fonte com vídeo define via applyCanvasPolicy), string = fonte que definiu. canvasManual marca escolha do usuário, nunca sobrescrita em import. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** O canvas pode ter sido decidido manualmente, por legado sem vídeo ou ainda não escolhido.
   - **Consequências:** Confundir null e undefined faz import sobrescrever formatos já decididos.
2. **Decisão:** Assembly.canvasManual (apps/cli/src/app/assembly/types.ts) marca formato escolhido pelo usuário; applyCanvasPolicy não o altera em import. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** Importar nova mídia aplica a política de formato.
   - **Consequências:** Ignorar a flag troca o formato escolhido pelo usuário a cada importação.
3. **Decisão:** validateAssembly (apps/cli/src/app/assembly/validate.ts) registra canvasSourceId na primeira fonte com vídeo quando ausente, sem recalcular dimensões; o formato gravado segue até ação explícita. (`apps/cli/src/app/assembly/validate.ts`)
   - **Contexto:** Projetos antigos tinham o canvas definido pela primeira fonte com vídeo, independente de papel; projetos novos usam a fala principal.
   - **Consequências:** Recalcular o canvas na migração muda o formato de projetos existentes.

## assembly-compile

### 0003.12 Compilação de cenas em quadros respeita limites da fonte e funde sobras menores que um quadro

1. **Decisão:** resolveScene (apps/cli/src/app/assembly/scenes.ts) limita o fim do take a source.durationSeconds. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Análises em cache anteriores ao limite em analysis.ts podem ter fim alguns ms além da fonte.
   - **Consequências:** Remover o min quebra projetos com cache antigo na validação de clipes.
2. **Decisão:** compileScenes (apps/cli/src/app/assembly/scenes.ts) calcula sourceFrames com Math.floor(... + 1e-9); o epsilon só absorve erro de ponto flutuante, como a tolerância de assertClipFits (validate.ts). (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Arredondar o fim de fala que termina no fim do arquivo pode passar da fonte.
   - **Consequências:** Mudar o epsilon sem mudar validate.ts gera clipes que a validação recusa.
3. **Decisão:** compileScenes (apps/cli/src/app/assembly/scenes.ts) descarta fragmentos parciais menores que um quadro, a não ser que contenham palavra efetiva ou trecho protegido; take inteiro curto mantém seu quadro. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Uma sobra de menos de um quadro entre cortes vira piscada de imagem e estalo.
   - **Consequências:** Manter as sobras gera piscadas; descartá-las sempre remove o que o usuário manteve.
4. **Decisão:** compileScenes (apps/cli/src/app/assembly/scenes.ts) pula apoio com durationFrames <= 0; annotateSupport anota a limitação no rationale. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Apoio pode ficar sem espaço na cena.
   - **Consequências:** Não descartar faz o apoio vazar para a cena seguinte.

## assembly-model

### 0003.13 Convenções do modelo de montagem

1. **Decisão:** SourceRange (apps/cli/src/app/assembly/types.ts) é semiaberto [start, end) em segundos. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** Intervalos de fonte são comparados e subtraídos em todo o assembly.
   - **Consequências:** Tratar end como inclusivo gera sobreposições e fatias de quadro.
2. **Decisão:** Word.id (apps/cli/src/app/assembly/types.ts) é `${sourceId}:${sha256}:w${índice}`, determinístico; correções de grafia nunca mudam id, fonte ou tempos. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** Edições, proteções e correções referenciam palavras por id.
   - **Consequências:** Ids não determinísticos invalidam edições salvas a cada reanálise.
3. **Decisão:** Project.input.targetSeconds (apps/cli/src/app/assembly/types.ts) = 0 significa sem duração alvo; o prompt de decisão de cortes usa isso para não cortar só por duração. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** A duração alvo é opcional mas o campo é numérico.
   - **Consequências:** Tratar 0 como alvo real faz o modelo cortar tudo.

## assembly-operations

### 0003.14 begin() não mata processos que não são da operação

- **Onde:** `apps/cli/src/app/assembly/begin.test.ts`
- **Contexto:** Entrega ao DaVinci e proxy de playback nascem no mesmo SpawnExecutor sem o signal da operação.
- **Decisão:** begin() não chama killAll; o teste em begin.test.ts garante que um processo alheio sobrevive.
- **Consequências:** Voltar a usar killAll derruba entrega e proxy em curso.

## assembly-revisions

### 0003.15 Edição aprovada recompila o assembly na mesma revisão; correção de grafia não recompila

- **Onde:** `apps/cli/src/app/assembly/revisions.ts`
- **Contexto:** O texto editado e a timeline que prévia/export renderizam não podem divergir, mas correção de grafia é só overlay.
- **Decisão:** Em apps/cli/src/app/assembly/revisions.ts, applyEdit aplica a ação de texto e recompila o assembly (compileScenes) mantendo a revisão; para action.type === 'correct' retorna sem recompilar porque a grafia não altera mídia, só invalida a prévia.
- **Consequências:** Recompilar em revisão nova ou pular a recompilação faria texto e timeline divergirem; recompilar em 'correct' é desnecessário e poderia mudar a montagem sem mudança de mídia.

### 0003.16 Restaurar histórico gera revisão nova, nunca decrementa

1. **Decisão:** applyHistorySnapshot (apps/cli/src/app/assembly/revisions.ts) aplica o conteúdo editorial da foto como revisão p.revision + 1; consentimentos, preparação, análises e aprovações seguem os atuais e a prévia anterior fica no disco, stale por revisão. (`apps/cli/src/app/assembly/revisions.ts`)
   - **Contexto:** Prévias e aprovações são indexadas por número de revisão; voltar a uma revisão antiga reaproveitaria artefatos que não correspondem ao estado atual.
   - **Consequências:** Decrementar a revisão faria prévias/aprovações antigas parecerem válidas para o conteúdo restaurado.
2. **Decisão:** EditorialSnapshot (apps/cli/src/app/assembly/store.ts) guarda só conteúdo editorial (input, cenas, correções, proposta, template, relatório, ritmo, exceções). (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Desfazer não pode restaurar consentimentos pagos nem aprovações antigas.
   - **Consequências:** Incluir consentimentos/aprovações faria o desfazer reativar permissões ou aprovações.

### 0003.17 projectAtSnapshot reconstrói projeto antigo só para leitura

- **Onde:** `apps/cli/src/app/assembly/revisions.ts`
- **Contexto:** Legendas de uma prévia antiga precisam do projeto como estava naquela revisão, mas análises, fontes e formato não são versionados.
- **Decisão:** projectAtSnapshot (apps/cli/src/app/assembly/revisions.ts) usa o conteúdo editorial e o perfil de ritmo da foto na revisão da foto, com análises/fontes/formato atuais; o chamador deve conferir a montagem recomposta contra a da prévia.
- **Consequências:** Usar o resultado para escrita ou sem conferir a montagem pode gerar legendas que não batem com a prévia.

## assembly-rhythm

### 0003.18 Ritmo como camada substituível por take, só nos vazios entre palavras alinhadas

1. **Decisão:** apps/cli/src/app/assembly/rhythm.ts guarda em take.rhythm.removed o que o ritmo removeu; cada aplicação subtrai a camada anterior antes de somar a nova (applyRhythmCuts/buildRhythmProposal). Só os vazios entre palavras alinhadas são cortados, proteções são subtraídas, fontes sem wordsStatus 'ready' são informadas e puladas, e a aplicação passa pelo mecanismo de revisão (bump único, prévia/aprovação invalidadas). (`apps/cli/src/app/assembly/rhythm.ts`)
   - **Contexto:** Perfis de ritmo (#66) cortam pausas; trocar de perfil não pode empilhar cortes irreversíveis nem cortar fala.
   - **Consequências:** Remover a camada separada faz trocas de perfil acumularem cortes; cortar sem alinhamento gera microcortes dentro da fala.
2. **Decisão:** buildRhythmProposal (apps/cli/src/app/assembly/rhythm.ts) calcula a base como subtractRanges(take.removed, take.rhythm.removed) antes de somar os cortes do novo perfil. (`apps/cli/src/app/assembly/rhythm.ts`)
   - **Contexto:** Ao comparar perfis, a montagem base não pode conter os cortes do perfil anterior.
   - **Consequências:** Sem a subtração, trocar de perfil empilha cortes.

### 0003.19 Limiares dos perfis natural e direto definidos por escuta

- **Onde:** `apps/cli/src/app/assembly/rhythm.ts`
- **Contexto:** Os números de pausa mínima, keep e edge determinam se o corte soa natural.
- **Decisão:** RHYTHM_PROFILES (apps/cli/src/app/assembly/rhythm.ts): natural corta pausas acima de 0,9s para ~0,45s; direto corta acima de 0,35s para ~0,15s. Valores calibrados por escuta.
- **Consequências:** Alterar os números sem nova escuta muda o som dos cortes; os testes de rhythm.test.ts dependem deles.

### 0003.20 Pausas medidas pelas bordas acústicas quando existem

- **Onde:** `apps/cli/src/app/assembly/rhythm.ts`
- **Contexto:** Os limites de palavra do alinhamento podem incluir silêncio ou cortar a cauda da fala.
- **Decisão:** rhythmPauses (apps/cli/src/app/assembly/rhythm.ts) mede o vazio entre prev.cutEnd ?? prev.end e next.cutStart ?? next.start, cortando o silêncio real e não dentro da fala.
- **Consequências:** Usar só end/start das palavras pode cortar respiração ou sílabas finais.

## assembly-tests

### 0003.21 Testes esperam estado terminal antes de limpar diretório

- **Onde:** `apps/cli/src/app/assembly/begin.test.ts`
- **Contexto:** POST /project/cancel responde antes de a preparação parar de escrever.
- **Decisão:** Os stops de begin.test.ts aguardam preparation.status != 'running' antes de rm do diretório.
- **Consequências:** Remover a espera gera testes instáveis com ENOENT/ENOTEMPTY.

### 0003.22 Testes de 409 usam a revisão corrente

- **Onde:** `apps/cli/src/app/assembly/begin.test.ts`
- **Contexto:** Uma base velha também devolve 409 ('revisão desatualizada'), mascarando o motivo testado.
- **Decisão:** O teste de Retomar em begin.test.ts lê a revisão atual com o modelo pendente antes de chamar /project/prepare.
- **Consequências:** Usar uma revisão fixa faz o teste passar pelo motivo errado.

## assembly-undo

### 0003.23 Histórico ilegível desativa desfazer/refazer em vez de falhar

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Fotos de histórico podem faltar ou estar corrompidas no disco.
- **Decisão:** GET /project (apps/cli/src/app/assembly/routes.ts) só expõe undoRevision/redoRevision quando readHistorySnapshot lê a foto do topo; falha vira null.
- **Consequências:** Propagar o erro derruba a tela inteira por um arquivo de histórico.

### 0003.24 Desfazer/refazer aplica só o topo da pilha como revisão nova

1. **Decisão:** Em /undo e /redo (apps/cli/src/app/assembly/routes.ts) só top(loaded).revision é aceito; outro alvo responde 409, nunca salto no histórico. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Clientes podem pedir uma revisão arbitrária do histórico.
   - **Consequências:** Aceitar saltos corrompe as pilhas de desfazer/refazer.
2. **Decisão:** Em /undo e /redo (apps/cli/src/app/assembly/routes.ts) writeHistorySnapshot do estado atual é gravado antes do saveProject; a foto vira o passo de volta. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Se o projeto falhar ao gravar, a foto do estado anterior precisa existir.
   - **Consequências:** Inverter a ordem pode perder o estado atual se a gravação do projeto falhar.
3. **Decisão:** Em /undo e /redo (apps/cli/src/app/assembly/routes.ts) saveProject funcional aplica applyHistorySnapshot e popUndo/popRedo, revalidando base e topo; desfazer e refazer são revisões novas e a revisão nunca volta. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Merge de snapshots reintroduziria correções antigas.
   - **Consequências:** Usar merge ressuscita correções; decrementar a revisão reaproveita prévias erradas.

### 0003.25 Pilha de desfazer vinculada à revisão e tolerante a dados inválidos

1. **Decisão:** UndoStack (apps/cli/src/app/assembly/types.ts) só vale enquanto head é a revisão atual; redo é opcional e ausente quando vazio, porque a versão anterior o ignora e regrava a pilha sem ele. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** Mudanças de revisão sem foto invalidam a pilha; versões anteriores do Decupa não conhecem redo.
   - **Consequências:** Exigir redo quebra projetos abertos por versões antigas; usar a pilha fora do head restaura fotos erradas.
2. **Decisão:** readUndoStack (apps/cli/src/app/assembly/undo.ts) devolve undefined para formato inválido; redo inválido, revisão nas duas listas ou mais de 20 passos somados viram só 'sem refazer'. (`apps/cli/src/app/assembly/undo.ts`)
   - **Contexto:** A pilha gravada pode estar corrompida ou ser editada à mão.
   - **Consequências:** Lançar erro deixa o projeto ilegível por causa de um campo opcional.

## broll

### 0003.26 Candidatos de b-roll sem cópia por trecho

- **Onde:** `apps/cli/src/app/assembly/broll.ts`
- **Contexto:** Copiar o resto da lista a cada trecho era O(N²).
- **Decisão:** brollCandidates (broll.ts) percorre spans por índice a partir de i.
- **Consequências:** Voltar a slice degrada projetos longos quadraticamente.

### 0003.27 Contiguidade de b-roll medida em frames

- **Onde:** `apps/cli/src/app/assembly/broll.ts`
- **Contexto:** Comparar segundos em ponto flutuante aceitaria buracos que aparecem no render.
- **Decisão:** brollCandidates compara Math.round(span.start*fps) com o frame final anterior.
- **Consequências:** Comparar em segundos gera apoio com frames faltando ou sobrepostos.

### 0003.28 Apoio de revisão humana prevalece sobre o gerador

- **Onde:** `apps/cli/src/app/assembly/broll.ts`
- **Contexto:** O gerador de cenas pode omitir apoio já escolhido por uma pessoa.
- **Decisão:** applyBroll copia previous.support para a cena nova quando existia apoio.
- **Consequências:** Remover a cópia apaga trabalho manual a cada regeneração.

## canvas-format

### 0003.29 Formato do canvas só muda por ação explícita

- **Onde:** `apps/cli/src/app/assembly/canvas.ts`
- **Contexto:** Importar mídia com outra proporção não deve alterar o formato já escolhido.
- **Decisão:** applyCanvasPolicy (canvas.ts) só aplica a fonte principal enquanto canvasSourceId é indefinido e canvasManual é falso.
- **Consequências:** Recalcular sempre mudaria a timeline a cada importação.

## delivery

### 0003.30 DRP servido só da revisão pedida e da pasta da entrega

1. **Decisão:** A rota de saída DRP em apps/cli/src/app/assembly/routes.ts usa a revisão atual quando omitida e a revisão pedida no studio, nunca a de outra; só serve arquivos dentro de deliveries/<revisão>. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O shell legacy pede o DRP sem revisão e o studio pede o da revisão exibida.
   - **Consequências:** Servir outra revisão entrega o projeto errado; afrouxar a checagem de caminho permite ler arquivos arbitrários.
2. **Decisão:** A rota em apps/cli/src/app/assembly/routes.ts calcula relative(deliveries/<revisão>, drpPath) e recusa caminhos com '..' ou absolutos. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** delivery.drpPath vem de arquivo em disco escrito pela ponte.
   - **Consequências:** Remover a checagem permite path traversal.

## delivery-verification

### 0003.31 Conferência de importação é manual e por revisão

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** A verificação do DaVinci (#63) atesta que a entrega íntegra foi importada.
- **Decisão:** /verify-import (apps/cli/src/app/assembly/routes.ts) confirma manualmente a entrega da revisão atual via confirmImportVerification; exportar nunca confirma e revisão nova começa sem verificacao.json.
- **Consequências:** Herdar a confirmação atesta uma entrega que ninguém conferiu.

## editor-a11y

### 0003.32 Foco de retorno do monitor usa o último foco conhecido

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** O CSS pode ocultar e desfocar o controle antes do evento matchMedia chegar, deixando document.activeElement como body.
- **Decisão:** showMonitor em apps/cli/src/app/assembly/page.js usa monitorFocus (atualizado por focusin) quando activeElement é body.
- **Consequências:** Usar só activeElement perde o foco ao redimensionar, quebrando a navegação por teclado.

### 0003.33 Etapa travada é anunciada pelo nome acessível

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** O cadeado é um ícone decorativo e não é lido por leitores de tela.
- **Decisão:** paintStages em apps/cli/src/app/assembly/page.js adiciona um span .sr ' travada' ao botão da etapa travada.
- **Consequências:** Remover o span deixa a etapa travada indistinguível para leitores de tela.

## editor-connection

### 0003.34 Reconexão reconsulta o projeto em vez de repetir a mutação

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Repetir automaticamente uma mutação que falhou na rede pode aplicá-la duas vezes no servidor.
- **Decisão:** mountActivity em apps/cli/src/app/assembly/page.js recebe retry que só chama GET project.
- **Consequências:** Trocar o retry por repetir a última chamada duplica edições.

## editor-modules

### 0003.35 project-path.js do editor é adaptador para a suíte Node

- **Onde:** `apps/cli/src/app/assembly/project-path.js`
- **Contexto:** Os módulos do editor importam './project-path.js'; no navegador esse caminho é servido pelo runtime do Projeto em /projects/:id/project-path.js.
- **Decisão:** apps/cli/src/app/assembly/project-path.js só reexporta ../project-path.js para que os testes Node resolvam o mesmo import.
- **Consequências:** Apagar o arquivo quebra a suíte Node; mudar o caminho servido quebra o navegador.

## editor-no-ai-key

### 0003.36 428 sem chave de IA vira aviso informativo

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Sem chave de IA, a edição local continua funcionando; tratar como erro bloqueante assustaria e travaria o fluxo.
- **Decisão:** call() em apps/cli/src/app/assembly/page.js trata 428 limpando ui.error, preenchendo ui.notice e reexibindo o #visual-provider-notice existente, sem faixa nova.
- **Consequências:** Tratar 428 como erro genérico bloqueia a edição local. As referências R3.2/C8 do comentário são de plano e podem sair.

## editor-playback

### 0003.37 Fim do trecho só é solto por pausa/busca depois de começar a tocar

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Trocar o src do <video> para a prévia também emite 'pause', o que soltaria o fim do trecho antes de ele tocar.
- **Decisão:** playMontage em apps/cli/src/app/assembly/page.js só registra os listeners de pause/seeking depois do evento 'playing'.
- **Consequências:** Registrar os listeners logo de início faz o trecho tocar até o fim do vídeo em vez de parar no fim pedido.

## editor-reservation

### 0003.38 Fila de Materiais pausa ao perder a Reserva de edição

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** No modo equipe, a fila de Materiais continuaria subindo arquivos ao acervo mesmo depois que outra pessoa assumiu a Reserva.
- **Decisão:** O onReadOnly de mountEditReservationUI em apps/cli/src/app/assembly/page.js chama materiais.pausarPorReserva() quando há outro dono.
- **Consequências:** Sem a pausa, uploads continuam sob uma sessão em modo leitura e entram em conflito com o dono atual.

### 0003.39 409 de Reserva da fila de Materiais é roteado à parte

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** O POST local da fila de Materiais não usa call(), que é quem trata 409 com dono.
- **Decisão:** mountMateriais recebe onConflitoDeReserva em apps/cli/src/app/assembly/page.js, que chama reservationUI.handleConflict.
- **Consequências:** Remover o callback faz conflitos de Reserva na fila passarem como erro genérico.

## editor-static

### 0003.40 Módulos do editor servidos sem build com nome restrito

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Os módulos ES do editor são servidos direto do diretório editor/.
- **Decisão:** serveEditor (apps/cli/src/app/assembly/routes.ts) aceita só nomes /^[a-z0-9-]+\.js$/ e lê cada arquivo uma vez com cache em memória.
- **Consequências:** Afrouxar o regex permite escapar do diretório editor/.

## editor-sync

### 0003.41 Resposta atrasada não regride a revisão exibida

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Polls lentos e POSTs antigos podem chegar depois de uma resposta mais nova.
- **Decisão:** call() em apps/cli/src/app/assembly/page.js só aplica um projeto se next.revision >= revisão atual (fresh).
- **Consequências:** Sem a guarda, o editor volta a mostrar uma revisão antiga e edições seguintes falham com 409.

### 0003.42 Reconciliação após 409 é fonte da verdade, mesmo com revisão menor

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** O 409 diz que a base da aba está errada; o servidor pode ter voltado a uma cópia anterior (revisão menor).
- **Decisão:** No 409, call() em apps/cli/src/app/assembly/page.js busca GET project e aplica o resultado direto, sem passar pela guarda fresh.
- **Consequências:** Aplicar a guarda aqui deixa a aba presa numa revisão que o servidor não tem mais.

### 0003.43 Auto-prévia com debounce e CAS no servidor

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Edições próximas gerariam vários renders; resultados obsoletos não podem sobrescrever edição mais nova.
- **Decisão:** maybeScheduleAutoPreview/scheduleAutoPreview em apps/cli/src/app/assembly/page.js agrupam edições com debounce de 900 ms; o servidor recusa por CAS e só se reagenda se a revisão andou.
- **Consequências:** Remover o debounce multiplica renders; reagendar sempre cria loop em erro de render.

### 0003.44 Auto-prévia reconcilia com o servidor após falha

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Após 409 por nova edição ou erro real, a operação local pode estar obsoleta e travar o reagendamento.
- **Decisão:** O timer da auto-prévia em apps/cli/src/app/assembly/page.js chama call('project') quando o POST de prévia não dá ok, antes de decidir reagendar.
- **Consequências:** Sem a reconciliação, a prévia automática para de rodar até o usuário recarregar.

### 0003.45 Auto-prévia não entra em loop em erro de render

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** Reagendar sempre após falha de render geraria loop de renders falhos.
- **Decisão:** O timer em apps/cli/src/app/assembly/page.js só chama scheduleAutoPreview de novo se latest.revision !== base; erro real fica para o botão manual.
- **Consequências:** Reagendar sem essa condição queima CPU em loop com um render que sempre falha.

## editor-ui-shell

### 0003.46 Shell studio injetado só por CSS e meta

1. **Decisão:** O teste exige um único </head> nos HTMLs reais. (`apps/cli/src/app/assembly/editor-ui.test.ts`)
   - **Contexto:** withStudioShell insere meta e CSS antes de </head>.
   - **Consequências:** Um </head> extra em comentário ou script colocaria a injeção no lugar errado.
2. **Decisão:** withStudioShell (editor-ui.ts) injeta meta decupa-editor-ui e studio.css; é idempotente e lança erro se houver mais de um </head>. (`apps/cli/src/app/assembly/editor-ui.ts`)
   - **Contexto:** Telas com script inline (Configurações, Limpeza de fala, marcação manual) não foram reescritas para o studio.
   - **Consequências:** Mudar ids/scripts nessas telas quebra a legacy; aceitar vários </head> injeta no lugar errado sem erro.

### 0003.47 DECUPA_EDITOR_UI desconhecido cai na legacy com aviso

- **Onde:** `apps/cli/src/app/assembly/editor-ui.ts`
- **Contexto:** Erros de digitação na variável escolheriam silenciosamente um shell.
- **Decisão:** editorUiFromEnv (editor-ui.ts) devolve 'legacy' para vazio/desconhecido e chama warn no desconhecido.
- **Consequências:** Lançar erro impediria a subida; ignorar esconderia o erro de digitação.

## export-delivery

### 0003.48 Diretório de entrega e confirmação são por revisão

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** A conferência manual de importação vale para um conteúdo específico; reaproveitá-la em outra revisão daria uma confirmação falsa.
- **Decisão:** Entregas ficam em exports/<revision>/ e readVerification (apps/cli/src/app/assembly/export.ts) só aceita verificacao.json cuja revision bate com a pedida.
- **Consequências:** Compartilhar o diretório entre revisões ou relaxar a checagem de revision faria uma revisão nova parecer já conferida.

### 0003.49 verificacao.json é validado por forma, não por hash

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** A confirmação manual reescreve verificacao.json depois da exportação, então um hash gravado no manifest ficaria inválido.
- **Decisão:** exportedDirValid (apps/cli/src/app/assembly/export.ts) confere verificacao.json só por forma e identidade (objeto com a revision do manifest e status não vazio), enquanto os demais artefatos são conferidos por SHA-256.
- **Consequências:** Incluir verificacao.json na conferência por hash invalidaria toda entrega já confirmada e forçaria reexportação.

### 0003.50 Legendas são best-effort na exportação

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** Falhas ou ausência de falas na geração de legendas não podem impedir a entrega do vídeo e da timeline.
- **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) usa subtitleRecord(project): qualquer falha vira legendas.status 'indisponivel' no manifest; o mesmo registro alimenta a rota project/subtitles da prévia.
- **Consequências:** Propagar erro de legenda bloquearia entregas; gerar legendas por outro caminho faria a prévia e a entrega divergirem.

### 0003.51 Entrega substituta é preparada e validada antes de retirar a anterior

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** Uma falha de gravação no meio da exportação não pode apagar a última entrega válida.
- **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) grava tudo em exports/.tmp-<rev>-<pid>-<ts>, valida, e só então remove o destino e faz rename.
- **Consequências:** Gravar direto no destino ou remover antes de validar perde a entrega anterior em qualquer falha (disco cheio, EACCES).

### 0003.52 verificacao.json carrega o status das legendas

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** O rail do editor mostra o estado das legendas a partir de verificacao.json, sem buscar o manifest.
- **Decisão:** exportApproved grava legendas.status em verificacao.json e confirmImportVerification (apps/cli/src/app/assembly/export.ts) preserva esse campo ao confirmar.
- **Consequências:** Remover o campo de verificacao.json faz rail.js/contexto.js perderem o aviso de legendas indisponíveis.

## export-package

### 0003.53 Extensão desconhecida não bloqueia o pacote

- **Onde:** `apps/cli/src/app/assembly/package.ts`
- **Contexto:** Fontes sem extensão no nome dependem do probe do contêiner, que pode falhar.
- **Decisão:** extensionFromFile (apps/cli/src/app/assembly/package.ts) devolve string vazia quando o probe falha, em vez de lançar.
- **Consequências:** Lançar erro bloquearia o pacote portátil e a entrega local por causa de um nome de arquivo.

### 0003.54 Pacote portátil não copia os originais

- **Onde:** `apps/cli/src/app/assembly/package.ts`
- **Contexto:** Copiar mídia original para o pacote dobraria o uso de disco.
- **Decisão:** writePackage (apps/cli/src/app/assembly/package.ts) grava só manifest e metadados; o download monta o tar lendo os originais diretamente.
- **Consequências:** Se os originais mudarem ou sumirem entre exportação e download, o pacote quebra; por isso a identidade é verificada no download.

### 0003.55 Pacote usa cabeçalho PAX para arquivos >= 8 GiB

- **Onde:** `apps/cli/src/app/assembly/package.ts`
- **Contexto:** O campo de tamanho ustar é octal de 11 dígitos e trunca arquivos de 8 GiB ou mais.
- **Decisão:** tarSegments (apps/cli/src/app/assembly/package.ts) emite um registro PAX 'size=' quando entry.size > 0o77777777777.
- **Consequências:** Remover o PAX corrompe pacotes com mídia grande.

### 0003.56 Download do pacote mantém referência durável à mídia

- **Onde:** `apps/cli/src/app/assembly/package.ts`
- **Contexto:** Concluir o download não prova que existe uma cópia preservada fora do servidor.
- **Decisão:** A rota de pacote (apps/cli/src/app/assembly/package.ts) registra no resource ledger o owner packageOwnerId e nunca o libera ao fim do download.
- **Consequências:** Liberar no fim do download permitiria a retenção apagar a mídia de uma entrega ainda necessária.

## export-resolve

### 0003.57 Timecode da fonte é lido uma vez na importação

- **Onde:** `apps/cli/src/app/assembly/export.test.ts`
- **Contexto:** Reler o timecode da mídia na exportação custaria I/O e poderia divergir do que a montagem usou.
- **Decisão:** A importação (apps/cli/src/app/assembly/routes.ts, parseSourceTimecode) grava source.timecode na fonte; exportApproved/buildOtio usam esse valor e nunca releem o arquivo.
- **Consequências:** Se a exportação passar a reler o arquivo, um arquivo trocado ou sem timecode muda o OTIO entregue sem mudar a montagem aprovada.

### 0003.58 Mídia religável fica ao lado do timeline.otio com o nome original

1. **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) cria aliases (hardlink ou cópia) com o nome original da fonte no mesmo diretório do timeline.otio, e não em media/<n>, reescrevendo target_url para esse caminho. (`apps/cli/src/app/assembly/export.test.ts`)
   - **Contexto:** O DaVinci Resolve, ao importar um OTIO, procura a mídia pelo basename do target_url no diretório do timeline; uploads ficam no disco com nomes UUID.
   - **Consequências:** Mover a mídia para subpastas ou manter nomes UUID faz o Resolve não religar a mídia automaticamente.
2. **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) cria aliases com o nome original no diretório do timeline.otio, evitando colidir com os nomes reservados da entrega (timeline.otio, reference.mp4, manifest.json, handoff.*, importar-no-resolve.txt, verificacao.json, legendas.*). (`apps/cli/src/app/assembly/export.ts`)

## voice-reference

### 0003.203 Análise registra se os cortes vieram da voz isolada

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** A identidade da análise é compartilhada entre consumidores (0003.2), mas uma análise feita sem a voz isolada não pode passar por uma feita com ela (0006.64).
- **Decisão:** `analysisKey` não muda. `buildAnalysis` (analysis.ts) grava `voiceReference` na análise, e `readCached` recusa uma análise de fala quando `voiceReferenceOutdated`: recurso ligado e análise sem o registro, feita sem chave ou autorização, ou com outro mecanismo. A pasta de trabalho antiga é apagada antes de refazer. Falha do provedor e mídia acima do limite não refazem.
- **Consequências:** Pôr a referência na chave duplica transcrições entre consumidores e perde o reaproveitamento com o recurso desligado. Refazer por falha transitória retranscreve a cada preparação enquanto o provedor estiver fora.
