# ADR 0013: Correções da auditoria do servidor

- **Status:** Aceito
- **Data:** 2026-11-25
- **Origem:** auditoria somente leitura do servidor; cada seção registra uma decisão não óbvia de uma correção.

## Travas

### 0013.1 Trava do projeto e do export guarda pid e sessão do processo

- **Onde:** `apps/cli/src/app/storage-lock.ts` (`lockOwnerAlive`), usado por `apps/cli/src/app/assembly/store.ts` e `apps/cli/src/app/assembly/export.ts`
- **Contexto:** Com `init: true` no compose, o node volta depois de um reinício com o mesmo PID. Uma trava que só guardava o PID parecia viva para sempre e o projeto parava de salvar.
- **Decisão:** A trava grava `pid:PROCESS_SESSION`. Com o nosso PID, só vale se a sessão for a deste processo; o formato antigo (só PID) com o nosso PID conta como velho. Com outro PID, `EPERM` conta como vivo, como em `withStorageLock`.
- **Consequências:** Uma trava de versão anterior com o nosso PID é descartada no primeiro salvamento depois da atualização, que é o que se quer depois de um reinício.

## Credenciais

### 0013.2 Credenciais regravadas por temporário e rename, menos no Windows

- **Onde:** `packages/triage/src/credentials.ts` (`writeCredentials`), `packages/cache/src/index.ts` (`PublishOptions.mode`)
- **Contexto:** Abrir o arquivo com `"w"` esvazia as chaves antes de escrever; se o processo morre no meio, `readCredentials` lança "ilegíveis" e o servidor não sobe.
- **Decisão:** Fora do Windows, `publishAtomic` grava um temporário já criado com modo 0600 e faz rename; `PublishOptions.mode` existe para isso. No Windows continua a escrita no lugar, porque a ACL restrita é aplicada ao arquivo de destino antes da chave entrar, e um rename trocaria o arquivo por um com a ACL herdada da pasta.
- **Consequências:** No servidor (Linux, Docker) a regravação nunca deixa o arquivo vazio. No Windows o risco de truncar continua; o servidor não roda lá.

## Preparação

### 0013.3 Durante a preparação, quem chamaria begin responde 409

- **Onde:** `apps/cli/src/app/assembly/routes.ts` (`assertNoPreparation`, chamada por `begin`, `beginPreview`, `prepare`/`adjust` e `source-role`)
- **Contexto:** `begin()` aborta o controller compartilhado e `beginPreview()` incrementa `opGen`. Um segundo "Preparar" com pedido, "Ajustar", `speech-proposal`, `propose`, `analyze`, `source-role` ou `preview` matava a preparação paga, que rodava de novo e cobrava de novo.
- **Decisão:** A guarda fica dentro de `begin` e `beginPreview`, então toda rota que os chama responde 409 enquanto `preparationSignal` estiver ativo, com ou sem pedido. `prepare`/`adjust` chama a guarda antes de agendar o trabalho. `source-role` chama no início, porque grava o papel antes de analisar e responderia 409 com o projeto já alterado. Se uma preparação começar enquanto o papel é gravado, `source-role` responde 200 com o papel salvo e não inicia a análise, que fica para a própria preparação ou para um "Analisar" depois. Em `speech-proposal`, `begin` vem antes de marcar `speechProposalInFlight`, para um 409 não deixar a marca presa. Cancelar continua sendo o caminho para trocar de ação.
- **Consequências:** A prévia automática da página também recebe 409 enquanto a preparação roda.

## Limpeza

### 0013.4 MP4 da limpeza renderizado à parte e trocado por rename

- **Onde:** `apps/cli/src/app/cleanup/routes.ts` (export `mp4`)
- **Contexto:** O render escrevia direto em `workDir/corte.mp4` e o ffmpeg trunca o arquivo ao começar. Render que falhava ou era cancelado apagava o MP4 bom, e um download durante o render recebia arquivo pela metade.
- **Decisão:** O render escreve em `exportDir/corte.mp4` (a pasta temporária que já existia) e, só depois do sucesso, `rename` troca o `corte.mp4` do trabalho. O rename fica dentro da mesma fila serial do render, para dois exports seguidos não trocarem fora de ordem.
- **Consequências:** Durante o render o download serve o MP4 anterior, inteiro. Um download já aberto continua lendo o arquivo antigo até o fim.
