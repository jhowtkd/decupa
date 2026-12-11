import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const inject = vi.hoisted(() => ({ failRecovery: false }));
vi.mock("@decupa/cache", async importOriginal => {
  const original = await importOriginal<typeof import("@decupa/cache")>();
  return { ...original, publishAtomic: async (...args: Parameters<typeof original.publishAtomic>) => {
    if (inject.failRecovery && args[0].endsWith("fillers.json")) throw Error("recuperação simulada");
    return original.publishAtomic(...args);
  } };
});
import { recoverFillerSession } from "./filler-session.ts";

it("falhas de recuperação do diário legado permitem restaurar as duas seleções na próxima retomada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-journal-retry-")), journal = join(dir, ".fillers-session-pending.json");
  const previous = { keep: "anterior", fillers: "decisões anteriores" };
  await writeFile(journal, JSON.stringify(previous));
  await writeFile(join(dir, "keep.txt"), "u001\n");
  await writeFile(join(dir, "fillers.json"), "decisões interrompidas");
  inject.failRecovery = true;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(recoverFillerSession(dir)).rejects.toThrow("recuperação simulada");
      expect(await readFile(journal, "utf8")).toBe(JSON.stringify(previous));
      expect(await readFile(join(dir, "keep.txt"), "utf8")).toBe(previous.keep);
      expect(await readFile(join(dir, "fillers.json"), "utf8")).toBe("decisões interrompidas");
    }
  } finally { inject.failRecovery = false; }
  await recoverFillerSession(dir);
  expect(await readFile(join(dir, "keep.txt"), "utf8")).toBe(previous.keep);
  expect(await readFile(join(dir, "fillers.json"), "utf8")).toBe(previous.fillers);
  await expect(readFile(journal)).rejects.toMatchObject({ code: "ENOENT" });
});
