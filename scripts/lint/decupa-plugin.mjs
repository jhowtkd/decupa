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

const noComments = {
  meta: {
    type: "suggestion",
    docs: { description: "Proíbe comentários no código. Decisões vão para docs/adr, dívidas viram issue." },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const comments = context.sourceCode.getAllComments().filter((comment) => !isDirective(comment));
        const file = path.relative(repoRoot, context.filename).split(path.sep).join("/");
        const allowed = ignoreBaseline ? 0 : (baseline[file] ?? 0);
        if (allowed === 0) {
          for (const comment of comments) {
            context.report({
              loc: comment.loc,
              message: "Comentário proibido. Apague; se registra uma decisão, mova para docs/adr; se justifica uma gambiarra, abra uma issue.",
            });
          }
          return;
        }
        if (comments.length > allowed) {
          context.report({
            loc: comments[0].loc,
            message: `${file} tem ${comments.length} comentários e o baseline permite ${allowed}. Apague o comentário novo.`,
          });
          return;
        }
        if (comments.length < allowed) {
          context.report({
            node: program,
            message: `${file} caiu para ${comments.length} comentários (baseline: ${allowed}). Rode pnpm lint:comments-ratchet para travar o progresso.`,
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
