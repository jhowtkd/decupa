import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const baselinePath = path.join(import.meta.dirname, "comments-baseline.json");
const repoRoot = path.resolve(import.meta.dirname, "../..");
const previous = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : {};
const init = process.argv.includes("--init");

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
for (const diagnostic of JSON.parse(output).diagnostics) {
  if (!diagnostic.code?.includes("no-comments")) continue;
  const file = diagnostic.filename.split(path.sep).join("/");
  current[file] = (current[file] ?? 0) + 1;
}

const grew = Object.entries(current).filter(([file, count]) => !init && count > (previous[file] ?? 0));
if (grew.length > 0) {
  for (const [file, count] of grew) console.error(`${file}: ${count} comentários, baseline ${previous[file] ?? 0}`);
  console.error("O baseline só desce. Apague os comentários novos em vez de subir o baseline.");
  process.exit(1);
}

const next = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
const total = Object.values(next).reduce((sum, count) => sum + count, 0);
console.log(`Baseline: ${total} comentários em ${Object.keys(next).length} arquivos.`);
