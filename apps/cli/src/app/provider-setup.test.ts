import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { credentialsPath, readCredentials } from "@decupa/triage";
import { startApp } from "./server.ts";
import { validateProvider } from "./provider-setup.ts";
import { keyProviderState } from "./provider-visual.ts";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
const json = (body: unknown, origin?: string) => ({ method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
async function tmp(prefix: string) { const dir = await mkdtemp(join(tmpdir(), prefix)); cleanup.push(() => rm(dir, { recursive: true, force: true })); return dir; }

it("valida configuração sem chamar o provedor: só a chave da OpenAI, e a do Jev é opcional", () => {
  expect(() => validateProvider({})).toThrow();
  expect(() => validateProvider({ openaiApiKey: " " })).toThrow();
  // Nada que escolha provedor, modelo ou endpoint entra, nem como campo extra.
  for (const extra of [{ preset: "zai" }, { preset: "gemini", apiKey: "x" }, { baseUrl: "http://example.com" }, { model: "m" }, { visualProvider: "openai" }, { assemblyTextProvider: "openai" }])
    expect(() => validateProvider({ openaiApiKey: "luna-fake-key-123456789", ...extra })).toThrow();
  expect(() => validateProvider({ preset: "zai", apiKey: "x" })).toThrow();
  expect(validateProvider({ openaiApiKey: " luna-fake-key-123456789 " })).toEqual({ openaiApiKey: "luna-fake-key-123456789" });
});

it("primeira abertura vazia não salva consentimento nem ativa uma chave que apareça depois", async () => {
  const dir = await tmp("first-without-consent-");
  const options = { projectDir: join(dir, "project"), providerConfigDir: dir, port: 0 };
  const app = await startApp({ ...options, env: {} }); cleanup.push(() => app.close());
  const response = await fetch(`http://127.0.0.1:${app.port}/provider`, json({ openaiApiKey: "luna-fake-key-123456789", typesafeApiKey: "", typesafe: true }));
  expect(response.status).toBe(200); expect(await readCredentials(dir)).not.toHaveProperty("typesafe");
  await app.close();
  const next = await startApp({ ...options, env: { TYPESAFE_API_KEY: "new-env-key" } }); cleanup.push(() => next.close());
  const state = await (await fetch(`http://127.0.0.1:${next.port}/provider/keys`)).json() as ReturnType<typeof keyProviderState>;
  expect(state.jev).toMatchObject({ configured: true, enabled: false, notice: "Decisões automáticas desligadas: ative o Jev →" });
  expect(await readCredentials(dir)).not.toHaveProperty("typesafe");
});

it("primeira abertura (POST /provider) rejeita assemblyTextProvider: a primeira configuração não tem como ativar o Sol", async () => {
  const dir = await tmp("first-no-assembly-text-");
  const app = await startApp({ projectDir: join(dir, "project"), providerConfigDir: dir, env: {}, port: 0 }); cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  // R3.1 sem-chave: a primeira abertura serve o app (sem barreira 428 nem
  // formulário de setup na raiz); a chave entra depois, na triagem ou em /settings.
  const html = await (await fetch(base)).text();
  expect(html).toContain("visual-provider-notice"); expect(html).not.toContain("Configure a IA do Decupa");
  expect((await fetch(base + "/provider", json({ openaiApiKey: "luna-fake-key-123456789", assemblyTextProvider: "openai" }))).status).toBe(400);
  expect(await readCredentials(dir)).toBeNull();
  expect((await fetch(base + "/provider", json({ openaiApiKey: "luna-fake-key-123456789" }))).status).toBe(200);
  expect(await readCredentials(dir)).not.toHaveProperty("assemblyTextProvider");
  const state = await (await fetch(base + "/provider/keys")).json() as any;
  expect(state.assemblyText).toMatchObject({ provider: "text", source: "default", model: "gpt-6-luna" });
});

it("primeira configuração apara só as pontas das chaves opcionais", () => {
  const fields = { openaiApiKey: " \nluna-fake-key-123456789\r\n", typesafeApiKey: "\njev-fake-key-1234567890 " };
  expect(validateProvider(fields)).toMatchObject({ openaiApiKey: "luna-fake-key-123456789", typesafeApiKey: "jev-fake-key-1234567890", typesafe: true });
  for (const field of ["openaiApiKey", "typesafeApiKey"]) expect(() => validateProvider({ ...fields, [field]: "fake-key-12345\n678901234" })).toThrow();
});

it.each([
  [{ openaiApiKey: "luna-fake-key-123456789", typesafeApiKey: "jev-fake-key-1234567890", typesafe: true }, null, true, true],
  [{ openaiApiKey: "luna-fake-key-123456789", typesafe: true }, "Decisões automáticas desligadas: ative o Jev →", true, false],
  [{ openaiApiKey: "luna-fake-key-123456789", typesafe: false }, null, true, false],
] as const)("primeira abertura aceita a chave da OpenAI e as escolhas do Jev %j", async (fields, notice, configured, jevEnabled) => {
  const dir = await tmp("first-keys-");
  const app = await startApp({ projectDir: join(dir, "project"), providerConfigDir: dir, env: {}, port: 0 }); cleanup.push(() => app.close());
  // R3.1 sem-chave: sem chave o app abre (faixa de aviso, sem 428); o
  // first-save continua no POST /provider.
  const base = `http://127.0.0.1:${app.port}`, html = await (await fetch(base)).text();
  expect(html).toContain("visual-provider-notice"); expect(html).not.toContain("Configure a IA do Decupa");
  const saved = await fetch(base + "/provider", json(fields));
  expect(saved.status).toBe(200); expect(await saved.text()).not.toContain("fake-key");
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.openai).toMatchObject({ configured, source: "user" });
  expect(state.jev.enabled).toBe(jevEnabled);
  if (notice === null) expect(state.notice).toBeNull(); else expect(state.notice).toBe(state.jev.notice);
  expect(await (await fetch(base)).text()).not.toContain("Configure a IA do Decupa");
});

it.each(["montagem", "limpeza"])("%s abre sem configuração, protege a chave e reutiliza em novo projeto", async (mode) => {
  const dir = await tmp("decupa-onboarding-");
  const options = mode === "montagem" ? { projectDir: join(dir, "project") } : { input: join(FIXTURES, "clip.mp4"), workDir: join(dir, "work"), autoStart: false };
  const app = await startApp({ ...options, port: 0, providerConfigDir: dir, env: {} });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  // R3.1 sem-chave: o app abre sem chave (uso local liberado); a forma de
  // configurar continua igual (POST /provider) e vale para o próximo projeto.
  const root = await (await fetch(base)).text();
  expect(root).toContain("visual-provider-notice"); expect(root).not.toContain("Configure a IA do Decupa");
  if (mode === "montagem") expect((await fetch(base + "/project")).status).toBe(200);
  else expect((await fetch(base + `/jobs/${app.jobId}`)).status).toBe(200);
  const post = (body: unknown, origin = base) => fetch(base + "/provider", json(body, origin));
  expect((await post({ openaiApiKey: "" })).status).toBe(400);
  expect((await post({ openaiApiKey: "test-secret-key-123456" }, "https://evil.example")).status).toBe(403);
  const saved = await post({ openaiApiKey: "test-secret-key-123456" });
  expect(saved.status).toBe(200);
  expect(await saved.text()).not.toContain("test-secret");
  expect((await readCredentials(dir))?.openaiApiKey).toBe("test-secret-key-123456");
  expect((await post({ openaiApiKey: "replacement-key-123456" })).status).toBe(409);
  expect(await (await fetch(base)).text()).not.toContain("Configure a IA do Decupa");
  const next = await startApp({ projectDir: join(dir, "next"), port: 0, providerConfigDir: dir });
  cleanup.push(() => next.close());
  expect(await (await fetch(`http://127.0.0.1:${next.port}`)).text()).not.toContain("Configure a IA do Decupa");
});

it("arquivo antigo (Z.ai/Gemini/MiniMax/endpoint): o app abre, a primeira configuração segue aberta e a chave antiga não é copiada", async () => {
  const dir = await tmp("decupa-legacy-setup-");
  await mkdir(join(dir, ".decupa"), { recursive: true });
  await writeFile(credentialsPath(dir), JSON.stringify({ preset: "gemini", apiKey: "old-gemini-secret", model: "m", visualProvider: "openai", typesafeApiKey: "kept-jev-key-1234567" }));
  const app = await startApp({ projectDir: join(dir, "project"), port: 0, providerConfigDir: dir, env: {} });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const page = await (await fetch(base)).text();
  expect(page).toContain("credenciais antigas"); expect(page).not.toContain("old-gemini-secret");
  const state = await (await fetch(base + "/provider/keys")).json() as ReturnType<typeof keyProviderState>;
  expect(state.openai).toMatchObject({ configured: false }); expect(state.openai.notice).toContain("credenciais antigas");
  expect(JSON.stringify(state)).not.toContain("old-gemini-secret");
  // A chave antiga nunca vira a da OpenAI, nem pelo POST antigo.
  expect((await fetch(base + "/provider", json({ preset: "gemini", apiKey: "old-gemini-secret" }))).status).toBe(400);
  expect((await fetch(base + "/provider", json({ openaiApiKey: "new-openai-key-1234567890" }))).status).toBe(200);
  const raw = await readFile(credentialsPath(dir), "utf8");
  expect(raw).not.toMatch(/old-gemini-secret|preset|gemini|visualProvider/);
  expect(await readCredentials(dir)).toEqual({ openaiApiKey: "new-openai-key-1234567890", typesafeApiKey: "kept-jev-key-1234567" });
});

it("grava a chave da empresa da OpenAI no boot e pula o formulário; variáveis de outros provedores não fazem nada", async () => {
  const dir = await tmp("decupa-company-boot-");
  const app = await startApp({
    projectDir: join(dir, "project"),
    port: 0,
    providerConfigDir: dir,
    env: { DECUPA_COMPANY_OPENAI_API_KEY: "empresa-secret-key-12345", DECUPA_COMPANY_API_KEY: "zai-empresa", DECUPA_COMPANY_PRESET: "zai" },
  });
  cleanup.push(() => app.close());
  const html = await (await fetch(`http://127.0.0.1:${app.port}`)).text();
  expect(html).not.toContain("Configure a IA do Decupa");
  expect(html).not.toMatch(/empresa-secret|zai-empresa/);
  expect(await readCredentials(dir)).toEqual({ openaiApiKey: "empresa-secret-key-12345" });
});
