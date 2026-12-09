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
- **Decisão:** Em analysis.ts a chamada de ingestão passa { visual: false } e o campo visual sai sempre vazio. Ao publicar esse resultado no projeto, a fase de áudio da preparação mantém o catálogo e a cobertura visual anteriores. A publicação visual retém os spans referenciados pelas cenas, pela proposta e pelo histórico de desfazer/refazer disponível. Só a análise visual nova conta para a cobertura e para novos candidatos a apoio.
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
   - **Contexto:** O DaVinci Resolve, ao importar um OTIO, procura a mídia pelo basename do target_url no diretório do timeline; uploads ficam no disco com nomes UUID.
   - **Consequências:** Mover a mídia para subpastas faz o Resolve não religar; esquecer um nome reservado deixa uma fonte sobrescrever um artefato da entrega.
3. **Decisão:** Quando basename(source.path) difere de source.name, exportApproved (apps/cli/src/app/assembly/export.ts) valida o nome original e cria um alias com ele na entrega. (`apps/cli/src/app/assembly/export.ts`)
   - **Contexto:** O Resolve procura o basename do target_url; uploads ficam no disco com nome UUID.
   - **Consequências:** Sem o alias, o Resolve não encontra a mídia original na importação.

### 0003.59 Colisão de nomes de alias é comparada sem caixa

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** Entregas são abertas em macOS/Windows, cujos sistemas de arquivos tratam Take.mp4 e take.mp4 como o mesmo arquivo.
- **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) compara usedExportNames em minúsculas e prefixa '<index>-<n>-' ao nome em colisão.
- **Consequências:** Comparar com caixa sensível faria duas fontes se sobrescreverem ao copiar a entrega para macOS/Windows.

### 0003.60 target_url do OTIO é o caminho absoluto literal

1. **Decisão:** externalReference (apps/cli/src/app/assembly/otio.ts) grava target_url = source.path literal; otio.test.ts garante ausência de file:// e %20. (`apps/cli/src/app/assembly/otio.test.ts`)
   - **Contexto:** O importador do DaVinci Resolve não decodifica URLs file:// com escapes percentuais ao religar mídia.
   - **Consequências:** Converter para file:// URL quebra o relink de caminhos com espaço, # ou acentos.
2. **Decisão:** externalReference (apps/cli/src/app/assembly/otio.ts) grava target_url = source.path literal. (`apps/cli/src/app/assembly/otio.ts`)
   - **Contexto:** O importador do DaVinci Resolve não decodifica URLs file:// percentuais ao religar mídia.
   - **Consequências:** Converter para file:// URL quebra o relink de caminhos com espaço, # ou acentos.

### 0003.61 Rótulo de fps arredondado só para metadata

- **Onde:** `apps/cli/src/app/assembly/otio.ts`
- **Contexto:** O Resolve exibe a taxa como '29.97'; a matemática de frames precisa do valor exato num/den.
- **Decisão:** fpsLabel (apps/cli/src/app/assembly/otio.ts) arredonda a duas casas só para metadata; cálculos usam num/den.
- **Consequências:** Usar o rótulo nos cálculos acumula erro de frames em fontes NTSC.

### 0003.62 Timecode ilegível aborta a exportação

- **Onde:** `apps/cli/src/app/assembly/otio.ts`
- **Contexto:** Assumir origem 0 para um timecode não convertível deslocaria os in-points em silêncio.
- **Decisão:** assertTimecodesReadable (apps/cli/src/app/assembly/otio.ts) lança erro nomeando a fonte quando timecode.frames é null.
- **Consequências:** Trocar por fallback silencioso entrega timelines desalinhadas no Resolve.

### 0003.63 available_range usa a mesma rate do source_range

- **Onde:** `apps/cli/src/app/assembly/otio.ts`
- **Contexto:** Importadores C++ de OTIO deslocam in-points quando o mesmo arquivo mistura rates de timeline e de fonte.
- **Decisão:** externalReference e clipItem (apps/cli/src/app/assembly/otio.ts) expressam available_range e source_range na rate da timeline, convertendo o timecode preservando segundos.
- **Consequências:** Usar a rate nativa da fonte no available_range desloca cortes ao importar no Resolve.

## filler-cleanup

### 0003.64 Corte de cacoete guarda o delta efetivo, não só as palavras

1. **Decisão:** FillerCut.effective (apps/cli/src/app/assembly/types.ts) guarda os intervalos realmente removidos, incluindo pausas fundidas; restaurar exige devolver esse delta, não só a palavra. (`apps/cli/src/app/assembly/types.ts`)
   - **Contexto:** Ao cortar um cacoete, pausas vizinhas são fundidas ao corte.
   - **Consequências:** Restaurar só a palavra deixa as pausas cortadas.
2. **Decisão:** Em applyRemoveRestore (apps/cli/src/app/assembly/words.ts) cortes de cacoete cujas palavras ficam cobertas pela ação manual saem de take.fillers, transferindo as folgas para a ação manual; restaurar cacoetes não a desfaz. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Um corte manual pode cobrir palavras que já tinham corte automático de cacoete.
   - **Consequências:** Manter os dois faz a restauração de cacoetes desfazer um corte manual.
3. **Decisão:** Em apps/cli/src/app/assembly/words.ts um FillerCut atual cujas palavras foram todas cobertas pela ação manual é removido da camada de cacoetes. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** O delta do cacoete inclui pausas fundidas.
   - **Consequências:** Sem a transferência sobram cortes órfãos.

## filler-detection

### 0003.65 Chave do cache de cacoetes inclui dependências textuais

- **Onde:** `apps/cli/src/app/assembly/filler-cache.ts`
- **Contexto:** O alinhamento de palavras pode publicar dados novos sem mudar project.revision.
- **Decisão:** cachedFillerReport (apps/cli/src/app/assembly/filler-cache.ts) usa como chave revision + cenas, correções, exceções, fps, fontes e análises (words/speech), não só a revisão.
- **Consequências:** Reduzir a chave à revisão serviria relatório de cacoetes obsoleto depois do alinhamento.

### 0003.66 Busca de unidade por palavra usa máximo acumulado dos fins

- **Onde:** `apps/cli/src/app/assembly/filler-index.ts`
- **Contexto:** Unidades de fala podem se sobrepor, então os fins não são monotônicos e uma busca binária direta erraria.
- **Decisão:** createFillerIndex (apps/cli/src/app/assembly/filler-index.ts) calcula ends como máximo acumulado de unit.end antes do lowerBound.
- **Consequências:** Trocar pelo end cru quebra a associação palavra→unidade quando há sobreposição.

### 0003.67 Separador de palavra sem correspondência no texto vira vírgula

- **Onde:** `apps/cli/src/app/assembly/filler-index.ts`
- **Contexto:** Palavras corrigidas podem não aparecer no texto da unidade; tratar como espaço faria parecer repetição contígua.
- **Decisão:** createFillerIndex (apps/cli/src/app/assembly/filler-index.ts) usa ',' como separador quando a palavra não é encontrada no texto da unidade.
- **Consequências:** Usar espaço como padrão gera falsos positivos de repetição de cacoete.

### 0003.68 Testes de desempenho de cacoetes usam orçamentos folgados

- **Onde:** `apps/cli/src/app/assembly/filler-performance.test.ts`
- **Contexto:** Benchmarks exatos em CI são instáveis, mas custo quadrático precisa ser detectado.
- **Decisão:** filler-performance.test.ts (apps/cli/src/app/assembly) usa limites folgados (150 ms para relatório de 5.000 palavras, 1 s para o GET) que só falham com crescimento quadrático.
- **Consequências:** Apertar os limites torna o teste instável; afrouxá-los demais deixa regressões quadráticas passarem.

### 0003.69 Falha de leitura acústica não é cacheada como evidência

- **Onde:** `apps/cli/src/app/assembly/filler-snaps.ts`
- **Contexto:** Timeout ou erro do FFmpeg não diz nada sobre o áudio; cachear isso bloquearia o corte para sempre.
- **Decisão:** planFillerSnaps (apps/cli/src/app/assembly/filler-snaps.ts) grava snap { transient: true, abstain: true } em falha; currentFillerSnaps descarta transitórios e um novo GET tenta de novo.
- **Consequências:** Tratar a falha como abstenção permanente impediria cortes legítimos após uma falha passageira.

### 0003.70 Exceções de cacoete obsoletas são podadas ao carregar

- **Onde:** `apps/cli/src/app/assembly/filler-store.ts`
- **Contexto:** Após nova transcrição, exceções podem apontar para palavras que mudaram.
- **Decisão:** pruneFillerExceptions (apps/cli/src/app/assembly/filler-store.ts) descarta entradas cujo wordId/texto não bate com as palavras atuais e só lança erro para formato inválido.
- **Consequências:** Lançar erro em exceção obsoleta tornaria projetos ilegíveis depois de retranscrever.

### 0003.71 Assinatura acústica inclui a transcrição do take

- **Onde:** `apps/cli/src/app/assembly/fillers.ts`
- **Contexto:** Snaps acústicos precisam invalidar quando o áudio ou o texto do take mudam, mas cortes editoriais só dependem do entorno.
- **Decisão:** fillerSignature (apps/cli/src/app/assembly/fillers.ts) inclui sha256/path/hasAudio da fonte, limites do take e tokens; fillerGeneration usa só as palavras vizinhas.
- **Consequências:** Tirar a transcrição da assinatura reutiliza snaps errados; colocá-la na geração invalida cortes por correções distantes.

### 0003.72 Geração do corte considera só a palavra e vizinhas

- **Onde:** `apps/cli/src/app/assembly/fillers.ts`
- **Contexto:** Correções em outras partes da transcrição não devem invalidar um corte de cacoete já decidido.
- **Decisão:** fillerGeneration (apps/cli/src/app/assembly/fillers.ts) faz hash só das palavras selecionadas e de i-1/i+1, mais o sha256 da fonte.
- **Consequências:** Ampliar o escopo invalida cortes à toa; reduzir perde as folgas de borda.

### 0003.73 Cortes de cacoete de transcrição anterior continuam no relatório

- **Onde:** `apps/cli/src/app/assembly/fillers.ts`
- **Contexto:** Uma transcrição nova pode não reproduzir o candidato que gerou um corte, mas a mídia já foi removida.
- **Decisão:** reportFrom (apps/cli/src/app/assembly/fillers.ts) adiciona como ocorrência 'cut' com previousGeneration todo corte de take.fillers.cuts não representado.
- **Consequências:** Sem isso, mídia removida fica invisível e o usuário não consegue restaurá-la.

## filler-observe

### 0003.74 Observação de cacoetes cria cliente próprio em vez de reusar context.client

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** O cliente da decisão de montagem tem política de retries inadequada para notas de cacoete em background.
- **Decisão:** observeConfig (apps/cli/src/app/assembly/filler-observe.ts) só usa deps.fillerObserveClient ou cria createFillerObserveClient com TYPESAFE_API_KEY; nunca reaproveita deps.decision.client.
- **Consequências:** Reusar context.client herdaria retries e custo do fluxo principal.

### 0003.75 Uma pergunta de contexto por candidato de cacoete

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** A mesma palavra pode aparecer em várias cenas e gerar várias ações, mas o julgamento de contexto é o mesmo.
- **Decisão:** generationItems (apps/cli/src/app/assembly/filler-observe.ts) deduplica itens por candidate.id antes de enviar ao modelo, enquanto a geração considera todas as ocorrências.
- **Consequências:** Sem a deduplicação, o custo de chamadas pagas cresce com o número de cenas.

### 0003.76 Observação de cacoetes é serializada e usa o projeto mais recente

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** GETs concorrentes podem trazer snapshots antigos enquanto outra requisição publica análise.
- **Decisão:** observeAssemblyFillers (apps/cli/src/app/assembly/filler-observe.ts) encadeia inícios por diretório em starts e recarrega o projeto com loadProject antes de startObserve.
- **Consequências:** Usar o projeto recebido faria um GET antigo voltar a geração de notas para trás.

### 0003.77 Troca de configuração não aborta nota pendente da mesma geração

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** Abortar uma chamada paga já em voo só porque a chave de configuração mudou desperdiça custo.
- **Decisão:** startObserve (apps/cli/src/app/assembly/filler-observe.ts) retorna cedo se o job atual está pending com a mesma geração, independente de configKey.
- **Consequências:** Remover a checagem gera chamadas duplicadas e abortos desnecessários.

### 0003.78 Revalidação do job depois de leitura assíncrona

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** Entre ler fillers-notes.json e registrar o job, outro snapshot pode ter registrado um job da mesma geração.
- **Decisão:** startObserve (apps/cli/src/app/assembly/filler-observe.ts) relê jobs.get(dir) após o await e desiste se outro job da mesma geração ganhou.
- **Consequências:** Sem a revalidação, dois jobs da mesma geração disparam chamadas pagas duplicadas.

### 0003.79 Só a publicação das notas é serializada

- **Onde:** `apps/cli/src/app/assembly/filler-observe.ts`
- **Contexto:** Respostas do modelo podem chegar fora de ordem; uma publicação antiga não pode sobrescrever a nova.
- **Decisão:** startObserve (apps/cli/src/app/assembly/filler-observe.ts) encadeia publishAtomic de fillers-notes.json em publications por diretório e recheca o job antes de gravar, sem serializar as chamadas ao modelo.
- **Consequências:** Serializar as chamadas aumenta latência; não serializar a escrita permite regressão de notas.

## hardware-encode

### 0003.80 Detecção de hardware anuncia só videotoolbox e nvenc

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** VAAPI exige setup de device (-vaapi_device/hwupload) que o motor de render não faz.
- **Decisão:** DETECT_ORDER em apps/cli/src/app/assembly/hardware.ts contém só videotoolbox e nvenc; vaapi continua em HW_ENCODERS/encoderFor mas nunca é detectado.
- **Consequências:** Adicionar vaapi à detecção sem implementar o setup do device faz a prova ou o render falhar em Linux com VAAPI.

### 0003.81 -hwaccel vai antes de -i

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** No FFmpeg, -hwaccel é opção de entrada; depois de -i ele é ignorado ou aplicado à saída.
- **Decisão:** inputArgs (apps/cli/src/app/assembly/hardware.ts) monta -hwaccel e -threads antes de -i.
- **Consequências:** Mover para depois de -i desativa a decodificação por hardware sem erro aparente.

### 0003.82 Prova de encoder exige vídeo e duração, nunca áudio

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** Fontes silenciosas são válidas; exigir áudio reprovaria encoders bons.
- **Decisão:** A prova em apps/cli/src/app/assembly/hardware.ts aceita a saída quando probe indica hasVideo e durationMs > 0.
- **Consequências:** Exigir áudio faria máquinas com hardware caírem para software em fontes sem áudio.

### 0003.83 Prova de hardware respeita cancelamento na fila

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** A prova roda em mediaWork, que só processa um trabalho por vez.
- **Decisão:** A prova em apps/cli/src/app/assembly/hardware.ts passa { key, signal } a mediaWork.run para que cancelar a preparação tire a prova da fila.
- **Consequências:** Sem o sinal na fila, uma prova cancelada segura todos os trabalhos de mídia seguintes.

### 0003.84 Cache do perfil de hardware é versionado

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** A prova mudou (posição de -hwaccel, escala e critério de áudio); perfis antigos podem ter sido aprovados por uma prova errada.
- **Decisão:** detectHardwareProfile (apps/cli/src/app/assembly/hardware.ts) só reaproveita hardware-proof/profile.json com version === PROFILE_CACHE_VERSION.
- **Consequências:** Mudar a prova sem subir PROFILE_CACHE_VERSION reutiliza perfis aprovados pelo critério antigo.

### 0003.85 Falha da prova cai para software; cancelamento propaga

- **Onde:** `apps/cli/src/app/assembly/hardware.ts`
- **Contexto:** Trabalho cancelado não pode seguir para o render nem gravar um perfil 'software' no cache.
- **Decisão:** detectHardwareProfile (apps/cli/src/app/assembly/hardware.ts) relança isCancelledError e trata outros erros como perfil software.
- **Consequências:** Engolir o cancelamento grava 'software' para sempre no cache do projeto.

## http-server

### 0003.86 Desconexão do cliente detectada pela resposta, não pelo close da requisição

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** No Node, IncomingMessage emite close normalmente depois de consumir o corpo.
- **Decisão:** O handler em apps/cli/src/app/assembly/routes.ts aborta a requisição em 'aborted' ou no close da resposta antes de writableEnded, e não no close do req.
- **Consequências:** Escutar req.close cancelaria toda requisição com corpo.

## localized-proposals

### 0003.87 Rejeitar proposta localizada exige só a identidade, mesmo desatualizada

1. **Decisão:** Rejeitar speech-proposal e rhythm-proposal (apps/cli/src/app/assembly/routes.ts) confere só proposal.id; a recusa por revisão vale para aceitar, nunca para descartar. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Uma proposta desatualizada precisa continuar dispensável pelo usuário.
   - **Consequências:** Exigir revisão atual deixa propostas velhas presas na tela.
2. **Decisão:** Rejeitar rhythm-proposal (apps/cli/src/app/assembly/routes.ts) confere só proposal.id e apaga o sidecar. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Uma proposta de ritmo desatualizada precisa continuar dispensável.
   - **Consequências:** Exigir revisão atual deixa propostas velhas presas.

## media-proxy

### 0003.88 Bitrate do proxy de hardware é 4M

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** O proxy de reprodução tem 960 px de largura e não precisa dos 8M do render final.
- **Decisão:** PROXY_HW_BITRATE = "4M" em apps/cli/src/app/assembly/media.ts, incluído em PROXY_CONFIG_KEY.
- **Consequências:** Mudar o bitrate muda a chave do cache e invalida todos os proxies.

### 0003.89 Cache de proxy promete reprodução compatível, não bytes idênticos

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** Encoders de hardware podem cair para software e produzir bytes diferentes para a mesma configuração.
- **Decisão:** PROXY_CONFIG_KEY em apps/cli/src/app/assembly/media.ts descreve o contrato de reprodução (960 px, H.264, yuv420p, AAC, faststart), não o encoder usado.
- **Consequências:** Incluir o encoder efetivo na chave invalida caches entre máquinas; tratar o proxy como byte-idêntico quebra comparações.

### 0003.90 Identidade da fonte: tamanho+mtime rápido, hash como fallback

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** Hash completo a cada uso é caro, mas troca de arquivo no mesmo caminho não pode passar em silêncio.
- **Decisão:** verifySourceIdentity (apps/cli/src/app/assembly/media.ts) aceita size+mtime iguais e recorre ao SHA-256 quando as sentinelas faltam (dados antigos) ou divergem.
- **Consequências:** Confiar só no caminho deixa mídia trocada passar; hashear sempre deixa cada operação lenta.

### 0003.91 Tolerância de duração do proxy é absoluta (1 s)

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** Uma folga de 3% aceitava um proxy 108 s mais curto numa fonte de 1 h.
- **Decisão:** proxyIsValid (apps/cli/src/app/assembly/media.ts) usa PROXY_DURATION_TOLERANCE_SECONDS = 1 em valor absoluto.
- **Consequências:** Voltar a uma folga percentual aceita proxies truncados em fontes longas.

### 0003.92 Proxy cai para software quando o hardware falha

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** O proxy é essencial para reproduzir; hardware instável não pode deixá-lo indisponível.
- **Decisão:** buildProxy (apps/cli/src/app/assembly/media.ts) tenta o perfil pedido e, em falha ou saída inválida, refaz com software.
- **Consequências:** Sem o fallback, uma GPU com problema impede a reprodução.

### 0003.93 Proxy serve só à reprodução; exportação usa o original

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** O proxy é reduzido (960 px) e reencodado.
- **Decisão:** ensurePlayback (apps/cli/src/app/assembly/media.ts) gera proxy H.264/AAC validado por probe; export.ts sempre usa source.path original.
- **Consequências:** Usar o proxy na exportação entregaria mídia degradada.

### 0003.94 Proxy válido em cache responde fora da fila de mídia

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** Um render pode ocupar mediaWork por minutos; abrir um proxy já pronto não deve esperar.
- **Decisão:** ensurePlayback (apps/cli/src/app/assembly/media.ts) chama proxyIsValid antes de mediaWork.run e repete a checagem dentro da fila.
- **Consequências:** Mover a primeira checagem para dentro da fila trava a reprodução durante renders.

### 0003.95 Falha de miniatura não derruba o proxy

- **Onde:** `apps/cli/src/app/assembly/media.ts`
- **Contexto:** A miniatura é acessória e o proxy já foi validado.
- **Decisão:** ensurePlayback (apps/cli/src/app/assembly/media.ts) chama ensureThumbnail depois de registrar a métrica do proxy; buildThumbnail devolve null em falha do FFmpeg.
- **Consequências:** Propagar erro de miniatura deixa a reprodução indisponível por um detalhe visual.

## media-upload

### 0003.96 Retry após upload só repete a associação ao projeto

- **Onde:** `apps/cli/src/app/assembly/page.js`
- **Contexto:** O envio de bytes já terminou quando o POST project/media falha; reenviar seria caro.
- **Decisão:** completeUpload em apps/cli/src/app/assembly/page.js guarda completedResult e o retry repete só o POST de associação.
- **Consequências:** Reabrir o upload no retry reenvia arquivos grandes e pode duplicar mídia.

## media-work-queue

### 0003.97 Fila única e não reentrante para trabalho pesado de mídia

1. **Decisão:** mediaWork (apps/cli/src/app/assembly/media-work.ts) é createLimitedQueue(1); nenhum trabalho dentro dela pode aguardar outro trabalho da mesma fila. (`apps/cli/src/app/assembly/media-work.ts`)
   - **Contexto:** Proxy, miniatura, prova de hardware e render competem por CPU/GPU e disco.
   - **Consequências:** Enfileirar de dentro da fila causa deadlock; aumentar a concorrência volta a saturar a máquina.
2. **Decisão:** ensurePlayback (apps/cli/src/app/assembly/media.ts) detecta o perfil antes de mediaWork.run, nunca dentro. (`apps/cli/src/app/assembly/media.ts`)
   - **Contexto:** detectHardwareProfile usa mediaWork para a prova de hardware.
   - **Consequências:** Detectar dentro da fila causa deadlock na fila não reentrante.
3. **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) detecta o perfil antes e só põe o exec do motor dentro de mediaWork.run, verificando cancelamento ao entrar. (`apps/cli/src/app/assembly/render.ts`)
   - **Contexto:** detectHardwareProfile também usa mediaWork.
   - **Consequências:** Detectar dentro da fila causa deadlock.

## model-response

### 0003.98 Parse de resposta do modelo tolera moldura, não repara conteúdo

- **Onde:** `apps/cli/src/app/assembly/model-response.ts`
- **Contexto:** Modelos devolvem JSON envolto em cercas markdown ou prosa; reparar o conteúdo esconderia respostas inválidas.
- **Decisão:** parseModelJson (apps/cli/src/app/assembly/model-response.ts) corta do primeiro '{' ao último '}' e faz JSON.parse, sem outras correções.
- **Consequências:** Adicionar reparo heurístico aceita respostas corrompidas; exigir JSON puro gera retries pagos à toa.

### 0003.99 Uma única tentativa de correção para resposta inválida

- **Onde:** `apps/cli/src/app/assembly/model-response.ts`
- **Contexto:** Respostas inválidas podem ser corrigidas pedindo ao modelo, mas cada tentativa é paga; falhas de transporte têm política própria.
- **Decisão:** requestValidated (apps/cli/src/app/assembly/model-response.ts) faz no máximo uma chamada de correção quando parse falha e deixa erros de send subirem ao chamador.
- **Consequências:** Mais tentativas aumentam custo; engolir erros de transporte esconde quedas do provedor.

## native-picker

### 0003.100 Script do seletor nativo é constante

- **Onde:** `apps/cli/src/app/assembly/select.ts`
- **Contexto:** O seletor de arquivos no macOS roda AppleScript via osascript.
- **Decisão:** SELECT_SCRIPT (apps/cli/src/app/assembly/select.ts) é constante, sem interpolação de caminho ou entrada do usuário.
- **Consequências:** Interpolar entrada abre injeção de comandos.

## observability

### 0003.101 Falha de observabilidade não derruba operações

1. **Decisão:** O emit de métricas em describeWindow (apps/cli/src/app/assembly/model.ts) fica num try/catch que descarta o erro. (`apps/cli/src/app/assembly/model.ts`)
   - **Contexto:** Emitir métricas é acessório; uma falha de journal não pode invalidar uma análise paga.
   - **Consequências:** Propagar o erro faria a análise falhar por causa de telemetria.
2. **Decisão:** runPreparation (apps/cli/src/app/assembly/preparation.ts) envolve deps.onMetric num try/catch que descarta o erro. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** Callbacks de métrica são acessórios e podem lançar.
   - **Consequências:** Propagar o erro faria a preparação falhar por causa de telemetria.

### 0003.102 Métricas nunca registram texto do modelo ou mensagens de I/O

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Métricas ficam em disco e podem ser compartilhadas; texto do modelo, pedidos e mensagens de erro podem conter conteúdo do usuário.
- **Decisão:** checkpointWarning (apps/cli/src/app/assembly/preparation.ts) emite só action e o code do erro, nunca a mensagem.
- **Consequências:** Registrar error.message vaza caminhos e conteúdo do usuário nas métricas.

## paid-gate

### 0003.103 Barreira paga avaliada antes de qualquer chamada a modelo

1. **Decisão:** paidBlockedReason (apps/cli/src/app/assembly/routes.ts) é pura e retorna o motivo do bloqueio ou null quando há flag de lote, permissão persistida ou opt-in do clique; a rota converte em 402 antes de chamar qualquer provedor. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Chamadas a modelo de texto e visual têm custo e exigem autorização explícita.
   - **Consequências:** Checar depois de iniciar a chamada gera cobrança sem autorização.
2. **Decisão:** Em /speech-proposal (apps/cli/src/app/assembly/routes.ts) o gate aceita deps.allowPaidModel, loaded.permissions.model ou body.modelOptIn, lendo o estado carregado do projeto e não só a flag do processo; senão responde 402. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O usuário pode ter autorizado o modelo pago de forma persistente no projeto.
   - **Consequências:** Usar só a flag do processo ignora permissões gravadas e bloqueia quem já autorizou.

## preparation

### 0003.104 Preparação sem processo vivo é exibida como interrompida

- **Onde:** `apps/cli/src/app/assembly/preparation-recovery.ts`
- **Contexto:** Após reinício do servidor, project.json pode dizer 'running' sem nenhum processo ativo; o reparo pode perder a corrida de escrita.
- **Decisão:** recoverInterruptedPreparation (apps/cli/src/app/assembly/preparation-recovery.ts) grava 'interrupted' e, se a escrita falhar, ainda devolve uma cópia em memória marcada 'interrupted' quando isPreparationActive(dir) é falso.
- **Consequências:** Devolver o estado gravado em caso de conflito mostra uma preparação fantasma sem botão de Retomar.

### 0003.105 Bloqueio da proposta é decidido no transporte e persistido no fluxo principal

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Persistir de dentro do transporte da proposta disputaria a escrita com o caminho de cancelamento.
- **Decisão:** O send em runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) só lança ProposalBlockedExit; o fluxo principal captura e grava o terminal fora da corrida.
- **Consequências:** Gravar de dentro do send pode sobrescrever um terminal 'cancelled' ou gerar dois terminais.

### 0003.106 Opt-in pago nunca é revogado pela preparação

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Um pedido sem modelOptIn/visualOptIn não deve retirar permissão de gasto já concedida.
- **Decisão:** withGrantedPermissions (apps/cli/src/app/assembly/preparation.ts) só faz OR das permissões existentes com as novas.
- **Consequências:** Permitir revogação implícita faria análises pagas pararem sem o usuário pedir.

### 0003.107 Um percurso de preparação por diretório

1. **Decisão:** prepLocks/withPreparationLock (apps/cli/src/app/assembly/preparation.ts) serializam por diretório; um início contendido na mesma base adota o desfecho terminal anterior (exceto cancelled). (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** Cliques duplos ou abas concorrentes podem iniciar a mesma preparação, duplicando trabalho pago.
   - **Consequências:** Remover o colapso duplica chamadas pagas; adotar também 'cancelled' impediria retomar após cancelar.
2. **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) só devolve o projeto aberto quando contended e o terminal anterior é da mesma revisão/modo e não 'cancelled'. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** Inícios concorrentes na mesma base não podem duplicar trabalho, mas uma nova tentativa sequencial deve rodar de novo.
   - **Consequências:** Adotar o desfecho também sem contenção impediria o usuário de tentar de novo após falha.

### 0003.108 holdPreparation protege POST em voo da detecção de órfão

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** recoverInterruptedPreparation marca 'interrupted' quando não vê processo ativo; um POST recém-chegado ainda não registrou prepActive.
- **Decisão:** holdPreparation (apps/cli/src/app/assembly/preparation.ts) incrementa prepHeld e isPreparationActive considera esse contador.
- **Consequências:** Sem o hold, um GET concorrente marca como interrompida uma preparação que está começando.

### 0003.109 Chave de limpeza do checkpoint ignora evidência visual

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** A etapa de áudio zera a evidência visual antes de a etapa visual repô-la do cache; essa oscilação não é edição.
- **Decisão:** proposalCleanupKey (apps/cli/src/app/assembly/preparation.ts) calcula proposalStateKey com analyses[].visual e visualCoverage vazios.
- **Consequências:** Incluir o visual na chave descartaria checkpoints válidos a cada retomada.

### 0003.110 Checkpoint guarda cleanupKey para limpeza antes da proposta

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Um cancelamento pode chegar antes de a chave da proposta existir.
- **Decisão:** discardUnresumableCheckpoint (apps/cli/src/app/assembly/preparation.ts) lê cleanupKey do checkpoint para decidir a limpeza; o replay continua exigindo a chave exata.
- **Consequências:** Limpar sem esse metadado confunde a etapa visual transitória com edição e apaga checkpoints válidos.

### 0003.111 Notas de cacoete pós-preparação respeitam o modo atual

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** A preparação pode terminar depois de o usuário desligar a decisão assistida.
- **Decisão:** markTerminal (apps/cli/src/app/assembly/preparation.ts) resolve resolveOperationDeps de novo e só dispara observeAssemblyFillers se ainda houver decision.client.
- **Consequências:** Usar as deps capturadas no início dispara chamadas pagas depois de o usuário desligar.

### 0003.112 Preparação reivindica o registro antes de checar cancelamento

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Um cancelamento que chega antes do claim precisa deixar registro terminal; um percurso obsoleto não pode sobrescrever um mais novo.
- **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) checa control.isCurrent(), grava o claim e só depois verifica vida.
- **Consequências:** Inverter a ordem deixa cancelamentos sem registro terminal.

### 0003.113 Saves da preparação fazem rebase sobre edições concorrentes

1. **Decisão:** rebaseSave/save (apps/cli/src/app/assembly/preparation.ts) reaplicam fn sobre o projeto atual (até 3 tentativas), mexendo só em análise/preparação, nunca em scenes ou corrections; se a fonte sumiu, persiste o produzido e interrompe retomável. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** O usuário pode editar durante a preparação; o save com a revisão capturada falharia com 'revisão desatualizada'.
   - **Consequências:** Sem o rebase, qualquer edição durante a preparação descarta toda a análise produzida.
2. **Decisão:** save (apps/cli/src/app/assembly/preparation.ts) captura 'revisão desatualizada' e chama rebaseSave, aplicando só mutações de análise/preparação. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** O usuário pode editar durante a preparação; o save com a revisão capturada falharia com 409 genérico.
   - **Consequências:** Aplicar fn com mutações de scenes/corrections no rebase sobrescreveria edições do usuário.

### 0003.114 Waveform e miniatura rodam em paralelo ao áudio

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** A identidade da fonte já autorizou a transcrição; esperar proxy e peaks atrasaria a análise.
- **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) dispara ensurePlayback+buildPeaks como promessa em imageJobs e segue para o áudio.
- **Consequências:** Encadear em série atrasa a preparação; deixar a promessa sem observar gera unhandled rejection.

### 0003.115 Áudio só fica pronto com leitura concluída do índice de fala

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Uma análise vazia pode ser válida (sem fala), mas uma leitura incompleta não pode valer como pronta.
- **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) marca audio 'ready' só quando analysis.status === 'ready'; caso contrário, 'error' com motivo.
- **Consequências:** Marcar pronto por ausência de erro deixa a barreira da proposta passar com evidência de fala incompleta.

### 0003.116 Barreira anterior à proposta exige cobertura completa

1. **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) marca visual 'pending' quando há lacuna; proposalBlockedReason impede proposta/render e Retomar pede só o faltante. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** Montar sobre evidência parcial gera cenas erradas e gasto pago desperdiçado.
   - **Consequências:** Tratar lacuna como pronto libera montagem parcial.
2. **Decisão:** proposalBlockedReason (apps/cli/src/app/assembly/preparation.ts) bloqueia a proposta se mídia, áudio ou visual (em fonte com vídeo) estão pendentes/com erro; prosseguir exige excluir a fonte. (`apps/cli/src/app/assembly/preparation.ts`)
   - **Contexto:** Fontes incluídas com etapa pendente ou com erro gerariam montagem parcial.
   - **Consequências:** Relaxar a barreira gasta chamadas pagas com evidência incompleta.

### 0003.117 Concluir a visão não apaga erro de áudio

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** A visão roda depois do áudio e reescrevia o campo error da fonte.
- **Decisão:** O patchSource da etapa visual em apps/cli/src/app/assembly/preparation.ts mantém o error do áudio quando audio === 'error'.
- **Consequências:** Sobrescrever esconde do usuário o motivo real do bloqueio.

### 0003.118 Percurso de preparação tem alvos fixos

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Fontes incluídas durante a preparação prolongariam a fila pesada indefinidamente.
- **Decisão:** proposalBlockedReason (apps/cli/src/app/assembly/preparation.ts) bloqueia se há fonte nova com áudio ou vídeo exigido fora de targetIds; Retomar captura o conjunto novo usando caches.
- **Consequências:** Incluir fontes em voo torna a duração da preparação imprevisível.

### 0003.119 Proposta espera correções pendentes sem segurar slot pesado

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** O assentamento de correções muda palavras efetivas e a chave do checkpoint sem mudar a revisão; o worker pode estar esperando o slot que o áudio acabou de liberar.
- **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) aguarda correções 'pending' até CORRECTION_SETTLE_TIMEOUT_MS sem adquirir slot; no prazo, interrompe retomável.
- **Consequências:** Pagar pela proposta antes do assentamento gera proposta obsoleta; segurar o slot causa deadlock com o worker.

### 0003.120 Proposta revalida o projeto antes de cada chamada paga

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** Leitura de checkpoint ou reparo JSON cedem o controle depois da barreira.
- **Decisão:** O send em runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) recarrega o projeto, checa obsolescência, fonte removida e barreira antes de proposeSend.
- **Consequências:** Sem a revalidação, paga-se por proposta de um projeto que já mudou.

### 0003.121 Só o Preparar marca preparedRevision

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** O Ajuste com IA parte das cenas atuais; marcá-lo dispensaria a confirmação de um Retomar depois de edições manuais.
- **Decisão:** O save da proposta em apps/cli/src/app/assembly/preparation.ts grava preparedRevision só quando req.mode === 'prepare' e registra um passo de desfazer.
- **Consequências:** Marcar no Ajuste permite sobrescrever edições manuais sem confirmação.

### 0003.122 Proxy e peaks só servem à prévia

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** A descrição visual extrai frames do original e a proposta só depende da cobertura persistida.
- **Decisão:** runPreparationOperation (apps/cli/src/app/assembly/preparation.ts) só aguarda imagesDone no fim, gravando PREVIEW_IMAGE_PENDING_NOTE se ainda não acabou.
- **Consequências:** Tornar a proposta dependente do proxy atrasa a preparação inteira.

### 0003.123 Preparação em curso não é reiniciada por Retomar

1. **Decisão:** Em apps/cli/src/app/assembly/routes.ts, preparationSignal guarda o sinal da preparação em curso; Retomar sem pedido novo recebe 409. Um pedido novo cancela o anterior (mesma semântica de analyze/propose) e o percurso abortado registra cancelled sem escrever mais. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Duas abas chamando Retomar abortavam e recomeçavam a preparação, cobrando o modelo duas vezes.
   - **Consequências:** Remover a checagem volta a cobrar em dobro com várias abas.
2. **Decisão:** Em apps/cli/src/app/assembly/routes.ts um pedido novo de preparação cancela o anterior via begin('preparing'), como analyze e propose; o percurso abortado registra cancelled sem escrever mais. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Pedidos de preparação podem se sobrepor.
   - **Consequências:** Rodar em paralelo gera escritas concorrentes e cobrança duplicada.

## preview-playback

### 0003.124 Derivado de reprodução da prévia é descartável

- **Onde:** `apps/cli/src/app/assembly/preview-playback.ts`
- **Contexto:** A referência aprovada/exportada precisa ser estável; a cópia leve de reprodução pode ser refeita.
- **Decisão:** preview-playback.ts (apps/cli/src/app/assembly) gera playback-v1-<sha>.mp4 a partir da referência sem mudar revisão nem aprovação.
- **Consequências:** Tratar o derivado como artefato aprovado faria a retenção ou um rebuild invalidar aprovações.

### 0003.125 Hash da referência vem da rota

- **Onde:** `apps/cli/src/app/assembly/preview-playback.ts`
- **Contexto:** Requisições Range chegam muitas vezes; hashear a referência inteira a cada uma seria caro.
- **Decisão:** ensurePreviewPlayback (apps/cli/src/app/assembly/preview-playback.ts) usa opts.sha256 quando válido e só hasheia o arquivo se ausente.
- **Consequências:** Remover o atalho faz cada seek do player reler o MP4 inteiro.

### 0003.126 Cópia de reprodução pronta não espera a fila

1. **Decisão:** ensurePreviewPlayback (apps/cli/src/app/assembly/preview-playback.ts) valida dest antes de conversions.run e repete a checagem dentro do build. (`apps/cli/src/app/assembly/preview-playback.ts`)
   - **Contexto:** A fila de conversões é única; uma cópia válida não deve aguardar outra conversão.
   - **Consequências:** Checar só dentro da fila faz a reprodução esperar conversões alheias.
2. **Decisão:** build em ensurePreviewPlayback (apps/cli/src/app/assembly/preview-playback.ts) faz probe do destino antes de converter. (`apps/cli/src/app/assembly/preview-playback.ts`)
   - **Contexto:** Outra requisição ou processo pode preencher o cache durante a espera.
   - **Consequências:** Sem a releitura, o mesmo vídeo é convertido duas vezes.

### 0003.127 Proxy de playback da prévia é otimização com falha memorizada

1. **Decisão:** previewPlaybackState (apps/cli/src/app/assembly/routes.ts) memoriza falha por revisão/artefato/sha256; em falha serve a referência; a medição termina com o preparo e o streaming não prolonga o journal. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O player faz várias requisições Range e uma falha do FFmpeg repetiria o trabalho a cada uma.
   - **Consequências:** Sem a memória, cada Range relança o FFmpeg.
2. **Decisão:** Em apps/cli/src/app/assembly/routes.ts a métrica de preview-playback é encerrada com o preparo, antes de serveMedia. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Streaming com Range pode durar o tempo da reprodução.
   - **Consequências:** Medir o streaming infla a métrica com tempo de reprodução.

## project-operations

### 0003.128 Estado terminal em disco pode preceder o fim da operação em memória

- **Onde:** `apps/cli/src/app/assembly/routes.test.ts`
- **Contexto:** A operação de análise persiste o terminal antes de liberar o estado em memória.
- **Decisão:** Leitores de GET /project (como o teste em apps/cli/src/app/assembly/routes.test.ts) devem aguardar a convergência do campo operation em vez de assumir que disco e memória terminam juntos.
- **Consequências:** Asserções imediatas após o terminal em disco ficam intermitentes.

### 0003.129 Cancelamento aborta só a operação corrente, nunca o executor inteiro

1. **Decisão:** begin (apps/cli/src/app/assembly/routes.ts) aborta só os controllers da operação corrente; os filhos recebem o sinal. beginPreview usa controller próprio por pedido sem derrubar a anterior (a fila de mídia serializa) e /cancel aborta todas. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O executor é compartilhado com a entrega ao DaVinci, a análise de template e o proxy de playback; killAll matava esses processos também.
   - **Consequências:** Voltar a killAll interrompe entregas e playback não relacionados.
2. **Decisão:** beginPreview (apps/cli/src/app/assembly/routes.ts) cria um AbortController por pedido em livePreviews; a fila de mídia serializa e /cancel aborta todos. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Pedidos de prévia sucessivos não devem derrubar o anterior.
   - **Consequências:** Compartilhar o controller faz uma prévia nova cancelar a aguardada.

### 0003.130 Análise pós-importação fica para o próximo Preparo se houver operação ativa

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** A validação do arquivo importado pode demorar enquanto outra operação começa.
- **Decisão:** Na importação (apps/cli/src/app/assembly/routes.ts) a fonte fica disponível de imediato; se operationWasActive ou hasActiveOperation(), a análise não é iniciada e fica para o próximo Preparo.
- **Consequências:** Iniciar a análise aqui cancelaria a operação em curso via begin().

### 0003.131 Falha da prévia sempre sai do estado rendering

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** A operação ficava presa em 'rendering' após erro e travava a atualização automática (R2).
- **Decisão:** Na rota de prévia (apps/cli/src/app/assembly/routes.ts) o erro define operation = { stage: 'error' } quando a geração ainda é a corrente, antes de relançar.
- **Consequências:** Remover deixa a UI presa em rendering após falha.

## project-store

### 0003.132 Escritor de project.json não faz leitura de áudio

1. **Decisão:** planFillerSnaps (apps/cli/src/app/assembly/filler-snaps.ts) faz toda leitura acústica antes; commitFillerChange (filler-routes.ts) passa a saveProject um callback síncrono e puro. (`apps/cli/src/app/assembly/filler-routes.ts`)
   - **Contexto:** saveProject segura o escritor do projeto; I/O acústico lento dentro dele bloquearia outras escritas.
   - **Consequências:** Ler áudio dentro do callback serializa escritas por segundos e pode estourar timeouts.
2. **Decisão:** planFillerSnaps (apps/cli/src/app/assembly/filler-snaps.ts) faz toda leitura acústica antes de qualquer escrita; o escritor recebe só os snaps prontos. (`apps/cli/src/app/assembly/filler-snaps.ts`)
   - **Contexto:** saveProject segura o escritor do projeto; I/O acústico lento dentro dele bloquearia outras escritas.
   - **Consequências:** Mover a leitura para dentro do escritor serializa escritas por segundos.

### 0003.133 Callbacks de saveProject rodam sobre o estado mais recente

- **Onde:** `apps/cli/src/app/assembly/preparation.ts`
- **Contexto:** saveProject funcional aplica o callback ao conteúdo atual em disco, mesmo com expectedRevision obsoleta.
- **Decisão:** Quem precisa de invariantes revalida dentro do callback, como assertProposalBase(p) no save da proposta em apps/cli/src/app/assembly/preparation.ts.
- **Consequências:** Validar só antes de chamar saveProject deixa uma edição concorrente passar.

### 0003.134 Escritas que dependem do estado atual são funcionais sob o lock

1. **Decisão:** Em apps/cli/src/app/assembly/routes.ts adicionar fontes e remover fonte usam saveProject(dir, base, (project) => ...), aplicando a mudança ao estado lido sob o lock, em vez de mesclar snapshots. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Seleção e probe de mídia podem demorar e o projeto muda nesse intervalo.
   - **Consequências:** Mesclar snapshots perde fontes adicionadas em paralelo ou preserva análises/correções de fonte removida.
2. **Decisão:** A rota de remoção em apps/cli/src/app/assembly/routes.ts usa saveProject funcional com checagem de revisão e remove fonte, análises e correções juntas. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Ao remover uma fonte, suas análises e correções precisam sair junto.
   - **Consequências:** O merge de snapshots preservaria análises/correções órfãs.

### 0003.135 Gravação do project.json sob escritor único, com merge que nunca regride estado

1. **Decisão:** drainProjectWrites (apps/cli/src/app/assembly/store.ts) enfileira uma tarefa vazia no escritor do diretório para que close() espere as publicações pendentes. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** saveProject publica project.json antes de sincronizar metadados; fechar o runtime no meio deixa metadados para trás.
   - **Consequências:** Fechar sem drenar perde metadados publicados depois do project.json.
2. **Decisão:** withProjectWrite (apps/cli/src/app/assembly/store.ts) executa o trabalho na mesma fila e lock de saveProject, sem que o chamador conheça o formato do projeto. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** A Reserva de Edição publica artefatos do Projeto e não pode competir com gravações de revisão.
   - **Consequências:** Gravar fora do mutex cria corrida com revisões.
3. **Decisão:** validateV2 (apps/cli/src/app/assembly/store.ts) descarta undo e preparedRevision inválidos em vez de falhar, abrindo o projeto sem desfazer. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Pilha do desfazer e preparedRevision são opcionais e podem estar corrompidas.
   - **Consequências:** Falhar a validação torna o projeto inteiro ilegível por um campo opcional.
4. **Decisão:** validateV2 (apps/cli/src/app/assembly/store.ts) devolve a mesma referência de permissions/previewArtifact quando válidos, para o merge não deixar snapshot antigo reverter consentimentos atuais. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** mergeProjectCommit compara permissões e previewArtifact por referência (!==).
   - **Consequências:** Clonar esses campos faz o merge tratar tudo como alterado e reverter consentimentos.
5. **Decisão:** migrateV1 (apps/cli/src/app/assembly/store.ts) cria takes só a partir do span catalogado dentro da duração da fonte; sem isso preserva speechIds, zera takes e pede reanálise. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Cenas v1 referenciam falas por speechId e o catálogo pode faltar ou estar fora da fonte.
   - **Consequências:** Inferir tempos por texto cria takes errados silenciosamente.
6. **Decisão:** fallbackWarned (apps/cli/src/app/assembly/store.ts) guarda os diretórios já avisados para logar uma vez por queda. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** O GET da tela lê o projeto a cada poucos segundos.
   - **Consequências:** Sem a deduplicação o log é inundado.
7. **Decisão:** readProjectBytes (apps/cli/src/app/assembly/store.ts) usa project.prev.json só em SyntaxError do parse, com aviso; erro de leitura e JSON inválido na validação seguem como erro. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Queda no meio da gravação pode zerar ou truncar o project.json.
   - **Consequências:** Cair para a cópia em qualquer erro perde a revisão atual em silêncio.
8. **Decisão:** droppedCorrections (apps/cli/src/app/assembly/store.ts) calcula as correções removidas contra base ou, sem base e em revisão nova, contra o atual, assumindo que correção só nasce com revisão nova. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Uma correção sobreposta substitui as anteriores e elas não podem voltar pelo merge.
   - **Consequências:** Quebrar o invariante faz correções substituídas reaparecerem.
9. **Decisão:** mergeProjectCommit (apps/cli/src/app/assembly/store.ts) recusa revisão menor e, na mesma revisão, mescla análises, aprovações e relinks sem deixar o snapshot antigo apagá-los. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Escritas na mesma revisão podem vir de snapshots lidos antes de outra escrita.
   - **Consequências:** Gravar o snapshot direto apaga aprovações e análises recentes.
10. **Decisão:** saveProject (apps/cli/src/app/assembly/store.ts) executa updates funcionais dentro do escritor único sobre o estado atual; só a forma com objeto exige expectedRevision igual. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Chamadores capturam expectedRevision fora do escritor e a revisão pode avançar.
   - **Consequências:** Exigir a revisão também nas funcionais gera 409 espúrios.
11. **Decisão:** saveProject (apps/cli/src/app/assembly/store.ts) grava o backup v1 com open(..., 'wx') na primeira gravação v2, ignorando EEXIST. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** A migração v1 → v2 reescreve o arquivo.
   - **Consequências:** Sobrescrever o backup perde o v1 original.
12. **Decisão:** saveProject (apps/cli/src/app/assembly/store.ts) publica project.prev.json com os bytes atuais só quando bytes.fromPrevious é falso. (`apps/cli/src/app/assembly/store.ts`)
   - **Contexto:** Se o principal estava ilegível e foi lido da cópia, regravar a cópia apagaria a última versão boa.
   - **Consequências:** Regravar sempre substitui a cópia boa por bytes corrompidos.

## proposal-checkpoint

### 0003.136 Checkpoint da proposta versionado e reaproveitado só quando válido

1. **Decisão:** PROPOSAL_CHECKPOINT_VERSION (apps/cli/src/app/assembly/scenes.ts) deve ser incrementado ao mudar prompts de decisão, construção de candidatos ou semântica de replay. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Checkpoints de proposta são reaproveitados entre execuções.
   - **Consequências:** Esquecer o bump reaproveita decisões calculadas sob outra política.
2. **Decisão:** proposalStateKey (apps/cli/src/app/assembly/scenes.ts) faz fingerprint só de campos editoriais e exclui progresso de preparação e artefatos de prévia. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Progresso de preparação e artefatos de prévia mudam sem alterar a entrada.
   - **Consequências:** Incluir esses campos invalida o checkpoint a cada progresso e refaz chamadas pagas.
3. **Decisão:** proposeScenes (apps/cli/src/app/assembly/scenes.ts) copia do checkpoint cada lote cujo request é válido, cujo fingerprint bate com a chave e cuja decisão é válida, guardando o request original para não depender da ordem de visita. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Um lote anterior pode precisar de nova tentativa enquanto lotes posteriores já são válidos.
   - **Consequências:** Descartar tudo refaz chamadas pagas; validar sem o request original torna o replay dependente de ordem.
4. **Decisão:** Em proposeScenes (apps/cli/src/app/assembly/scenes.ts) qualquer erro ao ler texto/candidatos do checkpoint faz a geração recomeçar do zero. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** O arquivo de checkpoint pode estar corrompido ou ser de versão antiga.
   - **Consequências:** Propagar o erro bloqueia a proposta; reaproveitar parcialmente reintroduz dados obsoletos.
5. **Decisão:** proposeScenes (apps/cli/src/app/assembly/scenes.ts) reaplica decisões do checkpoint pelo mesmo caminho de corte/apoio (candidatos, limiares, proteção e ordem do torneio), trocando só o client por um que lê o cache. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** Decisões em cache precisam produzir o mesmo resultado que uma execução nova.
   - **Consequências:** Reimplementar o replay em paralelo diverge da política atual.

## proposal-generation

### 0003.137 Geração de proposta trabalha sobre snapshot profundo e só com evidências retidas

1. **Decisão:** proposeScenes (apps/cli/src/app/assembly/scenes.ts) faz structuredClone(project) antes de montar prompt e validação. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** O chamador pode mutar o projeto durante o envio ao modelo.
   - **Consequências:** Sem o clone, mutações concorrentes contaminam prompt e validação.
2. **Decisão:** proposeScenes (apps/cli/src/app/assembly/scenes.ts) envia ao modelo só spans visuais referenciados em visualEvidenceIds ou support das cenas. (`apps/cli/src/app/assembly/scenes.ts`)
   - **Contexto:** O catálogo visual completo é grande e pertence à seleção de b-roll.
   - **Consequências:** Enviar o catálogo inteiro aumenta custo e mistura responsabilidades com o b-roll.

## proposal-validation

### 0003.138 Cenas fora do escopo da proposta só podem ser ecoadas

- **Onde:** `apps/cli/src/app/assembly/scenes.ts`
- **Contexto:** O modelo recebe cenas fora do escopo e pode tentar alterá-las.
- **Decisão:** validateProposal (apps/cli/src/app/assembly/scenes.ts) preserva cena fora do escopo quando o item traz só o id ou é idêntico após canonicalização; qualquer divergência rejeita.
- **Consequências:** Aceitar divergência permite ao modelo alterar cenas que o usuário não pediu.

## render-preview

### 0003.139 Fallback de hardware do motor identifica o cache como software

1. **Decisão:** motorFellBack (apps/cli/src/app/assembly/render.ts) lê data.fallback no stdout JSON e renderAssemblyOperation usa 'software' em previewIdentity. (`apps/cli/src/app/assembly/render.ts`)
   - **Contexto:** Quando o hardware falha, o motor repete em software; o cache marcado com o perfil pedido seria reutilizado como se fosse de hardware.
   - **Consequências:** Ignorar o fallback mistura caches de perfis diferentes.
2. **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) usa effectiveProfile = motorFellBack(stdout) ? 'software' : profile em previewIdentity. (`apps/cli/src/app/assembly/render.ts`)
   - **Contexto:** O cache não pode ser marcado com o perfil de hardware pedido se o motor caiu para software.
   - **Consequências:** Marcar com o perfil pedido mistura caches.

### 0003.140 Prévia exige duração da timeline com tolerância de um quadro

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** O motor pode truncar o render; um MP4 curto não pode virar prévia ou entrega.
- **Decisão:** timelineDurationMismatch (apps/cli/src/app/assembly/render.ts) aceita diferença de até um quadro + 0,5 ms.
- **Consequências:** Tolerância maior aceita renders truncados; menor reprova renders válidos por arredondamento.

### 0003.141 Publicação de renders é serializada por projeto

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** rename/copyFile concorrentes sobre o mesmo destino falham no Windows (EPERM).
- **Decisão:** publishTurn (apps/cli/src/app/assembly/render.ts) encadeia publicações por outDir.
- **Consequências:** Remover a serialização causa falhas intermitentes no Windows.

### 0003.142 Cache de prévia é revalidado pela duração

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** Caches anteriores à conferência de duração podem conter renders truncados.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) só reutiliza preview-cache se timelineDurationMismatch é null.
- **Consequências:** Confiar no sidecar sem conferir duração serve prévias truncadas.

### 0003.143 Render adquire a fila global antes da fila local de mídia

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** Quem espera entre Projetos precisa aparecer como 'aguardando na fila' sem ocupar o slot local.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) chama runHeavy(coordinator, { build: renderWork }) e só dentro dele entra em mediaWork.
- **Consequências:** Inverter a ordem prende o slot local enquanto espera outro projeto.

### 0003.144 Erro de render guarda o fim da saída

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** O FFmpeg abre com cabeçalho longo de versão/config e diz o motivo no fim.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) guarda os últimos 1500 caracteres de stdout+stderr na mensagem.
- **Consequências:** Guardar o começo esconde o motivo real (ex.: disco cheio).

### 0003.145 Render é validado antes de publicar

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** Um render inválido não pode substituir a referência válida anterior.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) renomeia a saída para um tmp exclusivo, faz probe e checa duração antes do rename para dest.
- **Consequências:** Publicar antes de validar troca uma prévia boa por um arquivo quebrado.

### 0003.146 Marcador de dono antes da entrada do preview-cache

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** A poda (retention.ts) apaga entradas do preview-cache sem dono.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) chama markPreviewCache antes de criar a entrada em preview-cache/<key>.
- **Consequências:** Inverter a ordem deixa uma janela em que a poda apaga a entrada recém-criada.

## resolve-delivery

### 0003.147 Detecção do Resolve só verifica instalação

- **Onde:** `apps/cli/src/app/assembly/delivery-capabilities.ts`
- **Contexto:** Prontidão de scripting e compatibilidade de importação só são verificáveis pela ponte.
- **Decisão:** detectDeliveryCapabilities (delivery-capabilities.ts) checa apenas a instalação.
- **Consequências:** Tentar checar scripting aqui duplicaria e atrasaria a lógica da ponte.

### 0003.148 Timeout de 15 min na ponte com o Resolve

- **Onde:** `apps/cli/src/app/assembly/delivery.ts`
- **Contexto:** Um diálogo modal ou a API do Resolve sem resposta prendiam a porta 47789 indefinidamente.
- **Decisão:** DELIVERY_TIMEOUT_MS = 15*60_000 em delivery.ts limita a entrega.
- **Consequências:** Sem teto a entrega trava a porta; teto curto demais corta projetos grandes.

### 0003.149 Porta local como mutex da sessão do Resolve

- **Onde:** `apps/cli/src/app/assembly/delivery.ts`
- **Contexto:** Só pode haver uma sessão local do Resolve por vez, e um lock em arquivo sobreviveria a um crash.
- **Decisão:** deliverApprovedOperation abre createServer exclusivo em 127.0.0.1:47789; o SO libera ao morrer o processo.
- **Consequências:** Trocar por lockfile exige limpeza de lock órfão.

### 0003.150 Eventos atrasados da ponte são descartados

1. **Decisão:** A flag closed em deliverApprovedOperation faz onLine ignorar eventos após o encerramento. (`apps/cli/src/app/assembly/delivery.ts`)
   - **Contexto:** Depois do timeout ou erro a ponte ainda pode emitir eventos.
   - **Consequências:** Sem a flag o registro volta a 'running' e bloqueia novas entregas.
2. **Decisão:** running.catch(()=>{}) e Promise.race com expired em deliverApprovedOperation liberam a porta sem esperar a ponte. (`apps/cli/src/app/assembly/delivery.ts`)
   - **Contexto:** A ponte pode ignorar o cancelamento e terminar depois.
   - **Consequências:** Esperar a ponte manteria a porta presa.

### 0003.151 Stdout da ponte mistura diagnóstico e eventos JSON

- **Onde:** `apps/cli/src/app/assembly/delivery.ts`
- **Contexto:** O script davinci-delivery.py imprime diagnósticos livres junto com eventos.
- **Decisão:** O onLine de deliverApprovedOperation tenta JSON.parse e ignora linhas inválidas.
- **Consequências:** Tratar parse falho como erro quebraria entregas por causa de logs.

## retention

### 0003.152 Poda de derivados é best-effort e serializada com a publicação

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** Falha na poda não pode derrubar um render bem-sucedido, e podar em paralelo com outra publicação apagaria entradas em uso.
- **Decisão:** renderAssemblyOperation (apps/cli/src/app/assembly/render.ts) roda pruneProject dentro de publishTurn e descarta erros.
- **Consequências:** Falhas recorrentes de poda passam despercebidas e o disco cresce; podar fora da fila apaga entradas de outro render.

### 0003.153 Render protege as fontes desde a fila

- **Onde:** `apps/cli/src/app/assembly/render.ts`
- **Contexto:** A retenção pode apagar mídia de projetos elegíveis; um render na fila ainda vai ler as fontes.
- **Decisão:** renderAssembly (apps/cli/src/app/assembly/render.ts) envolve toda a operação em withResourceWork(dir, 'render', sources).
- **Consequências:** Proteger só durante a execução deixa a retenção apagar fontes de um render enfileirado.

### 0003.154 Poda só considera diretórios e arquivos reais, nunca symlinks

1. **Decisão:** ehDiretorioReal/ehArquivoReal (apps/cli/src/app/assembly/retention.ts) usam lstat e rejeitam symlinks. (`apps/cli/src/app/assembly/retention.ts`)
   - **Contexto:** A poda apaga recursivamente; seguir um symlink plantado no projeto apagaria dados fora dele.
   - **Consequências:** Trocar por stat permite que um symlink rev-N aponte para fora e seja apagado recursivamente.
2. **Decisão:** pruneProject (apps/cli/src/app/assembly/retention.ts) faz lstat de novo imediatamente antes de cada rm e pula symlinks. (`apps/cli/src/app/assembly/retention.ts`)
   - **Contexto:** Entre a listagem e o delete, um caminho pode virar symlink.
   - **Consequências:** Sem a revalidação, uma troca concorrente por symlink leva a apagar fora do projeto.

### 0003.155 Política de retenção de derivados do projeto

- **Onde:** `apps/cli/src/app/assembly/retention.ts`
- **Contexto:** Derivados (rev-N/, history/rev-N.json, preview-cache/) crescem sem limite, mas revisões exportadas, aprovadas, atuais e da pilha de desfazer precisam sobreviver.
- **Decisão:** pruneProject (apps/cli/src/app/assembly/retention.ts) mantém a atual, as exportadas, as referenciadas por preview/aprovação e as K (DEFAULT_KEPT_REVISIONS=3) mais recentes; só remove nomes exatos rev-<int>, history/rev-<int>.json e chaves sha256 em preview-cache, nunca project.json, imports/, media/, analysis/ ou exports/; é best-effort e lista as falhas no fim.
- **Consequências:** Ampliar os padrões de nome arrisca apagar mídia; reduzir as proteções quebra desfazer/refazer e entregas.

### 0003.156 Pilha de desfazer preserva só a foto JSON

- **Onde:** `apps/cli/src/app/assembly/retention.ts`
- **Contexto:** Desfazer/refazer precisa de history/rev-N.json, não do render rev-N/.
- **Decisão:** pruneProject (apps/cli/src/app/assembly/retention.ts) mantém history/rev-N.json de cada passo em undo.steps/undo.redo, enquanto rev-N/ segue a regra geral.
- **Consequências:** Podar as fotos quebra desfazer; manter também rev-N/ multiplica o uso de disco.

### 0003.157 Entrada do preview-cache sobrevive enquanto alguma revisão mantida a marca

- **Onde:** `apps/cli/src/app/assembly/retention.ts`
- **Contexto:** O preview-cache é compartilhado entre revisões; uma entrada sem dono pode ser apagada.
- **Decisão:** pruneProject (apps/cli/src/app/assembly/retention.ts) lê preview-cache.json das revisões mantidas antes de listar preview-cache/ e só apaga chaves não marcadas.
- **Consequências:** Listar antes de ler as marcas abre janela para apagar uma entrada recém-publicada.

## scene-reorder

### 0003.158 Reordenação de cenas idempotente

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** O arraste do studio envia a ordem completa, inclusive quando nada mudou.
- **Decisão:** Em /apply com reorder-scenes (apps/cli/src/app/assembly/routes.ts) a ordem é conferida contra a revisão base; a mesma ordem devolve o projeto sem foto, sem passo de desfazer e sem revisão nova.
- **Consequências:** Gravar sempre polui o histórico e invalida prévias sem mudança.

## server-lifecycle

### 0003.159 Trabalho em segundo plano retido até as escritas terminarem

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Fechar o servidor no meio de análise, preparo ou alinhamento corrompia escritas; requisições em fechamento podiam disparar trabalho novo.
- **Decisão:** runBackground (apps/cli/src/app/assembly/routes.ts) registra a promessa em backgroundWork até ela assentar e só inicia o trabalho se runtimeLifetime não foi abortado.
- **Consequências:** Disparar trabalho sem registro permite fechar o servidor com escrita em andamento.

## source-analysis

### 0003.160 Análise inicial de fonte de fala não roda análise visual

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** A análise visual é paga e a preparação já completa a cobertura por imagens.
- **Decisão:** analyzeSources (apps/cli/src/app/assembly/routes.ts) para fontes de categoria Fala faz só a transcrição local, mesmo com visual: true; a cobertura visual vem do percurso de preparação.
- **Consequências:** Rodar visual aqui duplica custo e contradiz a categoria escolhida.

### 0003.161 Análise é overlay e sobrevive a avanço de revisão

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Adicionar outra mídia avança a revisão enquanto a análise roda.
- **Decisão:** Em analyzeSources (apps/cli/src/app/assembly/routes.ts) o resultado é mesclado no projeto atual e só é descartado se a fonte foi removida ou mudou de sha256.
- **Consequências:** Descartar por revisão perde análises caras a cada importação.

## source-import

### 0003.162 Fontes canonicalizadas com realpath

1. **Decisão:** sourceFromFile grava o caminho via realpath e a chave do worker começa nesse caminho gravado; o teste em apps/cli/src/app/assembly/routes.test.ts compara com realpath(clip). (`apps/cli/src/app/assembly/routes.test.ts`)
   - **Contexto:** No macOS /var aponta para /private/var e no Windows há nomes 8.3 (RUNNER~1), então o mesmo arquivo tem caminhos diferentes.
   - **Consequências:** Comparar com o caminho não canonicalizado quebra testes e cache em macOS/Windows.
2. **Decisão:** A rota em apps/cli/src/app/assembly/routes.ts compara pelo realpath(stored) para nunca devolver 200 sem source (V8). (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** sourceFromFile grava o caminho canônico, e a grafia do caminho pedido pode divergir no macOS.
   - **Consequências:** Comparar pelo caminho bruto devolve 200 sem fonte no macOS.

### 0003.163 IDs de fonte nunca são reaproveitados

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Histórico de desfazer e caches ainda referenciam fontes removidas.
- **Decisão:** nextSourceId (apps/cli/src/app/assembly/routes.ts) gera src-<randomUUID> em vez de um contador ou índice.
- **Consequências:** Reusar IDs faz histórico e caches apontarem para a mídia errada.

### 0003.164 Arquivos arrastados são copiados; seletor nativo referencia o original

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** O navegador não expõe o caminho de arquivos arrastados.
- **Decisão:** O upload em apps/cli/src/app/assembly/routes.ts grava por stream em imports/<uuid>.part dentro do projeto; o seletor nativo só registra o caminho original.
- **Consequências:** Tratar os dois iguais duplica mídia grande ou perde o arquivo arrastado.

## speech-corrections

### 0003.165 Correção pendente é concluída sem revisão nova e retomada pelo GET /project

1. **Decisão:** publishCorrection (apps/cli/src/app/assembly/routes.ts) publica o resultado sem criar revisão nova (é a conclusão da edição que gravou o pending), recarrega o projeto e tenta salvar até 3 vezes em caso de 'revisão desatualizada'; depois disso marca a correção com erro. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O alinhamento da correção termina de forma assíncrona enquanto o usuário continua editando.
   - **Consequências:** Criar revisão nova invalidaria prévias sem mudança editorial; sem rebase, edições concorrentes perdem o resultado.
2. **Decisão:** alignCorrectionJob (apps/cli/src/app/assembly/routes.ts) roda sob a fila pesada, publica via CAS, nunca lança para o servidor e mantém a correção como pending para retomada. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O worker de fala pode não estar disponível ou ser interrompido.
   - **Consequências:** Lançar o erro derruba o servidor; marcar como erro em vez de pending perde a correção.
3. **Decisão:** Sem worker, alignCorrectionJob (apps/cli/src/app/assembly/routes.ts) retorna sem tocar o pending; GET /project agenda de novo quando o worker voltar. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O processo pode subir sem o worker residente de fala.
   - **Consequências:** Marcar a correção como falha aqui impediria a retomada.
4. **Decisão:** alignCorrectionJob (apps/cli/src/app/assembly/routes.ts) retorna sem publicar erro quando o sinal foi abortado, SpeechWorkerInterruptedError ou cancelamento; o finally remove a chave de alignActive para o próximo GET retomar o pending. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Encerrar o processo ou cancelar a operação interrompe o worker no meio do alinhamento (ICE-2 #02).
   - **Consequências:** Publicar erro no cancelamento perde correções válidas; não liberar a chave impede a retomada.
5. **Decisão:** Em /apply (apps/cli/src/app/assembly/routes.ts) o id da correção é calculado de forma pura antes de salvar; o mint é determinístico, então o save reaplica o mesmo id. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** A rota precisa do id da correção para agendar o alinhamento depois do save.
   - **Consequências:** Tornar o mint aleatório faz o job alinhar um id que não existe no projeto salvo.
6. **Decisão:** effectiveWords (apps/cli/src/app/assembly/words.ts) substitui palavras só no intervalo de correções 'aligned'; pending/error deixam o catálogo original recuperável. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Correções pending ou com erro ainda não têm tempos confiáveis.
   - **Consequências:** Aplicar correções não alinhadas gera palavras sem tempo válido.

## speech-proposal

### 0003.166 Ajuste de fala tem um único pedido em voo e descarta resultado velho

1. **Decisão:** Em /speech-proposal (apps/cli/src/app/assembly/routes.ts) speechProposalInFlight é checado e marcado sem await entre eles; um segundo pedido recebe 409. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** Clique repetido chamaria begin(), que abortaria a chamada já cobrada ao modelo.
   - **Consequências:** Inserir await entre checar e marcar reabre a corrida e cobra duas vezes.
2. **Decisão:** Após o modelo responder, /speech-proposal (apps/cli/src/app/assembly/routes.ts) recarrega o projeto e descarta a proposta se latest.revision !== proposal.baseRevision, em vez de publicá-la. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** A chamada ao modelo acontece fora da trava de mutação e pode demorar.
   - **Consequências:** Publicar sem checar mostra uma proposta baseada em revisão velha.

### 0003.167 Ajuste localizado de fala corta só palavras do escopo escolhido

1. **Decisão:** apps/cli/src/app/assembly/speech-proposal.ts limita a proposta a uma fala (sourceId + speechId): o modelo só recebe as palavras dessa fala, cortes só por wordId dentro do escopo (fora → recusa total), aplicação pelo mecanismo de revisão e recusa de proposta com baseRevision antiga. (`apps/cli/src/app/assembly/speech-proposal.ts`)
   - **Contexto:** O ajuste localizado (#64) usa um modelo que pode propor cortes fora do que o usuário selecionou.
   - **Consequências:** Aceitar IDs fora do escopo permite ao modelo editar outras falas.
2. **Decisão:** buildSpeechProposal (apps/cli/src/app/assembly/speech-proposal.ts) une palavras contíguas num único corte quando o vão é mergeableGap; pausas longas entre palavras vizinhas continuam na timeline. (`apps/cli/src/app/assembly/speech-proposal.ts`)
   - **Contexto:** Cortar palavra a palavra deixava o silêncio entre elas como fatias de 1–3 quadros na timeline.
   - **Consequências:** Cortar uma a uma reintroduz fatias de quadro; fundir sempre remove pausas que deviam ficar.
3. **Decisão:** buildSpeechProposal (apps/cli/src/app/assembly/speech-proposal.ts) projeta a aplicação por take (dentro do take, fora de protegidos e do já removido); a palavra só sai do texto 'depois' se algum take remover trecho dela. (`apps/cli/src/app/assembly/speech-proposal.ts`)
   - **Contexto:** Proteção pode cobrir uma palavra em todos os takes.
   - **Consequências:** Remover do texto sem checar mostra uma comparação que não corresponde à aplicação.

## storage-space

### 0003.168 Reserva de espaço da exportação conta só cópias reais

- **Onde:** `apps/cli/src/app/assembly/export.ts`
- **Contexto:** Reservar o tamanho de cada fonte mesmo quando ela vira hardlink recusaria exportações que cabem no disco.
- **Decisão:** exportApproved (apps/cli/src/app/assembly/export.ts) só adiciona a copyClaims as fontes em outro dispositivo (st_dev diferente); retornos idempotentes não reservam nada.
- **Consequências:** Se o alias deixar de ser hardlink no mesmo volume, a reserva subestima o espaço; contar hardlinks superestima e recusa entregas.

## subtitles

### 0003.169 Legenda da prévia usa o mesmo registro da exportação

1. **Decisão:** A rota /subtitles/<revisão>/<vtt|srt|json> (apps/cli/src/app/assembly/routes.ts) usa revisionSubtitles, o mesmo registro que a exportação grava. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** O usuário revisa legendas na prévia e elas precisam ser idênticas às exportadas.
   - **Consequências:** Gerar a legenda por outro caminho permite divergência entre prévia e entrega.
2. **Decisão:** delivered (apps/cli/src/app/assembly/subtitles-revision.ts) só usa legendas.vtt/srt quando o manifest é da revisão, está pronto e os sha conferem. (`apps/cli/src/app/assembly/subtitles-revision.ts`)
   - **Contexto:** Legendas de revisões anteriores podem vir da entrega gravada em exports/<n>.
   - **Consequências:** Ler sem conferir serve legenda alterada ou de outra revisão.
3. **Decisão:** revisionSubtitles (apps/cli/src/app/assembly/subtitles-revision.ts) usa a atual para a revisão atual; para anteriores, a entrega daquela revisão ou a foto history/rev-<n>.json recomposta, só se o assemblySha256 bate com o do previewArtifact; senão não há legenda. (`apps/cli/src/app/assembly/subtitles-revision.ts`)
   - **Contexto:** A prévia pode exibir vídeos de revisões antigas.
   - **Consequências:** Usar a legenda atual em vídeo antigo mostra texto que não corresponde ao áudio.

### 0003.170 Legendas posicionadas pelos clips compilados, com registro estável para a entrega

1. **Decisão:** buildSubtitles (apps/cli/src/app/assembly/subtitles.ts) percorre cena→take e posiciona cada palavra pelo clip compilado que a cobre (a mesma estrutura de OTIO e render), sem cursor acumulado; sem fala retida devolve null e nunca lança. (`apps/cli/src/app/assembly/subtitles.ts`)
   - **Contexto:** O buildSrt antigo reordenava por tempo de fonte e invertia falas em multi-fonte; cursores float acumulam drift.
   - **Consequências:** Ordenar por tempo de fonte inverte falas; lançar erro bloqueia a exportação.
2. **Decisão:** buildSubtitles (apps/cli/src/app/assembly/subtitles.ts) usa A1 como trilha master (cobre toda fonte com áudio) e V1 só quando A1 está vazia. (`apps/cli/src/app/assembly/subtitles.ts`)
   - **Contexto:** Montagens podem ter só vídeo.
   - **Consequências:** Usar V1 primeiro perde falas de fontes só de áudio.
3. **Decisão:** timelineMs em buildSubtitles (apps/cli/src/app/assembly/subtitles.ts) soma quadros racionais e deslocamento da palavra antes de um único Math.round em ms, como toSeconds em compileScenes. (`apps/cli/src/app/assembly/subtitles.ts`)
   - **Contexto:** Arredondar por take acumula erro em taxas fracionárias como 29.97.
   - **Consequências:** Arredondar antes gera drift entre cenas.
4. **Decisão:** SubtitleRecord (apps/cli/src/app/assembly/subtitles.ts) deve ser montado sempre com a mesma ordem de chaves (status, vttSha, srtSha / status, motivo). (`apps/cli/src/app/assembly/subtitles.ts`)
   - **Contexto:** O registro legendas do manifest é comparado serializado.
   - **Consequências:** Mudar a ordem das chaves faz manifests idênticos parecerem diferentes.
5. **Decisão:** subtitleRecord (apps/cli/src/app/assembly/subtitles.ts) é o único caminho de exportação e da rota de legendas da prévia; qualquer falha vira status 'indisponivel' e nunca lança. (`apps/cli/src/app/assembly/subtitles.ts`)
   - **Contexto:** A legenda da prévia e a exportada precisam ser o mesmo arquivo.
   - **Consequências:** Um segundo caminho permite divergência; lançar derruba a exportação.

## support-swap

### 0003.171 Troca localizada de apoio usa só candidatos analisados e altera um item

- **Onde:** `apps/cli/src/app/assembly/support-swap.ts`
- **Contexto:** A troca de apoio (#65) não pode inventar mídia nem mexer no resto da cena.
- **Decisão:** apps/cli/src/app/assembly/support-swap.ts lista candidatos de brollCandidates (análise existente), aplica só a substituição escolhida mantendo falas, cortes e demais apoios; sem candidato elegível explica a lacuna e nada muda; aceitar/rejeitar seguem o fluxo das propostas localizadas (#64).
- **Consequências:** Gerar candidatos fora da análise propõe mídia inexistente; alterar outros itens surpreende o usuário.

## team-mode

### 0003.172 Seletor de arquivos do sistema desligado em modo equipe

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Em equipe o servidor roda em outra máquina, então o seletor nativo abriria o sistema de arquivos do servidor e não do editor.
- **Decisão:** AssemblyDeps.teamMode (apps/cli/src/app/assembly/routes.ts) desliga o seletor do sistema; arquivos chegam por upload/acervo.
- **Consequências:** Reativar o seletor em equipe expõe o disco do servidor e importa caminhos inexistentes na máquina do editor.

## template-proposal

### 0003.173 Rejeitar proposta de template só apaga o arquivo se o id ainda for o mesmo

- **Onde:** `apps/cli/src/app/assembly/routes.ts`
- **Contexto:** Outra geração pode terminar e gravar uma proposta nova enquanto a atual é rejeitada.
- **Decisão:** Em apps/cli/src/app/assembly/routes.ts o template-proposal.json só é removido se readTemplateProposal() ainda tiver o id rejeitado.
- **Consequências:** Apagar sem checar perde uma proposta mais nova.

## template-report

### 0003.174 Relatório do template lê a receita congelada no aceite

- **Onde:** `apps/cli/src/app/assembly/template-report.ts`
- **Contexto:** A biblioteca de receitas muda depois do aceite (#68).
- **Decisão:** buildTemplateReport (apps/cli/src/app/assembly/template-report.ts) lê a receita e o resultado gravados no aceite, nunca a versão viva; regras ativas mostram estado e motivo, associações ausentes ficam explicitamente indisponíveis e animações saem como handoff (Resolve/After Effects), nunca como efeito produzido. Leitura pura, sem análise paga.
- **Consequências:** Ler a biblioteca viva mostra um relatório que não corresponde ao que foi aplicado.

## text-editing

### 0003.175 Edição pelo texto resolvida por Word IDs

- **Onde:** `apps/cli/src/app/assembly/types.ts`
- **Contexto:** O texto exibido muda com correções de grafia e não serve como coordenada de mídia.
- **Decisão:** EditAction (apps/cli/src/app/assembly/types.ts): remove/restore/protect/unprotect/include operam em intervalos da fonte resolvidos por Word IDs; correct é overlay de grafia e não move a seleção de mídia.
- **Consequências:** Usar offsets de texto corta o trecho errado após qualquer correção.

### 0003.176 Cortes por palavra respeitam vizinhos e fundem vãos curtos

1. **Decisão:** wordCutInterval (apps/cli/src/app/assembly/words.ts) usa cutStart/cutEnd quando existem, senão start/end, sempre preso aos vizinhos. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Limites acústicos podem invadir a palavra vizinha.
   - **Consequências:** Sem prender aos vizinhos, cortar uma palavra corta parte da seguinte.
2. **Decisão:** mergeableGap (apps/cli/src/app/assembly/words.ts) aceita vãos de até floor(MERGE_GAP_SECONDS × fps) quadros, mínimo 1; pausas maiores ficam na timeline. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Cortes contíguos deixavam fatias de silêncio de poucos quadros.
   - **Consequências:** Limite maior engole pausas com respiração ou gesto; menor volta a deixar fatias.
3. **Decisão:** mergeRemoved (apps/cli/src/app/assembly/words.ts) funde o vão entre cortes só quando passa em mergeableGap, nenhuma palavra cai nele, é vizinho de corte novo e não é protegido; sem catálogo de palavras não funde. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Remover palavras contíguas em uma ou várias ações deve dar o mesmo corte.
   - **Consequências:** Fundir vãos maiores remove respiração, som ambiente ou gesto.
4. **Decisão:** applySpeechCuts (apps/cli/src/app/assembly/words.ts) só conta como mudança o trecho fora de protected e de removed; sem trecho efetivo o projeto volta intocado. (`apps/cli/src/app/assembly/words.ts`)
   - **Contexto:** Uma proposta pode pedir cortes já removidos ou protegidos.
   - **Consequências:** Contar no-ops invalida prévia e aprovação sem mudança.

## timecode

### 0003.177 Timecode de origem convertido para quadros reais, com drop-frame NTSC

1. **Decisão:** TIMECODE (apps/cli/src/app/assembly/timecode.ts) aceita HH e FF com 1–2 dígitos e separador ':' ou ';' (drop-frame). (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** Câmeras gravam timecode com hora e quadro de 1 ou 2 dígitos.
   - **Consequências:** Exigir 2 dígitos rejeita mídia real.
2. **Decisão:** nominalRate (apps/cli/src/app/assembly/timecode.ts) trata fps a menos de 0,11% de 30 ou 60 como essa taxa nominal; outras arredondam. (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** Taxas NTSC são 30000/1001 e 60000/1001.
   - **Consequências:** Tolerância menor deixa 29.97 sem nominal 30 e quebra o drop-frame.
3. **Decisão:** parseSourceTimecode (apps/cli/src/app/assembly/timecode.ts) desconta os rótulos pulados para devolver quadros reais decorridos e retorna frames: null para etiqueta ilegível, nunca inventa valor. (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** Timecode drop-frame pula rótulos 0 e 1 (×2 a 60 fps) em minutos não múltiplos de 10.
   - **Consequências:** Contar rótulos como quadros desloca a mídia em ~3,6 s por hora.
4. **Decisão:** parseSourceTimecode (apps/cli/src/app/assembly/timecode.ts) só aplica drop-frame quando a taxa é ≈ nominal*1000/1001 com nominal múltiplo de 30; senão devolve frames null. (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** Uma etiqueta com ';' pode aparecer em taxa que não admite drop-frame.
   - **Consequências:** Aplicar drop-frame em taxa inteira gera quadros errados.
5. **Decisão:** parseSourceTimecode (apps/cli/src/app/assembly/timecode.ts) recusa (frames null) rótulos como 00:01:00;01 e aceita 00:01:01;01. (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** Rótulos pulados existem só no segundo 0 de minuto não múltiplo de 10.
   - **Consequências:** Aceitar rótulos inexistentes produz quadros duplicados.
6. **Decisão:** sourceMediaStartSeconds (apps/cli/src/app/assembly/timecode.ts) devolve segundos (frames / fps da fonte); os escritores OTIO convertem para a taxa da timeline preservando o instante. (`apps/cli/src/app/assembly/timecode.ts`)
   - **Contexto:** A taxa da timeline pode diferir da taxa da fonte.
   - **Consequências:** Devolver quadros da fonte faz OTIO interpretar na taxa errada.

## visual-cache

### 0003.178 Chave de cache visual estável, sem credenciais

1. **Decisão:** sanitizeProviderKey (apps/cli/src/app/assembly/visual-identity.ts) remove usuário, senha, query e fragmento da URL. (`apps/cli/src/app/assembly/visual-identity.ts`)
   - **Contexto:** A chave de cache é gravada em disco e derivada do endpoint do provedor.
   - **Consequências:** Sem sanitizar, credenciais vazam para arquivos de cache.
2. **Decisão:** visualIdentityKey (apps/cli/src/app/assembly/visual-identity.ts) omite payloadProfile da chave quando o perfil é o padrão; perfis novos acrescentam sua dependência. (`apps/cli/src/app/assembly/visual-identity.ts`)
   - **Contexto:** Mudar a chave de cache invalida análises visuais pagas de projetos existentes.
   - **Consequências:** Incluir sempre o perfil invalida todo o cache e cobra reanálise.

## visual-coverage

### 0003.179 Cobertura visual medida por segundo, sem presumir cobertura

- **Onde:** `apps/cli/src/app/assembly/visual.ts`
- **Contexto:** Um modelo que devolve zero descrições não examinou nada.
- **Decisão:** visualCoverage (apps/cli/src/app/assembly/visual.ts) cria uma célula por segundo pedido; segundo sem evidência (nem 'unavailable' explícito) é lacuna.
- **Consequências:** Tratar ausência como cobertura esconde análises visuais que falharam.

## visual-frames

### 0003.180 Modelo visual recebe frames JPEG etiquetados, não video_url

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** O modelo visual precisa saber a que segundo da fonte cada imagem corresponde, e uma extração falha não pode parecer 'nada visto'.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) extrai JPEGs a 1 fps por janela e devolve { sourceSecond, dataUrl }; código de saída não zero ou diretório vazio lançam erro.
- **Consequências:** Voltar a video_url perde o alinhamento por segundo; devolver lista vazia em falha grava análise visual vazia como se fosse real.

### 0003.181 Frames temporários ficam no tmpdir do sistema

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** O cache de análise já consome ~200 caracteres de caminho e o Windows limita caminhos a ~260.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) usa mkdtemp(tmpdir()/decupa-frames-) por janela e apaga no finally.
- **Consequências:** Mover os frames para dentro do cache do projeto estoura o limite de caminho no Windows.

### 0003.182 Busca precisa na entrada ao extrair frames

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** Buscar na saída decodifica o vídeo desde o início a cada janela, o que é lento em fontes longas.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) passa -ss <fetchStart> -accurate_seek antes de -i; frames-seek.test.ts prova que os segundos batem com a busca na saída em CFR, VFR, início não zero, GOP longo e rotação.
- **Consequências:** Mover -ss para depois de -i deixa a preparação muito mais lenta; remover -accurate_seek pode desalinhar os segundos.

### 0003.183 Teto de threads do FFmpeg por janela visual

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** Sem limite, cada FFmpeg ocupa quase todos os núcleos; com 2 janelas em paralelo a carga do Mac passava de 20.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) usa -threads 2 na entrada e -filter_threads 1; os JPEGs não mudam com o número de threads.
- **Consequências:** Remover o teto volta a saturar a máquina durante a preparação.

### 0003.184 Descarte do frame extra na borda da janela

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** O FFmpeg pode emitir um frame além de window.end.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) filtra os nomes ordenados mantendo só fetchStart + index < window.end.
- **Consequências:** Sem o filtro, um frame da janela seguinte seria atribuído a esta, duplicando observações.

### 0003.185 return await antes do finally que apaga os frames

- **Onde:** `apps/cli/src/app/assembly/frames.ts`
- **Contexto:** O finally apaga o diretório temporário; sem await, ele rodaria com leituras ainda pendentes.
- **Decisão:** extractVisualFrames (apps/cli/src/app/assembly/frames.ts) usa 'return await Promise.all(...)' dentro do try.
- **Consequências:** Um lint ou refatoração que remova o await causa ENOENT intermitente na leitura dos frames.

## visual-model

### 0003.186 Cliente visual sem identidade não usa cache persistente

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Sem saber qual modelo/provedor respondeu, reaproveitar uma análise poderia servir resultado de outra configuração.
- **Decisão:** VisualClient (apps/cli/src/app/assembly/model.ts) tem model/providerKey opcionais; sem eles describeSource funciona mas não lê nem grava o cache em disco.
- **Consequências:** Cachear sem identidade mistura análises de modelos diferentes; exigir identidade quebra clientes injetados.

### 0003.187 Spans compactos são fatiados em células de 1 s sem preencher lacunas

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** O catálogo de b-roll espera cobertura por célula de 1 s; o perfil compact devolve intervalos longos.
- **Decisão:** normalizeCompactSpans (apps/cli/src/app/assembly/model.ts) fatia cada span em células de até 1 s sem estender o fim fracionário nem preencher lacunas; deve ser chamada após validação e conversão local→fonte, com IDs atribuídos depois.
- **Consequências:** Chamar antes da conversão desalinha células; preencher lacunas inventa evidência.

### 0003.188 Reuso do cache visual usa a identidade efetiva

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** A constante de fallback de modelo pode diferir do modelo/provedor/perfil realmente usados.
- **Decisão:** readCachedWindow em apps/cli/src/app/assembly/model.ts só aceita cache cujo identityKey bate com visualIdentityKey(client, profile, VISUAL_PROMPT_VERSION).
- **Consequências:** Comparar com o default global serve análise de outra configuração.

### 0003.189 Cache visual por hash remapeia IDs ao trocar de fonte

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Após relink ou importação duplicada, o mesmo arquivo (mesmo sha256) aparece com outro source.id.
- **Decisão:** A leitura do cache em apps/cli/src/app/assembly/model.ts remapeia span.id e sourceId para a fonte atual, como adaptAnalysis.
- **Consequências:** Sem o remapeamento, spans apontariam para a fonte antiga e a validação falharia.

### 0003.190 Frames são rotulados com segundo da fonte e local

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** O modelo precisa responder em segundos locais; sem rótulos ele tende a somar a origem da janela duas vezes.
- **Decisão:** frameMessage (apps/cli/src/app/assembly/model.ts) etiqueta cada JPEG como 'FRAME fonte=Xs local=Ys' e o prompt pede start/end locais.
- **Consequências:** Remover os rótulos ou responder em segundos absolutos causa dupla soma da origem.

### 0003.191 Substituição de spans é por intervalo, não por posição

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** IDs posicionais (local-0) se repetem entre respostas diferentes.
- **Decisão:** coversInterval (apps/cli/src/app/assembly/model.ts) só deixa um span novo substituir o anterior se cobre o mesmo intervalo ou um superconjunto.
- **Consequências:** Substituir por posição apagaria trechos complementares de respostas parciais.

### 0003.192 Spans visuais são validados em segundos locais antes da conversão

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Somar fetchStart antes de validar mistura referenciais e já causou dupla soma da origem.
- **Decisão:** parseLocalSpans (apps/cli/src/app/assembly/model.ts) valida contra durationSeconds = window.end - window.fetchStart e só depois soma fetchStart, uma única vez.
- **Consequências:** Validar depois da conversão aceita spans fora da janela ou soma a origem duas vezes.

### 0003.193 Excesso de até 1 s na janela final fracionária é cortado

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Frames saem a 1 fps; na janela final fracionária o último frame (local 1) é descrito como [1, 2], além do fim real.
- **Decisão:** parseLocalSpans (apps/cli/src/app/assembly/model.ts) corta end para localEnd quando localEnd < end <= localEnd + 1; acima disso a resposta continua inválida.
- **Consequências:** Sem o corte, toda fonte com duração fracionária gera retry pago; com tolerância maior, respostas erradas passam.

### 0003.194 Diretório do cache visual inclui versão e identidade

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Mudanças de modelo, provedor, perfil ou formato precisam invalidar caches sem rotina de migração.
- **Decisão:** describeSource (apps/cli/src/app/assembly/model.ts) grava em analysis/<sha>/<VISUAL_CACHE_VERSION>-<identityKey>; sem identidade usa só rascunho efêmero removido no finally.
- **Consequências:** Tirar a identidade do caminho mistura configurações; o caminho longo pesa no limite de 260 caracteres do Windows.

### 0003.195 Perfil compact ordena sem fundir spans

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Os spans compactos já foram fatiados em células; fundi-los destruiria candidatos internos de b-roll.
- **Decisão:** describeSource (apps/cli/src/app/assembly/model.ts) devolve collected.flat().sort(compareSpans) no perfil compact e mergeAdjacent só no baseline.
- **Consequências:** Aplicar mergeAdjacent no compact perde ações breves entre trechos estáticos.

### 0003.196 Hit de cache visual não espera filas de CPU

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Render, ASR e extrações podem ocupar a CPU por minutos.
- **Decisão:** describeWindow (apps/cli/src/app/assembly/model.ts) chama readCached antes de runHeavy.
- **Consequências:** Mover a leitura para dentro da fila trava análises já prontas atrás de trabalho pesado.

### 0003.197 Cache visual é relido após esperar CPU

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Outro chamador pode publicar a mesma janela enquanto este espera na fila.
- **Decisão:** O build de runHeavy em describeWindow (apps/cli/src/app/assembly/model.ts) chama readCached de novo antes de extrair frames.
- **Consequências:** Sem a releitura, a janela é extraída e enviada ao modelo de novo (custo pago duplicado).

### 0003.198 Só a primeira resposta visual é recusada por lacuna

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** Pedir cobertura total indefinidamente custa caro; aceitar lacunas sem corrigir deixa a análise incompleta.
- **Decisão:** describeWindow (apps/cli/src/app/assembly/model.ts) usa strictCoverage só na primeira resposta e a correção aponta os segundos faltantes; se ainda faltar, o parcial vai ao cache e a retomada repete só a janela.
- **Consequências:** Recusar sempre gera loops pagos; nunca recusar deixa janelas parciais tratadas como completas.

### 0003.199 Publicação do cache visual acontece no slot de CPU

- **Onde:** `apps/cli/src/app/assembly/model.ts`
- **Contexto:** A chamada de rede roda sem CPU reservada; outro cliente pode publicar cobertura nova nesse intervalo.
- **Decisão:** publish em describeWindow (apps/cli/src/app/assembly/model.ts) faz releitura, merge e rename dentro do mesmo slot medido.
- **Consequências:** Publicar fora do slot deixa uma resposta atrasada apagar cobertura mais nova.

## visual-pool

### 0003.200 Pool visual limita janelas e não duplica retentativas do transporte

1. **Decisão:** isRetryable (apps/cli/src/app/assembly/visual-pool.ts) retorna false para erros com retryHandled === true; só retenta 429/529 não tratados. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** O transporte OpenAI já aplica sua política limitada de retry e Retry-After.
   - **Consequências:** Retentar de novo multiplica chamadas e custo.
2. **Decisão:** DEFAULT_WINDOW_LIMIT = 4 (apps/cli/src/app/assembly/visual-pool.ts): duas requisições mais até duas janelas antecipadas. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** Extrair janelas antecipadas sem limite acumula o vídeo inteiro em memória/disco.
   - **Consequências:** Aumentar acumula frames; diminuir reduz o paralelismo de rede.

### 0003.201 Pool visual com fila compartilhada, admissão cancelável e drenagem antes do erro

1. **Decisão:** Em createVisualPools (apps/cli/src/app/assembly/visual-pool.ts) cada chamada tem um AbortController de admissão combinado ao sinal do chamador; ele só impede novas admissões, e os mappers ativos conservam o sinal original e terminam antes da rejeição. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** Cancelar uma chamada não pode deixar mappers ativos publicando depois da rejeição.
   - **Consequências:** Abortar os mappers ativos pelo mesmo sinal deixa escritas pela metade.
2. **Decisão:** Em apps/cli/src/app/assembly/visual-pool.ts poucos workers por chamada pegam a próxima janela só após publicar a anterior; a fila é do pool, então fontes simultâneas dividem o teto, e não há promise/listener por janela. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** Várias fontes analisadas ao mesmo tempo dividem o teto de janelas; fontes longas têm milhares de janelas.
   - **Consequências:** Criar uma promise por janela estoura memória em fontes longas; fila por chamada ignora o teto global.
3. **Decisão:** No worker de apps/cli/src/app/assembly/visual-pool.ts fail(error) é chamado dentro da tarefa, antes de liberar o slot. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** A fila pode admitir outro worker da mesma chamada antes de o catch externo rodar.
   - **Consequências:** Registrar só no catch externo deixa outro worker iniciar trabalho de uma chamada que já falhou.
4. **Decisão:** A chamada em apps/cli/src/app/assembly/visual-pool.ts aguarda Promise.all de todos os workers antes de lançar firstError. (`apps/cli/src/app/assembly/visual-pool.ts`)
   - **Contexto:** Nenhum trabalho de uma chamada pode publicar depois que ela terminou.
   - **Consequências:** Lançar antes de drenar permite publicações tardias sobre estado já descartado.

## waveform

### 0003.202 Peaks são cache best-effort

1. **Decisão:** A rota de peaks em apps/cli/src/app/assembly/routes.ts responde 204 quando o cache falta ou não é JSON válido, nunca erro. (`apps/cli/src/app/assembly/routes.ts`)
   - **Contexto:** A faixa consegue desenhar só os blocos sem forma de onda.
   - **Consequências:** Responder erro quebraria a faixa por um cache opcional.
2. **Decisão:** PEAKS_SAMPLE_RATE = 8000 (apps/cli/src/app/assembly/waveform.ts): suficiente para desenhar a faixa e barato de agregar. (`apps/cli/src/app/assembly/waveform.ts`)
   - **Contexto:** A faixa só precisa de min/max por bucket.
   - **Consequências:** Aumentar a taxa encarece a agregação sem ganho visual.
3. **Decisão:** peaksPath (apps/cli/src/app/assembly/waveform.ts) grava media/<sha256>/<sha256>.peaks.json ao lado do proxy, sem versão extra. (`apps/cli/src/app/assembly/waveform.ts`)
   - **Contexto:** Trocar a fonte precisa invalidar a forma de onda.
   - **Consequências:** Chavear por id da fonte serve peaks de mídia trocada.
4. **Decisão:** buildPeaks (apps/cli/src/app/assembly/waveform.ts) converte toda falha (ffmpeg, leitura, escrita) em null; nunca derruba media nem bloqueia transcrição/proposta/prévia. (`apps/cli/src/app/assembly/waveform.ts`)
   - **Contexto:** A forma de onda é opcional para o fluxo.
   - **Consequências:** Propagar erros bloqueia o projeto por causa de um recurso visual.
5. **Decisão:** buildPeaks (apps/cli/src/app/assembly/waveform.ts) cria o diretório de saída e escreve o PCM cru num temporário (<outPath>.<pid>.tmp.pcm), lido depois para agregar. (`apps/cli/src/app/assembly/waveform.ts`)
   - **Contexto:** O Executor só devolve stdout como texto e o ffmpeg não cria diretórios ausentes.
   - **Consequências:** Ler PCM pelo stdout corrompe os bytes; sem mkdir o ffmpeg falha.

## voice-reference

### 0003.203 Análise registra se os cortes vieram da voz isolada

- **Onde:** `apps/cli/src/app/assembly/analysis.ts`
- **Contexto:** A identidade da análise é compartilhada entre consumidores (0003.2), mas uma análise feita sem a voz isolada não pode passar por uma feita com ela (0006.64).
- **Decisão:** `analysisKey` não muda. `buildAnalysis` (analysis.ts) grava `voiceReference` na análise, e `readCached` recusa uma análise de fala quando `voiceReferenceOutdated`: recurso ligado e análise sem o registro, feita sem chave ou autorização, ou com outro mecanismo. A pasta de trabalho antiga é apagada antes de refazer. Falha do provedor e mídia acima do limite não refazem. A etapa de imagens de `runPreparation` (preparation.ts) repassa o `voiceReference` ao regravar a análise no Projeto.
- **Consequências:** Pôr a referência na chave duplica transcrições entre consumidores e perde o reaproveitamento com o recurso desligado. Refazer por falha transitória retranscreve a cada preparação enquanto o provedor estiver fora. Perder o registro na etapa de imagens faz o material dizer que os cortes vieram do áudio original.
