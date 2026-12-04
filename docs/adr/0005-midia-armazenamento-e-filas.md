# ADR 0005: Mídia, armazenamento e filas de trabalho

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** registros de decisão que estavam em comentários no código, removidos conforme o ADR 0001.

Cada seção abaixo é uma decisão independente, agrupada por área. **Onde** aponta o arquivo em que o comentário original estava.

## drive-import

### 0005.1 Importação do Google Drive por API key com retomada por Range

1. **Decisão:** O adaptador (apps/cli/src/app/drive-import.ts) sempre envia supportsAllDrives=true; o teste em drive-import.test.ts garante. (`apps/cli/src/app/drive-import.test.ts`)
   - **Contexto:** A API do Google Drive responde 404 para arquivos de drives compartilhados sem supportsAllDrives=true.
   - **Consequências:** Remover o parâmetro quebra a importação de drives compartilhados.
2. **Decisão:** apps/cli/src/app/drive-import.ts só acessa o Drive com API key (DECUPA_DRIVE_API_KEY); retomada, validação e recibos ficam no runtime de mídia. (`apps/cli/src/app/drive-import.ts`)
   - **Contexto:** Arquivos são compartilhados como 'qualquer pessoa com o link' e baixados pela VPS.
   - **Consequências:** Pôr retomada no adaptador duplica a lógica do runtime.
3. **Decisão:** driveError (apps/cli/src/app/drive-import.ts) trata HTTP 416 como 'o arquivo no Drive mudou durante a importação'. (`apps/cli/src/app/drive-import.ts`)
   - **Contexto:** A retomada usa Range a partir do parcial gravado.
   - **Consequências:** Tratar 416 como erro genérico leva a retentar indefinidamente.

## edit-reservation

### 0005.2 Reserva de Edição por aba, renovável e com portão único de alterações

1. **Decisão:** heartbeat (apps/cli/src/app/edit-reservation-ui.js) ignora erros de rede; o próximo sinal (a cada 20s) renova ou revela que outra aba assumiu. (`apps/cli/src/app/edit-reservation-ui.js`)
   - **Contexto:** Heartbeats falham por rede intermitente ou suspensão da máquina.
   - **Consequências:** Tratar a falha como perda da Reserva derruba a edição a cada oscilação de rede.
2. **Decisão:** Em mountEditReservationUI (apps/cli/src/app/edit-reservation-ui.js) a troca tardia de identidade torna a página uma cópia; a nova Reserva só vale se o servidor confirmar. (`apps/cli/src/app/edit-reservation-ui.js`)
   - **Contexto:** Uma aba duplicada herda a identidade da original e só descobre depois.
   - **Consequências:** Aceitar sem confirmação permite duas abas editando.
3. **Decisão:** estado (apps/cli/src/app/edit-reservation.ts) lê a Reserva dentro de withProjectWrite. (`apps/cli/src/app/edit-reservation.ts`)
   - **Contexto:** A Reserva decide se uma revisão pode ser gravada.
   - **Consequências:** Ler fora do mutex permite gravar revisão com Reserva já transferida.
4. **Decisão:** sinal (apps/cli/src/app/edit-reservation.ts) renova a Reserva da aba mesmo expirada; a rota de heartbeat recupera em silêncio quando não há arquivo e, se outra aba chegou antes, obter() conserva o conflito. (`apps/cli/src/app/edit-reservation.ts`)
   - **Contexto:** Notebooks suspensos param o heartbeat e a Reserva expira.
   - **Consequências:** Recusar a renovação faz o usuário perder a edição ao acordar a máquina.
5. **Decisão:** O heartbeat em apps/cli/src/app/edit-reservation.ts tenta sinal() e, sem arquivo, obter(); se outra aba chegou antes, responde conflito. (`apps/cli/src/app/edit-reservation.ts`)
   - **Contexto:** A aba volta de suspensão e o arquivo da Reserva pode ter sumido ou ser de outra aba.
   - **Consequências:** Usar assumir() aqui roubaria a Reserva de outra aba.
6. **Decisão:** O portão de alterações em apps/cli/src/app/edit-reservation.ts deixa passar requisição sem tabId quando não há Reserva; com Reserva de outra aba, responde conflito. (`apps/cli/src/app/edit-reservation.ts`)
   - **Contexto:** Scripts, curl e MCP não têm aba nem heartbeat.
   - **Consequências:** Liberar clientes sem aba sempre contorna o portão; bloqueá-los sempre quebra automações.

## heavy-work-queue

### 0005.3 Fila de trabalho pesado global, cache por Projeto

1. **Decisão:** O coordinator global fica em `~/.decupa/queue` (`createHeavyCoordinator`, heavy-work.ts); o cache de fala continua em `<projeto>/.decupa/coordinator`. (`apps/cli/src/app/global-queue.test.ts`)
   - **Contexto:** Vários Projetos e processos locais disputam CPU/GPU, mas o cache de transcrição pertence ao conteúdo de cada Projeto.
   - **Consequências:** Unir os dois diretórios misturaria cache e slots; a fila global não deve memorizar tarefas.
2. **Decisão:** `createHeavyCoordinator` (heavy-work.ts) usa `<home>/.decupa/queue`, fora do Projeto, para CLI e MCP compartilharem slots; o diretório não pode coincidir com o cache de um Projeto na home. (`apps/cli/src/app/heavy-work.ts`)
   - **Contexto:** Vários Projetos e processos locais disputam CPU/GPU, mas o cache de transcrição pertence ao conteúdo de cada Projeto.
   - **Consequências:** Coincidir os diretórios mistura slots com cache de transcrição.

### 0005.4 Fila global não memoriza tarefas concluídas

- **Onde:** `apps/cli/src/app/global-queue.test.ts`
- **Contexto:** O coordinator antigo guardava tarefas concluídas, criando cache persistente fora do Projeto.
- **Decisão:** A fila global (heavy-work.ts) só controla slots; não grava `tasks/` e repetir um export renderiza de novo.
- **Consequências:** Reintroduzir memorização global criaria cache fora do Projeto e resultados obsoletos.

### 0005.5 Prioridade interativa para renders do editor

- **Onde:** `apps/cli/src/app/heavy-work.ts`
- **Contexto:** Prévias pedidas no editor têm alguém esperando; análises em lote não.
- **Decisão:** `runHeavy` (heavy-work.ts) usa `interactive` para stage `rendering` e `batch` para o resto, salvo prioridade explícita.
- **Consequências:** Inverter faz o editor esperar análises longas.

## jobs

### 0005.6 Id estável para o job da Limpeza

- **Onde:** `apps/cli/src/app/jobs.ts`
- **Contexto:** O runtime de um Projeto pode ser descarregado e recarregado; a interface acompanha o job pelo id.
- **Decisão:** `stableCleanupJobId` (jobs.ts) deriva o id do SHA-256 do workDir resolvido.
- **Consequências:** Usar randomUUID quebra o acompanhamento após descarregar o runtime.

### 0005.7 Estado de job terminal e cancelamento

1. **Decisão:** `JobStore` (jobs.ts) guarda controllers num Map separado e expõe só `signal(id)`. (`apps/cli/src/app/jobs.ts`)
   - **Contexto:** O job é serializado no GET; o controller não é dado de apresentação.
   - **Consequências:** Guardar o controller no job o vazaria na resposta HTTP.
2. **Decisão:** `JobStore.mutate` (jobs.ts) ignora mudanças em estado terminal, salvo `force`. (`apps/cli/src/app/jobs.ts`)
   - **Contexto:** Etapas concorrentes podem terminar depois de um erro ou cancelamento.
   - **Consequências:** Sem a guarda, uma etapa tardia apaga o erro da tela.
3. **Decisão:** `JobStore.setStage` (jobs.ts) zera `progress` a cada troca de estágio. (`apps/cli/src/app/jobs.ts`)
   - **Contexto:** O progresso é a última linha de stdout da etapa (ex.: WhisperX).
   - **Consequências:** Carregar o progresso adiante mostra informação de uma etapa já encerrada.
4. **Decisão:** `JobStore.fail` (jobs.ts) não sobrescreve um job `cancelled`. (`apps/cli/src/app/jobs.ts`)
   - **Contexto:** Cancelar mata o processo, o que faz a etapa falhar com SIGTERM.
   - **Consequências:** Sem isso, quem cancelou vê 'erro: SIGTERM'.

## media-drive-import

### 0005.8 Nome vindo do Drive é higienizado

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** Nomes do Drive podem ter barras e caracteres de controle.
- **Decisão:** `sanitizeDriveName` (media-runtime.ts) troca barras, remove controles, corta em 255 e cai em 'drive-import'.
- **Consequências:** Recusar travaria importações legítimas.

### 0005.9 Importação do Drive com retomada e lock breve

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** O download do Drive é longo e precisa ser cancelável a qualquer momento.
- **Decisão:** Em media-runtime.ts o progresso é persistido a cada `DRIVE_PROGRESS_BYTES` sob lock breve; DELETE interrompe o download sem esperar.
- **Consequências:** Segurar o lock durante o download bloqueia cancelamento.

### 0005.10 Política de retentativa da importação do Drive

1. **Decisão:** `startDriveImport` (media-runtime.ts) retoma por Range; queda transitória é repetida após `DRIVE_RETRY_DELAYS_MS` (2/10/30 s); 4xx e falhas locais vão direto para failed; 422 e 416 descartam o parcial. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Quedas de rede são comuns; 4xx do Drive não melhoram com retry.
   - **Consequências:** Repetir 4xx desperdiça tempo; não repetir quedas transitórias força o usuário a reenviar.
2. **Decisão:** `transferring` (media-runtime.ts) fica true só durante pedido/leitura do Drive. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Só falhas da transferência devem gerar retry automático.
   - **Consequências:** Ampliar o escopo faz falhas locais serem repetidas indevidamente.
3. **Decisão:** Com parcial completo, media-runtime.ts não pede nada ao Drive. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O Drive responde 416 a um Range que começa no total.
   - **Consequências:** Pedir Range com parcial completo falha com 416 e descarta o parcial.
4. **Decisão:** `startDriveImport` (media-runtime.ts) repete do offset gravado enquanto houver atrasos em `driveRetryDelays`; 4xx não se repete. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Quedas de rede são comuns; 4xx do Drive não melhoram com retry.
   - **Consequências:** Repetir recusas ou nunca repetir quedas degradam a importação.
5. **Decisão:** O timer de retry é criado após `task` terminar e o próximo início relê o estado (media-runtime.ts). (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Retry explícito ou cancelamento podem ocorrer no intervalo.
   - **Consequências:** Agendar antes cria importações duplicadas.
6. **Decisão:** A consulta só chama `startDriveImport` se não houver retry em `driveRetries` (media-runtime.ts). (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Consultas frequentes da UI não devem furar o backoff.
   - **Consequências:** Furar o backoff martela o Drive.

### 0005.11 Cancelamento do Drive só remove o parcial

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** O Drive não tem cópia remota a apagar.
- **Decisão:** `cleanExpired` (media-runtime.ts) conclui cancelamentos do Drive removendo o parcial, inclusive no boot.
- **Consequências:** Esperar rede para cancelar Drive deixaria parciais órfãos.

### 0005.12 Pasta do Drive expandida no cliente

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** Cada mídia precisa de envio retomável próprio.
- **Decisão:** `POST /api/uploads/from-drive/list` (media-runtime.ts) só lista arquivos; a gaveta cria um item/envio por mídia.
- **Consequências:** Criar envios no servidor ao listar geraria envios órfãos.

## media-runtime

### 0005.13 Admissão do acervo por processo

1. **Decisão:** media-runtime.ts compartilha cotas, locks e workers por raiz dentro do PID (`rootAdmissions`); não há lock entre processos. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Envios e importações disputam disco; o deployment roda um único `serve` por raiz.
   - **Consequências:** Dois processos na mesma raiz não coordenam cotas; um lock entre processos exige outro mecanismo.
2. **Decisão:** `rootAdmissions` (media-runtime.ts) faz instâncias herdarem cotas, locks e workers; só a primeira depois do último close reconcilia reservas. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Várias instâncias de runtime podem existir no mesmo PID para a mesma raiz.
   - **Consequências:** Reconciliar com owners vivos zera o ledger e permite overbooking do disco.
3. **Decisão:** No boot (media-runtime.ts), sob o lock de capacidade, as reservas são reconciliadas a partir do estado persistido antes de abrir streams. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Após uma queda, reservas/slots marcados como ativos são lixo.
   - **Consequências:** Confiar em reservas antigas bloqueia o disco indefinidamente.
4. **Decisão:** A reconciliação de reservas (media-runtime.ts) só roda quando `shared.users === 0`. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Outra instância viva no mesmo PID já tem reservas e workers.
   - **Consequências:** Reconciliar com owners vivos zera o ledger e permite overbooking.

### 0005.14 Contabilidade de espaço por reserva

1. **Decisão:** `UploadState.reserva` representa só o compromisso de bytes futuros; bytes já escritos são contados pelo statfs. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O espaço livre vem do statfs, que já desconta bytes escritos.
   - **Consequências:** Contar bytes escritos na reserva desconta o mesmo espaço duas vezes.
2. **Decisão:** `resetPartial` (media-runtime.ts) trunca/remove sob a mesma exclusão mútua da admissão, inclusive quando o Drive ignora Range. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Encolher um parcial aumenta bavail e também a obrigação futura.
   - **Consequências:** Truncar fora do lock mistura o tamanho antigo com o espaço livre novo e superestima o disco.
3. **Decisão:** media-runtime.ts chama `resetPartial(id, 0, ..., true)` antes de conferir espaço para a nova cópia. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** A importação do R2 recomeça do objeto íntegro.
   - **Consequências:** Sem reset, o espaço do parcial antigo é contado em dobro.

### 0005.15 Escrita completa de buffers

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** `FileHandle.write` pode gravar menos bytes que o pedido.
- **Decisão:** `writeBufferFully` (write-buffer-fully.ts) repete até gravar tudo e falha se uma escrita não avançar. Uploads e a gravação do MP3 de isolamento usam a mesma primitiva.
- **Consequências:** Usar write direto pode corromper o parcial silenciosamente.

### 0005.16 Acervo em runtime global

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** Envio de Mídia não envolve Projeto nem Reserva de Edição.
- **Decisão:** `createMediaRuntime` (media-runtime.ts) roda separado dos runtimes de Projeto.
- **Consequências:** Acoplar ao Projeto exigiria reserva de edição para enviar mídia.

### 0005.17 Hash incremental só vale para bytes vistos

1. **Decisão:** O Map `hashes` (media-runtime.ts) é descartado quando não corresponde ao parcial; nesses casos o hash é recalculado do disco. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Outro processo ou runtime pode gravar partes do mesmo envio.
   - **Consequências:** Reaproveitar o hash publicaria a Mídia com id que não é o SHA-256 do arquivo.
2. **Decisão:** media-runtime.ts remove o hash do Map após `digest`; nova tentativa recalcula do parcial. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** `Hash.digest` finaliza o objeto de hash do Node.
   - **Consequências:** Reutilizar um hash finalizado lança erro.
3. **Decisão:** Se `writeState` falha, media-runtime.ts descarta o hash e trunca o parcial de volta ao offset persistido, sob o lock de capacidade. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O parcial pode ter bytes que o estado persistido não registra.
   - **Consequências:** Manter o hash representaria bytes invisíveis e publicaria SHA errado.

### 0005.18 Reserva nova sem órfãs

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** Reservar espaço antes de HEAD/Complete/sign pode falhar depois.
- **Decisão:** `withNewReservation` (media-runtime.ts) roda sob o lock do envio e desfaz a reserva se o callback falhar e ela não existia antes.
- **Consequências:** Chamar fora do lock ou sem rollback deixa reservas órfãs permanentes.

### 0005.19 Espera por disco fora das cotas

1. **Decisão:** `waitForReservation` (media-runtime.ts) tenta reservar a cada 1 s, mantendo o envio persistido e cancelável sem timers pendentes. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Outro consumidor pode ocupar o disco enquanto um envio espera.
   - **Consequências:** Falhar de imediato perderia envios por falta momentânea de disco.
2. **Decisão:** Em media-runtime.ts, `waitForReservation` roda antes de `queues[etapa].acquire`. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Um envio grande pode esperar muito por disco.
   - **Consequências:** Segurar a cota esperando disco faria deadlock: quem liberaria espaço não roda.
3. **Decisão:** Após `acquire`, media-runtime.ts chama `reserve` de novo sob o lock e devolve o slot se falhar. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O disco pode mudar enquanto se espera pela cota.
   - **Consequências:** Sem revalidar, um envio admitido pode lotar o disco.

### 0005.20 Publicação do acervo e recuperação

1. **Decisão:** `readCompletion` (media-runtime.ts) só aceita o recibo se o arquivo do acervo existir; caso contrário, recupera pelo parcial. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O registro de conclusão é escrito antes do rename para o acervo.
   - **Consequências:** Aceitar o recibo sem arquivo perderia a Mídia.
2. **Decisão:** Na deduplicação (media-runtime.ts), metadado inválido é regravado com os dados da tentativa atual. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** O arquivo publicado é a fonte deduplicada; o metadado pode estar ausente ou inválido.
   - **Consequências:** Recusar deixaria uma Mídia válida inacessível.
3. **Decisão:** media-runtime.ts grava metadado e recibo antes de `rename` para o acervo. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Uma falha no meio da publicação não pode deixar Mídia sem registro.
   - **Consequências:** Inverter a ordem deixa Mídia deduplicável sem registro.

### 0005.21 Validação fora do lock do envio

1. **Decisão:** Em media-runtime.ts a validação roda fora de `withUploadLock`; o sinal e o estado são rechecados na publicação. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** ffprobe pode demorar; GET e DELETE do envio precisam responder.
   - **Consequências:** Rodar sob o lock bloqueia consulta e cancelamento durante a validação.
2. **Decisão:** `startLocalValidation` é chamado fora do lock do envio (media-runtime.ts). (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** GET e DELETE devem atender enquanto o parcial completo espera cota.
   - **Consequências:** Segurar o lock bloqueia consulta e cancelamento.

### 0005.22 Drenar o corpo do PUT antes de responder

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** O Node precisa consumir o corpo da requisição para reaproveitar a conexão e evitar buffer.
- **Decisão:** O handler de partes (media-runtime.ts) drena `req` antes de responder em repetição, reenvio ou conflito.
- **Consequências:** Responder sem drenar trava/derruba a conexão do cliente.

### 0005.23 Recibos de conclusão e limpeza remota

1. **Decisão:** `cleanRemote` (media-runtime.ts) só apaga o objeto remoto após conferir o arquivo local; o recibo precede o rename e nunca expira com exclusão pendente. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Uma indisponibilidade do R2 pode durar dias.
   - **Consequências:** Expirar o recibo deixa lixo no R2 ou perde a referência.
2. **Decisão:** No catch dos imports (media-runtime.ts), se `readCompletion` existe, o envio é limpo como concluído. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Uma falha pode ocorrer depois de a Mídia ser publicada.
   - **Consequências:** Tratar como falha apagaria uma Mídia já publicada.

### 0005.24 Só a publicação ocupa o lock

- **Onde:** `apps/cli/src/app/media-runtime.ts`
- **Contexto:** DELETE precisa conseguir persistir `canceling` durante downloads longos.
- **Decisão:** Imports do R2 e do Drive (media-runtime.ts) baixam fora do lock e só pegam `withUploadLock` para publicar, rechecando fase e sinal.
- **Consequências:** Baixar sob lock bloqueia cancelamento.

### 0005.25 Recuperação de multipart concluído no R2

1. **Decisão:** A consulta do envio (media-runtime.ts) faz HEAD no objeto e, se existir, passa a `importing`. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** A queda pode ocorrer entre `CompleteMultipartUpload` e `writeState`.
   - **Consequências:** Sem o HEAD, envios concluídos no R2 ficam presos em uploading.
2. **Decisão:** `cleanExpired` (media-runtime.ts) faz HEAD de envios R2 em uploading e inicia a importação se o objeto existe. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** A aba pode nunca mais consultar um envio concluído no R2.
   - **Consequências:** Sem isso, objetos completos ficam órfãos.
3. **Decisão:** Na expiração (media-runtime.ts), envio R2 com objeto existente vira `importing` em vez de ser apagado. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Um objeto completo no R2 pode ainda não ter sido importado.
   - **Consequências:** Apagar perde mídia já enviada.
4. **Decisão:** A conclusão (media-runtime.ts) faz HEAD antes de Complete e depois dele. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** A resposta do R2 ao CompleteMultipartUpload pode se perder.
   - **Consequências:** Sem HEAD, repetir Complete falha para upload já concluído.

### 0005.26 Expiração de envios

1. **Decisão:** `cleanExpired` (media-runtime.ts) usa TTL de falha (168 h) para fases failed e TTL normal (24 h) para o resto. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Envios falhos esperam retry explícito do usuário.
   - **Consequências:** TTL único apagaria falhas antes do usuário ver.
2. **Decisão:** A remoção de envio expirado em `cleanExpired` (media-runtime.ts) roda sob `withUploadLock` e reconfere a expiração. (`apps/cli/src/app/media-runtime.ts`)
   - **Contexto:** Uma parte pode estar chegando no momento da expiração.
   - **Consequências:** Apagar fora do lock remove a pasta no meio de uma escrita.

## project-cleanup

### 0005.27 Limpeza nunca segue symlink para fora do Projeto

- **Onde:** `apps/cli/src/app/project-cleanup.ts`
- **Contexto:** A limpeza apaga arquivos; um link poderia apontar para fora do Projeto.
- **Decisão:** `safePath` (project-cleanup.ts) exige que todos os ancestrais sejam reais (sem symlink) e dentro do Projeto.
- **Consequências:** Seguir links permite apagar arquivos alheios.

### 0005.28 Acervo nunca entra na limpeza

- **Onde:** `apps/cli/src/app/project-cleanup.ts`
- **Contexto:** Mídias do acervo podem servir a outros Projetos ou a nenhum.
- **Decisão:** `isLibraryPath` (project-cleanup.ts) é o ponto único que exclui `<ledger.root>/pool`.
- **Consequências:** Duplicar a regra ou removê-la apaga mídia compartilhada.

### 0005.29 Plano de limpeza só após reconciliar o ledger

- **Onde:** `apps/cli/src/app/project-cleanup.ts`
- **Contexto:** Um close cancelado pode restaurar snapshot obsoleto do ledger.
- **Decisão:** `planProjectCleanup` (project-cleanup.ts) chama `ledger.reconcile()` antes de montar o plano sob o lock.
- **Consequências:** Planejar sobre snapshot obsoleto apaga recursos ainda referenciados.

### 0005.30 Recuperação de transação de limpeza idempotente

1. **Decisão:** A recuperação (project-cleanup.ts) relê o journal após os locks e sai se ele sumiu. (`apps/cli/src/app/project-cleanup.ts`)
   - **Contexto:** Outro boot pode concluir a transação enquanto se aguardam os locks.
   - **Consequências:** Sem a releitura a transação é reaplicada.
2. **Decisão:** Em `confirm` (project-cleanup.ts), falha do `recover` é engolida e o erro original relançado; o journal mantém os recursos protegidos até a reconciliação do boot. (`apps/cli/src/app/project-cleanup.ts`)
   - **Contexto:** O rollback em processo pode falhar.
   - **Consequências:** Apagar o journal ou mascarar o erro original perde recursos.

## project-source-import

### 0005.31 Importação de fonte entre Projetos

1. **Decisão:** `owningProject` (project-source-import.ts) só sobe pelos ancestrais procurando project.json. (`apps/cli/src/app/project-source-import.ts`)
   - **Contexto:** A busca do Projeto dono não deve listar arquivos irmãos.
   - **Consequências:** Varrer irmãos expõe/perde desempenho em pastas grandes.
2. **Decisão:** `withProjectSourceImports` (project-source-import.ts) copia a fonte para `imports/` do Projeto. (`apps/cli/src/app/project-source-import.ts`)
   - **Contexto:** Uma fonte de outro ledger pode desaparecer.
   - **Consequências:** Referenciar o original deixa a fonte offline quando a origem sai.
3. **Decisão:** `withProjectSourceImports` cria o destino com `open(..., "wx")` antes de copiar. (`apps/cli/src/app/project-source-import.ts`)
   - **Contexto:** Limpar uma cópia parcial não pode apagar arquivo alheio.
   - **Consequências:** Sem o placeholder exclusivo o rollback pode apagar arquivo de outro.
4. **Decisão:** O rollback consulta `committedPaths` e só remove cópias não publicadas. (`apps/cli/src/app/project-source-import.ts`)
   - **Contexto:** Uma falha depois do rename de project.json pode já ter publicado a fonte.
   - **Consequências:** Remover tudo apaga fontes referenciadas.

## r2-staging

### 0005.32 Adaptador R2 só acessa o storage

- **Onde:** `apps/cli/src/app/r2-staging.ts`
- **Contexto:** Identidade, validação e recibos precisam de uma única fonte de verdade.
- **Decisão:** `R2Staging` (r2-staging.ts) só cria, assina, lista, conclui, lê e apaga objetos; o media-runtime mantém o resto.
- **Consequências:** Mover regras para o adaptador duplica validação.

### 0005.33 Checksums AWS só quando exigidos

- **Onde:** `apps/cli/src/app/r2-staging.ts`
- **Contexto:** O R2 não suporta os checksums opcionais que o SDK AWS v3 passou a calcular por padrão.
- **Decisão:** `createR2Staging` (r2-staging.ts) usa `requestChecksumCalculation`/`responseChecksumValidation: "WHEN_REQUIRED"`.
- **Consequências:** Voltar ao padrão quebra uploads no R2.

## resource-ledger

### 0005.34 Falha pós-commit não vira falha editorial

- **Onde:** `apps/cli/src/app/project-source-import.ts`
- **Contexto:** O commit editorial (project.json) é durável; manutenção posterior (índice do ledger, liberação de reservas) pode falhar.
- **Decisão:** `safeSyncProject`, `withProjectResourcePublication` (resource-ledger.ts) e `withProjectSourceImports` (project-source-import.ts) marcam o ledger como incompleto ou ignoram a falha de manutenção em vez de falhar a publicação; a limpeza falha fechada enquanto o ledger estiver incompleto.
- **Consequências:** Propagar a falha faria o usuário refazer uma edição já salva; ignorar sem marcar incompleto permitiria limpeza com índice errado.

### 0005.35 Limpeza falha fechada sem ledger completo

- **Onde:** `apps/cli/src/app/resource-ledger.ts`
- **Contexto:** A ausência ou falha do índice derivado não pode ser lida como ausência de detentores.
- **Decisão:** `ResourceLedger.references` (resource-ledger.ts) lança se houver reconciliação pendente, problemas ou limpeza interrompida; sem `references.json`, lê os owners duráveis.
- **Consequências:** Tratar índice ausente como vazio apaga mídia em uso.

### 0005.36 Marca de reconciliação pendente por boot

- **Onde:** `apps/cli/src/app/resource-ledger.ts`
- **Contexto:** Vários boots/escopos podem marcar o ledger como pendente.
- **Decisão:** `cancelPendingReconciliation` (resource-ledger.ts) só desfaz a própria marca, restaurando a anterior; nunca apaga erros nem marcas de outro boot.
- **Consequências:** Apagar marcas alheias libera a limpeza com ledger incompleto.

### 0005.37 Ordem de locks do ledger

1. **Decisão:** `withPublicationLock` (resource-ledger.ts) é sempre adquirido antes do `references.lock`/serial do ledger. (`apps/cli/src/app/resource-ledger.ts`)
   - **Contexto:** Publicação editorial e limpeza competem pelos mesmos recursos.
   - **Consequências:** Inverter a ordem causa deadlock.
2. **Decisão:** `withCleanupLock` (resource-ledger.ts) usa o mesmo `serial(this.root)`. (`apps/cli/src/app/resource-ledger.ts`)
   - **Contexto:** Confirmação de limpeza e register/sync/reconcile alteram o mesmo índice.
   - **Consequências:** Locks separados permitem corrida entre limpeza e registro.

### 0005.38 release não apaga mídia

- **Onde:** `apps/cli/src/app/resource-ledger.ts`
- **Contexto:** Liberar um detentor não decide se a mídia pode sair.
- **Decisão:** `ResourceLedger.release` (resource-ledger.ts) remove só o owner; mídia e derivados ficam para a limpeza.
- **Consequências:** Apagar mídia no release perde arquivos ainda referenciados.

### 0005.39 Reconciliação por escopo

1. **Decisão:** `reconcile` (resource-ledger.ts) conclui só a própria marca pendente quando não há índice, owners nem Projetos, sem limpar erros nem publicar snapshot. (`apps/cli/src/app/resource-ledger.ts`)
   - **Contexto:** Um Hub vazio não precisa criar metadados.
   - **Consequências:** Publicar snapshot vazio apagaria detentores de outros escopos.
2. **Decisão:** `reconcile` (resource-ledger.ts) mantém entradas e problemas fora do escopo atual. (`apps/cli/src/app/resource-ledger.ts`)
   - **Contexto:** Vários Hubs/Projetos compartilham a raiz do ledger.
   - **Consequências:** Substituir tudo apaga detentores de outros Hubs.
3. **Decisão:** `reconcile` (resource-ledger.ts) usa `mapDisk` com concorrência limitada e uma leitura por pasta. (`apps/cli/src/app/resource-ledger.ts`)
   - **Contexto:** A Raiz pode conter muitas pastas que não são Projetos.
   - **Consequências:** Sem limite o boot satura o disco.

### 0005.40 Bindings de Projeto governados pela raiz do Hub

- **Onde:** `apps/cli/src/app/resource-ledger.ts`
- **Contexto:** Projetos criados antes do boot podem ter binding local provisório.
- **Decisão:** Ao abrir o ledger com `projectsRoot` (resource-ledger.ts), bindings de Projetos filhos passam à raiz do Hub antes da reconciliação.
- **Consequências:** Manter o binding provisório divide o índice em dois ledgers.

### 0005.41 Reconciliação do ledger roda adiada após o boot

- **Onde:** `apps/cli/src/app/resource-ledger.ts`
- **Contexto:** O boot precisa estabelecer bindings e escutar sem fazer I/O de descoberta.
- **Decisão:** Com `deferReconciliation`, o ledger (resource-ledger.ts) marca reconciliação pendente; até concluir, a limpeza falha fechada.
- **Consequências:** Liberar a limpeza antes apaga mídia com índice incompleto.

## storage-space

### 0005.42 Uma exclusão de capacidade para todo o volume

- **Onde:** `apps/cli/src/app/space.ts`
- **Contexto:** Pool, Projetos e .tmp podem ser diretórios diferentes do mesmo volume e competem pelo mesmo espaço livre.
- **Decisão:** `withCapacityLock` (apps/cli/src/app/space.ts) serializa todos os consumidores numa fila única `capacityTurn`.
- **Consequências:** Locks por diretório permitem reservas concorrentes que juntas estouram o disco.

### 0005.43 Abater reservas antes de ler statfs

- **Onde:** `apps/cli/src/app/space.ts`
- **Contexto:** A materialização já reduz `bavail`; ler antes conta o espaço duas vezes ou de menos.
- **Decisão:** `assertClaims` coleta as reservas antes de medir o disco via statfs.
- **Consequências:** Inverter a ordem aceita reservas que não cabem.

### 0005.44 Tamanho contado uma vez por inode

- **Onde:** `apps/cli/src/app/space.ts`
- **Contexto:** pool/ e exports/ compartilham arquivos por hardlink.
- **Decisão:** `uniqueFileBytes` soma `size` uma vez por `dev:ino`.
- **Consequências:** Contar por caminho superestima o uso e recusa reservas válidas.

## test-harness

### 0005.45 Timeouts de teste dimensionados para o runner Windows

- **Onde:** `apps/cli/src/app/heavy-work.test.ts`
- **Contexto:** No runner Windows dois coordinators em arquivo passam de 500 ms.
- **Decisão:** heavy-work.test.ts usa 10 s como limite para detectar um travamento infinito.
- **Consequências:** Baixar o valor torna o teste intermitente no Windows.

### 0005.46 Testes que dependem de chmod pulam no Windows

- **Onde:** `apps/cli/src/app/media-upload.test.ts`
- **Contexto:** O Windows não aplica permissão somente leitura a diretórios via chmod.
- **Decisão:** Testes de falha de gravação em media-upload.test.ts usam `it.skipIf(process.platform === "win32")`.
- **Consequências:** Rodar no Windows daria falso negativo.

### 0005.47 Erro de I/O real exige timers reais

- **Onde:** `apps/cli/src/app/media-upload.test.ts`
- **Contexto:** Erros de `readdir` chegam pelo disco, não pela fila de microtarefas, e o relógio falso não os avança.
- **Decisão:** media-upload.test.ts troca para `vi.useRealTimers()` antes de `vi.waitFor`.
- **Consequências:** Manter timers falsos faz o teste travar ou falhar intermitentemente.

### 0005.48 Handlers de promise anexados imediatamente

- **Onde:** `apps/cli/src/app/r2-staging.test.ts`
- **Contexto:** Uma promise rejeitada sem handler dispara unhandled rejection no Node/Vitest.
- **Decisão:** r2-staging.test.ts anexa `.then(..., ...)` antes de abortar.
- **Consequências:** Anexar depois quebra a suíte com rejeição não tratada.
