import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("o inventário não conta como removível uma linha que também contém código", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "decupa-inventario-"));
  try {
    await writeFile(join(cwd, "package.json"), '{"private":true}');
    await writeFile(join(cwd, ".oxlintrc.json"), JSON.stringify({
      jsPlugins: [join(import.meta.dirname, "decupa-plugin.mjs")],
      rules: { "decupa/no-comments": "error" },
    }));
    await writeFile(join(cwd, "editor.js"), [
      "/* antes */ const a = 1;",
      "const b = 2; // depois",
      "/* várias",
      "linhas */ const c = 3;",
      "  // só o comentário",
      "  // na linha seguinte",
    ].join("\n"));
    const script = resolve(import.meta.dirname, "../../.agents/skills/delete-comment/scripts/inventory.mjs");
    const inventory = JSON.parse(execFileSync(process.execPath, [script, "editor.js"], { cwd, encoding: "utf8" }));
    expect(inventory).toMatchObject([
      { line: 1, ownLine: false },
      { line: 2, ownLine: false },
      { line: 3, endLine: 4, ownLine: false },
      { line: 5, endLine: 6, ownLine: true },
    ]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
