import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DIRECTIVE = /^\s*(@ts-(expect-error|ignore|nocheck|check)\b|(eslint|oxlint)-(disable|enable)|@vite-ignore\b|(c8|v8|istanbul) ignore\b|#\s*source(Mapping)?URL=)/;
const repoRoot = path.resolve(import.meta.dirname, "../..");
const baselinePath = path.join(import.meta.dirname, "comments-baseline.json");
const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : {};
const ignoreBaseline = process.env.DECUPA_COMMENTS_BASELINE === "off";

export function isDirective(comment) {
  return comment.type === "Shebang" || DIRECTIVE.test(comment.value.replace(/^\*+/, "")) || /^\/\s*<reference\b/.test(comment.value);
}

export function commentId(raw) {
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

const noComments = {
  meta: {
    type: "suggestion",
    docs: { description: "Proíbe comentários no código. Decisões vão para docs/adr, dívidas viram issue." },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const file = path.relative(repoRoot, context.filename).split(path.sep).join("/");
        const remaining = [...(ignoreBaseline ? [] : (baseline[file] ?? []))];
        for (const comment of context.sourceCode.getAllComments()) {
          if (isDirective(comment)) continue;
          const index = remaining.indexOf(commentId(context.sourceCode.text.slice(comment.range[0], comment.range[1])));
          if (index !== -1) {
            remaining.splice(index, 1);
            continue;
          }
          context.report({
            loc: comment.loc,
            message: "Comentário proibido. Apague; se registra uma decisão, mova para docs/adr; se justifica uma gambiarra, abra uma issue.",
          });
        }
        if (remaining.length > 0) {
          context.report({
            node: program,
            message: file + " tem " + remaining.length + " comentário(s) do baseline que não existem mais. Rode pnpm lint:comments-ratchet para travar o progresso.",
          });
        }
      },
    };
  },
};

export default {
  meta: { name: "decupa" },
  rules: { "no-comments": noComments },
};
