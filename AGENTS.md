# Decupa — guia do agente

Decupa é um editor local de vídeo (transcrição PT-BR, cortes e montagem) em monorepo pnpm que roda direto em TypeScript com `node --experimental-strip-types`: não existe etapa de build.

## Comandos

- Instalar: `pnpm install --frozen-lockfile` (Node >= 22.12; pnpm 10.32.1 fixado em `packageManager`).
- Verificar tudo: `pnpm verify` — lint, typecheck, smoke e testes, na ordem do CI.
- Testar: `pnpm test` (vitest; um arquivo: `pnpm test caminho/do/arquivo.test.ts`).

## Onde fica o quê

- `apps/cli/` — CLI e servidor; `pnpm decupa` abre o CLI.
- `packages/*/` — 13 pacotes de domínio (core, triage, transcript, media, queue e outros).
- `services/speech/`, `services/vision/` — sidecars em Python.
- `scripts/` — setup, start, render e provas; `e2e/` — testes Playwright (`pnpm e2e`, fora do `verify`).
- `docs/adr/` — decisões de arquitetura; `docs/plataformas-suportadas.md` — política de CI e plataformas.
- `.github/workflows/ci.yml` e `ci-suite.yml` — o que o CI roda a cada PR.

## Não leia

- `docs/superpowers/` (1,6 MB de planos e evidências históricas) e `docs/redesign-telas/` (2,3 MB, quase tudo PNG).
- `pnpm-lock.yaml`, `node_modules/`, `work/`, `tests/fixtures/generated/`, `services/*/.venv/`.
