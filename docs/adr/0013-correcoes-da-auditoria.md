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
