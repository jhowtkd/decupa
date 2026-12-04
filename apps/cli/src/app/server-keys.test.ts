import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { hashFile, probe } from "@decupa/media";
import { credentialsPath, readCredentials, writeCredentials } from "@decupa/triage";
import { TYPESAFE_ENDPOINT } from "@decupa/typesafe";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { startApp } from "./server.ts";
import { keyProviderState, providerVisual } from "./provider-visual.ts";
import { blankProject } from "./assembly/routes.ts";
import { fixtureAssembly } from "./assembly/fixture.ts";
import { createProject } from "./assembly/store.ts";
import { fillerProject } from "./assembly/filler-test-helper.ts";
import { readAssemblyFillerNotes } from "./assembly/filler-observe.ts";
import { cleanupFixture } from "./cleanup-fillers.test-helper.ts";
import type { Executor } from "./pipeline.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });

const LEGACY = { preset: "custom", apiKey: "muse-secret", model: "muse", baseUrl: "https://meta.example/v1/chat/completions" };
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "server-keys-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true })); return dir;
}
async function writeLegacy(dir: string, extra: Record<string, unknown> = {}) {
  await mkdir(join(dir, ".decupa"), { recursive: true });
  await writeFile(credentialsPath(dir), JSON.stringify({ ...LEGACY, ...extra }), { mode: 0o600 });
}
async function boot(mode = "montagem", extra: Record<string, unknown> = {}) {
  const user = await folder(), projectDir = await folder();
  await writeLegacy(user, { typesafeApiKey: "old-jev", typesafe: true });
  await writeCredentials(projectDir, { typesafeApiKey: "project-jev" });
  const app = await startApp({ ...(mode === "montagem" ? { projectDir } : { input: join(FIXTURES, "clip.mp4"), workDir: join(projectDir, "work"), autoStart: false }),
    port: 0, providerConfigDir: user, env: {}, ...extra });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (body: unknown) => fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { app, user, projectDir, base, post };
}

it.each(["montagem", "limpeza"])("%s configura as chaves sem eco, com merge, alias e limite; o arquivo antigo é substituído sem levar a chave antiga", async mode => {
  const { user, base, post } = await boot(mode);
  expect(await readCredentials(user)).toEqual({ legacyProvider: true, typesafeApiKey: "old-jev", typesafe: true });
  const alias = await fetch(base + "/provider/visual", { redirect: "manual" });
  expect(alias.status).toBe(307); expect(alias.headers.get("location")).toBe("/settings");
  const keysAlias = await fetch(base + "/provider/keys", { headers: { accept: "text/html" }, redirect: "manual" });
  expect(keysAlias.status).toBe(307); expect(keysAlias.headers.get("location")).toBe("/settings");
  const html = await (await fetch(base + "/provider/keys", { headers: { accept: "text/html" } })).text();
  expect(html).toContain("Configurações"); expect(html).toContain("Chave da TypeSafe"); expect(html).toContain("Não usar o Jev");
  expect(html).not.toMatch(/muse-secret|old-jev|project-luna|project-jev/);
  const legacyState = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(legacyState.openai).toMatchObject({ configured: false, notice: expect.stringContaining("credenciais antigas") });
  expect(JSON.stringify(legacyState)).not.toMatch(/muse-secret|meta\.example|project-/);
  const saves = await Promise.all([post({ section: "openai", openaiApiKey: "user-luna-fake-key-123456" }), post({ section: "jev", typesafeApiKey: "user-jev-fake-key-123456", typesafe: true })]);
  expect(saves.map(s => s.status)).toEqual([200, 200]);
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.openai).toMatchObject({ source: "user", configured: true, notice: null });
  expect(state.jev).toMatchObject({ enabled: true, source: "user", configured: true, notice: null });
  expect(JSON.stringify(state)).not.toMatch(/user-luna-fake-key-123456|user-jev-fake-key-123456|muse-secret|old-jev|project-/);
  expect(await readCredentials(user)).toEqual({ openaiApiKey: "user-luna-fake-key-123456", typesafeApiKey: "user-jev-fake-key-123456", typesafe: true });
  expect(await readFile(credentialsPath(user), "utf8")).not.toMatch(/muse|meta\.example|preset|baseUrl/);
  if (process.platform !== "win32") expect((await stat(credentialsPath(user))).mode & 0o777).toBe(0o600);
  const before = await readFile(credentialsPath(user), "utf8");
  for (const invalid of [[], null, { section: "visual", visualProvider: "openai", openaiApiKey: "user-luna-fake-key-123456" }, { section: "text", openaiApiKey: "user-luna-fake-key-123456" },
    { section: "openai", assemblyTextProvider: "wrong" }, { section: "openai", openaiApiKey: 3 }, { section: "openai", preset: "zai", openaiApiKey: "user-luna-fake-key-123456" },
    { section: "openai", baseUrl: "https://meta.example/v1", openaiApiKey: "user-luna-fake-key-123456" }, { section: "jev", typesafe: "true" },
    { section: "jev", typesafe: true, openaiApiKey: "other" }, { section: "openai", openaiApiKey: "x".repeat(16_384) }]) {
    const response = await post(invalid); expect(response.status).toBe(400); expect(await response.text()).not.toContain("other");
  }
  expect((await fetch(base + "/provider/keys", { method: "POST", body: "{}" })).status).toBe(400);
  expect((await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: "{broken" })).status).toBe(400);
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
  expect((await fetch(base + "/provider", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ openaiApiKey: "user-luna-fake-key-999999" }) })).status).toBe(409);
  expect((await post({ section: "jev", typesafe: false })).status).toBe(200);
  expect((await readCredentials(user))?.typesafe).toBe(false);
  const disabled = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(disabled.jev).toMatchObject({ enabled: false, notice: null });
  const removedOpenai = await post({ section: "openai", removeKey: true });
  expect(removedOpenai.status).toBe(200); expect(await removedOpenai.text()).not.toContain("user-luna-fake-key-123456");
  expect(await readCredentials(user)).toEqual({ typesafeApiKey: "user-jev-fake-key-123456", typesafe: false });
  const removedJev = await post({ section: "jev", removeKey: true });
  expect(removedJev.status).toBe(200); expect(await removedJev.text()).not.toContain("user-jev-fake-key-123456");
  expect(await readCredentials(user)).toEqual({ typesafe: false });
  expect((await readFile(credentialsPath(user), "utf8"))).not.toMatch(/openaiApiKey|typesafeApiKey/);
});

it.each(["montagem", "limpeza"])("%s: texto da Montagem pela tela — GET expõe modelo/esforço, POST exige chave, remoção preserva a escolha", async mode => {
  const user = await folder(), projectDir = await folder();
  const app = await startApp({ ...(mode === "montagem" ? { projectDir } : { input: join(FIXTURES, "clip.mp4"), workDir: projectDir, autoStart: false }), port: 0, providerConfigDir: user, env: {} });
  cleanup.push(() => app.close()); const base = `http://127.0.0.1:${app.port}`;
  const post = (body: unknown) => fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const html = await (await fetch(base + "/provider/keys", { headers: { accept: "text/html" } })).text();
  expect(html).toContain("Texto da Montagem"); expect(html).toContain("GPT-6.1 Sol");
  const before = await (await fetch(base + "/provider/keys")).json() as any;
  expect(before.assemblyText).toMatchObject({ provider: "text", model: "gpt-6-luna", effort: "none" });
  const missingKey = await post({ section: "openai", assemblyTextProvider: "openai" });
  expect(missingKey.status).toBe(400); expect(await missingKey.json()).toEqual({ error: "Não foi possível salvar. Confira os campos e as permissões locais." });
  expect(await readCredentials(user)).toBeNull();
  const withKey = await post({ section: "openai", openaiApiKey: "user-luna-fake-key-123456", assemblyTextProvider: "openai" });
  expect(withKey.status).toBe(200);
  const active = await (await fetch(base + "/provider/keys")).json() as any;
  expect(active.assemblyText).toMatchObject({ provider: "openai", model: "gpt-6.1-sol", effort: "medium", source: "user", configured: true });
  expect(JSON.stringify(active)).not.toContain("user-luna-fake-key-123456");
  const removed = await post({ section: "openai", removeKey: true });
  expect(removed.status).toBe(200);
  const fallback = await (await fetch(base + "/provider/keys")).json() as any;
  expect(fallback.assemblyText).toMatchObject({ provider: "openai", configured: false });
  expect(await readCredentials(user)).toMatchObject({ assemblyTextProvider: "openai" });
  expect((await post({ section: "openai", openaiApiKey: "", assemblyTextProvider: "openai" })).status).toBe(200);
  expect((await post({ section: "openai", assemblyTextProvider: "text" })).status).toBe(200);
  expect((await post({ section: "openai", assemblyTextProvider: "openai" })).status).toBe(400);
});

it("texto da Montagem: a chave do ambiente autoriza o Sol mesmo sem nenhuma chave salva nas credenciais", async () => {
  const user = await folder(), projectDir = await folder();
  await writeLegacy(user);
  const app = await startApp({ projectDir, port: 0, providerConfigDir: user, env: { OPENAI_API_KEY: "env-sol-fake" } });
  cleanup.push(() => app.close()); const base = `http://127.0.0.1:${app.port}`;
  const post = (body: unknown) => fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post({ section: "openai", assemblyTextProvider: "openai" })).status).toBe(200);
  const state = await (await fetch(base + "/provider/keys")).json() as any;
  expect(state.assemblyText).toMatchObject({ provider: "openai", configured: true });
  expect(state.openai).toMatchObject({ source: "environment", configured: true });
});

it.each(["montagem", "limpeza"])("%s mostra o aviso da chave ausente nas duas telas e o Sol sem chave aparece na seção de chaves", async mode => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { typesafe: false, assemblyTextProvider: "openai" });
  const app = await startApp({ ...(mode === "montagem" ? { projectDir } : { input: join(FIXTURES, "clip.mp4"), workDir: projectDir, autoStart: false }),
    port: 0, providerConfigDir: user, env: {} }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const banner = async () => (await (await fetch(base)).text()).match(/<aside id="visual-provider-notice"[^>]*>[\s\S]*?<\/aside>/)![0];
  const html = await banner();
  expect(html).toContain("Falta a chave da OpenAI"); expect(html).not.toContain(" hidden");
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.notice).toContain("Falta a chave da OpenAI");
  expect(state.assemblyText).toMatchObject({ provider: "openai", configured: false });
  const changed = await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ section: "openai", openaiApiKey: "user-luna-fake-key-123456" }) });
  expect(changed.status).toBe(200);
  expect(await banner()).toContain(" hidden");
});

it("projeto recebido não liga Sol nem troca a chave: a proposta usa o Luna com a chave do usuário", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { openaiApiKey: "user-luna-key-1234567890", typesafe: false });
  await writeCredentials(projectDir, { openaiApiKey: "project-secret-key-123", assemblyTextProvider: "openai" });
  await sourceProject(projectDir);
  const calls: { url: string; auth: string | null; model: string }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body)); calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), model: body.model });
    return completion({ changedSceneIds: ["s"], scenes: [{ id: "s", selections: [{ speechId: "a:u1" }, { speechId: "a:u2" }], support: [], gaps: [] }], cutCandidates: [], explanation: "teste" });
  }) as typeof fetch;
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, executor: executor(), fetchImpl, allowPaidModel: true }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.assemblyText).toMatchObject({ provider: "text", model: "gpt-6-luna" });
  expect((await fetch(base + "/project/analyze", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceIds: ["a"], visual: false }) })).status).toBe(200);
  const current = await (await fetch(base + "/project")).json() as { project: { revision: number } };
  expect((await fetch(base + "/project/propose", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision: current.project.revision, request: "organize" }) })).status).toBe(200);
  expect(calls).toEqual([{ url: OPENAI_URL, auth: "Bearer user-luna-key-1234567890", model: "gpt-6-luna" }]);
});

it("arquivo de credenciais antigo: o app abre, avisa, não grava nada e a chave antiga nunca sai para a OpenAI", async () => {
  const user = await folder(), projectDir = await folder();
  await writeLegacy(user, { typesafeApiKey: "legacy-jev", typesafe: false });
  await sourceProject(projectDir);
  const before = await readFile(credentialsPath(user), "utf8");
  const calls: { url: string; auth: string | null }[] = [];
  const fetchImpl = (async (url, init) => { calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") }); return completion({}); }) as typeof fetch;
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, executor: executor(), fetchImpl, allowPaidModel: true, allowPaidVisual: true }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const page = await (await fetch(base)).text();
  expect(page).toContain("credenciais antigas"); expect(page).not.toContain("muse-secret");
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.openai).toMatchObject({ configured: false, notice: expect.stringContaining("credenciais antigas") });
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const analyze = await post("/project/analyze", { sourceIds: ["a"], visual: true });
  const text = await analyze.text();
  expect(text).toMatch(/OPENAI_API_KEY.*credenciais antigas/s); expect(text).not.toContain("muse-secret");
  const current = await (await fetch(base + "/project")).json() as { project: { revision: number } };
  const proposed = await post("/project/propose", { baseRevision: current.project.revision, request: "organize" });
  expect(await proposed.text()).not.toContain("muse-secret");
  expect(calls.filter(call => call.auth?.includes("muse-secret"))).toEqual([]);
  expect(calls.filter(call => call.url !== TYPESAFE_ENDPOINT)).toEqual([]);
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
});

it("validação das duas chaves aceita limites/pontas e rejeita espaços internos/controles sem eco ou escrita", async () => {
  const { user, post } = await boot();
  for (const section of ["openai", "jev"] as const) {
    const field = section === "openai" ? "openaiApiKey" : "typesafeApiKey";
    const choice = section === "openai" ? {} : { typesafe: true };
    for (const length of [20, 400]) expect((await post({ section, ...choice, [field]: "x".repeat(length) })).status).toBe(200);
    for (const padding of [" ", "\r\n"]) {
      const key = "fake-key-1234567890123";
      const response = await post({ section, ...choice, [field]: padding + key + padding });
      expect(response.status).toBe(200); expect(await response.text()).not.toContain(key);
      expect((await readCredentials(user))?.[field]).toBe(key);
    }
    const before = await readFile(credentialsPath(user), "utf8");
    for (const key of ["x".repeat(19), "x".repeat(401), "fake-key-12345 67890123", "fake-key-12345\n67890123", "fake-key-12345\t67890123", "fake-key-1234567890123\u0000"]) {
      const response = await post({ section, ...choice, [field]: key });
      expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: "Não foi possível salvar. Confira os campos e as permissões locais." });
    }
    expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
  }
});

it("salvar e remover pela rota invalidam explicitamente antes de devolver o estado", async () => {
  const user = await folder(); await writeCredentials(user, { typesafe: true, typesafeApiKey: "stored-key" });
  let cached = await readCredentials(user);
  const invalidateStored = vi.fn((dir: string) => { expect(dir).toBe(user); cached = null; });
  const loadStored = async () => cached ??= await readCredentials(user);
  const server = createServer((req, res) => { void providerVisual(req, res, { dir: user, env: {}, loadStored, invalidateStored }); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  cleanup.push(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (body: unknown) => fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect(cached?.typesafe).toBe(true);
  const saved = await post({ section: "jev", typesafe: false });
  expect(saved.status).toBe(200); expect((await saved.json() as ReturnType<typeof keyProviderState>).jev.enabled).toBe(false);
  expect(invalidateStored).toHaveBeenCalledTimes(1);
  const removed = await post({ section: "jev", removeKey: true });
  expect(removed.status).toBe(200); expect((await removed.json() as ReturnType<typeof keyProviderState>).jev.configured).toBe(false);
  expect(invalidateStored).toHaveBeenCalledTimes(2); expect(cached).not.toHaveProperty("typesafeApiKey");
});


it.each(["sem arquivo", "arquivo antigo", "chave salva"])("%s: a chave do ambiente tem prioridade e nunca é gravada na subida", async kind => {
  const user = await folder(), project = await folder();
  vi.spyOn(process, "cwd").mockReturnValue(project);
  if (kind === "arquivo antigo") await writeLegacy(user);
  if (kind === "chave salva") await writeCredentials(user, { openaiApiKey: "stored-key-fake-1234567" });
  const before = await readFile(credentialsPath(user), "utf8").catch(() => null);
  const app = await startApp({ projectDir: project, port: 0, providerConfigDir: user, env: { OPENAI_API_KEY: "environment-secret-key-12345" } });
  cleanup.push(() => app.close()); const base = `http://127.0.0.1:${app.port}`;
  const response = await fetch(base + "/provider/keys"); expect(response.status).toBe(200);
  const text = await response.text(); expect(text).not.toMatch(/environment-secret-key-12345|stored-key-fake|muse-secret/);
  expect((JSON.parse(text) as ReturnType<typeof keyProviderState>).openai).toMatchObject({ source: "environment", configured: true, notice: null });
  expect(await readFile(credentialsPath(user), "utf8").catch(() => null)).toBe(before);
});

it.each(["ambiente", "credencial antiga"])("Jev com chave só no %s não dispara notas sem consentimento", async source => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { openaiApiKey: "user-fake-openai-123456", ...(source === "credencial antiga" ? { typesafeApiKey: "legacy-key" } : {}) });
  await createProject(projectDir, fillerProject("é"));
  const fetchImpl = vi.fn<typeof fetch>(async () => { throw Error("chamada sem consentimento"); });
  const app = await startApp({ projectDir, providerConfigDir: user, port: 0, env: source === "ambiente" ? { TYPESAFE_API_KEY: "environment-key" } : {}, fetchImpl }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  await fetch(base + "/project");
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.jev).toMatchObject({ configured: true, enabled: false, notice: "Decisões automáticas desligadas: ative o Jev →" });
  expect(state.notice).toContain("ative o Jev");
  expect((await readCredentials(user))?.typesafe).toBeUndefined(); expect(fetchImpl).not.toHaveBeenCalled();
});

it.each(["montagem", "limpeza"])("%s mostra um banner combinado e o remove pelas escolhas explícitas", async mode => {
  const user = await folder(), project = await folder(); await writeLegacy(user);
  const app = await startApp({ ...(mode === "montagem" ? { projectDir: project } : { input: join(FIXTURES, "clip.mp4"), workDir: project, autoStart: false }), port: 0, providerConfigDir: user, env: {} });
  cleanup.push(() => app.close()); const base = `http://127.0.0.1:${app.port}`;
  const page = await (await fetch(base)).text();
  expect(page.match(/<aside id="visual-provider-notice"/g)).toHaveLength(1);
  expect(page).toContain("Chaves de IA pendentes: OpenAI, Jev →");
  for (const fields of [{ section: "openai", openaiApiKey: "user-luna-fake-key-123456" }, { section: "jev", typesafe: false }]) {
    expect((await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fields) })).status).toBe(200);
  }
  expect(await (await fetch(base)).text()).toContain('id="visual-provider-notice" role="status" hidden');
});

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function sourceProject(dir: string) {
  const path = join(FIXTURES, "clip.mp4"), info = await probe(path), duration = info.durationMs / 1000;
  const project = blankProject("chaves");
  project.assembly = { ...fixtureAssembly(), tracks: [], sources: [{ ...fixtureAssembly().sources[0]!, role: "both", path, sha256: await hashFile(path), durationSeconds: duration }] };
  await createProject(dir, project); return duration;
}
function executor(onFrames?: () => Promise<void>): Executor {
  return { run: async call => {
    const work = call.env?.CLAUDE_PROJECT_DIR;
    if (work && call.args.includes("index")) {
      await mkdir(join(work, "out"), { recursive: true });
      await writeFile(join(work, "out", "speech_index.json"), JSON.stringify({ units: [
        { id: "u1", index: 0, start: 0, end: 1, duration: 1, text: "Uma primeira fala completa." },
        { id: "u2", index: 1, start: 1, end: 2, duration: 1, text: "A informação principal continua." },
      ] }));
    }
    const pattern = call.args.at(-1)!;
    if (pattern.includes("%03d")) { await onFrames?.(); for (let i = 0; i < 5; i++) await writeFile(pattern.replace("%03d", String(i).padStart(3, "0")), "fake jpeg"); }
    return { code: 0, stdout: "", stderr: "" };
  } };
}
function completion(body: unknown) { return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(body) } }] })); }

it("Não usar o Jev cancela notas da Montagem e descarta uma resposta que ignora abort", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { openaiApiKey: "user-fake-openai-123456", typesafeApiKey: "stored-jev", typesafe: true });
  await createProject(projectDir, fillerProject("é"));
  const entered = deferred(), release = deferred(), returned = deferred(); let signal: AbortSignal | null | undefined;
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    signal = init?.signal; entered.resolve(); await release.promise;
    const body = JSON.parse(String(init?.body)); returned.resolve();
    return new Response(JSON.stringify({ model: body.model, answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: 0.9 }])) }));
  });
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, fetchImpl }); cleanup.push(() => app.close());
  cleanup.push(async () => { release.resolve(); });
  const base = `http://127.0.0.1:${app.port}`;
  expect((await fetch(base + "/project")).status).toBe(200); await entered.promise;
  const disabled = await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: '{"section":"jev","typesafe":false}' });
  expect(disabled.status).toBe(200); expect(signal?.aborted).toBe(true);
  release.resolve(); await returned.promise;
  await vi.waitFor(async () => {
    const state = await (await fetch(base + "/project")).json() as any;
    expect(state.fillerReport.pending).toBe(false);
    expect(state.fillerReport.occurrences.every((o: any) => !o.note)).toBe(true);
  });
  expect(await readAssemblyFillerNotes(projectDir)).toBeNull(); expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it("Raiz de Projetos avisa todas as Montagens carregadas ao desligar o Jev", async () => {
  const user = await folder(), root = await folder(), projectDir = join(root, "projeto");
  await mkdir(projectDir);
  await writeCredentials(user, { openaiApiKey: "user-fake-openai-123456", typesafeApiKey: "stored-jev", typesafe: true });
  await createProject(projectDir, fillerProject("é"));
  const entered = deferred(), release = deferred(); let signal: AbortSignal | null | undefined;
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    signal = init?.signal; entered.resolve(); await release.promise;
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ model: body.model, answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: 0.9 }])) }));
  });
  const app = await startApp({ projectsRoot: root, projectId: "projeto", projectDir, providerConfigDir: user, env: {}, port: 0, fetchImpl });
  cleanup.push(() => app.close());
  cleanup.push(async () => { release.resolve(); });
  const base = `http://127.0.0.1:${app.port}`;
  expect((await fetch(base + "/projects/projeto/project")).status).toBe(200); await entered.promise;
  const disabled = await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: '{"section":"jev","typesafe":false}' });
  expect(disabled.status).toBe(200); expect(signal?.aborted).toBe(true);
  release.resolve();
});

it("Raiz de Projetos avisa a Limpeza carregada ao desligar o Jev", async () => {
  const f = await cleanupFixture(true, { ambiguous: true, decision: { mode: "observe", model: "configured-model" } });
  await f.app.close();
  const user = await folder();
  await writeCredentials(user, { openaiApiKey: "user-fake-openai-123456", typesafeApiKey: "stored-jev", typesafe: true });
  const entered = deferred();
  const release = deferred();
  let signal: AbortSignal | null | undefined;
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    signal = init?.signal;
    entered.resolve();
    await release.promise;
    const body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ model: body.model, answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: 0.9 }])) }));
  });
  const id = basename(f.dir);
  const app = await startApp({
    projectsRoot: dirname(f.dir), projectId: id, projectDir: f.dir, ledgerScope: "project",
    input: f.options.input, executor: f.options.executor, providerConfigDir: user,
    env: f.options.env, port: 0, fetchImpl, autoStart: false,
  });
  cleanup.push(() => app.close());
  cleanup.push(async () => { release.resolve(); });
  const base = `http://127.0.0.1:${app.port}`;
  const pageResponse = await fetch(`${base}/projects/${encodeURIComponent(id)}/`);
  expect(pageResponse.status).toBe(200);
  const page = await pageResponse.text();
  const jobId = /\|\|\s*"([^"]+)"/.exec(page)?.[1];
  expect(jobId).toBeTruthy();
  const planned = await fetch(`${base}/projects/${encodeURIComponent(id)}/jobs/${jobId}/keep`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ keepList: "u001-u002" }),
  });
  expect(planned.status, await planned.text()).toBe(200);
  await entered.promise;
  const disabled = await fetch(`${base}/provider/keys`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: '{"section":"jev","typesafe":false}',
  });
  expect(disabled.status).toBe(200);
  expect(signal?.aborted).toBe(true);
  release.resolve();
});

it("troca de chave captura transporte/cache antes dos frames e reaproveita fala e cache do texto", async () => {
  const user = await folder(), projectDir = await folder(); await writeCredentials(user, { openaiApiKey: "first-fake-openai-key-123456" });
  await writeCredentials(projectDir, { openaiApiKey: "project-key-fake-123456" });
  const duration = await sourceProject(projectDir), entered = deferred(), release = deferred();
  const calls: { url: string; auth: string | null; model: string }[] = []; let block = true;
  const fetchImpl = (async (url, init) => { const body = JSON.parse(String(init?.body)); calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), model: body.model }); return completion({ spans: [{ id: "v", start: 0, end: duration, text: "cena", confidence: "observed", tags: [] }] }); }) as typeof fetch;
  const exec = executor(async () => { if (block) { block = false; entered.resolve(); await release.promise; } });
  const run = vi.spyOn(exec, "run");
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, executor: exec, fetchImpl, allowPaidVisual: true }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const active = post("/project/analyze", { sourceIds: ["a"], visual: true }); await entered.promise;
  expect((await post("/provider/keys", { section: "openai", openaiApiKey: "second-fake-openai-key-123456" })).status).toBe(200);
  release.resolve(); expect((await active).status).toBe(200);
  expect(calls).toEqual([{ url: OPENAI_URL, auth: "Bearer first-fake-openai-key-123456", model: "gpt-6-luna" }]);
  const indexing = () => run.mock.calls.filter(([call]) => call.args.includes("index")).length;
  const before = indexing();
  expect((await post("/project/analyze", { sourceIds: ["a"], visual: true })).status).toBe(200);
  expect(indexing()).toBe(before);
  expect(calls.length).toBeLessThanOrEqual(2);
  expect(calls.every(call => call.url === OPENAI_URL && call.model === "gpt-6-luna")).toBe(true);
  expect(calls.some(call => call.auth?.includes("project-key"))).toBe(false);
});

it("salvar Jev muda a próxima proposta e desligar conserva uma proposta já em andamento", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { openaiApiKey: "user-fake-openai-123456", typesafe: true, typesafeApiKey: "old-user" });
  await writeCredentials(projectDir, { typesafe: true, typesafeApiKey: "project-jev" });
  await sourceProject(projectDir);
  const entered = deferred(), release = deferred(); let block = true; const jevKeys: string[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url) === TYPESAFE_ENDPOINT) { jevKeys.push(new Headers(init?.headers).get("authorization")!); return new Response(JSON.stringify({ model: "jev-latest", answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: 0 }])) })); }
    if (block) { block = false; entered.resolve(); await release.promise; }
    return completion({ changedSceneIds: ["s"], scenes: [{ id: "s", selections: [{ speechId: "a:u1" }, { speechId: "a:u2" }], support: [], gaps: [] }], cutCandidates: [{ sceneId: "s", speechId: "a:u1", reason: "repetição" }], explanation: "teste" });
  }) as typeof fetch;
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, executor: executor(), fetchImpl, allowPaidModel: true }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post("/project/analyze", { sourceIds: ["a"], visual: false })).status).toBe(200);
  const propose = async () => { const current = await (await fetch(base + "/project")).json() as { project: { revision: number } }; return post("/project/propose", { baseRevision: current.project.revision, request: "organize" }); };
  const active = propose(); await entered.promise;
  expect((await post("/provider/keys", { section: "jev", typesafeApiKey: "new-user-fake-jev-123456", typesafe: true })).status).toBe(200);
  release.resolve(); expect((await active).status).toBe(200); expect(jevKeys).toEqual(["Bearer old-user"]);
  expect((await propose()).status).toBe(200); expect(jevKeys).toEqual(["Bearer old-user", "Bearer new-user-fake-jev-123456"]);
  expect((await post("/provider/keys", { section: "jev", typesafe: false })).status).toBe(200);
  expect((await propose()).status).toBe(200); expect(jevKeys).toHaveLength(2);
});

it("ponta a ponta: ligar o Sol pela tela faz a proposta da Montagem chamá-lo; em andamento conserva o Luna; voltar reaproveita os modelos", async () => {
  const user = await folder(), projectDir = await folder();
  await writeCredentials(user, { openaiApiKey: "user-sol-fake-key-1234567890" });
  await sourceProject(projectDir);
  const entered = deferred(), release = deferred(); let block = true;
  const calls: { url: string; model: string; auth: string | null }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), model: body.model, auth: new Headers(init?.headers).get("authorization") });
    if (block) { block = false; entered.resolve(); await release.promise; }
    return completion({ changedSceneIds: ["s"], scenes: [{ id: "s", selections: [{ speechId: "a:u1" }, { speechId: "a:u2" }], support: [], gaps: [] }], cutCandidates: [], explanation: "teste" });
  }) as typeof fetch;
  const app = await startApp({ projectDir, providerConfigDir: user, env: {}, port: 0, executor: executor(), fetchImpl, allowPaidModel: true }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await post("/project/analyze", { sourceIds: ["a"], visual: false })).status).toBe(200);
  const propose = async () => { const current = await (await fetch(base + "/project")).json() as { project: { revision: number } }; return post("/project/propose", { baseRevision: current.project.revision, request: "organize" }); };
  const active = propose(); await entered.promise;
  expect((await post("/provider/keys", { section: "openai", assemblyTextProvider: "openai" })).status).toBe(200);
  release.resolve(); expect((await active).status).toBe(200);
  expect(calls).toEqual([{ url: OPENAI_URL, model: "gpt-6-luna", auth: "Bearer user-sol-fake-key-1234567890" }]);
  expect((await propose()).status).toBe(200);
  expect(calls.at(-1)).toEqual({ url: OPENAI_URL, model: "gpt-6.1-sol", auth: "Bearer user-sol-fake-key-1234567890" });
  expect((await post("/provider/keys", { section: "openai", assemblyTextProvider: "text" })).status).toBe(200);
  expect((await propose()).status).toBe(200);
  expect(calls.at(-1)).toMatchObject({ url: OPENAI_URL, model: "gpt-6-luna" });
  expect(calls).toHaveLength(3);
});

it.each(["montagem", "limpeza"])("%s salva a chave da ElevenLabs e a autorização sem eco; remover a chave também retira a autorização", async mode => {
  const { user, base, post } = await boot(mode);
  const key = "eleven-fake-key-1234567890";
  const html = await (await fetch(base + "/settings", { headers: { accept: "text/html" } })).text();
  expect(html).toContain("ElevenLabs · Voz isolada");
  expect((await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>).voiceIsolation)
    .toEqual({ configured: false, authorized: false, enabled: false, source: "default" });

  const keyOnly = await post({ section: "elevenlabs", elevenlabsApiKey: key, voiceIsolation: false });
  expect(keyOnly.status).toBe(200);
  const keyOnlyText = await keyOnly.text();
  expect(keyOnlyText).not.toContain(key);
  expect((JSON.parse(keyOnlyText) as ReturnType<typeof keyProviderState>).voiceIsolation).toEqual({ configured: true, authorized: false, enabled: false, source: "user" });

  const authorized = await post({ section: "elevenlabs", elevenlabsApiKey: "", voiceIsolation: true });
  expect((await authorized.json() as ReturnType<typeof keyProviderState>).voiceIsolation).toEqual({ configured: true, authorized: true, enabled: true, source: "user" });
  expect(await readCredentials(user)).toMatchObject({ elevenlabsApiKey: key, voiceIsolation: true, typesafeApiKey: "old-jev", typesafe: true });
  if (process.platform !== "win32") expect((await stat(credentialsPath(user))).mode & 0o777).toBe(0o600);

  const before = await readFile(credentialsPath(user), "utf8");
  for (const invalid of [{ section: "elevenlabs", elevenlabsApiKey: key }, { section: "elevenlabs", voiceIsolation: "true" },
    { section: "elevenlabs", voiceIsolation: true, typesafe: true }, { section: "elevenlabs", voiceIsolation: true, elevenlabsApiKey: "curta" },
    { section: "jev", typesafe: true, voiceIsolation: true }, { section: "constructor", voiceIsolation: true }]) {
    const response = await post(invalid); expect(response.status).toBe(400); expect(await response.text()).not.toContain(key);
  }
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);

  const removed = await post({ section: "elevenlabs", removeKey: true });
  expect((await removed.json() as ReturnType<typeof keyProviderState>).voiceIsolation).toMatchObject({ configured: false, authorized: false, enabled: false });
  const after = await readCredentials(user);
  expect(after).not.toHaveProperty("elevenlabsApiKey");
  expect(after).toMatchObject({ voiceIsolation: false, typesafeApiKey: "old-jev", typesafe: true });
});
