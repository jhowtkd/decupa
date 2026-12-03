import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { isolateVoice, VOICE_ISOLATOR_URL, VoiceIsolatorError } from "./voice-isolator.ts";

const KEY = randomUUID();
let dir: string;
let audioPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "decupa-isolator-"));
  audioPath = join(dir, "audio.wav");
  await writeFile(audioPath, "RIFF fake wav");
});

const call = (fetchImpl: typeof fetch, extra: { signal?: AbortSignal; timeoutMs?: number } = {}) => isolateVoice({
  audioPath, outputPath: join(dir, "isolated.mp3"), apiKey: KEY, timeoutMs: extra.timeoutMs ?? 5_000, signal: extra.signal, fetchImpl,
});

const failure = async (fetchImpl: typeof fetch, extra?: { signal?: AbortSignal; timeoutMs?: number }) => {
  const error = await call(fetchImpl, extra).then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(VoiceIsolatorError);
  expect(String((error as Error).message)).not.toContain(KEY);
  return (error as VoiceIsolatorError).reason;
};

describe("isolateVoice", () => {
  it("não culpa a ElevenLabs quando o WAV local não abre ou a resposta não pode ser gravada", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => { calls++; return new Response("mp3", { headers: { "content-type": "audio/mpeg" } }); };
    const opts = { apiKey: KEY, timeoutMs: 5_000, fetchImpl };
    await expect(isolateVoice({ ...opts, audioPath: join(dir, "sumiu.wav"), outputPath: join(dir, "out.mp3") }))
      .rejects.toMatchObject({ reason: "local-failure" });
    expect(calls).toBe(0);
    await expect(isolateVoice({ ...opts, audioPath, outputPath: dir })).rejects.toMatchObject({ reason: "local-failure" });
    expect(calls).toBe(1);
  });

  it("envia o áudio no contrato documentado e grava a resposta", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    await call(async (input, init) => {
      seen.push({ url: String(input), init: init! });
      return new Response("mp3 isolado", { headers: { "content-type": "audio/mpeg" } });
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://api.elevenlabs.io/v1/audio-isolation");
    expect(seen[0]!.url).toBe(VOICE_ISOLATOR_URL);
    expect(seen[0]!.init.method).toBe("POST");
    expect(seen[0]!.init.headers).toEqual({ "xi-api-key": KEY });
    expect(seen[0]!.init.redirect).toBe("error");
    const body = seen[0]!.init.body as FormData;
    expect([...body.keys()]).toEqual(["audio"]);
    const audio = body.get("audio") as File;
    expect(audio.name).toBe("audio.wav");
    expect(audio.type).toBe("audio/wav");
    expect(await audio.text()).toBe("RIFF fake wav");
    expect(await readFile(join(dir, "isolated.mp3"), "utf8")).toBe("mp3 isolado");
  });

  it.each([
    [401, "key-rejected"], [403, "key-rejected"], [402, "quota"], [429, "quota"],
    [400, "file-rejected"], [413, "file-rejected"], [422, "file-rejected"], [500, "provider-failure"], [503, "provider-failure"],
  ] as const)("traduz o status %i em %s sem repassar o corpo do provedor", async (status, reason) => {
    expect(await failure(async () => new Response(JSON.stringify({ detail: { message: `eco ${KEY}` } }), { status }))).toBe(reason);
  });

  it("trata resposta sem áudio, corpo vazio e queda de rede como falha do provedor", async () => {
    expect(await failure(async () => new Response("{}", { headers: { "content-type": "application/json" } }))).toBe("provider-failure");
    expect(await failure(async () => new Response("", { headers: { "content-type": "audio/mpeg" } }))).toBe("provider-failure");
    expect(await failure(async () => { throw new TypeError("fetch failed"); })).toBe("provider-failure");
  });

  it("desiste no tempo limite", async () => {
    const hang: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
    });
    expect(await failure(hang, { timeoutMs: 20 })).toBe("timeout");
  });

  it("repassa o cancelamento de quem chamou sem virar falha do provedor", async () => {
    const controller = new AbortController();
    const hang: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
      controller.abort();
    });
    const error = await call(hang, { signal: controller.signal }).then(() => null, (reason: unknown) => reason);
    expect(error).not.toBeNull();
    expect(error).not.toBeInstanceOf(VoiceIsolatorError);
  });
});
