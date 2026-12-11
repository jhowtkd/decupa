import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("o ratchet aceita remoções, mas não rearma o baseline com comentários novos", async () => {
  const root = await mkdtemp(join(tmpdir(), "decupa-ratchet-"));
  try {
    const lint = join(root, "scripts/lint");
    await mkdir(lint, { recursive: true });
    for (const file of ["comments-ratchet.mjs", "decupa-plugin.mjs"]) {
      await copyFile(join(import.meta.dirname, file), join(lint, file));
    }
    await copyFile(join(import.meta.dirname, "../../.oxlintrc.json"), join(root, ".oxlintrc.json"));
    await writeFile(join(root, "package.json"), '{"private":true}');
    const baseline = join(lint, "comments-baseline.json");
    const id = createHash("sha256").update("// legado").digest("hex").slice(0, 16);
    const previous = JSON.stringify({ "editor.js": [id, id] });
    const source = join(root, "editor.js");
    const run = (...args: string[]) => spawnSync(process.execPath, [join(lint, "comments-ratchet.mjs"), ...args], { cwd: root, encoding: "utf8" });

    const missing = run("--init");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("git restore -- scripts/lint/comments-baseline.json");
    expect(missing.stderr).toContain("git restore --source=HEAD --staged --worktree -- scripts/lint/comments-baseline.json");
    await expect(readFile(baseline)).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(baseline, previous);
    await writeFile(source, "// legado\n// legado\n// legado\n");
    for (const args of [[], ["--init"]]) {
      const result = run(...args);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("editor.js:3");
      expect(await readFile(baseline, "utf8")).toBe(previous);
    }
    await writeFile(source, "// legado\n");
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(await readFile(baseline, "utf8"))).toEqual({ "editor.js": [id] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
