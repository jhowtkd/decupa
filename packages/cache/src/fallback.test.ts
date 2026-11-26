import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { publishAtomic } from "./index.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: (async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    }) as typeof actual.rename,
  };
});

it.skipIf(process.platform === "win32")("fallback de publishAtomic restringe o modo de um arquivo que já existe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "publish-fallback-"));
  const path = join(dir, "credentials.json");
  await writeFile(path, "{\"old\":true}\n", { mode: 0o644 });
  await publishAtomic(path, "{\"new\":true}\n", { durable: true, mode: 0o600 });
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ new: true });
  expect((await stat(path)).mode & 0o777).toBe(0o600);
});
