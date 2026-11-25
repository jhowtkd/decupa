# ADR 0001: Sem comentários no código

- **Status:** Aceito
- **Data:** 2026-11-25

## Contexto

O código acumulou 4.294 comentários em JS/TS (cerca de 6.340 linhas). A maioria repetia o que o código já dizia, citava PRs, tarefas e planos que não existem mais, ou servia de álibi para uma implementação provisória que depois se espalhava. Os poucos que registravam decisões importantes ficavam enterrados no meio do arquivo, sem lugar para serem achados ou revistos.

## Decisão

- O código não leva comentários. A regra `decupa/no-comments` (`scripts/lint/decupa-plugin.mjs`, ligada em `.oxlintrc.json`) faz o `pnpm lint` falhar em qualquer comentário novo.
- Diretivas de ferramenta continuam permitidas: `@ts-expect-error`, `@ts-ignore`, `oxlint-disable*`, `eslint-disable*`, `@vite-ignore`, `c8/v8/istanbul ignore`, `/// <reference>`, `sourceMappingURL` e shebang.
- Decisão importante e não óbvia vai para um ADR nesta pasta. Implementação provisória vira issue, não comentário.
- Comentários que sobrarem ficam registrados um a um (hash do texto, por arquivo) em `scripts/lint/comments-baseline.json`. A lista só encolhe: `pnpm lint:comments-ratchet` trava o progresso e recusa registrar comentário novo, inclusive um que substitua outro.
- A skill `/delete-comment` (`.agents/skills/delete-comment`) repete a auditoria quando for preciso.

## Consequências

- Os ADRs 0002 em diante foram gerados a partir dos registros de decisão que estavam em comentários. Cada item cita o arquivo de onde saiu, e o símbolo citado é o ponto de partida para quem mexer naquele código.
- Antes de mudar um comportamento listado aqui, atualize o ADR correspondente no mesmo PR.
