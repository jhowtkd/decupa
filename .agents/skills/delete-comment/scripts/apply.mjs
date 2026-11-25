import { execFileSync } from "node:child_process";
import fs from "node:fs";

const [selectionPath] = process.argv.slice(2);
if (!selectionPath) {
  console.error("uso: node apply.mjs <seleção.json>  (array de { file, line, endLine })");
  process.exit(1);
}

const selection = JSON.parse(fs.readFileSync(selectionPath, "utf8"));
const wanted = new Map();
for (const unit of selection) {
  if (!wanted.has(unit.file)) wanted.set(unit.file, []);
  wanted.get(unit.file).push([unit.line, unit.endLine ?? unit.line]);
}

let output;
try {
  output = execFileSync("pnpm", ["exec", "oxlint", ...wanted.keys(), "--format", "json"], {
    env: { ...process.env, DECUPA_COMMENTS_BASELINE: "off" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
} catch (error) {
  output = error.stdout;
}

const spans = new Map();
for (const diagnostic of JSON.parse(output).diagnostics) {
  if (!diagnostic.code?.includes("no-comments")) continue;
  const span = diagnostic.labels[0].span;
  const ranges = wanted.get(diagnostic.filename) ?? [];
  if (!ranges.some(([from, to]) => span.line >= from && span.line <= to)) continue;
  if (!spans.has(diagnostic.filename)) spans.set(diagnostic.filename, []);
  spans.get(diagnostic.filename).push(span);
}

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
