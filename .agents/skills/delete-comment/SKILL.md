---
name: delete-comment
description: Audita os comentários de código do decupa, classifica cada um (tautologia, desculpa, obsoleto, registro de decisão), apaga, move decisões para docs/adr, abre issue para cada gambiarra e aperta o baseline da regra decupa/no-comments. Use quando pedirem /delete-comment, para limpar comentários de um trecho do código ou quando o lint acusar decupa/no-comments.
---

# /delete-comment

O decupa não aceita comentários no código. A regra `decupa/no-comments` (em `scripts/lint/decupa-plugin.mjs`, ligada no `.oxlintrc.json`) barra qualquer comentário novo. Os que ainda existem estão contados por arquivo em `scripts/lint/comments-baseline.json`, e esse número só desce.

Diretivas de ferramenta não contam como comentário e ficam: `@ts-expect-error`, `@ts-ignore`, `oxlint-disable*`, `eslint-disable*`, `@vite-ignore`, `c8/v8/istanbul ignore`, `/// <reference>`, `sourceMappingURL` e shebang.

## Escopo

Sem argumento, o escopo é o repositório inteiro. Com caminhos (`/delete-comment apps/cli/src/app/assembly`), só eles.

## Passo a passo

1. **Inventário.** Na raiz do repo:

   ```bash
   node .agents/skills/delete-comment/scripts/inventory.mjs [caminhos...] > /tmp/comentarios.json
   ```

   Cada item é um comentário lógico (um bloco, ou uma sequência de `//` em linhas seguidas): `{ id, file, line, endLine, ownLine, text }`.

2. **Classificação.** Leia o código em volta de cada item e dê exatamente uma categoria:

   - **Tautologia**: repete o que o código, os nomes ou os tipos já dizem. Banners de seção, JSDoc que só reescreve a assinatura, narração da próxima linha, passos de teste narrados.
   - **Desculpa**: deixa uma implementação ruim passar. TODO, FIXME, HACK, "por enquanto", "provisório", "gambiarra", "workaround", `any`/cast/erro engolido/sleep mágico justificado em comentário. O problema é o código; o comentário é o álibi.
   - **Obsoleto**: cita código, arquivo, flag, PR, fase ou plano que não existe mais ou não bate com o código. Confirme com `rg` antes de afirmar. Código comentado é obsoleto.
   - **Registro de decisão**: documenta uma decisão importante e não óbvia que o código sozinho não conta: por que esta abordagem e não a óbvia, uma restrição externa (navegador, ffmpeg, API, SO), um invariante de que outro código depende, um número escolhido de propósito. Seja rígido: se apagar não faria alguém reintroduzir um bug ou reabrir a discussão, não é decisão.

   Com mais de ~300 itens, divida o inventário por diretório e classifique em paralelo (subagentes só de leitura), juntando o resultado num arquivo só.

3. **Ação por categoria.**

   - **Tautologia / Obsoleto**: apagar.
   - **Desculpa**: apagar e abrir uma issue no rastreador do projeto com o arquivo e o símbolo, o que está ruim, por que é um problema, como seria a correção e o comentário original citado. Junte numa issue só as desculpas que descrevem a mesma gambiarra.
   - **Registro de decisão**: apagar do código e mover para um ADR em `docs/adr/`. Antes de criar um ADR novo, veja se já existe um da mesma área e acrescente a decisão lá. Formato: `docs/adr/NNNN-area.md`, numeração seguida, com Contexto, Decisão e Consequências por decisão, citando arquivo e símbolo. Atualize o índice em `docs/adr/README.md`.

4. **Aplicar.** Monte um JSON com os itens a apagar (`[{ file, line, endLine }]`, todas as categorias depois de registrados ADRs e issues) e rode:

   ```bash
   node .agents/skills/delete-comment/scripts/apply.mjs /tmp/apagar.json
   ```

   O script apaga o comentário; se ele ocupava a linha inteira, apaga a linha e evita deixar duas linhas em branco seguidas.

5. **Travar o progresso.**

   ```bash
   pnpm lint:comments-ratchet
   ```

   Reescreve o baseline com as contagens atuais e falha se algum arquivo tiver mais comentários do que o baseline permite. O baseline nunca sobe: comentário novo se apaga, não se registra.

6. **Conferir.** `pnpm lint && pnpm typecheck && pnpm test`. A limpeza não pode mudar comportamento; se algum teste quebrar, o script apagou algo além do comentário.

7. **Estimativa.** Para medir o que ainda falta, some `endLine - line + 1` dos itens com `ownLine: true` no inventário: são as linhas que somem. Comentários no fim de uma linha de código não reduzem linhas.

## O que a regra diz no lint

- Arquivo fora do baseline: cada comentário vira um erro.
- Arquivo no baseline com mais comentários que o permitido: um erro no arquivo. Apague o comentário novo.
- Arquivo no baseline com menos comentários: um erro pedindo `pnpm lint:comments-ratchet`, para o progresso não se perder.
