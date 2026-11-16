import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createVisualClient, OPENAI_BASE, OPENAI_VISUAL_MODEL, payloadProfileKey, writeCredentials } from "@decupa/triage";
import { analysisCacheDir } from "./analysis.ts";
import { fixtureAssembly } from "./fixture.ts";
import { describeSource, VISUAL_PROMPT_VERSION } from "./model.ts";
import { visualIdentityKey } from "./visual-identity.ts";

const spans = [{ id: "a:w0:0", sourceId: "a", start: 0, end: 3, text: "cache", confidence: "observed", tags: [] }];

async function cacheWith(dir: string, sha256: string, entry: { providerKey: string; model: string; payloadProfile?: string }) {
  const identityKey = createHash("sha256").update(JSON.stringify({ version: "visual-v4", providerKey: entry.providerKey, model: entry.model,
    ...(entry.payloadProfile ? { payloadProfile: entry.payloadProfile } : {}), profile: "baseline", promptVersion: 3, sampleFps: 1, frameMaxSize: 480 })).digest("hex");
  const cacheDir = join(analysisCacheDir(dir, sha256), `visual-v4-${identityKey}`);
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(cacheDir, "w-0-3.json"), JSON.stringify({ version: "visual-v4", sha256, promptVersion: 3, model: entry.model,
    providerKey: entry.providerKey, identityKey, inputMode: "frames", sampleFps: 1, window: { start: 0, end: 3, fetchStart: 0 }, spans }));
  return identityKey;
}

it("Montagem reaproveita envelope e identidade visual do Luna (OpenAI) sem chamadas, e a chave não entra na identidade", async () => {
  const dir = await mkdtemp(join(tmpdir(), "visual-cache-"));
  const stored = { openaiApiKey: "fake" };
  await writeCredentials(dir, stored);
  const source = { ...fixtureAssembly().sources[0]!, path: join(dir, "missing.mp4") };
  // Forma literal da identidade atual, sem usar o resolvedor novo para gravar.
  const identityKey = await cacheWith(dir, source.sha256, { providerKey: OPENAI_BASE, model: OPENAI_VISUAL_MODEL,
    payloadProfile: payloadProfileKey({ profile: "openai-reasoning-none", model: OPENAI_VISUAL_MODEL, baseUrl: OPENAI_BASE, apiKey: "x" } as never) });
  let calls = 0;
  const client = createVisualClient({ stored, env: {}, fetchImpl: async () => { calls++; throw Error("sem rede"); } });
  expect(visualIdentityKey(client, "baseline", VISUAL_PROMPT_VERSION)).toBe(identityKey);
  expect(visualIdentityKey(createVisualClient({ stored: { openaiApiKey: "outra" }, env: {} }), "baseline", VISUAL_PROMPT_VERSION)).toBe(identityKey);
  const result = await describeSource(source, dir, new AbortController().signal, {
    client, exec: { run: async () => { calls++; throw Error("sem extração"); } },
  });
  expect(result).toEqual(spans); expect(calls).toBe(0);
});

it("cache gravado por outro provedor (Z.ai) não é reaproveitado: a análise tenta extrair de novo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "visual-cache-old-"));
  const source = { ...fixtureAssembly().sources[0]!, path: join(dir, "missing.mp4") };
  await cacheWith(dir, source.sha256, { providerKey: "https://api.z.ai/api/coding/paas/v4/chat/completions", model: "glm-5.3-flash" });
  let extractions = 0;
  const client = createVisualClient({ stored: { openaiApiKey: "fake" }, env: {}, fetchImpl: async () => { throw Error("sem rede"); } });
  await expect(describeSource(source, dir, new AbortController().signal, {
    client, exec: { run: async () => { extractions++; throw Error("sem extração"); } },
  })).rejects.toThrow();
  expect(extractions).toBeGreaterThan(0);
});
