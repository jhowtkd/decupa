---
name: delete-comment
description: Audita os comentários de código do decupa, classifica cada um (tautologia, desculpa, obsoleto, registro de decisão), apaga, move decisões para docs/adr, abre issue para cada gambiarra e aperta o baseline da regra decupa/no-comments. Use quando pedirem /delete-comment, para limpar comentários de um trecho do código ou quando o lint acusar decupa/no-comments.
---

# /delete-comment

Preserve as diretivas funcionais reconhecidas pela [regra de lint](../../../scripts/lint/decupa-plugin.mjs).

## Passo a passo

1. **Inventário.** Na raiz do repo:

   ```bash
   node .agents/skills/delete-comment/scripts/inventory.mjs > /tmp/comentarios.json
   ```

2. **Classificação.** Leia o código em volta de cada item e dê exatamente uma categoria:

   - **Tautologia**: repete o que o código, os nomes ou os tipos já dizem. Banners de seção, JSDoc que só reescreve a assinatura, narração da próxima linha, passos de teste narrados.
   - **Desculpa**: deixa uma implementação ruim passar. TODO, FIXME, HACK, "por enquanto", "provisório", "gambiarra", "workaround", `any`/cast/erro engolido/sleep mágico justificado em comentário. O problema é o código; o comentário é o álibi.
   - **Obsoleto**: cita código, arquivo, flag, PR, fase ou plano que não existe mais ou não bate com o código. Confirme com `rg` antes de afirmar. Código comentado é obsoleto.
   - **Registro de decisão**: documenta uma decisão importante e não óbvia que o código sozinho não conta: por que esta abordagem e não a óbvia, uma restrição externa (navegador, ffmpeg, API, SO), um invariante de que outro código depende, um número escolhido de propósito. Seja rígido: se apagar não faria alguém reintroduzir um bug ou reabrir a discussão, não é decisão.

   Com mais de ~300 itens, divida o inventário por diretório e classifique em paralelo (subagentes só de leitura), juntando o resultado num arquivo só.

3. **Ação por categoria.**

   - **Tautologia / Obsoleto**: apagar.
   - **Desculpa**: apagar e abrir uma issue no rastreador do projeto com o arquivo e o símbolo, o que está ruim, por que é um problema, como seria a correção e o comentário original citado. Junte numa issue só as desculpas que descrevem a mesma gambiarra.
   - **Registro de decisão**: preservar a justificativa e o símbolo no ADR da área antes de retirar o comentário. Prefira um ADR existente; se criar outro, atualize o [índice de decisões](../../../docs/adr/README.md).

4. **Aplicar.** Monte um JSON com os itens do inventário a apagar (todas as categorias, depois de registrar ADRs e issues) e rode:

   ```bash
   node .agents/skills/delete-comment/scripts/apply.mjs /tmp/apagar.json
   ```

5. **Travar o progresso.**

   ```bash
   pnpm lint:comments-ratchet
   ```

   Se uma ocorrência é nova, remova-a; não aumente o baseline para fazê-la passar.

6. **Conferir.** Execute a verificação do projeto e examine o diff. A limpeza não deve mudar comportamento.

7. **Estimativa.** Para contar linhas ocupadas só por comentários, some `endLine - line + 1` dos itens com `ownLine: true`. Não conte blocos com código antes ou depois na mesma linha.
