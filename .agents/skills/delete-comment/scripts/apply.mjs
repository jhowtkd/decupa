import { execFileSync } from "node:child_process";
import fs from "node:fs";

const [selectionPath] = process.argv.slice(2);
if (!selectionPath) {
  console.error("uso: node apply.mjs <seleção.json>  (itens do inventory.mjs: { file, line, pieces })");
  process.exit(1);
}

const selection = JSON.parse(fs.readFileSync(selectionPath, "utf8"));
const files = [...new Set(selection.map((unit) => unit.file))];

let output;
try {
  output = execFileSync("pnpm", ["exec", "oxlint", ...files, "--format", "json"], {
    env: { ...process.env, DECUPA_COMMENTS_BASELINE: "off" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
} catch (error) {
  output = error.stdout;
}

const found = new Map();
for (const diagnostic of JSON.parse(output).diagnostics) {
  if (!diagnostic.code?.includes("no-comments") || !diagnostic.labels?.length) continue;
  if (!found.has(diagnostic.filename)) found.set(diagnostic.filename, { source: fs.readFileSync(diagnostic.filename), comments: [] });
  const entry = found.get(diagnostic.filename);
  const span = diagnostic.labels[0].span;
  entry.comments.push({ ...span, text: entry.source.subarray(span.offset, span.offset + span.length).toString(), used: false });
}

const spans = new Map();
const missing = [];
for (const unit of selection) {
  const candidates = found.get(unit.file)?.comments ?? [];
  for (const piece of unit.pieces) {
    const match = candidates
      .filter((comment) => !comment.used && comment.text === piece)
      .sort((a, b) => Math.abs(a.line - unit.line) - Math.abs(b.line - unit.line))[0];
    if (!match) {
      missing.push(unit.file + ":" + unit.line);
      continue;
    }
    match.used = true;
    if (!spans.has(unit.file)) spans.set(unit.file, []);
    spans.get(unit.file).push(match);
  }
}
for (const location of new Set(missing)) console.error("não encontrado (o arquivo mudou desde o inventário?): " + location);
if (missing.length > 0) process.exitCode = 1;

const isBlank = (buffer) => buffer.toString().trim() === "";
let removedComments = 0;
let removedLines = 0;

for (const [file, fileSpans] of spans) {
  let source = fs.readFileSync(file);
  const before = source.toString().split("\n").length;
  for (const { offset, length } of fileSpans.sort((a, b) => b.offset - a.offset)) {
    const end = offset + length;
    const lineStart = offset === 0 ? 0 : source.lastIndexOf(10, offset - 1) + 1;
    const newline = source.indexOf(10, end);
    const lineEnd = newline === -1 ? source.length : newline;
    const ownLine = isBlank(source.subarray(lineStart, offset)) && isBlank(source.subarray(end, lineEnd));
    if (ownLine) {
      source = Buffer.concat([source.subarray(0, lineStart), source.subarray(Math.min(lineEnd + 1, source.length))]);
      const nextEnd = source.indexOf(10, lineStart);
      const nextIsBlank = nextEnd !== -1 && isBlank(source.subarray(lineStart, nextEnd));
      const previousStart = lineStart === 0 ? -1 : lineStart < 2 ? 0 : source.lastIndexOf(10, lineStart - 2) + 1;
      const previousIsBlank = previousStart === -1 || isBlank(source.subarray(previousStart, lineStart - 1));
      if (nextIsBlank && previousIsBlank) source = Buffer.concat([source.subarray(0, lineStart), source.subarray(nextEnd + 1)]);
    } else if (isBlank(source.subarray(end, lineEnd))) {
      let start = offset;
      while (start > lineStart && (source[start - 1] === 32 || source[start - 1] === 9)) start--;
      source = Buffer.concat([source.subarray(0, start), source.subarray(end)]);
    } else {
      let start = offset;
      let stop = end;
      if (source[start - 1] === 32 && source[stop] === 32) stop++;
      if (source[start - 1] === 32 && source[start - 2] === 123 && source[stop] === 125) start--;
      source = Buffer.concat([source.subarray(0, start), source.subarray(stop)]);
    }
    removedComments++;
  }
  fs.writeFileSync(file, source);
  removedLines += before - source.toString().split("\n").length;
}

console.log(`Removidos ${removedComments} trechos de comentário em ${spans.size} arquivos (-${removedLines} linhas).`);
