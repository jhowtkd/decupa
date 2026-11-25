import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { probe } from "@decupa/media";
import { OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_BASE, OPENAI_TEXT_MODEL, readCredentials, writeCredentials } from "@decupa/triage";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { startApp } from "./server.ts";
import { resolveAppTransports } from "./analysis-transports.ts";
import { sourceManifestPath } from "./session.ts";
import type { Recipe } from "./templates/types.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "settings-operation-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })); return dir;
}
function fixedExecutor() {
  return { run: async (call: { args: string[]; env?: Record<string, string> }) => {
    const work = call.env?.CLAUDE_PROJECT_DIR;
    if (work && call.args.includes("index")) {
      await mkdir(join(work, "out"), { recursive: true });
      await writeFile(join(work, "out", "speech_index.json"), JSON.stringify({ units: [
        { id: "u1", index: 0, start: 0, end: 1, duration: 1, text: "Uma primeira fala completa." },
        { id: "u2", index: 1, start: 1, end: 2, duration: 1, text: "A informação principal continua." },
      ] }));
    }
    const pattern = call.args.at(-1)!;
    if (pattern.includes("%03d")) for (let i = 0; i < 3; i++) await writeFile(pattern.replace("%03d", String(i).padStart(3, "0")), "fake frame");
    return { code: 0, stdout: "", stderr: "" };
  } };
}
function deferredOp() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
const stored = { openaiApiKey: "openai-guardada" };

it("cache do texto: trocar só a chave da OpenAI pela tela mantém a identidade; escolher o Sol a muda", async () => {
  const user = await folder();
  await writeCredentials(user, stored);
  const baseline = resolveAppTransports({ stored: await readCredentials(user), env: {} });
  expect(JSON.parse(baseline.textKey).slice(0, 2)).toEqual([OPENAI_TEXT_MODEL, OPENAI_BASE]);

  const app = await startApp({ projectDir: await folder(), port: 0, providerConfigDir: user, env: {} });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (body: unknown) => fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  expect((await post({ section: "openai", openaiApiKey: "outra-chave-fake-1234567890" })).status).toBe(200);
  expect((await readCredentials(user))?.openaiApiKey).toBe("outra-chave-fake-1234567890");
  const afterKeyOnly = resolveAppTransports({ stored: await readCredentials(user), env: {} });
  expect(afterKeyOnly.textKey).toBe(baseline.textKey);

  expect((await post({ section: "openai", openaiApiKey: "", assemblyTextProvider: "openai" })).status).toBe(200);
  const sol = resolveAppTransports({ stored: await readCredentials(user), env: {} });
  expect(sol.textKey).not.toBe(baseline.textKey);
  expect(JSON.parse(sol.textKey)[0]).toBe(OPENAI_ASSEMBLY_TEXT_MODEL);
});

it("seção 'text' (preset/endpoint/modelo) não existe mais: a tela recusa e nada é gravado", async () => {
  const user = await folder();
  await writeCredentials(user, stored);
  const app = await startApp({ projectDir: await folder(), port: 0, providerConfigDir: user, env: {} });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const res = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ section: "text", apiKey: "x-fake-1234567890", model: "qualquer", baseUrl: "https://exemplo.invalid/v1" }) });
  expect(res.status).toBe(400);
  expect(await readCredentials(user)).toMatchObject(stored);
});

it("ponta a ponta real (Montagem/Templates): trocar para o Sol pela tela recalcula só as regras, e voltar ao Luna reaproveita o cache", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, stored);
  const path = join(FIXTURES, "clip.mp4");
  const calls: { url: string; model: string; auth: string | null }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), model: body.model, auth: new Headers(init?.headers).get("authorization") });
    const images = body.messages[0].content.some((p: { type: string }) => p.type === "image_url");
    const value = images ? { spans: [{ id: "v", start: 0, end: (await probe(path)).durationMs / 1000, text: "cena", confidence: "observed", tags: [] }] } : { rules: [] };
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] }));
  }) as typeof fetch;
  const app = await startApp({ projectDir, port: 0, templatesRoot: join(projectDir, "templates"), providerConfigDir: user, env: {},
    executor: fixedExecutor(), fetchImpl, allowPaidModel: true, allowPaidVisual: true, selectFn: async () => ({ paths: [path] }) });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });

  const created = await post("/templates/api", { name: "Referência" }); expect(created.status).toBe(201);
  const { recipe } = await created.json() as { recipe: Recipe };
  async function analyzeAndWait() {
    const current = await (await fetch(base + `/templates/api/${recipe.id}`)).json() as { recipe: Recipe };
    expect((await post(`/templates/api/${recipe.id}/analyze`, { baseRevision: current.recipe.revision })).status).toBe(202);
    let finished: Recipe | undefined;
    for (let i = 0; i < 200; i++) {
      finished = (await (await fetch(base + `/templates/api/${recipe.id}`)).json() as { recipe: Recipe }).recipe;
      if (finished.analysis.status !== "running") break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return finished!;
  }

  const first = await analyzeAndWait();
  expect(first.analysis, JSON.stringify(first.analysis)).toMatchObject({ status: "ready" });
  expect(calls.map(c => [c.url, c.model])).toEqual([[OPENAI_BASE, OPENAI_TEXT_MODEL], [OPENAI_BASE, OPENAI_TEXT_MODEL]]);
  expect(calls.every(c => c.auth === "Bearer openai-guardada")).toBe(true);

  const unchanged = await analyzeAndWait();
  expect(unchanged.analysis).toMatchObject({ status: "ready" }); expect(calls).toHaveLength(2);

  expect((await post("/settings", { section: "openai", openaiApiKey: "chave-nova-1234567890" })).status).toBe(200);
  expect((await analyzeAndWait()).analysis).toMatchObject({ status: "ready" }); expect(calls).toHaveLength(2);

  expect((await post("/settings", { section: "openai", openaiApiKey: "", assemblyTextProvider: "openai" })).status).toBe(200);
  expect((await analyzeAndWait()).analysis).toMatchObject({ status: "ready" });
  expect(calls).toHaveLength(3);
  expect(calls[2]).toEqual({ url: OPENAI_BASE, model: OPENAI_ASSEMBLY_TEXT_MODEL, auth: "Bearer chave-nova-1234567890" });

  expect((await post("/settings", { section: "openai", openaiApiKey: "", assemblyTextProvider: "text" })).status).toBe(200);
  expect((await analyzeAndWait()).analysis).toMatchObject({ status: "ready" });
  expect(calls).toHaveLength(3);
});

it("em voo (Templates/Montagem): a análise já disparada termina com a chave e o modelo antigos em visão E regras; a próxima já usa os novos", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, stored);
  const path = join(FIXTURES, "clip.mp4");
  const entered = deferredOp(), release = deferredOp(); let blockOnce = true;
  const calls: { url: string; model: string; auth: string | null }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    const auth = new Headers(init?.headers).get("authorization");
    if (blockOnce) { blockOnce = false; entered.resolve(); await release.promise; }
    calls.push({ url: String(url), model: body.model, auth });
    const images = body.messages[0].content.some((p: { type: string }) => p.type === "image_url");
    const value = images ? { spans: [{ id: "v", start: 0, end: (await probe(path)).durationMs / 1000, text: "cena", confidence: "observed", tags: [] }] } : { rules: [] };
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(value) } }] }));
  }) as typeof fetch;
  const app = await startApp({ projectDir, port: 0, templatesRoot: join(projectDir, "templates"), providerConfigDir: user, env: {},
    executor: fixedExecutor(), fetchImpl, allowPaidModel: true, allowPaidVisual: true, selectFn: async () => ({ paths: [path] }) });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });

  const created = await post("/templates/api", { name: "Em voo" }); expect(created.status).toBe(201);
  const { recipe } = await created.json() as { recipe: Recipe };
  expect((await post(`/templates/api/${recipe.id}/analyze`, { baseRevision: recipe.revision })).status).toBe(202);
  await entered.promise;
  expect((await post("/settings", { section: "openai", openaiApiKey: "chave-em-voo-1234567890", assemblyTextProvider: "openai" })).status).toBe(200);
  release.resolve();
  let finished: Recipe | undefined;
  for (let i = 0; i < 200; i++) {
    finished = (await (await fetch(base + `/templates/api/${recipe.id}`)).json() as { recipe: Recipe }).recipe;
    if (finished.analysis.status !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  expect(finished?.analysis, JSON.stringify(finished?.analysis)).toMatchObject({ status: "ready" });
  expect(calls).toEqual([
    { url: OPENAI_BASE, model: OPENAI_TEXT_MODEL, auth: "Bearer openai-guardada" },
    { url: OPENAI_BASE, model: OPENAI_TEXT_MODEL, auth: "Bearer openai-guardada" },
  ]);

  const afterSwap = await (await fetch(base + `/templates/api/${recipe.id}`)).json() as { recipe: Recipe };
  expect((await post(`/templates/api/${recipe.id}/analyze`, { baseRevision: afterSwap.recipe.revision })).status).toBe(202);
  let next: Recipe | undefined;
  for (let i = 0; i < 200; i++) {
    next = (await (await fetch(base + `/templates/api/${recipe.id}`)).json() as { recipe: Recipe }).recipe;
    if (next.analysis.status !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  expect(next?.analysis, JSON.stringify(next?.analysis)).toMatchObject({ status: "ready" });
  expect(calls).toHaveLength(3);
  expect(calls[2]).toEqual({ url: OPENAI_BASE, model: OPENAI_ASSEMBLY_TEXT_MODEL, auth: "Bearer chave-em-voo-1234567890" });
});

it("em voo (Limpeza): a triagem real já disparada termina com a chave antiga em todas as chamadas, e a chave não entra no cache da próxima", async () => {
  const workDir = await folder(), cwdDir = await folder(), user = await folder();
  const video = join(workDir, "v.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), video);
  await copyFile(join(FIXTURES, "clip.mp4"), join(workDir, "triage-proxy.mp4"));
  const source = await stat(video);
  await writeFile(sourceManifestPath(workDir), JSON.stringify({ path: video, size: source.size, mtimeMs: source.mtimeMs }));
  await mkdir(join(workDir, "out"), { recursive: true });
  await writeFile(join(workDir, "out", "speech_index.json"), JSON.stringify({
    source_duration: 9, budget: { lossless_floor_seconds: 4 },
    units: [
      { id: "u001", index: 0, start: 0, end: 2, duration: 2, text: "Vamos começar pelo argumento principal.", has_terminal_punct: true, word_count: 5 },
      { id: "u002", index: 1, start: 3, end: 5, duration: 2, text: "O ponto é este.", has_terminal_punct: true, word_count: 4 },
      { id: "u003", index: 2, start: 6, end: 9, duration: 3, text: "Isso não escala de jeito nenhum.", has_terminal_punct: true, word_count: 6 },
    ],
  }));
  await mkdir(join(cwdDir, ".decupa"), { recursive: true });
  await writeFile(join(cwdDir, ".decupa", "decision.json"), JSON.stringify({ mode: "off" }));
  vi.spyOn(process, "cwd").mockReturnValue(cwdDir);
  await writeCredentials(user, stored);

  const entered = deferredOp(), release = deferredOp(); let blockOnce = true;
  const calls: { url: string; model: string; auth: string | null }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    const auth = new Headers(init?.headers).get("authorization");
    if (blockOnce) { blockOnce = false; entered.resolve(); await release.promise; }
    calls.push({ url: String(url), model: body.model, auth });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ claims: [], candidates: [] }) } }] }));
  }) as typeof fetch;

  const app = await startApp({ input: video, workDir, autoStart: false, providerConfigDir: user, env: {}, fetchImpl, port: 0 });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;

  const first = fetch(base + `/jobs/${app.jobId}/triage`, { method: "POST" });
  await Promise.race([entered.promise, first.then(async r => { throw Error("triagem terminou sem chamar: " + r.status + " " + await r.clone().text()); })]);
  expect((await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ section: "openai", openaiApiKey: "chave-em-voo-1234567890" }) })).status).toBe(200);
  release.resolve();
  const firstResponse = await first;
  expect(firstResponse.status, JSON.stringify(await firstResponse.clone().json().catch(() => null))).toBe(200);
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) { expect(call.url).toBe(OPENAI_BASE); expect(call.auth).toBe("Bearer openai-guardada"); expect(call.model).toBe(OPENAI_TEXT_MODEL); }
  const callsBeforeSecond = calls.length;

  const second = await fetch(base + `/jobs/${app.jobId}/triage`, { method: "POST" });
  expect(second.status).toBe(200);
  expect(calls).toHaveLength(callsBeforeSecond);
  expect(calls.some(c => c.url !== OPENAI_BASE)).toBe(false);
});
