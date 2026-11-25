import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

const ENTRIES = [
  join(HERE, "index.ts"),
  join(HERE, "triage.ts"),
  join(HERE, "app", "server.ts"),
];

function importUnderStripTypes(entry: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      "--experimental-strip-types",
      "--input-type=module",
      "-e", `await import(${JSON.stringify(pathToFileURL(entry).href)});`,
    ], { env: { ...process.env, NODE_NO_WARNINGS: "1" } });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += String(d); });
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

describe("compatibilidade com strip-only mode", () => {
  it.each(ENTRIES)("%s importa sob --experimental-strip-types", async (entry) => {
    const { code, stderr } = await importUnderStripTypes(entry);
    expect(stderr).not.toMatch(/not supported in strip-only mode/);
    expect(code, stderr).toBe(0);
  }, 30_000);
});
