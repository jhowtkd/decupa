import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAnalysisClient, credentialsPath, readCredentials, writeCredentials, type Credentials } from "@decupa/triage";
import { startApp } from "./server.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "settings-save-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true })); return dir;
}
async function boot(stored: Credentials, legacy: Record<string, unknown> = {}) {
  const user = await folder(), projectDir = await folder();
  if (Object.keys(legacy).length) { await mkdir(join(user, ".decupa"), { recursive: true }); await writeFile(credentialsPath(user), JSON.stringify({ ...legacy, ...stored }), { mode: 0o600 }); }
  else await writeCredentials(user, stored);
  const calls: { url: string; auth: string | null; model: string }[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), model: JSON.parse(String(init?.body)).model });
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] }));
  });
  const app = await startApp({ projectDir, port: 0, providerConfigDir: user, env: {}, fetchImpl });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const post = (fields: object, section = "openai") => fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ section, ...fields }) });
  const raw = async () => JSON.parse(await readFile(credentialsPath(user), "utf8"));
  // Relê o arquivo depois de ambos os merges, como a próxima operação faz.
  const send = async () => createAnalysisClient({ stored: await readCredentials(user), env: {}, fetchImpl }).send([{ type: "text", text: "Teste local sem conteúdo de projeto." }]);
  return { user, post, raw, send, calls, fetchImpl };
}

const LEGACY_CUSTOM = { preset: "custom", apiKey: "old-muse-key", model: "muse-spark", baseUrl: "https://meta.example/v1/chat/completions", visualProvider: "text" };

it("(a) arquivo antigo (custom) + chave nova da OpenAI: os campos antigos somem do arquivo, o Jev é preservado e a chave nova só vai à OpenAI", async () => {
  const { post, raw, send, calls } = await boot({ typesafeApiKey: "preserved-jev-key", typesafe: true }, LEGACY_CUSTOM);
  expect((await post({ openaiApiKey: "new-openai-key-123456" })).status).toBe(200);
  // Confere o arquivo, não só o objeto devolvido pelo validador.
  const saved = await raw();
  await send();
  expect(calls).toEqual([{ url: "https://api.openai.com/v1/chat/completions", auth: "Bearer new-openai-key-123456", model: "gpt-6-luna" }]);
  expect(saved).toEqual({ openaiApiKey: "new-openai-key-123456", typesafeApiKey: "preserved-jev-key", typesafe: true });
});

it("(b) enquanto o arquivo antigo não é substituído, a análise para sem chamar ninguém e a chave antiga não sai", async () => {
  const { user, send, calls, fetchImpl } = await boot({}, { preset: "zai", apiKey: "saved-zai-key", model: "glm-custom" });
  const before = await readFile(credentialsPath(user), "utf8");
  await expect(send()).rejects.toThrow(/OPENAI_API_KEY.*credenciais antigas/s);
  expect(fetchImpl).not.toHaveBeenCalled(); expect(calls).toEqual([]);
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
});

it("(c) campos de provedor, modelo ou endpoint dão 400 e conservam o arquivo byte a byte", async () => {
  const { user, post, send, calls, fetchImpl } = await boot({ openaiApiKey: "saved-openai-key-123456" });
  const before = await readFile(credentialsPath(user), "utf8");
  for (const fields of [{ preset: "gemini", apiKey: "k" }, { baseUrl: "https://other.example/v1/chat/completions", openaiApiKey: "new-openai-key-123456" }, { model: "muse", openaiApiKey: "new-openai-key-123456" }])
    expect((await post(fields)).status).toBe(400);
  expect((await post({ openaiApiKey: "new-openai-key-123456" }, "text")).status).toBe(400);
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
  expect(fetchImpl).not.toHaveBeenCalled();
  await send();
  expect(calls).toEqual([{ url: "https://api.openai.com/v1/chat/completions", auth: "Bearer saved-openai-key-123456", model: "gpt-6-luna" }]);
});

it("trocar só a chave da OpenAI não grava modelo nem endpoint no arquivo", async () => {
  const { post, raw } = await boot({ openaiApiKey: "old-openai-key-123456" });
  expect((await post({ openaiApiKey: "new-openai-key-123456" })).status).toBe(200);
  expect(await raw()).toEqual({ openaiApiKey: "new-openai-key-123456" });
});
