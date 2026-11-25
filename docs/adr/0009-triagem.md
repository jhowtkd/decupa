# ADR 0009: Pacote de triagem

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## ai-provider

### 0009.1 Decupa fala só com a OpenAI (texto, imagem, Montagem) e com o Jev

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Versões antigas aceitavam vários provedores (z.ai, Gemini, MiniMax, endpoint próprio); a manutenção e a custódia de dados foram reduzidas a um provedor de IA.
- **Decisão:** packages/triage/src/provider.ts: OPENAI_BASE é o único endpoint de IA de texto/imagem; o Jev (TypeSafe) é o único serviço externo adicional.
- **Consequências:** Reintroduzir outro provedor exige rever custódia de chaves, notices de configuração legada e testes que garantem que nenhuma outra chave é lida.

### 0009.2 Modelo de texto padrão fixo (Luna), sem escolha do usuário

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Escolha de modelo pelo usuário multiplicava combinações de custo e qualidade a suportar.
- **Decisão:** packages/triage/src/provider.ts: OPENAI_TEXT_MODEL (gpt-6-luna) é o modelo de texto da Limpeza e da Montagem padrão; não há configuração de usuário para trocá-lo.
- **Consequências:** Expor seleção de modelo exige revisar orçamento, cache (o modelo entra no perfil) e as telas de configuração.

### 0009.3 Timeout total do texto da Montagem em 30 minutos

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** A Montagem com Sol escalona timeouts de 120/240/480 s, repete com compatibilidade JSON e retentativas; um teto menor cortaria a sequência no meio.
- **Decisão:** packages/triage/src/provider.ts: OPENAI_ASSEMBLY_TEXT_TOTAL_TIMEOUT_MS = 1_800_000 cobre a soma das tentativas escalonadas e do reparo JSON.
- **Consequências:** Reduzir o total sem rever os timeouts por tentativa faz a operação expirar antes das retentativas planejadas.

### 0009.4 Uma única chave de IA: OPENAI_API_KEY do ambiente, depois o arquivo

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Arquivos antigos guardavam chaves de outros provedores; reaproveitá-las mandaria a chave errada para a OpenAI.
- **Decisão:** packages/triage/src/provider.ts: openAiKey() lê só env.OPENAI_API_KEY e depois stored.openaiApiKey; nunca apiKey de outro provedor.
- **Consequências:** Ler campos legados como fallback envia credenciais de terceiros para a OpenAI e mascara configuração ausente.

### 0009.5 Credencial legada não quebra a abertura, só pede chave nova

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Usuários com arquivo de z.ai/Gemini/MiniMax/endpoint próprio não podem ficar sem abrir o app após a migração para OpenAI.
- **Decisão:** packages/triage/src/provider.ts: openAiSelection() devolve configured:false com OPENAI_LEGACY_NOTICE quando stored.legacyProvider, em vez de lançar erro.
- **Consequências:** Tratar o arquivo legado como erro bloqueia a abertura para quem atualizou; tratá-lo como configurado tenta usar uma chave inválida.

### 0009.6 Sol (modelo caro) exige escolha explícita

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Ter OPENAI_API_KEY não significa que o usuário aceitou o custo do modelo mais caro na Montagem.
- **Decisão:** packages/triage/src/provider.ts: resolveAssemblyTextProvider() usa "text" (Luna) por padrão e só escolhe "openai" (Sol) via DECUPA_ASSEMBLY_TEXT_PROVIDER ou escolha salva do usuário.
- **Consequências:** Inferir Sol pela presença da chave passa a cobrar o modelo caro sem consentimento.

### 0009.7 Escolha de Sol vinda de projeto recebido é ignorada

- **Onde:** `packages/triage/src/provider.ts`
- **Contexto:** Um projeto compartilhado pode carregar assemblyTextProvider=openai; aceitá-lo enviaria texto e cobraria na conta de quem abriu.
- **Decisão:** packages/triage/src/provider.ts: resolveAssemblyTextProvider() descarta assemblyTextProvider "openai" quando assemblyTextProviderSource === "project".
- **Consequências:** Remover o filtro permite que um arquivo de projeto de terceiros dispare gasto e envio de dados.

## triage-cache

### 0009.8 Cache de triagem é a fonte de reprodutibilidade e chaveia por passe

- **Onde:** `packages/triage/src/cache.ts`
- **Contexto:** Mandar o vídeo ao modelo custa, demora e não é determinístico; daqui a meses é preciso reler o que o modelo decidiu e por quê.
- **Decisão:** `cacheKey` em packages/triage/src/cache.ts combina sha do vídeo e do índice, versão do prompt, modelo, passe e provedor; o orçamento entra só no passe de densidade (mudar `--target` re-roda só a densidade) e unidade/frames só no inspect.
- **Consequências:** Tirar o passe ou o orçamento da chave faz `--target` reaproveitar a decisão errada ou re-rodar tudo; apagar o cache perde a trilha de auditoria.

### 0009.9 Perfil de payload travado byte a byte porque define a chave de cache

- **Onde:** `packages/triage/src/payload-profile.test.ts`
- **Contexto:** `payloadProfileKey` faz hash de `JSON.stringify(payloadProfile(...))`; a ordem das chaves muda o hash e, portanto, o diretório de cache das análises.
- **Decisão:** packages/triage/src/payload-profile.test.ts compara a string JSON e o hash literais do baseline (anterior ao perfil medium/Sol) para os perfis `default` e `openai-reasoning-none`, em vez de recalcular pela função atual ou usar `toEqual`.
- **Consequências:** Reordenar campos de `payloadProfile` invalida silenciosamente todo o cache existente; `toEqual` não pegaria a mudança.

### 0009.10 Perfil de payload sem segredos compõe a chave de cache

- **Onde:** `packages/triage/src/payload-profile.ts`
- **Contexto:** Orçamento (maxTokens) e política de payload mudam a resposta do modelo, então precisam invalidar o cache; segredos não podem ir para chaves persistidas.
- **Decisão:** packages/triage/src/payload-profile.ts: payloadProfile() devolve só campos não secretos (perfil, protocolo, modo de entrada, esforço, detalhe, maxTokens) e é usado na chave de cache.
- **Consequências:** Tirar um campo de orçamento/política do perfil faz o cache servir decisões calculadas com outra configuração; incluir a chave de API vaza segredo para disco.

## triage-catalog

### 0009.11 Catálogo nunca declara fonte limpa

- **Onde:** `packages/triage/src/catalog.ts`
- **Contexto:** Uma lista vazia de candidatos pode significar falha de detecção, não ausência de problemas.
- **Decisão:** `EditCatalog.sourceClean` em packages/triage/src/catalog.ts é tipado como literal `false` e nunca inferido da lista vazia.
- **Consequências:** Inferir `true` faria a interface afirmar que o material está limpo quando só nada foi detectado.

## triage-claims

### 0009.12 Modelo propõe alegações de categoria fechada; o código só rejeita o impossível

- **Onde:** `packages/triage/src/claims.ts`
- **Contexto:** O modelo de triagem sugere trechos a dropar; sem conferência ele pode inventar categorias, ids ou dropar o take que fica.
- **Decisão:** Em packages/triage/src/claims.ts, `DropReason` é um enum fechado e `verifyClaims` confere cada alegação contra o índice: o conjunto `claimed` (incluindo `alreadyDropped` do passe mecânico) é calculado antes de qualquer rejeição para a ordem não mudar o resultado; `restart_block` não exige similaridade com `restated_by` (o caso real u003–u005 vs u007 não passa em `isRestatement`); `retake` mecânico pode manter o take anterior, mas modelo e visual precisam de `restated_by` posterior; o ramo `default` rejeita categoria desconhecida porque o modo `json_object` não obriga o enum. A verificação prova impossibilidade, não correção — a leitura do `condense_script.md` continua sendo a checagem de verdade.
- **Consequências:** Tirar `alreadyDropped` de `claimed` deixa o modelo dropar o take que o mecânico manteve; exigir `isRestatement` em `restart_block` rejeita casos reais; remover o `default` volta a imprimir "falhou: undefined".

### 0009.13 Passe mecânico só ocupa unidades de alegações aceitas

- **Onde:** `packages/triage/src/mechanical.ts`
- **Contexto:** Uma alegação rejeitada (retake que não confere, pré-rolo com buraco) não pode impedir que a mesma unidade seja reconhecida como ar morto ou cue depois.
- **Decisão:** `appendVerified` em packages/triage/src/mechanical.ts verifica cada lote com `verifyClaims` e só adiciona a `occupied` os ids de veredictos aceitos.
- **Consequências:** Ocupar ids de alegações rejeitadas faz o passe 0 perder ar morto e cues legítimos.

### 0009.14 Parser preserva reason desconhecida para ser rejeitada na verificação

- **Onde:** `packages/triage/src/openai-triage.test.ts`
- **Contexto:** O modo `json_object` não obriga o enum; filtrar a alegação no parser a apagaria do relatório sem rastro.
- **Decisão:** `parseStructureClaims` em packages/triage/src/openai-triage.ts repassa `reason` como veio; `verifyClaims` rejeita categorias desconhecidas com mensagem explícita.
- **Consequências:** Filtrar no parser esconde alucinações do modelo no relatório de triagem.

## triage-config-cache

### 0009.15 Cache de configuração por arquivo com carimbo completo e snapshot por operação

- **Onde:** `packages/triage/src/config-cache.ts`
- **Contexto:** Credenciais e decision.json são relidos a cada poll; o cache não pode vazar mutações entre operações nem perder trocas de arquivo com mtime preservado.
- **Decisão:** `mtimeCached` em packages/triage/src/config-cache.ts chaveia por caminho com carimbo `mtimeMs:ctimeMs:size:ino` (ctime/ino detectam substituição com mtime preservado), devolve `structuredClone` a cada leitura e expõe `invalidate` para escritas próprias, que não podem depender da resolução de timestamp do filesystem.
- **Consequências:** Usar só mtime perde substituições; devolver o objeto em cache permite que uma operação altere a configuração de outra; sem `invalidate`, uma gravação seguida de leitura no mesmo tick devolve o valor antigo.

## triage-credentials

### 0009.16 Credenciais da empresa só preenchem lacunas na primeira configuração

- **Onde:** `packages/triage/src/company-credentials.ts`
- **Contexto:** Instalações gerenciadas injetam chaves pelo ambiente a cada subida; se elas sobrescrevessem o arquivo, uma remoção feita pela tela voltaria sozinha.
- **Decisão:** `installCompanyCredentials` em packages/triage/src/company-credentials.ts grava o arquivo completo só quando ele não existe; num arquivo existente só completa a chave da OpenAI de arquivos da versão antiga (`legacyProvider` sem `openaiApiKey`) e chaves opcionais ausentes, conservando as escolhas do usuário.
- **Consequências:** Sobrescrever a cada subida desfaz remoções feitas pela tela e reativa custos que a pessoa desligou.

## triage-credentials-windows

### 0009.17 Credenciais no Windows: arquivo vazio restrito por ACL antes de gravar a chave

- **Onde:** `packages/triage/src/credentials.ts`
- **Contexto:** No Windows `chmod` não reduz ACLs, e `icacls /grant:r` troca só a concessão do SID informado sem remover outras entradas explícitas.
- **Decisão:** Em packages/triage/src/credentials.ts, `writeCredentials` cria o arquivo vazio, chama `restrictWindowsCredentials` (remove herança, concede só ao SID do usuário, remove ACEs explícitas restantes usando os SIDs da SDDL — independente de idioma — e confere o resultado) e só então grava a chave; falha na restrição aborta a gravação. Erros de parse incluem um trecho da SDDL, que não contém segredo.
- **Consequências:** Gravar antes de restringir expõe a chave na janela entre criação e restrição; confiar só em `/grant:r` deixa outros usuários com acesso.

## triage-cues

### 0009.18 Léxico de fala com o operador usa (?!\w) depois de acento

- **Onde:** `packages/triage/src/cues.ts`
- **Contexto:** O `\b` do JavaScript é ASCII e falha depois de `í`/`ã`; `foi` sozinho casaria no meio de conteúdo.
- **Decisão:** `DIRECTOR_CUE_PATTERNS` em packages/triage/src/cues.ts é case-insensitive, usa `(?!\w)` depois de letras acentuadas em vez de `\b`, e só aceita `foi`/`Ih, foi!` como enunciado quase inteiro.
- **Consequências:** Trocar `(?!\w)` por `\b` faz padrões como `peraí` e `calma aí` nunca casarem; afrouxar o `foi` derruba conteúdo legítimo.

## triage-density

### 0009.19 Passe de densidade é limitado por orçamento, sem verificação por máquina

- **Onde:** `packages/triage/src/density.ts`
- **Contexto:** "Isto é redundante com o argumento" não é checável contra o índice, e sem alvo explícito "corte o que é redundante" não tem condição de parada.
- **Decisão:** `applyDensityBudget` em packages/triage/src/density.ts aplica candidatos por rank até `budgetSeconds`, pula ids inexistentes, já dropados no passe 1 ou neste passe, e nunca deixa zero unidades; a checagem real é a leitura do condense_script.md.
- **Consequências:** Remover o orçamento faz o passe cortar indefinidamente; tratá-lo como verificado dá falsa segurança sobre a qualidade do corte.

## triage-filler-gold

### 0009.20 Portão de cacoetes exige escuta humana registrada

- **Onde:** `packages/triage/src/filler-gold.ts`
- **Contexto:** Avaliar cortes de cacoetes só pela leitura do texto não prova que a emenda soa bem; a origem do rótulo precisa ser verificável.
- **Decisão:** Em packages/triage/src/filler-gold.ts, `parseFillerGold` valida a proveniência em runtime (leitura técnica nunca vira escuta humana por cast); `fillerGoldGate` só considera itens `eval` com `method: "human-listening"` e `mechanicVersion` atual; `evaluateFillerGold` simula a célula habilitada; métricas mantêm os inalcançáveis no denominador (cobertura não é precisão).
- **Consequências:** Aceitar rótulos de `implementation-reading` ou de versões anteriores do mecanismo libera cortes automáticos sem evidência auditiva.

### 0009.21 Versão do mecanismo da Limpeza vinculada ao pin do motor e ao patch inteiro

- **Onde:** `packages/triage/src/fillers.mechanic.test.ts`
- **Contexto:** Ensaios ouvidos só valem para o mecanismo que os produziu; mudanças no motor (pin) ou em qualquer hunk do local-engine.patch alteram o que é cortado.
- **Decisão:** `FILLER_MECHANIC_VERSION.limpeza` em packages/triage/src/fillers.ts tem a forma `limpeza:spans.r<revisão>@<pin 7>+<sha256 12>`, com o sufixo derivado do `const PIN` de scripts/setup.mjs e do scripts/engine/local-engine.patch inteiro (normalizado para LF); fillers.mechanic.test.ts recalcula e falha se divergir. Mudanças fora do vínculo (snap/clamp/merge deste pacote, spans enviados, patches não aplicados, requirements, ffmpeg) exigem subir `<revisão>` à mão no mesmo PR. Toda troca de versão exige nova escuta humana antes de reaproveitar ensaios.
- **Consequências:** Mudar o patch ou o pin sem trocar a versão faz o portão aceitar ensaios do mecanismo anterior; esquecer a revisão manual em mudanças fora do vínculo tem o mesmo efeito sem que o teste avise.

## triage-fillers

### 0009.22 Classificador de cacoetes: corredor livre nas fronteiras externas com tolerância IEEE

- **Onde:** `packages/triage/src/fillers.ts`
- **Contexto:** Cortar uma palavra exige silêncio suficiente antes e depois para não decapitar fala vizinha; subtrações de ponto flutuante (182,545 − 182,525) podem ficar 1e-14 abaixo do limite; caches antigos gravam confiança 0 para palavra sem score.
- **Decisão:** Em packages/triage/src/fillers.ts, `abstention` só confere as fronteiras externas do grupo (ocorrências anteriores de uma repetição saem juntas e a última fica), `hasGap` soma uma tolerância de `2·EPSILON·max(|a|,|b|,1)` que cobre só arredondamento, e `isFillerAligned` trata confiança 0 como não alinhada.
- **Consequências:** Sem a tolerância, folgas exatamente no limite viram abstenção; conferir fronteiras internas impede cortar repetições; tratar 0 como alinhado corta palavras com tempo estimado.

### 0009.23 Regras de candidato do classificador de cacoetes

- **Onde:** `packages/triage/src/fillers.ts`
- **Contexto:** Cacoetes podem ser a unidade inteira, partículas repetidas ou repetições de palavra; recortes parciais e agrupamentos errados levam a cortes indevidos.
- **Decisão:** Em `classifyFillers` (packages/triage/src/fillers.ts), `unit_only_filler` só é emitido quando todas as palavras da unidade estão presentes (`unit.length === unitWordCount`) — um recorte parcial nunca basta; cada hesitação pura é sua própria candidata, mesmo repetida, porque não há ocorrência a manter; repetições comuns mantêm a última ocorrência.
- **Consequências:** Aceitar recorte parcial como unidade de cacoete apaga unidades com conteúdo; agrupar hesitações faria uma única abstenção bloquear todas.

## triage-frames

### 0009.24 Triagem visual envia fotogramas JPEG, não vídeo

- **Onde:** `packages/triage/src/openai-triage.ts`
- **Contexto:** A API de chat da OpenAI não aceita `video_url`; o `fps=1/5` do ffmpeg não emite quadro em vídeos ou janelas mais curtos que o intervalo.
- **Decisão:** `extractTriageFrames` em packages/triage/src/openai-triage.ts extrai um JPEG (≤480 px) a cada `TRIAGE_FRAME_INTERVAL_SECONDS` (5 s), no máximo `MAX_TRIAGE_FRAMES` (60) espaçados por igual, e cai para o primeiro quadro quando o `fps` não emite nada; só arquivo vazio ou ilegível falha.
- **Consequências:** Mandar vídeo direto falha na API; tirar a reserva do primeiro quadro deixa trechos curtos sem imagem.

## triage-inspect

### 0009.25 Inspect visual só dropa com retake substituto verificado

- **Onde:** `packages/triage/src/inspect.ts`
- **Contexto:** O modelo de visão pode julgar que a pessoa olha para o operador, mas dropar sem um take que diga a mesma frase perde conteúdo.
- **Decisão:** `applyInspect` em packages/triage/src/inspect.ts só cria alegação `retake` quando `laterSubstitute` encontra take posterior na janela `MAX_INDEX_GAP` e `verifyClaims` aceita; caso contrário emite flag `looks_away` para revisão. `flagsWithoutSubstitute` faz o mesmo com os sinais visuais restantes: olhe, não corte.
- **Consequências:** Dropar sem substituto remove a única ocorrência de uma fala.

## triage-keeplist

### 0009.26 Keep-list em faixas para o `condense.py plan --keep`

- **Onde:** `packages/triage/src/keeplist.ts`
- **Contexto:** O motor de corte recebe as unidades sobreviventes pelo argumento `--keep`; unidades consecutivas não geram corte, que é a junção mais natural.
- **Decisão:** `keepListFrom` em packages/triage/src/keeplist.ts comprime sobreviventes consecutivos em `uA-uB`, escreve unidades soltas sem hífen e falha se nada sobrar.
- **Consequências:** Mudar o formato quebra o contrato com o `condense.py`; devolver string vazia faria o motor cortar tudo.

## triage-model

### 0009.27 TriageModel é a única superfície que fala com LLM

- **Onde:** `packages/triage/src/model.ts`
- **Contexto:** A triagem precisa ser testável offline e auditável; misturar chamadas de modelo na lógica impediria isso.
- **Decisão:** `TriageModel` em packages/triage/src/model.ts (structure, density, inspect) concentra as chamadas ao LLM; todo o resto do pacote é função pura sobre o índice, e `FakeTriageModel` devolve respostas roteirizadas, inclusive erradas, para os testes.
- **Consequências:** Chamar o modelo fora dessa interface torna testes dependentes de rede e espalha a validação das respostas.

## triage-openai-client

### 0009.28 Cliente OpenAI: orçamento total, timeouts escalados, Retry-After e respostas nunca truncadas

- **Onde:** `packages/triage/src/openai-compat.ts`
- **Contexto:** Respostas cortadas no teto de tokens parseavam pela metade; listas vazias iam para o cache como "o modelo não achou nada"; chamadas de 64k morriam com timeout fixo de 120 s; mensagens de erro podem chegar ao projeto e à UI.
- **Decisão:** Em packages/triage/src/openai-compat.ts e openai-retry.ts: `readChoice` rejeita `finish_reason=length` com ou sem conteúdo e conteúdo vazio; `sendOpenAi` faz até três tentativas HTTP dentro de um teto total que inclui espera e leitura do corpo, e dobrar o orçamento de tokens não consome retentativa; `timeoutForBudget` escala o timeout com `maxTokens/16k`; cancelamento do usuário mantém o `AbortError` (DOMException tem `message` somente leitura) e o estouro do teto vira `OpenAiTotalTimeoutError`; `redactOpenAiError` remove a chave (inclusive mascarada `sk-…`) e corta em 300 caracteres; `waitOpenAiRetry` nunca encurta Retry-After e não despacha nova tentativa se a espera não cabe no teto; o perfil é explícito, nunca inferido do nome do modelo. Em openai-triage.ts, `listField`/`usableItems` falham quando a chave esperada falta ou nenhum item serve.
- **Consequências:** Aceitar resposta truncada ou lista vazia grava decisões falsas no cache; encurtar Retry-After gera 429 em cascata; voltar a timeout fixo derruba chamadas de orçamento alto; não redigir vaza a chave para a UI.

## triage-prompt

### 0009.29 Tempos das unidades em segundos com uma casa, nunca MM:SS

- **Onde:** `packages/triage/src/prompt.test.ts`
- **Contexto:** MM:SS é o formato que o modelo usa por conta própria e não serve para corte; o tempo enviado precisa ser lido como referência do índice.
- **Decisão:** packages/triage/src/prompt.ts: buildUnitsBlock() formata start/duração como segundos com uma casa (toFixed(1)); prompt.test.ts proíbe \d+:\d\d.
- **Consequências:** Voltar para MM:SS reabre a confusão entre o tempo do índice e o tempo que o modelo inventa, gerando cortes errados.

### 0009.30 PROMPT_VERSION entra na chave de cache e muda a cada alteração de instruções

- **Onde:** `packages/triage/src/prompt.ts`
- **Contexto:** Decisões de triagem são cacheadas; sem versão do prompt na chave, uma decisão antiga sobreviveria a uma mudança de instruções.
- **Decisão:** packages/triage/src/prompt.ts: PROMPT_VERSION é incrementada sempre que STRUCTURE_INSTRUCTIONS (ou outro texto de instrução) muda e compõe a chave de cache.
- **Consequências:** Editar o prompt sem incrementar PROMPT_VERSION serve decisões obsoletas do cache sem nenhum erro visível.

## triage-provider

### 0009.31 Destino da análise é fixo na OpenAI e credenciais só passam campos conhecidos

1. **Decisão:** Em packages/triage/src/analysis-client.ts, `analysisClientOptions` usa sempre `OPENAI_BASE` e o modelo padrão; `baseUrl` só é aceito por parâmetro para testes, nunca de arquivo ou ambiente, e a `apiKey` de arquivo antigo nunca vira chave da OpenAI. Só o texto da Montagem usa o Sol, e só por escolha explícita (`assemblyTextClientOptions`). Em analysis-credentials.ts, `readAnalysisCredentials` copia só campos conhecidos, a configuração do usuário vence a do projeto e a escolha paga do Sol vem só do usuário (do projeto só se aceita `text`). (`packages/triage/src/analysis-client.ts`)
   - **Contexto:** Arquivos de credenciais antigos (Z.ai, Gemini, MiniMax, endpoint próprio) ou de projetos recebidos poderiam redirecionar a chave para outro endpoint ou ativar chamadas pagas.
   - **Consequências:** Ler `baseUrl` de arquivo permite exfiltrar a chave para um host arbitrário; aceitar o provedor do projeto recebido ativa gasto pago sem consentimento de quem abre.
2. **Decisão:** Em packages/triage/src/credentials.ts, `readCredentials` marca `legacyProvider` quando o arquivo tem `preset`, `apiKey`, `baseUrl`, `model` ou `visualProvider`, mas nunca lê, envia ou regrava esses campos; `writeCredentials` só devolve ao disco os campos atuais, então o legado some na próxima gravação. (`packages/triage/src/credentials.ts`)
   - **Contexto:** Arquivos de credenciais antigos (Z.ai, Gemini, MiniMax, endpoint próprio) ou de projetos recebidos poderiam redirecionar a chave para outro endpoint ou ativar chamadas pagas.
   - **Consequências:** Ler campos legados reabre o risco de mandar a chave para um endpoint arbitrário; regravá-los perpetua configuração morta.

## triage-retakes

### 0009.32 Regras de agrupamento de retakes e escolha do take

- **Onde:** `packages/triage/src/retakes.ts`
- **Contexto:** O ouro de triagem exige critérios específicos: headOverlap sozinho não agrupa (u009/u010 ficam), ar morto penaliza forte, empate favorece o take posterior.
- **Decisão:** packages/triage/src/retakes.ts: retakeClaims() agrupa por isRestatement, nearDuplicateOf do motor ou bloco seguinte por SequenceMatcher; penalidades DEAD_AIR 100, VISUAL 20 (só com mapa visual), empate → take posterior, exceto se o posterior tem ar morto (u020).
- **Consequências:** Mudar qualquer regra reabre divergências conhecidas com o ouro (u009/u010, u020); rode os testes de ouro antes.

### 0009.33 Empate de score favorece o take de depois (TIE_MARGIN = 5)

- **Onde:** `packages/triage/src/retakes.ts`
- **Contexto:** Diferenças pequenas de score vêm de pontuação ou duração leve, não de qualidade real; o take posterior costuma ser a versão corrigida.
- **Decisão:** packages/triage/src/retakes.ts: TIE_MARGIN = 5 e pickBest usa delta >= -TIE_MARGIN para preferir o take posterior.
- **Consequências:** Zerar a margem faz penalidades de pontuação (1) decidirem o take, contrariando o ouro.

### 0009.34 followingRestatement para no último prefixo que casa

- **Onde:** `packages/triage/src/retakes.ts`
- **Contexto:** Acumular unidades além do último casamento arrastava frases distintas para o grupo de retake (u016 sem ponto puxava u017).
- **Decisão:** packages/triage/src/retakes.ts: followingRestatement() guarda best só quando o bloco concatenado casa e devolve o maior prefixo casado, até MAX_FOLLOWING_BLOCK.
- **Consequências:** Devolver o acumulado inteiro volta a dropar u017 indevidamente.

### 0009.35 Score do motor usado só para o par unitário

- **Onde:** `packages/triage/src/retakes.ts`
- **Contexto:** O similarity do motor mede uma unidade contra outra; aplicá-lo a um bloco concatenado mistura medidas incomparáveis.
- **Decisão:** packages/triage/src/retakes.ts: followingRestatement() passa pairMotor() apenas quando acc.length === 1; para blocos usa characterSimilarity local.
- **Consequências:** Reusar o score unitário em blocos agrupa frases que não são retomadas.

### 0009.36 Três+ takes curtos: a formulação completa posterior vence

- **Onde:** `packages/triage/src/retakes.ts`
- **Contexto:** Com várias tentativas de uma frase curta, o vencedor interno ainda é fragmento; a frase completa vem depois (u032–u036 → u038).
- **Decisão:** packages/triage/src/retakes.ts: restartCompletion() só age com takes.length >= 3 e escolhe a unidade posterior que completa o fragmento mais curto.
- **Consequências:** Remover o caso mantém um fragmento como take final.

## triage-similarity

### 0009.37 Dice de bigramas difere do SequenceMatcher do motor

- **Onde:** `packages/triage/src/similarity.test.ts`
- **Contexto:** Inserções de palavras quebram bigramas dos dois lados; o Dice local fica em 0.6 enquanto o motor mede 0.881 por caracteres.
- **Decisão:** packages/triage/src/similarity.test.ts fixa similarity(u026,u027) ≈ 0.6; isRestatement compensa com o score do motor/characterSimilarity.
- **Consequências:** Ajustar o Dice para 'acertar' 0.88 muda limiares calibrados; o caminho correto é a régua do motor em isRestatement.

### 0009.38 Similaridade própria com Dice de bigramas, sem ler a prosa do motor

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** O motor só expõe a similaridade como texto em inglês em trim_candidates[].reasons; depender disso acoplaria a verificação à redação. Sobreposição de palavras soltas casaria frases sobre assuntos diferentes.
- **Decisão:** packages/triage/src/similarity.ts: similarity() usa Dice sobre bigramas de token, calculado localmente.
- **Consequências:** Trocar por parsing das reasons do motor quebra quando a redação mudar; trocar por palavras soltas gera falsos positivos.

### 0009.39 MOTOR_DUPLICATE_THRESHOLD = 0.74 espelha o motor

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** A verificação local precisa decidir igual ao near_duplicate_of do motor quando o índice não traz o score.
- **Decisão:** packages/triage/src/similarity.ts: MOTOR_DUPLICATE_THRESHOLD = 0.74, o mesmo limiar SequenceMatcher do motor, usado por characterSimilarity e retakes.
- **Consequências:** Divergir do motor faz a triagem discordar do índice sobre o que é quase-duplicata.

### 0009.40 SHORT_JACCARD_THRESHOLD = 0.65 calibrado no ouro

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** Unidades curtas precisam casar u026/u027 (0.71) e u012/u013 (1.0) sem casar u009/u010 (0.4), que o ouro mantém.
- **Decisão:** packages/triage/src/similarity.ts: SHORT_JACCARD_THRESHOLD = 0.65 para shortUnitSimilarity em unidades com até SHORT_UNIT_TOKEN_LIMIT tokens.
- **Consequências:** Subir acima de 0.71 perde u026/u027; baixar perto de 0.4 dropa u009/u010.

### 0009.41 Fallback para Dice de token quando não há bigrama

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** Uma palavra só não forma bigrama; sem desvio, interjeições mediriam 0 contra tudo.
- **Decisão:** packages/triage/src/similarity.ts: similarity() usa dice(tokens) quando algum lado tem menos de 2 tokens.
- **Consequências:** Remover o desvio impede detectar repetição de interjeições ('Entende?').

### 0009.42 headOverlap tokeniza preservando hífen

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** Em enumerações, o trecho colado ('ex-aluno') é o sinal; a tokenização do Dice o partiria.
- **Decisão:** packages/triage/src/similarity.ts: overlapTokens() mantém '-' nos tokens, ao contrário de tokens().
- **Consequências:** Unificar as tokenizações faz headOverlap casar 'ex' ou 'aluno' isolados.

### 0009.43 Sobreposição de um token só conta se tiver 4+ caracteres

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** Tokens curtos como 'e'/'o' casariam a cabeça de qualquer frase.
- **Decisão:** packages/triage/src/similarity.ts: headOverlap() aceita k=1 apenas quando suffix[0].length >= 4.
- **Consequências:** Remover a regra gera headOverlap em quase todo par.

### 0009.44 characterSimilarity reproduz o SequenceMatcher do motor

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** Nem todo índice traz o campo similarity; a triagem precisa da mesma régua do motor.
- **Decisão:** packages/triage/src/similarity.ts: characterSimilarity() implementa Ratcliff-Obershelp sem autojunk e usa o limiar 0.74.
- **Consequências:** Trocar o algoritmo muda os casamentos em relação ao motor.

### 0009.45 isRestatement: qualquer régua dispara, mas headOverlap sozinho não

- **Onde:** `packages/triage/src/similarity.ts`
- **Contexto:** O ouro mantém u009/u010, que só casam a cabeça.
- **Decisão:** packages/triage/src/similarity.ts: isRestatement() usa Dice, Jaccard curto ou SequenceMatcher; headOverlap não entra.
- **Consequências:** Incluir headOverlap dropa unidades que o ouro mantém.

## triage-speech-index

### 0009.46 Tipar só o subconjunto do speech_index.json usado pela triagem

- **Onde:** `packages/triage/src/speech-index.ts`
- **Contexto:** O arquivo do motor tem muitos campos; declarar tudo acoplaria a triagem a partes que ela não usa.
- **Decisão:** packages/triage/src/speech-index.ts: IndexUnit/SpeechIndex declaram só os campos consumidos e parseSpeechIndex ignora o resto.
- **Consequências:** Adicionar campos não usados amplia o contrato com o motor e quebra a triagem em mudanças irrelevantes.

### 0009.47 Campos numéricos do índice falham alto em vez de virar NaN

- **Onde:** `packages/triage/src/speech-index.ts`
- **Contexto:** Number('abc') vira NaN e atravessa índice e verificação até virar tempo de corte.
- **Decisão:** packages/triage/src/speech-index.ts: num() lança erro nomeando o campo quando o valor não é finito.
- **Consequências:** Trocar por Number() cru produz cortes com tempo NaN sem erro.

### 0009.48 Spans de disfluência validados numericamente, compatíveis com índices antigos

- **Onde:** `packages/triage/src/speech-index.ts`
- **Contexto:** Índices antigos traziam só a palavra; spans novos vão ao motor e não podem carregar NaN.
- **Decisão:** packages/triage/src/speech-index.ts: parseSpeechIndex() valida start/end/char_* de cada span com num() e mantém entradas não-objeto como vieram.
- **Consequências:** Validar entradas antigas como objeto quebra índices legados; não validar leva NaN ao motor.

### 0009.49 Ar morto reconhecido só por 'very slow', 'almost no content' ou 'dead air'

- **Onde:** `packages/triage/src/speech-index.ts`
- **Contexto:** As reasons do motor também contêm chars/s genérico e 'restates ...', que não são ar morto.
- **Decisão:** packages/triage/src/speech-index.ts: looksLikeDeadAir() usa a regex /very slow|almost no content|dead air/i.
- **Consequências:** Ampliar a regex penaliza takes bons como ar morto; depende da redação do motor.

### 0009.50 topicSpan delimita o corpo; fora dele ficam pré e pós-rolo

- **Onde:** `packages/triage/src/speech-index.ts`
- **Contexto:** O motor já agrega keywords em topic_runs; reaproveitar essa extensão evita outra heurística.
- **Decisão:** packages/triage/src/speech-index.ts: topicSpan() devolve o menor e maior index citados por topic_runs.
- **Consequências:** Mudar a definição altera onde a triagem procura pré/pós-rolo.

## triage-typesafe

### 0009.51 Chave do TypeSafe/Jev não é consentimento para chamadas pagas

- **Onde:** `packages/triage/src/company-credentials.ts`
- **Contexto:** Ter `TYPESAFE_API_KEY` configurada (inclusive no provisionamento da empresa) não significa que a pessoa aceitou gasto automático.
- **Decisão:** Em packages/triage/src/company-credentials.ts, `extrasFromEnv` e `resolveTypeSafe` só ligam o TypeSafe com `DECUPA_TYPESAFE === "1"` ou `typesafe === true` gravado; o estado exibido exige o mesmo valor literal que a criação do cliente.
- **Consequências:** Inferir consentimento da chave gera cobrança sem aceite; divergir estado e criação do cliente mostra "ligado" sem chamar (ou o contrário).

## triage-visual

### 0009.52 Índice visual por unidade: IDs, nunca timestamps de corte

- **Onde:** `packages/triage/src/visual.ts`
- **Contexto:** O sidecar visual não deve decidir pontos de corte; só marca unidades.
- **Decisão:** packages/triage/src/visual.ts: flags ruins com cobertura ≥ 50% e ambíguas em [25%, 50%) (LOOKS_AWAY_BAD, HAND_ON_FACE_BAD etc.).
- **Consequências:** Aceitar timestamps do sidecar mistura duas fontes de verdade de corte; mudar limiares altera a penalidade visual dos retakes.

## windows-acl

### 0009.53 Parsing da saída de icacls /save em UTF-16LE com ou sem BOM

- **Onde:** `packages/triage/src/windows-acl.test.ts`
- **Contexto:** icacls /save grava o nome do arquivo e a SDDL em UTF-16LE com CRLF e nem sempre põe BOM.
- **Decisão:** packages/triage/src/windows-acl.ts: decodeIcaclsSave() detecta UTF-16LE pelo BOM ou pelo byte nulo após o primeiro ASCII; fixtures cobrem as variações.
- **Consequências:** Assumir UTF-8 ou BOM obrigatório faz a verificação de permissão falhar no Windows.

### 0009.54 Apelidos SDDL relativos ao domínio guardados como alias

- **Onde:** `packages/triage/src/windows-acl.ts`
- **Contexto:** Apelidos como LA só viram SID com o prefixo de domínio da conta.
- **Decisão:** packages/triage/src/windows-acl.ts: SddlAclEntry.alias guarda o apelido para resolveSddlSid.
- **Consequências:** Tratar alias como SID fixo compara contra o SID errado.

### 0009.55 Detecção de UTF-16LE sem BOM com validação estrita

- **Onde:** `packages/triage/src/windows-acl.ts`
- **Contexto:** O BOM não é garantido; a detecção heurística é segura porque a SDDL é validada estritamente depois.
- **Decisão:** packages/triage/src/windows-acl.ts: decodeIcaclsSave() lança erro em codificação desconhecida.
- **Consequências:** Relaxar a validação posterior torna a heurística insegura.

### 0009.56 Tabela de SIDs SDDL fixos e relativos ao domínio

- **Onde:** `packages/triage/src/windows-acl.ts`
- **Contexto:** A SDDL abrevia SIDs; alguns são fixos, outros dependem do domínio.
- **Decisão:** packages/triage/src/windows-acl.ts: WELL_KNOWN_SDDL_SIDS e DOMAIN_RELATIVE_SDDL_RIDS, resolvidos em resolveSddlSid().
- **Consequências:** Misturar as tabelas gera SIDs errados.

### 0009.57 resolveSddlSid usa o prefixo do SID do usuário e falha fechada

- **Onde:** `packages/triage/src/windows-acl.ts`
- **Contexto:** O Administrador embutido aparece como LA; para outro domínio o SID não bate.
- **Decisão:** packages/triage/src/windows-acl.ts: resolveSddlSid() monta o SID com o domínio do usuário apenas se o prefixo for S-1-5-21-x-y-z.
- **Consequências:** Resolver alias de outra forma pode aceitar ACL de outro domínio.
