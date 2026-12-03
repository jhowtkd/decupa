# ADR 0007: Servidor HTTP, autenticação, sessão e projetos

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## auth

### 0007.1 Sessão local: segredo persistido com lock atômico e redirecionamento seguro

1. **Decisão:** apps/cli/src/app/auth-http.test.ts testa só ::1 no darwin e 127.0.0.2 e ::1 nas demais plataformas. (`apps/cli/src/app/auth-http.test.ts`)
   - **Contexto:** No macOS, 127.0.0.2 não abre (EADDRNOTAVAIL) sem alias na interface de loopback.
   - **Consequências:** Incluir 127.0.0.2 no macOS quebra o teste no CI.
2. **Decisão:** unsafeNextChar (apps/cli/src/app/auth.ts) recusa '\', 0x00–0x1f e 0x7f no parâmetro next. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** Navegadores normalizam '\' e caracteres de controle de formas que podem tirar o redirecionamento do site.
   - **Consequências:** Aceitar esses caracteres abre redirecionamento aberto.
3. **Decisão:** systemName (apps/cli/src/app/auth.ts) tenta userInfo e cai para USER/USERNAME e depois 'usuário local'. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** os.userInfo() lança em ambientes sem entrada de usuário (contêineres mínimos).
   - **Consequências:** Propagar o erro impede o servidor de subir nesses ambientes.
4. **Decisão:** acquireSecretLock (apps/cli/src/app/auth.ts) publica o lock com link() atômico a partir de um temporário com o pid; lock vazio/ausente após EEXIST significa que o concorrente perdeu e o laço tenta de novo; lock de pid morto é removido. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** Vários processos podem subir ao mesmo tempo e disputar o segredo de sessão.
   - **Consequências:** Tratar ausência como órfão e remover pode apagar o lock de outro processo.
5. **Decisão:** persistedSecret (apps/cli/src/app/auth.ts) só remove o arquivo vazio e publica a chave nova (temporário 0600 + publicação) sob acquireSecretLock. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** Uma subida que caiu depois de criar o arquivo deixa um segredo vazio.
   - **Consequências:** Remover fora do lock permite dois processos gerarem segredos diferentes.
6. **Decisão:** createAuthRuntime (apps/cli/src/app/auth.ts) implementa login próprio (DECUPA_AUTH_PASSWORD), sem provedor externo, e o mesmo middleware protege todos os módulos. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** Limpeza, Montagem, Acervo e marcador web precisam da mesma proteção.
   - **Consequências:** Middlewares separados por módulo abrem rotas sem autenticação.
7. **Decisão:** O handler de login (apps/cli/src/app/auth.ts) chama pruneFailures e relê failures.get(ip) depois de ler o corpo, antes de decidir bloqueio e contar a falha. (`apps/cli/src/app/auth.ts`)
   - **Contexto:** Tentativas de login paralelas leem o corpo ao mesmo tempo e poderiam reutilizar o mesmo contador de falhas.
   - **Consequências:** Usar o estado lido antes do corpo permite contornar o bloqueio com tentativas paralelas.

## cleanup-runtime

### 0007.2 Entregas de plano persistido não reiniciam o ingest

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Abrir o runtime para exportar ou baixar um plano já salvo não deve recomeçar processamento pesado.
- **Decisão:** O handler de Limpeza no modo raiz testa `/jobs/:id/(export|cancel|download)` e só chama `cleanupSetup.startIngest()` para os demais pedidos.
- **Consequências:** Remover o filtro relança o ingest em toda exportação.

### 0007.3 claimWorkDir antes de qualquer leitura da pasta

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O coordenador mora dentro da pasta de trabalho, e uma pasta de outra fonte é movida inteira para .stale.
- **Decisão:** `createCleanupProjectRuntime` chama `claimWorkDir` antes do coordenador e de qualquer leitura; como o ingest roda uma vez por processo, essa conferência cobre todo reuso da sessão.
- **Consequências:** Inverter a ordem faz o coordenador ler/escrever numa pasta que logo depois é movida.

### 0007.4 Recuperação do par antes do keep-list retomado

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O keep-list retomado depende dos artefatos recuperados.
- **Decisão:** No `ingest` de `createCleanupProjectRuntime`, `replan()` roda depois do ingest, que já recuperou o par, antes de escolher o keep-list.
- **Consequências:** Inverter faz a retomada escolher um keep-list desatualizado.

### 0007.5 Falha não sobrescreve cancelamento

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Matar o processo faz a etapa falhar, gerando um erro que não interessa a quem cancelou.
- **Decisão:** `JobStore.fail` não sobrescreve o estado `cancelled`; o catch do ingest chama `store.fail` confiando nisso.
- **Consequências:** Se fail sobrescrever, o usuário que cancelou vê um erro espúrio.

## cli-metrics

### 0007.6 Journals de métricas ficam vivos até o último append

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O tracer deliberadamente não espera seu sink, então closes podem chegar depois.
- **Decisão:** `journals` e `journalCloses` em `createCleanupProjectRuntime` mantêm cada OperationMetrics até o append final, inclusive closes disparados pelo tracer.
- **Consequências:** Liberar antes perde eventos finais de métricas ou escreve em journal fechado.

### 0007.7 Tracer rejeita trabalho iniciado após o fechamento

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Replans podem chegar ao tracer depois de aguardar arquivos de entrada, já durante o encerramento.
- **Decisão:** O wrapper `tracer.run` em `createCleanupProjectRuntime` rejeita com CancelledError quando `closing` existe.
- **Consequências:** Sem o guarda, trabalho novo escapa do dreno de `traceWork` e escreve em journals já fechados.

## cli-server

### 0007.8 Validar provedor de texto da Montagem na subida

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Configuração inválida só seria descoberta no primeiro envio.
- **Decisão:** `resolveAssemblyTextProvider(visualEnv)` é chamado na subida do app legado só para falhar cedo; o retorno é descartado.
- **Consequências:** Remover a chamada (parece sem efeito) adia o erro para o meio do uso.

## cli-session

### 0007.9 Amostra da fonte lê até completar o pedido

- **Onde:** `apps/cli/src/app/session-sample.test.ts`
- **Contexto:** Em disco de rede ou sob demanda o read devolve menos que o pedido.
- **Decisão:** `sourceSample` (apps/cli/src/app/session.ts) repete leituras até completar cada janela antes do hash.
- **Consequências:** Hash só do que veio gera amostra variável e invalida a sessão sem motivo.

### 0007.10 keep.txt em branco é ausência

- **Onde:** `apps/cli/src/app/session.test.ts`
- **Contexto:** Um keep vazio indica arquivo truncado, não "nada fica".
- **Decisão:** `readKeepList` devolve null para arquivo em branco.
- **Consequências:** Devolver lista vazia faz o ingest planejar com --keep sem faixa e o motor falha com mensagem enganosa.

### 0007.11 Parcial do manifesto com nome único por gravação

1. **Decisão:** `writeManifest` usa parcial `<manifest>.<pid>.<uuid>.partial`; o teste em session.test.ts roda 20 rodadas com várias chamadas simultâneas para pegar a corrida. (`apps/cli/src/app/session.test.ts`)
   - **Contexto:** Com parcial de nome fixo, regravações simultâneas se pisam e uma falha com ENOENT no rename (500 no servidor); a corrida é probabilística.
   - **Consequências:** Voltar a um nome fixo reintroduz 500 esporádicos; reduzir as rodadas deixa o teste sem poder de detecção.
2. **Decisão:** `writeManifest` grava em `<manifest>.<pid>.<uuid>.partial` e faz rename atômico. (`apps/cli/src/app/session.ts`)
   - **Contexto:** Duas requisições simultâneas depois de mudança só de mtime disputavam o mesmo parcial.
   - **Consequências:** Nome fixo reintroduz ENOENT no rename.

### 0007.12 Teste de pasta somente leitura pulado como root e no Windows

- **Onde:** `apps/cli/src/app/session.test.ts`
- **Contexto:** root ignora chmod e no Windows o modo não impede escrita.
- **Decisão:** O teste de regravação em pasta 0o500 em session.test.ts usa `it.skipIf(win32 || uid === 0)`.
- **Consequências:** Remover o skip gera falso negativo em CI rodando como root ou no Windows.

### 0007.13 Regravação do manifesto é melhor esforço

- **Onde:** `apps/cli/src/app/session.test.ts`
- **Contexto:** Se a amostra bateu, o vídeo é o mesmo; falhar em gravar o manifesto não deve virar erro.
- **Decisão:** `sourceUnchanged` tenta regravar o manifesto com o mtime novo e ignora falha de escrita, devolvendo "inalterado".
- **Consequências:** Propagar o erro bloquearia o usuário em pastas somente leitura sem motivo real.

### 0007.14 keep.txt no formato do `--keep` do motor

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** O keep-list salvo é passado direto ao motor.
- **Decisão:** `keepPath` aponta para keep.txt, uma linha no mesmo formato que o `--keep` do motor consome.
- **Consequências:** Mudar o formato exige tradução antes de chamar o motor.

### 0007.15 Persistir o keep-list a cada replan

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Transcrição e índice são cache recomputável; o julgamento editorial do keep-list não.
- **Decisão:** `readKeepList`/`writeKeepList` (apps/cli/src/app/session.ts) gravam keep.txt a cada replan, devolvendo a sessão ao reabrir o mesmo vídeo.
- **Consequências:** Gravar menos vezes perde trabalho humano ao fechar o processo.

### 0007.16 Pasta de trabalho inclui a extensão do vídeo

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** `aula.mov` e `aula.mp4` não podem dividir transcrição.
- **Decisão:** `cleanupWorkDir` usa `.decupa-<basename com extensão>`; pastas antigas `.decupa-<nome sem extensão>` nunca são lidas nem apagadas.
- **Consequências:** Voltar ao nome sem extensão mistura sessões de vídeos diferentes; apagar as antigas perde dados do usuário.

### 0007.17 Identidade da fonte sem hash completo

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Vídeos têm dezenas de GB; hash completo seria lento demais.
- **Decisão:** `SourceManifest` identifica a fonte por caminho, tamanho e mtime, mais uma amostra parcial.
- **Consequências:** Hash completo tornaria a abertura de sessão lenta.

### 0007.18 Amostra de conteúdo desempata mudança só de mtime

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Cópia, sync de nuvem, `touch` e antivírus mudam a data sem mudar o conteúdo.
- **Decisão:** `SourceManifest.sample` guarda sha256 de tamanho + primeiro MiB + último MiB; manifesto antigo sem amostra cai na regra da data.
- **Consequências:** Sem amostra, mudanças só de data invalidam sessões e bloqueiam o export.

### 0007.19 Leitura tolerante de manifestos antigos

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Versões anteriores gravavam `flow: "cleanup"`.
- **Decisão:** `StoredSourceManifest` aceita `"limpeza" | "cleanup"` só na leitura; gravação usa `SourceManifest`.
- **Consequências:** Remover o tipo tolerante faz manifestos antigos serem rejeitados e pastas irem para .stale.

### 0007.20 Amostra de 2 MiB, cabeçalho e final

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Ler o vídeo inteiro é caro; troca de arquivo muda cabeçalho e final (moov, timecode, duração).
- **Decisão:** `sourceSample` lê 1 MiB do início e 1 MiB do fim mais o tamanho; não prova que o meio é igual.
- **Consequências:** Aumentar a amostra custa I/O; reduzir pode deixar passar troca de arquivo.

### 0007.21 Regras de igualdade da fonte

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Decidir reuso da pasta sem hash completo.
- **Decisão:** `sourceUnchanged`: caminho/tamanho/mtime iguais → mesma; só mtime diferente → compara amostra e, se bate, regrava o manifesto em melhor esforço; amostra ausente ou ilegível → diferente.
- **Consequências:** Mudar a regra pode servir corte de outro vídeo ou invalidar sessões à toa.

### 0007.22 Pasta de outra fonte vai para .stale, nunca é apagada

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Artefatos são reusados só porque existem; trocar o vídeo mantendo o nome serviria o corte do outro; a pasta pode ter exports do usuário.
- **Decisão:** `claimWorkDir` move a pasta para `<pasta>.stale-<timestamp>` quando o manifesto falta ou difere; fonte ilegível não mexe em nada.
- **Consequências:** Apagar perde exports; não mover serve dados do vídeo antigo.

### 0007.23 Reconferir a fonte antes de cada derivado

- **Onde:** `apps/cli/src/app/session.ts`
- **Contexto:** Trocar o vídeo com o app aberto misturaria corte antigo e mídia nova.
- **Decisão:** `sourceMismatch` é chamado antes de proxy de triagem e export e devolve mensagem ou null.
- **Consequências:** Sem a conferência, exports misturam versões do vídeo.

## cli-shutdown

### 0007.24 Encerramento síncrono dos filhos no exit do processo

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O handler de `exit` do Node só roda código síncrono e não espera a escalada assíncrona de `close()`.
- **Decisão:** `AppHandle.killChildren` (apps/cli/src/app/server.ts) envia SIGKILL de forma síncrona a todo filho restante; `close()` inicia todas as terminações antes do primeiro await.
- **Consequências:** Tornar isso assíncrono ou colocar await antes de sinalizar deixa ffmpeg/worker órfãos quando o CLI sai.

### 0007.25 Chamadas sem signal herdam o signal do job

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Helpers de preflight podem não passar AbortSignal.
- **Decisão:** `ingestExec.run` usa `call.signal ?? pipelineJob.signal`, de modo que o shutdown cancela toda chamada.
- **Consequências:** Sem o fallback, processos de preflight sobrevivem ao cancelamento.

### 0007.26 Close cancela antes do primeiro await e drena depois

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Produtores precisam emitir eventos terminais antes do dreno dos journals.
- **Decisão:** `close` em `createCleanupProjectRuntime` chama `runtime.close()` sincronamente, depois aguarda ingest, drena `traceWork` e fecha journals.
- **Consequências:** Fechar journals antes perde eventos terminais; await antes de cancelar atrasa o kill.

### 0007.27 Close inicia todas as terminações antes do primeiro await

1. **Decisão:** O `close` do app legado chama `terminateAll`, `closeRuntime`, `media.close`, `auth.close` e os closes de fala antes de qualquer await. (`apps/cli/src/app/server.ts`)
   - **Contexto:** No `exit` só o trecho síncrono de close roda.
   - **Consequências:** Um await antes deixa filhos vivos quando o processo sai.
2. **Decisão:** O `close` de `startProjectRootApp` aborta a reconciliação e chama `terminateAll`, `runtime.close`, `media.close`, `auth.close` e closes de fala antes de qualquer await. (`apps/cli/src/app/server.ts`)
   - **Contexto:** No `exit` só o trecho síncrono de close roda; filhos e worker de fala precisam receber o sinal nele.
   - **Consequências:** Um await antes deixa filhos e worker de fala órfãos.

## edit-reservation

### 0007.28 Identidade de aba sobrevive a recarregar e não a duplicar

1. **Decisão:** `createTabIdentity` (project-path.js) guarda o id em sessionStorage e usa BroadcastChannel para a cópia perceber que há aba viva com o mesmo id e trocar só a própria identidade. (`apps/cli/src/app/project-path.js`)
   - **Contexto:** 'Duplicar aba' copia o sessionStorage; recarregar deve manter a Reserva de Edição.
   - **Consequências:** Sem isso duas abas compartilham a Reserva.
2. **Decisão:** `createTabIdentity` (project-path.js) espera `DUPLICATE_DETECTION_MS` (50 ms) antes de resolver `ready`. (`apps/cli/src/app/project-path.js`)
   - **Contexto:** BroadcastChannel entrega mensagens em outra tarefa.
   - **Consequências:** Sem a janela a aba duplicada adquire a Reserva antes de saber da outra.

## editor-static

### 0007.29 Módulos do editor servidos sem build com nome restrito

- **Onde:** `apps/cli/src/app/editor-ui-prefix-http.test.ts`
- **Contexto:** @import em CSS cria uma ida e volta em série antes de carregar o segundo arquivo.
- **Decisão:** studio.css não usa @import; o shell referencia os dois CSS diretamente (garantido em apps/cli/src/app/editor-ui-prefix-http.test.ts).
- **Consequências:** Voltar ao @import atrasa o carregamento do studio.

## editor-ui-shell

### 0007.30 Um script e dois shells HTML com os mesmos ids

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** DECUPA_EDITOR_UI alterna entre o shell clássico e o studio sem duplicar JavaScript.
- **Decisão:** O hub e a Montagem servem page.html ou studio.html conforme `editorUi`, e o mesmo page.js roda nos dois; o studio só reorganiza a página preservando os ids.
- **Consequências:** Mudar ids em um só shell quebra o script no outro.

### 0007.31 Upload da gaveta reaproveita o cliente do editor

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Retomada de envio e mensagens de erro precisam ser iguais no hub e na Montagem.
- **Decisão:** `hubScripts` em `startProjectRootApp` serve `/hub/media-upload.js` lendo assembly/editor/media-upload.js, sem cópia.
- **Consequências:** Copiar o arquivo faz os dois comportamentos divergirem.

## editor-ui-tests

### 0007.32 Testes legacy/studio conferem o shell servido

- **Onde:** `apps/cli/src/app/editor-ui-http.test.ts`
- **Contexto:** Se a variável DECUPA_EDITOR_UI não chegasse ao servidor, o caso studio testaria a legacy sem ninguém perceber.
- **Decisão:** apps/cli/src/app/editor-ui-http.test.ts verifica a meta decupa-editor-ui na página antes de testar cada variante.
- **Consequências:** Remover a checagem permite falso positivo no caso studio.

## html-templating

### 0007.33 Replace com função ao injetar caminhos

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Uma pasta contendo `$&`, `$$` ou `` $` `` seria interpretada como padrão de substituição.
- **Decisão:** `withProjectDir` e `withCleanupProject` passam uma função como substituto em `.replace`.
- **Consequências:** Trocar por string quebra a meta com caminhos que contêm `$`.

## http-security

### 0007.34 Página da Raiz só para o caminho literal `/`

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** `new URL` normaliza `%2e%2e` e pode reduzir outro caminho a `/`.
- **Decisão:** O roteador do modo raiz compara também o `req.url` cru (antes de `?`) com `/` ao decidir `isRootRequest`.
- **Consequências:** Confiar só em `url.pathname` deixa caminhos forjados receberem a página da Raiz.

### 0007.35 Parse da URL dentro do handler protegido

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** `new URL` lança em `GET //`; fora do try isso derrubava o processo.
- **Decisão:** O handler do app legado chama `parseRequestUrl` dentro do `handle` protegido e responde 400 para URL inválida.
- **Consequências:** Mover o parse para fora do catch reabre um DoS trivial.

### 0007.36 Testes de Host usam node:http, não fetch

- **Onde:** `apps/cli/src/app/settings-server.test.ts`
- **Contexto:** O fetch (undici) ignora o header Host, então não simula um ataque de DNS rebinding.
- **Decisão:** O helper `raw` em settings-server.test.ts usa `node:http` request com header Host explícito, como local-guard.test.ts.
- **Consequências:** Trocar por fetch faz os testes de guarda de Host passarem sem testar nada.

## hub-batch-actions

### 0007.37 Ações em lote: snapshot orienta, rota decide

- **Onde:** `apps/cli/src/app/project-root.ts`
- **Contexto:** Uma aba do editor pode reservar o Projeto.
- **Decisão:** `projectRootEntry` (project-root.ts) desliga as ações quando há reserva; a rota revalida reserva e revisão.
- **Consequências:** Habilitar ações sob reserva tomaria o Projeto do editor.

## local-guard

### 0007.38 Teste do guard de Host usa node:http

- **Onde:** `apps/cli/src/app/local-guard.test.ts`
- **Contexto:** O fetch do Node (undici) ignora o header Host informado.
- **Decisão:** local-guard.test.ts envia requisições por `node:http` para simular um atacante com Host forjado.
- **Consequências:** Trocar por fetch faria o teste passar sem exercitar o guard.

## media-library

### 0007.39 Acervo de Mídias só existe com DECUPA_MEDIA_ROOT

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Usuários que só usam a Limpeza local não devem ter diretórios criados nem Mídias gravadas na máquina.
- **Decisão:** `configuredMediaRuntime` (apps/cli/src/app/server.ts) devolve undefined quando DECUPA_MEDIA_ROOT não está definido; nenhum diretório padrão é criado.
- **Consequências:** Introduzir um diretório padrão passaria a gravar arquivos na máquina de quem não pediu acervo.

## network-auth

### 0007.40 Bind fora do loopback exige senha

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O modo raiz de Projetos é o usado pela CLI e pode ser exposto na rede.
- **Decisão:** `startProjectRootApp` chama `assertSafeBind(network, Boolean(env.DECUPA_AUTH_PASSWORD))` antes de subir, igual aos modos legados.
- **Consequências:** Remover o portão permite expor o app na rede sem autenticação.

## otio-export

### 0007.41 Clipes OTIO recusam overflow e descartam cauda sub-frame

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Arredondar para frames pode gerar um clipe de 1 frame inválido além do fim da fonte.
- **Decisão:** `otioClipsForPlan` (apps/cli/src/app/server.ts) lança erro se algum clipe passa da duração e descarta caudas inteiramente sub-frame no EOF.
- **Consequências:** Sem isso o OTIO exportado referencia frames inexistentes e quebra em NLEs.

## pipeline-plan

### 0007.42 Replan serializado

- **Onde:** `apps/cli/src/app/server.test.ts`
- **Contexto:** Dois planos em paralelo sobrescrevem o mesmo `condense_plan.json`; um fake instantâneo não mostra concorrência.
- **Decisão:** O teste usa `FakeExecutor` com 25 ms (um plano real custa ~174 ms) e exige `maxConcurrent === 1`.
- **Consequências:** Sem o atraso o teste passa por acidente.

### 0007.43 Replan serializado, último pedido vence

1. **Decisão:** Keeps (server.ts) são serializados; dois planos podem rodar em sequência e o debounce de 250 ms da página cuida da coalescência. (`apps/cli/src/app/server.test.ts`)
   - **Contexto:** Exigir um único plano obrigaria a produção a dormir antes de cada plano.
   - **Consequências:** Exigir coalescing no servidor adiciona latência real.
2. **Decisão:** A fila de keep (server.ts) garante que o último keep-list pedido é o último plano executado. (`apps/cli/src/app/server.test.ts`)
   - **Contexto:** Um plano obsoleto vencedor faria o aviso de junção descrever corte antigo.
   - **Consequências:** Inverter a ordem mostra revisão desatualizada.

## project-lifecycle

### 0007.44 Entrega confirmada para Projetos legados

1. **Decisão:** `projectLifecycle` (project-lifecycle.ts) só considera `verificacao.json` confirmada da revisão aprovada atual. (`apps/cli/src/app/project-lifecycle.ts`)
   - **Contexto:** Dados antigos não têm `revision` no ciclo de vida.
   - **Consequências:** Aceitar qualquer revisão marca como entregue um Projeto não entregue e libera a limpeza.
2. **Decisão:** O catch em project-lifecycle.ts ignora a revisão ilegível (fail safe). (`apps/cli/src/app/project-lifecycle.ts`)
   - **Contexto:** Arquivos de verificação podem estar corrompidos.
   - **Consequências:** Tratar ilegível como entregue libera limpeza indevida.

## project-root

### 0007.45 Id de Projeto é nome de pasta

- **Onde:** `apps/cli/src/app/project-root.ts`
- **Contexto:** Pastas podem ter espaços, acentos e pontuação.
- **Decisão:** `PROJECT_ID_PATTERN` (project-root.ts) só barra `.`/`..`, barras e NUL; o roteador já separa o primeiro componente.
- **Consequências:** Restringir mais rejeita Projetos válidos; relaxar permite sair da Raiz.

### 0007.46 Pastas stale reconhecidas pelo carimbo exato

- **Onde:** `apps/cli/src/app/project-root.ts`
- **Contexto:** `freeStaleName` renomeia sobras com carimbo de data.
- **Decisão:** `projectKind` (project-root.ts) ignora só `.decupa-*` com o carimbo exato.
- **Consequências:** Usar só `.stale-` esconde Projetos cujo nome contém isso.

### 0007.47 Descarregamento de runtime ocioso sem corrida

- **Onde:** `apps/cli/src/app/project-root.ts`
- **Contexto:** Uma request pode chegar enquanto o close aguarda o runtime.
- **Decisão:** O registro de runtimes (project-root.ts) só remove a entrada se ainda for a mesma e continuar expirada.
- **Consequências:** Remover sem conferir fecha um runtime em uso.

## projects-root

### 0007.48 Slug de Projeto truncado em 240 bytes

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O nome da pasta recebe um sufixo `-xxxx` e precisa caber no limite de 255 bytes de nome de arquivo.
- **Decisão:** `reserveProjectDirectory` (apps/cli/src/app/server.ts) trunca o slug em 240 bytes UTF-8 com `truncateUtf8` antes de acrescentar hífen e quatro caracteres aleatórios.
- **Consequências:** Aumentar o limite ou o sufixo pode estourar o limite de nome de arquivo do sistema e fazer o mkdir falhar.

### 0007.49 Pasta de Limpeza identificada por source.json, sem cópia da mídia

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Projetos de Limpeza criados na Raiz apontam para Mídias do acervo, que podem ser grandes.
- **Decisão:** `createCleanupInProjectsRoot` chama `claimWorkDir`, que grava source.json; esse manifesto é o que faz o registro tratar a pasta como Limpeza. O arquivo de mídia nunca é copiado para a pasta.
- **Consequências:** Remover o manifesto faz o registro não reconhecer o fluxo; copiar a mídia duplicaria arquivos grandes.

## provider-settings

### 0007.50 Chave de API fora da identidade de cache

- **Onde:** `apps/cli/src/app/settings-operation.test.ts`
- **Contexto:** Trocar só a chave não muda o resultado do modelo e não deve invalidar análises.
- **Decisão:** `resolveAppTransports` monta `textKey` com provedor e modelo, nunca com a chave.
- **Consequências:** Incluir a chave invalida o cache a cada troca e vaza dado sensível na chave de cache.

### 0007.51 Teste de chave só em endpoints oficiais

- **Onde:** `apps/cli/src/app/settings-test.ts`
- **Contexto:** Inferir /models de um endpoint arbitrário enviaria a chave a destinos não verificados.
- **Decisão:** `testProviderKey` (apps/cli/src/app/settings-test.ts) só testa OpenAI em URL e modelos fixos; Jev devolve `NO_FREE_KEY_TEST`.
- **Consequências:** Aceitar endpoint arbitrário abre vazamento de chave e SSRF.

### 0007.52 Teste de chave não aceita destino do navegador

- **Onde:** `apps/cli/src/app/settings-test.ts`
- **Contexto:** O pedido vem do navegador e poderia direcionar a chave para outro host.
- **Decisão:** `testProviderKey` rejeita qualquer campo além de `section` e `key` e usa destino/modelos fixos.
- **Consequências:** Aceitar destino do cliente permite exfiltrar a chave guardada.

### 0007.53 Corpo da resposta do provedor nunca é exposto

1. **Decisão:** `testProviderKey` mapeia status para mensagens fixas e cancela `response.body` sem lê-lo. (`apps/cli/src/app/settings-test.ts`)
   - **Contexto:** O corpo pode ecoar a chave ou dados do provedor.
   - **Consequências:** Ecoar o corpo pode vazar a chave na UI ou nos logs.
2. **Decisão:** O catch em `testProviderKey` descarta o erro e mantém a mensagem fixa para rede, timeout e redirecionamento. (`apps/cli/src/app/settings-test.ts`)
   - **Contexto:** Mensagens de erro de rede podem conter detalhes do provedor ou da chave.
   - **Consequências:** Propagar a mensagem do erro pode vazar segredos.

## resource-ledger

### 0007.54 Reconciliação do ledger roda adiada após o boot

- **Onde:** `apps/cli/src/app/f4-onda2-pacote-limpeza.integration.test.ts`
- **Contexto:** Reconciliar o ledger de recursos no boot é lento e não deve atrasar o servidor HTTP.
- **Decisão:** `startApp` começa a escutar antes de `ResourceLedger.reconcile` terminar; enquanto ela roda, `hasWork` é verdadeiro e `planProjectCleanup` devolve `eligible: false`.
- **Consequências:** Código ou teste que trate 'servidor escutando' como 'ledger pronto' produz planos de limpeza errados ou testes intermitentes.

### 0007.55 Ledger da CLI restrito ao próprio Projeto

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** A CLI precisa servir URLs legadas relativas à pasta pai sem tomar posse dos outros Projetos nela.
- **Decisão:** A opção `ledgerScope: "project"` em `StartAppOptions` faz a CLI manter o pai para roteamento legado, mas registrar no ledger apenas o Projeto aberto; outros diretórios são vinculados um a um via `bindProject`.
- **Consequências:** Tratar o pai como raiz do ledger faria a CLI reivindicar e varrer Projetos que não abriu.

### 0007.56 Vincular só o Projeto aberto por rota legada

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Rotas legadas podem abrir ou criar outro Projeto por ação explícita.
- **Decisão:** `bindProject` em `startProjectRootApp` inicializa o ledger só para o diretório pedido, memorizando em `projectBindings`, sem transformar o pai em raiz de busca.
- **Consequências:** Usar o pai como raiz faria o ledger varrer e reivindicar Projetos não abertos.

## test-harness

### 0007.57 Caminhos comparados pelo realpath

- **Onde:** `apps/cli/src/app/project-media-http.test.ts`
- **Contexto:** No macOS `/var` é link para `/private/var` e o servidor guarda o caminho real.
- **Decisão:** project-media-http.test.ts compara com `realpath(...)`.
- **Consequências:** Comparar o caminho cru falha no macOS.

### 0007.58 Testes de path traversal usam HTTP cru

- **Onde:** `apps/cli/src/app/project-root-http.test.ts`
- **Contexto:** `fetch` normaliza `%2e%2e` e barras antes de enviar.
- **Decisão:** project-root-http.test.ts usa `rawStatus` com requisição HTTP crua.
- **Consequências:** Usar fetch faria o teste passar sem exercitar o roteador.

## triage-preview

### 0007.59 Motivos da prévia vêm só da seção Aplicado

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O relatório triage.md usa o mesmo formato `- **ids**` nas seções Aplicado e Rejeitado.
- **Decisão:** `motivosFromReport` em apps/cli/src/app/server.ts acompanha o cabeçalho `### Aplicado` e só coleta motivos dentro dele; itens rejeitados nunca viram justificativa de corte.
- **Consequências:** Se o parser deixar de rastrear a seção, motivos de cortes rejeitados aparecem na prévia como se tivessem sido aplicados.

### 0007.60 Só uma triagem por vez gera o proxy

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O proxy de triagem é gerado dentro da chamada e não é seguro para gerações concorrentes.
- **Decisão:** `triageReply` (apps/cli/src/app/server.ts) gera o proxy internamente, contando que só uma triagem por vez chegue nele.
- **Consequências:** Permitir triagens concorrentes leva a escrita simultânea no mesmo proxy.

### 0007.61 Prévia lê triage.json, não o markdown

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O formato do relatório triage.md muda; a prévia precisa ser estável.
- **Decisão:** `triageReply` lê `drop` e `reviewFlags` de out/triage.json e usa o markdown só para os motivos.
- **Consequências:** Voltar a parsear o markdown quebra a prévia a cada mudança de formato do relatório.

### 0007.62 Filtrar unidades sem tempo numérico antes das stats

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** O índice cru pode trazer unidade sem start/end numérico.
- **Decisão:** `triageReply` filtra `index.units` por `Number.isFinite` antes de `editorialStats`.
- **Consequências:** Sem o filtro, o resumo da prévia mostra "corta NaNmNaNs".

### 0007.63 Chave de cache da triagem

- **Onde:** `apps/cli/src/app/server.ts`
- **Contexto:** Dois pedidos de triagem devem reaproveitar a resposta só quando as entradas forem iguais.
- **Decisão:** `triageRequestKey` combina fonte, índice, provedor resolvido e o passe (só estrutura, sem orçamento, no app).
- **Consequências:** Omitir uma entrada serve resposta velha; acrescentar entradas voláteis anula o cache.

## feedback

### 0007.64 Relatos do Resolve pertencem à raiz de projetos

- **Onde:** `apps/cli/src/app/feedback/routes.ts`, `scripts/davinci-sidecar.py`, `scripts/davinci-janela.html`.
- **Contexto:** A equipe precisa revisar relatos mesmo depois de limpar o projeto. A revisão que a pessoa viu no Resolve pode mudar enquanto ela escreve.
- **Decisão:** O formulário mantém a referência da tela em que abriu. O servidor usa a sessão existente e grava um JSON atômico por relato em `<raiz de projetos>/.decupa/feedback`. O plano vem de campos explícitos do manifesto e só é anexado se for da revisão apontada ou se nenhuma revisão tiver sido informada. Se ela mudou, o trecho apontado ainda carrega o identificador da fala, os tempos e o SHA-256 que o helper leu quando exibiu o resultado. O servidor informa a versão do pacote mais uma impressão do código HTTP e dos pacotes TypeScript instalados, sem exigir `.git` na imagem.
- **Consequências:** A lista e os downloads usam a mesma autenticação do hub. O JSON não anexa mídia, caminhos de disco ou dados da conta; o texto livre é salvo como foi relatado. Sem um projeto identificado, o relato continua disponível, mas não contém um plano nem hashes de mídia confirmados.
