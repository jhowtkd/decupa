import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createVisualClient, writeCredentials } from "@decupa/triage";
import { resolveAppTransports } from "./analysis-transports.ts";
import { describeSource } from "./assembly/model.ts";
import { fixtureAssembly } from "./assembly/fixture.ts";
import { SpawnExecutor } from "./pipeline.ts";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const stored = { openaiApiKey: "guardada-fake" };
const env = { OPENAI_API_KEY: "openai-fake" };
const success = (text: string) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: text } }] }));

it("servidor resolve transporte e identidade juntos, sem reler o ambiente: texto e imagem vão à OpenAI no Luna", async () => {
  const calls: { url: string; auth: string; body: any }[] = [];
  const fetchImpl = (async (url, init) => { calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization")!, body: JSON.parse(String(init?.body)) }); return success("{}"); }) as typeof fetch;
  const snapshot: Record<string, string | undefined> = { ...env };
  const transports = resolveAppTransports({ stored, env: snapshot, fetchImpl });
  snapshot.OPENAI_API_KEY = "alterada";
  snapshot.DECUPA_ASSEMBLY_TEXT_PROVIDER = "invalido-depois-da-subida";
  await transports.visualClient.send([{ type: "image_url", image_url: { url: "data:image/jpeg;base64,AA==" } }]);
  await transports.textSend([{ type: "text", text: "proposta JSON" }]);
  expect(calls.map(c => [c.url, c.auth, c.body.model])).toEqual([
    [OPENAI_URL, "Bearer openai-fake", "gpt-6-luna"],
    [OPENAI_URL, "Bearer openai-fake", "gpt-6-luna"],
  ]);
  expect(transports.visualClient.model).toBe(calls[0]!.body.model);
  expect(transports.visualClient.providerKey).toBe(calls[0]!.url);
  expect(transports.textKey).not.toContain("fake");
});

it("sem chave da OpenAI, texto e imagem falham dizendo o que falta, sem nenhuma chamada", async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls++; return success("{}"); }) as typeof fetch;
  const transports = resolveAppTransports({ env: {}, fetchImpl });
  await expect(transports.visualClient.send([])).rejects.toThrow(/OPENAI_API_KEY.*Falta a chave da OpenAI/s);
  await expect(transports.textSend([])).rejects.toThrow(/OPENAI_API_KEY/);
  expect(calls).toBe(0);
});

it("arquivo de credenciais antigo (outro provedor): a chave antiga nunca é enviada e a mensagem pede a da OpenAI", async () => {
  const legacy = { legacyProvider: true as const };
  let calls = 0;
  const fetchImpl = (async () => { calls++; return success("{}"); }) as typeof fetch;
  const transports = resolveAppTransports({ stored: legacy, env: {}, fetchImpl });
  await expect(transports.textSend([])).rejects.toThrow(/credenciais antigas.*não são mais usadas/s);
  await expect(transports.visualClient.send([])).rejects.toThrow(/credenciais antigas/);
  expect(calls).toBe(0);
});

it("primeira configuração pela tela funciona na sessão, sem reler variáveis do shell", async () => {
  let current: typeof stored | null = null;
  const calls: { url: string; auth: string }[] = [];
  const fetchImpl = (async (url, init) => { calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization")! }); return success("{}"); }) as typeof fetch;
  const startupEnv: Record<string, string | undefined> = {};
  const transports = resolveAppTransports({ env: startupEnv, fetchImpl, loadStored: async () => current });
  await expect(transports.textSend([])).rejects.toThrow(/OPENAI_API_KEY/);
  current = stored; startupEnv.OPENAI_API_KEY = "nao-deve-ser-usada";
  await transports.textSend([]); await transports.visualClient.send([]);
  expect(calls).toEqual([{ url: OPENAI_URL, auth: "Bearer guardada-fake" }, { url: OPENAI_URL, auth: "Bearer guardada-fake" }]);
  expect(transports.visualClient.model).toBe("gpt-6-luna");
});

it("padrão: o texto da Montagem vai ao Luna com o payload exato (sem campos do Sol)", async () => {
  let body: string | undefined;
  const calls: string[] = [];
  const fetchImpl = (async (url, init) => { calls.push(String(url)); body = String(init?.body); return success("{}"); }) as typeof fetch;
  const transports = resolveAppTransports({ stored, env: {}, fetchImpl });
  expect(JSON.parse(transports.textKey)[0]).toBe("gpt-6-luna");
  const content = [{ type: "text", text: "proposta" }];
  await transports.textSend(content);
  expect(calls).toEqual([OPENAI_URL]);
  expect(body).toBe(JSON.stringify({
    model: "gpt-6-luna", messages: [{ role: "user", content }],
    reasoning_effort: "none", max_completion_tokens: 16_000, store: false, response_format: { type: "json_object" },
  }));
});

it("DECUPA_ASSEMBLY_TEXT_PROVIDER=openai com chave: a Montagem chama o Sol com o payload exato e muda textKey", async () => {
  let body: string | undefined;
  const calls: { url: string; auth: string }[] = [];
  const fetchImpl = (async (url, init) => { calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization")! }); body = String(init?.body); return success("{}"); }) as typeof fetch;
  const luna = resolveAppTransports({ stored, env: {}, fetchImpl });
  const sol = resolveAppTransports({ stored, env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai", OPENAI_API_KEY: "sol-fake" }, fetchImpl });
  expect(sol.textKey).not.toBe(luna.textKey);
  const content = [{ type: "text", text: "proposta" }];
  await sol.textSend(content);
  expect(calls).toEqual([{ url: OPENAI_URL, auth: "Bearer sol-fake" }]);
  expect(body).toBe(JSON.stringify({
    model: "gpt-6.1-sol", messages: [{ role: "user", content }],
    reasoning_effort: "medium", max_completion_tokens: 16_000, store: false, response_format: { type: "json_object" },
  }));
});

it("Sol escolhido sem chave da OpenAI falha explícito, sem chamada", async () => {
  let calls = 0;
  const fetchImpl = (async () => { calls++; return success("{}"); }) as typeof fetch;
  const sol = resolveAppTransports({ env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai" }, fetchImpl });
  await expect(sol.textSend([])).rejects.toThrow(/OPENAI_API_KEY/);
  expect(calls).toBe(0);
});

it("valor inválido de DECUPA_ASSEMBLY_TEXT_PROVIDER falha na subida", () => {
  expect(() => resolveAppTransports({ stored, env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "sol-direto" } })).toThrow(/DECUPA_ASSEMBLY_TEXT_PROVIDER/);
});

it("voltar ao Luna depois do Sol reaproveita a identidade (e o cache) do Luna", async () => {
  const fetchImpl = (async () => success("{}")) as typeof fetch;
  const first = resolveAppTransports({ stored, env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "text" }, fetchImpl });
  const sol = resolveAppTransports({ stored, env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai", OPENAI_API_KEY: "sol-fake" }, fetchImpl });
  const back = resolveAppTransports({ stored, env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "text" }, fetchImpl });
  expect(back.textKey).toBe(first.textKey);
  expect(back.textKey).not.toBe(sol.textKey);
});

it("Montagem usa o Luna, isola perfil e conserva IDs/fala ao trocar a chave", async () => {
  const dir = await mkdtemp(join(tmpdir(), "luna-assembly-"));
  await writeCredentials(dir, stored);
  const source = { ...fixtureAssembly().sources[0]!, durationSeconds: 2, path: join(dir, "fake.mp4") };
  vi.spyOn(SpawnExecutor.prototype, "run").mockImplementation(async call => {
    const pattern = call.args.at(-1)!;
    await writeFile(pattern.replace("%03d", "000"), "fake jpeg");
    await writeFile(pattern.replace("%03d", "001"), "fake jpeg");
    return { code: 0, stdout: "", stderr: "" };
  });
  const calls: string[] = [];
  const fetchImpl = (async (url) => { calls.push(String(url)); return success(JSON.stringify({ spans: [{ id: "local", start: 0, end: 2, text: "objeto", confidence: "observed", tags: [] }] })); }) as typeof fetch;
  vi.stubGlobal("fetch", fetchImpl);
  const signal = new AbortController().signal;
  vi.stubEnv("OPENAI_API_KEY", "openai-fake");
  const first = await describeSource(source, dir, signal);
  vi.stubEnv("OPENAI_API_KEY", "outra-fake");
  const replay = await describeSource(source, dir, signal);
  expect(calls).toEqual([OPENAI_URL]);
  expect(replay).toEqual(first);
  const profileChanged = createVisualClient({ env, fetchImpl, maxTokens: 8000 });
  await describeSource(source, dir, signal, { client: profileChanged, exec: new SpawnExecutor() });
  expect(calls).toHaveLength(2);
});
