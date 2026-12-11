import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { commentId } from "./decupa-plugin.mjs";

const baselinePath = path.join(import.meta.dirname, "comments-baseline.json");
const repoRoot = path.resolve(import.meta.dirname, "../..");
if (!fs.existsSync(baselinePath)) {
  console.error("Baseline de comentários ausente. Na raiz do repositório, rode: git restore -- scripts/lint/comments-baseline.json\nSe a remoção já foi preparada para commit, rode: git restore --source=HEAD --staged --worktree -- scripts/lint/comments-baseline.json");
  process.exit(1);
}
const previous = JSON.parse(fs.readFileSync(baselinePath, "utf8"));

let output;
try {
  output = execFileSync("pnpm", ["exec", "oxlint", ".", "--format", "json"], {
    cwd: repoRoot,
    env: { ...process.env, DECUPA_COMMENTS_BASELINE: "off" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
} catch (error) {
  output = error.stdout;
}

const current = {};
const sources = new Map();
for (const diagnostic of JSON.parse(output).diagnostics) {
  if (!diagnostic.code?.includes("no-comments") || !diagnostic.labels?.length) continue;
  const file = diagnostic.filename.split(path.sep).join("/");
  if (!sources.has(file)) sources.set(file, fs.readFileSync(path.join(repoRoot, file)));
  const { offset, length } = diagnostic.labels[0].span;
  const raw = sources.get(file).subarray(offset, offset + length).toString();
  (current[file] ??= []).push({ id: commentId(raw), line: diagnostic.labels[0].span.line });
}

const added = [];
for (const [file, comments] of Object.entries(current)) {
  const allowed = [...(previous[file] ?? [])];
  for (const comment of comments) {
    const index = allowed.indexOf(comment.id);
    if (index === -1) added.push(file + ":" + comment.line);
    else allowed.splice(index, 1);
  }
}
if (added.length > 0) {
  for (const location of added) console.error("comentário fora do baseline: " + location);
  console.error("O baseline só desce. Apague os comentários novos em vez de registrá-los.");
  process.exit(1);
}

const next = Object.fromEntries(
  Object.entries(current)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, comments]) => [file, comments.map((comment) => comment.id).sort()]),
);
fs.writeFileSync(baselinePath, JSON.stringify(next, null, 2) + "\n");
const total = Object.values(next).reduce((sum, ids) => sum + ids.length, 0);
console.log("Baseline: " + total + " comentários em " + Object.keys(next).length + " arquivos.");
