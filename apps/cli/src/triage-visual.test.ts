import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeCredentials } from "@decupa/triage";
import { runTriage } from "./triage.ts";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const credentials = { openaiApiKey: "openai-fake" };
const triageFrames = async () => ({ dataUrls: ["data:image/jpeg;base64,AAAA"], everySeconds: 5 });
const isInspect = (body: { messages: { content: { type: string; text?: string }[] }[] }) =>
  body.messages[0]!.content.some(part => part.type === "text" && /unidade: u\d/.test(part.text ?? ""));

async function fixture(ids = ["u1"]) {
  const dir = await mkdtemp(join(tmpdir(), "inspect-"));
  await writeCredentials(dir, credentials);
  const indexPath = join(dir, "speech_index.json"), videoPath = join(dir, "v.mp4"), frame = join(dir, "frame.jpg");
  const units = ids.map((id, index) => ({ id, index, start: index * 3, end: index * 3 + 3, duration: 3, text: `Frase ${id} completa para preservar o conteúdo principal.` }));
  await writeFile(indexPath, JSON.stringify({ source_duration: ids.length * 3, budget: { lossless_floor_seconds: ids.length * 3 }, units }));
  await writeFile(videoPath, "fake video"); await writeFile(frame, "fake jpeg");
  return { dir, opts: { indexPath, videoPath, outDir: join(dir, "out"), projectDir: dir, credentialsDir: dir, targetSeconds: 2, routeMode: "off" as const, triageFrames,
    visual: ids.map(id => ({ id, looksAway: false, handOnFace: false, noFace: false, ambiguous: true, samples: [] })), extractFrames: async () => [frame] } };
}

it("estrutura, densidade e inspect vão para a OpenAI no Luna com a chave salva; a chave do ambiente não entra, e o segundo run vem do cache", async () => {
  const { opts } = await fixture();
  const calls: { url: string; auth: string | null; model: string; inspect: boolean }[] = [];
  const fetchImpl = (async (url, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), model: body.model, inspect: isInspect(body) });
    const result = isInspect(body) ? { unitId: "u1", decision: "keep", note: "observado" } : { claims: [], candidates: [] };
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as typeof fetch;
  const first = await runTriage({ ...opts, env: { OPENAI_API_KEY: "openai-do-ambiente" }, fetchImpl });
  expect(calls).toHaveLength(3);
  expect(calls.filter(call => call.inspect)).toHaveLength(1);
  for (const call of calls) { expect(call.url).toBe(OPENAI_URL); expect(call.model).toBe("gpt-6-luna"); expect(call.auth).toBe("Bearer openai-do-ambiente"); }
  const again = await runTriage({ ...opts, env: { OPENAI_API_KEY: "outra-chave" }, fetchImpl });
  expect(calls).toHaveLength(3); expect(again.keepList).toBe(first.keepList);
});

it("sem chave da OpenAI a triagem para antes de qualquer chamada, dizendo o que falta", async () => {
  const { dir, opts } = await fixture();
  await mkdir(join(dir, ".decupa"), { recursive: true });
  await writeFile(join(dir, ".decupa", "credentials"), JSON.stringify({ preset: "zai", apiKey: "chave-antiga" }));
  let calls = 0;
  const fetchImpl = (async () => { calls++; throw Error("sem rede"); }) as typeof fetch;
  await expect(runTriage({ ...opts, env: {}, fetchImpl })).rejects.toThrow(/OPENAI_API_KEY.*credenciais antigas/s);
  expect(calls).toBe(0);
});

it("cache gravado pela versão anterior (outro provedor) não é reaproveitado", async () => {
  const { opts } = await fixture(); const dir = join(opts.outDir, "triage_cache"); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "legado.json"), "[]");
  let calls = 0;
  const fetchImpl = (async (_url, init) => {
    calls++;
    const result = isInspect(JSON.parse(String(init?.body))) ? { unitId: "u1", decision: "keep", note: "x" } : { claims: [], candidates: [] };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
  }) as typeof fetch;
  await runTriage({ ...opts, env: {}, fetchImpl });
  expect(calls).toBe(3);
});

it.each([401, 403, 429])("inspect HTTP %s mostra causa sem chave e evita repetir falha permanente", async status => {
  const { opts } = await fixture(["u1", "u2"]); let inspectCalls = 0, otherCalls = 0;
  const fetchImpl = (async (_url, init) => {
    if (!isInspect(JSON.parse(String(init?.body)))) { otherCalls++; return new Response(JSON.stringify({ choices: [{ message: { content: '{"claims":[],"candidates":[]}' } }] })); }
    inspectCalls++;
    return new Response(JSON.stringify({ error: { code: status === 429 ? "insufficient_quota" : "invalid_api_key", message: "key sk-…fake refused" } }), { status });
  }) as typeof fetch;
  const result = await runTriage({ ...opts, env: {}, fetchImpl });
  const message = status === 429 ? "visão: cota OpenAI esgotada" : "visão: chave OpenAI recusada";
  expect(result.reviewFlags.map(flag => flag.message)).toEqual([message, message]);
  expect(inspectCalls).toBe(1); expect(otherCalls).toBe(2); // estrutura e densidade; a segunda unidade não chama de novo
});

it("cancelamento de inspect interrompe antes da densidade", async () => {
  const { opts } = await fixture(); const controller = new AbortController(); const inspects: boolean[] = [];
  const fetchImpl = (async (_url, init) => {
    const inspect = isInspect(JSON.parse(String(init?.body))); inspects.push(inspect);
    if (inspect) {
      expect(init?.signal?.aborted).toBe(false); controller.abort(); expect(init?.signal?.aborted).toBe(true);
      throw controller.signal.reason;
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"claims":[]}' } }] }));
  }) as typeof fetch;
  await expect(runTriage({ ...opts, signal: controller.signal, env: {}, fetchImpl })).rejects.toMatchObject({ name: "AbortError" });
  expect(inspects).toEqual([false, true]);
});
