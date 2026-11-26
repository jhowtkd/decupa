import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sourceManifestPath } from "./session.ts";
import { startApp } from "./server.ts";

const swap = vi.hoisted(() => ({ target: "", next: "" }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  async function swapOnce(path: unknown): Promise<void> {
    if (!swap.target || String(path) !== swap.target) return;
    const target = swap.target;
    swap.target = "";
    await actual.writeFile(`${target}.novo`, swap.next);
    await actual.rename(`${target}.novo`, target);
  }
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      const info = await actual.stat(...args);
      await swapOnce(args[0]);
      return info;
    }) as typeof actual.stat,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      await swapOnce(args[0]);
      return handle;
    }) as typeof actual.open,
  };
});

const executor = { async run() { return { code: 0, stdout: "", stderr: "" }; } };

it("download do MP4 envia inteira a versão medida mesmo se o export trocar o arquivo no meio", async () => {
  const root = await mkdtemp(join(tmpdir(), "cleanup-download-swap-"));
  const cleanup = join(root, "limpeza");
  const input = join(root, "aula.mp4");
  await mkdir(cleanup);
  await writeFile(input, "media fake", "utf8");
  const source = await stat(input);
  await writeFile(sourceManifestPath(cleanup), JSON.stringify({ path: input, size: source.size, mtimeMs: source.mtimeMs }), "utf8");
  const app = await startApp({ projectsRoot: root, port: 0, autoStart: false, executor, env: {} });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const html = await (await fetch(`${base}/projects/limpeza/`)).text();
    const jobId = /\|\|\s*"([0-9a-f-]{36})"/.exec(html)?.[1];
    expect(jobId).toBeDefined();
    const before = "A".repeat(4096);
    await writeFile(join(cleanup, "corte.mp4"), before);
    swap.next = "B".repeat(16);
    swap.target = join(cleanup, "corte.mp4");
    const download = await fetch(`${base}/projects/limpeza/jobs/${jobId}/download/mp4`);
    expect(download.status).toBe(200);
    const body = await download.text();
    expect(body).toBe(before);
    expect(download.headers.get("content-length")).toBe(String(before.length));
  } finally {
    swap.target = "";
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
