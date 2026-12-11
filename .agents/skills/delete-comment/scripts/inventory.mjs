import { execFileSync } from "node:child_process";
import fs from "node:fs";

const paths = process.argv.slice(2);
let output;
try {
  output = execFileSync("pnpm", ["exec", "oxlint", ...(paths.length ? paths : ["."]), "--format", "json"], {
    env: { ...process.env, DECUPA_COMMENTS_BASELINE: "off" },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
} catch (error) {
  output = error.stdout;
}

const comments = JSON.parse(output)
  .diagnostics.filter((diagnostic) => diagnostic.code?.includes("no-comments"))
  .map((diagnostic) => ({ file: diagnostic.filename, ...diagnostic.labels[0].span }))
  .sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset);

const sources = new Map();
const units = [];
for (const comment of comments) {
  if (!sources.has(comment.file)) sources.set(comment.file, fs.readFileSync(comment.file));
  const source = sources.get(comment.file);
  const end = comment.offset + comment.length;
  const text = source.subarray(comment.offset, end).toString();
  const lineStart = comment.offset === 0 ? 0 : source.lastIndexOf(10, comment.offset - 1) + 1;
  const newline = source.indexOf(10, end);
  const ownLine = source.subarray(lineStart, comment.offset).toString().trim() === ""
    && source.subarray(end, newline < 0 ? source.length : newline).toString().trim() === "";
  const endLine = comment.line + text.split("\n").length - 1;
  const previous = units.at(-1);
  if (previous && previous.file === comment.file && ownLine && previous.ownLine && text.startsWith("//") && previous.text.startsWith("//") && comment.line === previous.endLine + 1) {
    previous.endLine = endLine;
    previous.text += `\n${text}`;
    previous.pieces.push(text);
    continue;
  }
  units.push({ id: `c${units.length}`, file: comment.file, line: comment.line, endLine, ownLine, text, pieces: [text] });
}

process.stdout.write(`${JSON.stringify(units, null, 1)}\n`);
console.error(`${units.length} comentários (${comments.length} trechos) em ${sources.size} arquivos.`);
