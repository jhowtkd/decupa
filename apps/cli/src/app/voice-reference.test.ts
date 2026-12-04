import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { detectSilence } from "@decupa/acoustics";
import { createFileCoordinator } from "@decupa/coordinator";
import * as media from "@decupa/media";
import { CancelledError } from "@decupa/queue";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { VOICE_ISOLATOR_MAX_BYTES, VOICE_ISOLATOR_MAX_SECONDS } from "./voice-isolator.ts";
import {
  prepareVoiceReference, readVoiceReference, sharesTimeline, silencesForCuts, VOICE_REFERENCE_MECHANISM, VOICE_REFERENCE_STORE_TTL_MS,
  voiceReferenceAudio, voiceReferenceOutdated, voiceReferencePath, type VoiceReferenceDeps,
} from "./voice-reference.ts";

const run = promisify(execFile);
const { readPcm } = media;
const ff = (args: string[]) => run("ffmpeg", ["-v", "error", "-y", ...args]);
const KEY = randomUUID();
const mix = join(FIXTURES, "noisy-speech.wav");
const voice = join(FIXTURES, "noisy-speech-voice.wav");
const voiceMp3 = join(FIXTURES, "noisy-speech-voice.mp3");

let root: string;
let hourMix: string;
let hourVoice: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "decupa-voice-reference-"));
  hourMix = join(root, "hour-mix.wav");
  hourVoice = join(root, "hour-voice.wav");
  await ff(["-stream_loop", "399", "-i", mix, "-c", "copy", hourMix]);
  await ff(["-stream_loop", "399", "-i", voice, "-c", "copy", hourVoice]);
}, 180_000);

afterAll(async () => { await rm(root, { recursive: true, force: true }); });

function provider(answer: string | ((request: { bytes: number }) => Response | Promise<Response>), type = "audio/mpeg") {
  const requests: { url: string; key: string | undefined; bytes: number }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const audio = (init!.body as FormData).get("audio") as File;
    const request = { url: String(input), key: (init!.headers as Record<string, string>)["xi-api-key"], bytes: audio.size };
    requests.push(request);
    if (typeof answer !== "string") return answer(request);
    return new Response(await readFile(answer), { headers: { "content-type": type } });
  };
  return { requests, fetchImpl };
}

async function scenario(fetchImpl: typeof fetch, access: VoiceReferenceDeps["access"] = async () => ({ apiKey: KEY })) {
  const dir = await mkdtemp(join(root, "caso-"));
  const deps: VoiceReferenceDeps = { access, storeDir: join(dir, "store"), fetchImpl };
  const workDir = async (name = "work") => { await mkdir(join(dir, name), { recursive: true }); return join(dir, name); };
  return { dir, deps, workDir };
}

async function variant(name: string, filter: string, muxer: string[] = []): Promise<string> {
  const out = join(root, name);
  await ff(["-i", voice, "-af", filter, "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", ...muxer, out]);
  return out;
}

async function filesContaining(dir: string, text: string): Promise<string[]> {
  const hits: string[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if ((await readFile(path)).includes(text)) hits.push(path);
  }
  return hits;
}

describe("prepareVoiceReference", () => {
  it.each(["ausente", "corrompido", "inacessível como arquivo"])("mede as pausas no original quando o FLAC used está %s", async kind => {
    const dir = await mkdtemp(join(root, "referencia-local-"));
    await writeFile(join(dir, "voice-reference.json"), JSON.stringify({ status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256: "a".repeat(64) }));
    if (kind === "corrompido") await writeFile(voiceReferencePath(dir), "não é FLAC");
    if (kind === "inacessível como arquivo") await mkdir(voiceReferencePath(dir));
    const opts = { input: voice, thresholdDb: -35, minDurationMs: 150, audioTrack: "first" as const };
    const pauses = await detectSilence(opts);
    expect(pauses.length).toBeGreaterThan(0);
    expect(await silencesForCuts(dir, opts, { language: "pt", tokens: [] })).toEqual(pauses);
    expect(await readVoiceReference(dir)).toEqual({ status: "unused", reason: "local-failure" });
    expect(await voiceReferenceAudio(dir)).toBeUndefined();
  });

  it.each(["original", "cancelamento", "sinal"] as const)("preserva o erro de %s ao medir a referência local", async kind => {
    const dir = await mkdtemp(join(root, "erro-local-"));
    const marker = { status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256: "a".repeat(64) };
    await writeFile(join(dir, "voice-reference.json"), JSON.stringify(marker));
    const controller = new AbortController();
    const originalError = new Error("original ilegível");
    const inputs: string[] = [];
    const result = silencesForCuts(dir, { input: mix }, { language: "pt", tokens: [] }, async o => {
      inputs.push(o.input);
      if (o.input === mix) throw originalError;
      if (kind === "cancelamento") throw new CancelledError();
      if (kind === "sinal") controller.abort();
      throw new Error("FLAC ilegível");
    }, controller.signal);
    if (kind === "original") {
      await expect(result).rejects.toBe(originalError);
      expect(inputs).toEqual([voiceReferencePath(dir), mix]);
    } else {
      await expect(result).rejects.toBeInstanceOf(CancelledError);
      expect(inputs).toEqual([voiceReferencePath(dir)]);
      expect(await readVoiceReference(dir)).toEqual(marker);
    }
  });

  it.each(["abrir", ...(process.platform === "linux" ? ["gravar"] : [])])("não culpa o provedor por falha ao %s o FLAC decodificado", async operation => {
    const extract = media.extractAudio;
    const fault = vi.spyOn(media, "extractAudio").mockImplementation(async opts => {
      if (opts.output.endsWith("reference.flac")) {
        if (operation === "abrir") await mkdir(opts.output);
        else await symlink("/dev/full", opts.output);
      }
      return extract(opts);
    });
    try {
      const fake = provider(voiceMp3);
      const { deps, workDir } = await scenario(fake.fetchImpl);
      const work = await workDir();
      expect(await prepareVoiceReference({ input: mix, workDir: work }, deps)).toEqual({ status: "unused", reason: "local-failure" });
      expect(fake.requests).toHaveLength(1);
      expect(await voiceReferenceAudio(work)).toBeUndefined();
    } finally { fault.mockRestore(); }
  });

  it("cancelar enquanto a decodificação local falha não grava motivo nem repete o POST", async () => {
    const controller = new AbortController();
    const extract = media.extractAudio;
    const fault = vi.spyOn(media, "extractAudio").mockImplementation(async opts => {
      if (opts.codec !== "flac") return extract(opts);
      controller.abort();
      throw new Error("falha ao gravar FLAC");
    });
    try {
      const fake = provider(voiceMp3);
      const { deps, workDir } = await scenario(fake.fetchImpl);
      const work = await workDir();
      await expect(prepareVoiceReference({ input: mix, workDir: work, signal: controller.signal }, deps)).rejects.toBeInstanceOf(CancelledError);
      expect(await readdir(work)).toEqual([]);
      expect(fake.requests).toHaveLength(1);
    } finally { fault.mockRestore(); }
  });

  it("ignora um motivo herdado do protótipo ao reler o marcador", async () => {
    const dir = await mkdtemp(join(root, "marcador-"));
    await writeFile(join(dir, "voice-reference.json"), JSON.stringify({ status: "unused", reason: "constructor" }));
    expect(await readVoiceReference(dir)).toBeNull();
  });

  it.each([false, true])("falha da medição a −50 dBFS não é fala apagada (cancelado: %s)", async (cancelled) => {
    const work = await mkdtemp(join(root, "falha-do-detector-"));
    const marker = { status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256: "a".repeat(64) };
    await writeFile(join(work, "voice-reference.json"), JSON.stringify(marker));
    const failure = cancelled ? new CancelledError() : new Error("medição interrompida");
    const inputs: string[] = [];
    const result = silencesForCuts(work, { input: mix, thresholdDb: -35, minDurationMs: 150 }, {
      language: "pt", tokens: [{ id: "w_0", text: "oi", sentenceIndex: 0, startMs: 150, endMs: 300, confidence: null }],
    }, async o => {
      inputs.push(o.input);
      if (o.thresholdDb === -50) throw failure;
      return o.input === mix ? [] : [{ startMs: 0, endMs: 500 }];
    });
    if (cancelled) {
      await expect(result).rejects.toBe(failure);
      expect(await readVoiceReference(work)).toEqual(marker);
      expect(inputs).toEqual([voiceReferencePath(work), mix]);
    } else {
      expect(await result).toEqual([]);
      expect(await readVoiceReference(work)).toEqual({ status: "unused", reason: "local-failure" });
      expect(inputs).toEqual([voiceReferencePath(work), mix, mix]);
    }
  });

  it.each([
    ["tempo interpolado no silêncio comum", 60, 300, null, "used"],
    ["tempo interpolado sobre fala baixa apagada", 480, 960, null, "unused"],
    ["tempo com score zero, não nulo", 60, 300, 0, "unused"],
  ] as const)("%s: só mantém a referência quando o silêncio explica a estimativa", async (name, startMs, endMs, confidence, status) => {
    const dir = await mkdtemp(join(root, "palavra-baixa-"));
    const input = join(dir, "original.wav");
    const answer = join(dir, "isolada.mp3");
    await ff(["-i", voice, "-af", "volume=0.025:enable='lt(t,1.15)'", input]);
    await ff(["-i", voice, "-af", "volume=0:enable='lt(t,1.15)'", "-ar", "44100", answer]);
    const fake = provider(answer);
    const ctx = await scenario(fake.fetchImpl);
    const work = await ctx.workDir();
    expect((await prepareVoiceReference({ input, workDir: work }, ctx.deps)).status).toBe("used");
    const opts = { input, thresholdDb: -35, minDurationMs: 150 };
    const coversWord = (p: { startMs: number; endMs: number }) => p.startMs <= startMs && endMs <= p.endMs;
    expect((await detectSilence(opts)).some(coversWord)).toBe(true);
    expect((await detectSilence({ ...opts, thresholdDb: -50 })).some(coversWord)).toBe(startMs < 400);
    await silencesForCuts(work, opts, {
      language: "pt", tokens: [{ id: "w_0", text: name, sentenceIndex: 0, startMs, endMs, confidence }],
    });
    expect((await readVoiceReference(work))?.status).toBe(status);
    expect(fake.requests).toHaveLength(1);
  });

  it("guarda a voz isolada e ela mostra as pausas que o áudio bruto esconde", async () => {
    const fake = provider(voiceMp3);
    const { dir, deps, workDir } = await scenario(fake.fetchImpl);
    const work = await workDir();
    const reference = await prepareVoiceReference({ input: mix, workDir: work }, deps);

    expect(reference).toEqual({ status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await readVoiceReference(work)).toEqual(reference);
    expect(await voiceReferenceAudio(work)).toBe(voiceReferencePath(work));
    if (process.platform !== "win32") expect((await stat(voiceReferencePath(work))).mode & 0o777).toBe(0o600);
    expect(fake.requests).toEqual([{ url: "https://api.elevenlabs.io/v1/audio-isolation", key: KEY, bytes: (await stat(mix)).size }]);

    const raw = await detectSilence({ input: mix, thresholdDb: -35, minDurationMs: 150 });
    const isolated = await detectSilence({ input: voiceReferencePath(work), thresholdDb: -35, minDurationMs: 150 });
    expect(raw).toEqual([]);
    expect(isolated.map((silence) => silence.startMs)).toHaveLength(6);
    for (const [index, startSeconds] of [0, 1.9, 4.2, 5.8, 6.7, 8.4].entries()) {
      expect(Math.abs(isolated[index]!.startMs - startSeconds * 1000)).toBeLessThanOrEqual(30);
    }
    expect(await filesContaining(dir, KEY)).toEqual([]);
  });

  it("não chama o provedor de novo para a mesma mídia, em outra pasta ou com outro nome", async () => {
    const fake = provider(voiceMp3);
    const { dir, deps, workDir } = await scenario(fake.fetchImpl);
    const first = await prepareVoiceReference({ input: mix, workDir: await workDir("a") }, deps);
    const renamed = join(dir, "outro-nome.wav");
    await copyFile(mix, renamed);
    const again = await prepareVoiceReference({ input: renamed, workDir: await workDir("b") }, deps);

    expect(again).toEqual(first);
    expect(fake.requests).toHaveLength(1);
    expect(Buffer.compare(await readFile(voiceReferencePath(join(dir, "a"))), await readFile(voiceReferencePath(join(dir, "b"))))).toBe(0);
  });

  it("pedidos simultâneos da mesma mídia pagam uma chamada só", async () => {
    const fake = provider(voiceMp3);
    const { deps, workDir } = await scenario(fake.fetchImpl);
    const results = await Promise.all([
      prepareVoiceReference({ input: mix, workDir: await workDir("a") }, deps),
      prepareVoiceReference({ input: mix, workDir: await workDir("b") }, deps),
    ]);
    expect(results.map((result) => result.status)).toEqual(["used", "used"]);
    expect(fake.requests).toHaveLength(1);
  });

  it.each(["no-key", "not-authorized"] as const)("sem acesso (%s) não extrai, não envia e registra o motivo", async (reason) => {
    const fake = provider(voiceMp3);
    const { dir, deps, workDir } = await scenario(fake.fetchImpl, async () => ({ reason }));
    const work = await workDir();
    expect(await prepareVoiceReference({ input: mix, workDir: work }, deps)).toEqual({ status: "unused", reason });
    expect(await readVoiceReference(work)).toEqual({ status: "unused", reason });
    expect(await voiceReferenceAudio(work)).toBeUndefined();
    expect(fake.requests).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(["work"]);
    expect(await readdir(work)).toEqual(["voice-reference.json"]);
  });

  it.each([[401, "key-rejected"], [402, "quota"], [429, "quota"], [413, "file-rejected"], [500, "provider-failure"]] as const)(
    "falha %i do provedor segue sem referência e tenta de novo na próxima análise",
    async (status, reason) => {
      const fake = provider(() => new Response(JSON.stringify({ detail: { message: KEY } }), { status }));
      const { dir, deps, workDir } = await scenario(fake.fetchImpl);
      const work = await workDir();
      expect(await prepareVoiceReference({ input: mix, workDir: work }, deps)).toEqual({ status: "unused", reason });
      expect(await voiceReferenceAudio(work)).toBeUndefined();
      expect(await readdir(work)).toEqual(["voice-reference.json"]);
      await prepareVoiceReference({ input: mix, workDir: work }, deps);
      expect(fake.requests).toHaveLength(2);
      expect(await filesContaining(dir, KEY)).toEqual([]);
    },
  );

  it("resposta que não decodifica é falha do provedor", async () => {
    const fake = provider(() => new Response("isto não é áudio", { headers: { "content-type": "audio/mpeg" } }));
    const { deps, workDir } = await scenario(fake.fetchImpl);
    expect(await prepareVoiceReference({ input: mix, workDir: await workDir() }, deps)).toEqual({ status: "unused", reason: "provider-failure" });
  });

  it.each([
    ["atrasada em 200 ms", "adelay=200,atrim=0:9"],
    ["adiantada em 250 ms", "atrim=0.25:9,apad=whole_dur=9"],
    ["mais curta", "atrim=0:8"],
    ["sem fala", "volume=0"],
    ["atrasada em 25 ms por um MP3 sem cabeçalho de atraso", "anull", ["-write_xing", "0"]],
  ])("descarta a referência %s e não paga outra vez por ela", async (label, filter, muxer = []) => {
    const fake = provider(await variant(`${label.replaceAll(" ", "-")}.mp3`, filter, muxer));
    const { deps, workDir } = await scenario(fake.fetchImpl);
    const work = await workDir();
    expect(await prepareVoiceReference({ input: mix, workDir: work }, deps)).toEqual({ status: "unused", reason: "timeline" });
    expect(await voiceReferenceAudio(work)).toBeUndefined();
    expect(await prepareVoiceReference({ input: mix, workDir: await workDir("b") }, deps)).toEqual({ status: "unused", reason: "timeline" });
    expect(fake.requests).toHaveLength(1);
  });

  it("uma hora de mídia vai inteira, dentro dos limites, e chega alinhada até o fim", async () => {
    const fake = provider(hourVoice, "audio/wav");
    const { deps, workDir } = await scenario(fake.fetchImpl);
    const work = await workDir();
    expect((await prepareVoiceReference({ input: hourMix, workDir: work }, deps)).status).toBe("used");

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.bytes).toBeLessThanOrEqual(VOICE_ISOLATOR_MAX_BYTES);
    expect(Math.round(fake.requests[0]!.bytes / 32_000)).toBe(VOICE_ISOLATOR_MAX_SECONDS);
    const silences = await detectSilence({ input: voiceReferencePath(work), thresholdDb: -35, minDurationMs: 150 });
    const lastLoop = 399 * 9;
    for (const startSeconds of [1.9, 4.2, 6.7]) {
      const expected = (lastLoop + startSeconds) * 1000;
      expect(silences.some((silence) => Math.abs(silence.startMs - expected) <= 30)).toBe(true);
    }
  }, 180_000);

  it("acima de uma hora não envia nada e segue pelo áudio original", async () => {
    const long = join(root, "long-mix.wav");
    await ff(["-stream_loop", "400", "-i", mix, "-c", "copy", long]);
    const fake = provider(hourVoice, "audio/wav");
    const { deps, workDir } = await scenario(fake.fetchImpl);
    expect(await prepareVoiceReference({ input: long, workDir: await workDir() }, deps)).toEqual({ status: "unused", reason: "too-long" });
    expect(fake.requests).toEqual([]);
  }, 180_000);

  it("partes desalinhadas no meio de uma hora descartam a referência", async () => {
    const shifted = join(root, "hour-shifted.wav");
    await ff(["-i", hourVoice, "-filter_complex",
      "[0]atrim=0:1800,asetpts=N/SR/TB[a];aevalsrc=0:s=16000:d=0.1[gap];[0]atrim=1800:3599.9,asetpts=N/SR/TB[b];[a][gap][b]concat=n=3:v=0:a=1",
      "-c:a", "pcm_s16le", shifted]);
    const fake = provider(shifted, "audio/wav");
    const { deps, workDir } = await scenario(fake.fetchImpl);
    expect(await prepareVoiceReference({ input: hourMix, workDir: await workDir() }, deps)).toEqual({ status: "unused", reason: "timeline" });
  }, 180_000);

  it("a espera da rede não segura a vaga de trabalho pesado", async () => {
    const queue = createFileCoordinator(join(root, "fila"), { limit: 1, pollMs: 5 });
    const held: string[][] = [];
    const stages: string[] = [];
    const fake = provider(async () => {
      held.push((await queue.holders()).map((holder) => holder.stage ?? ""));
      return new Response(await readFile(voiceMp3), { headers: { "content-type": "audio/mpeg" } });
    });
    const { deps, workDir } = await scenario(fake.fetchImpl);
    const coordinator = { ...queue, withSlot: ((opts, fn) => { stages.push(opts.stage); return queue.withSlot(opts, fn); }) as typeof queue.withSlot };
    expect((await prepareVoiceReference({ input: mix, workDir: await workDir(), coordinator }, deps)).status).toBe("used");
    expect(held).toEqual([[]]);
    expect(stages).toEqual(["voice-reference", "voice-reference"]);
    expect(await queue.holders()).toEqual([]);
  });

  it("cancelamento durante a chamada não grava registro nem referência", async () => {
    const controller = new AbortController();
    const fake = provider(() => new Promise<Response>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason));
      controller.abort();
    }));
    const { deps, workDir } = await scenario(fake.fetchImpl);
    const work = await workDir();
    await expect(prepareVoiceReference({ input: mix, workDir: work, signal: controller.signal }, deps)).rejects.toBeInstanceOf(CancelledError);
    expect(await readdir(work)).toEqual([]);
  });

  it("cache que não aceita gravação não paga a chamada nem derruba o trabalho: segue pelo áudio original", async () => {
    const fake = provider(voiceMp3);
    const { dir, deps, workDir } = await scenario(fake.fetchImpl);
    await writeFile(join(dir, "bloqueio"), "x");
    const work = await workDir();
    const blocked = { ...deps, storeDir: join(dir, "bloqueio", "store") };
    expect(await prepareVoiceReference({ input: mix, workDir: work }, blocked)).toEqual({ status: "unused", reason: "local-failure" });
    expect(fake.requests).toEqual([]);
    expect(await readVoiceReference(work)).toEqual({ status: "unused", reason: "local-failure" });
    expect(await voiceReferenceAudio(work)).toBeUndefined();
  });

  it("apaga do cache o que ficou sem uso além do prazo", async () => {
    const fake = provider(voiceMp3);
    const { deps, workDir } = await scenario(fake.fetchImpl);
    await mkdir(deps.storeDir, { recursive: true });
    const stale = join(deps.storeDir, "antigo.flac");
    await writeFile(stale, "x");
    const old = new Date(Date.now() - VOICE_REFERENCE_STORE_TTL_MS - 60_000);
    await utimes(stale, old, old);
    await prepareVoiceReference({ input: mix, workDir: await workDir() }, deps);
    expect((await readdir(deps.storeDir)).some((name) => name === "antigo.flac")).toBe(false);
    expect(await readdir(deps.storeDir)).toHaveLength(2);
  });
});

describe("sharesTimeline", () => {
  it("aceita a volta do MP3 e recusa deslocamento, corte e silêncio", async () => {
    const original = await readPcm({ input: mix, sampleRate: 8000 });
    const isolated = await readPcm({ input: voiceMp3, sampleRate: 8000 });
    expect(sharesTimeline(original, isolated, 8000)).toBe(true);
    const delayed = new Int16Array(isolated.length);
    delayed.set(isolated.subarray(0, isolated.length - 800), 800);
    expect(sharesTimeline(original, delayed, 8000)).toBe(false);
    expect(sharesTimeline(original, isolated.subarray(0, isolated.length - 4000), 8000)).toBe(false);
    expect(sharesTimeline(original, new Int16Array(isolated.length), 8000)).toBe(false);
  });

  const delayed = (pcm: Int16Array, samples: number): Int16Array => {
    const out = new Int16Array(pcm.length);
    if (samples > 0) out.set(pcm.subarray(0, pcm.length - samples), samples);
    else out.set(pcm.subarray(-samples));
    return out;
  };

  it.each([[19.5, true], [-19.5, true], [20.5, false], [-20.5, false], [25, false], [-25, false]])(
    "mede o atraso abaixo de 1 ms: %s ms dá %s", async (lagMs, accepted) => {
      const original = await readPcm({ input: mix, sampleRate: 8000 });
      const isolated = await readPcm({ input: voice, sampleRate: 8000 });
      expect(sharesTimeline(original, delayed(isolated, lagMs * 8), 8000)).toBe(accepted);
    });

  it("aceita até 19,5 ms e recusa cada amostra acima de 20 ms na vizinhança do limite, nos dois sentidos", async () => {
    const original = await readPcm({ input: mix, sampleRate: 8000 });
    const isolated = await readPcm({ input: voice, sampleRate: 8000 });
    const wrong: number[] = [];
    for (let samples = 144; samples <= 208; samples++) {
      if (samples / 8 > 19.5 && samples / 8 <= 20) continue;
      for (const signed of [samples, -samples]) {
        if (sharesTimeline(original, delayed(isolated, signed), 8000) !== (samples / 8 < 20)) wrong.push(signed / 8);
      }
    }
    expect(wrong).toEqual([]);
  });

  const loop = (pcm: Int16Array, times: number): Int16Array => {
    const out = new Int16Array(pcm.length * times);
    for (let i = 0; i < times; i++) out.set(pcm, i * pcm.length);
    return out;
  };
  const join2 = (a: Int16Array, b: Int16Array): Int16Array => { const out = new Int16Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };

  it("recusa um minuto de voz deslocado além da busca ou devolvido mudo, mesmo com o resto alinhado", async () => {
    const original = await readPcm({ input: mix, sampleRate: 8000 });
    const isolated = await readPcm({ input: voice, sampleRate: 8000 });
    const minute = 60 * 8000;

    const displaced = loop(isolated, 20);
    const middle = displaced.slice(minute, 2 * minute);
    displaced.set(middle.subarray(minute - 16_000), minute);
    displaced.set(middle.subarray(0, minute - 16_000), minute + 16_000);
    expect(sharesTimeline(loop(original, 20), loop(isolated, 20), 8000)).toBe(true);
    expect(sharesTimeline(loop(original, 20), displaced, 8000)).toBe(false);

    const dropped = loop(isolated, 20);
    dropped.fill(0, minute, 2 * minute);
    expect(sharesTimeline(loop(original, 20), dropped, 8000)).toBe(false);
  });

  it("num minuto sem correspondência comprovada, só passa o silêncio dos dois lados", async () => {
    const original = await readPcm({ input: mix, sampleRate: 8000 });
    const isolated = await readPcm({ input: voice, sampleRate: 8000 });
    const noise = await readPcm({ input: join(FIXTURES, "noisy-speech-noise.wav"), sampleRate: 8000 });
    const roomTone = loop(noise.map((sample) => Math.round(sample * 0.005)), 8);
    const mute = new Int16Array(roomTone.length);
    const rest = loop(original, 12);
    const voiced = join2(mute, loop(isolated, 12));

    expect(sharesTimeline(join2(mute, rest), voiced, 8000)).toBe(true);
    expect(sharesTimeline(join2(roomTone, rest), voiced, 8000)).toBe(true);

    expect(sharesTimeline(join2(loop(noise, 8), rest), voiced, 8000)).toBe(false);

    const faintPhrase = roomTone.slice();
    faintPhrase.set(isolated.subarray(3200, 9600).map((sample) => Math.round(sample * 0.1)), 20 * 8000);
    expect(sharesTimeline(join2(faintPhrase, rest), voiced, 8000)).toBe(false);

    const residue = mute.slice();
    residue.set(isolated.subarray(3200, 9600).map((sample) => Math.round(sample * 0.1)), 20 * 8000);
    expect(sharesTimeline(join2(roomTone, rest), join2(residue, loop(isolated, 12)), 8000)).toBe(false);
  });
});

describe("voiceReferenceOutdated", () => {
  const enabled: VoiceReferenceDeps = { access: async () => ({ apiKey: KEY }), storeDir: "/nao-usado" };
  const disabled: VoiceReferenceDeps = { access: async () => ({ reason: "not-authorized" }), storeDir: "/nao-usado" };
  const used = { status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256: "a".repeat(64) } as const;

  it("com o recurso desligado ou ausente, nada é refeito", async () => {
    for (const reference of [null, used, { status: "unused", reason: "no-key" } as const]) {
      expect(await voiceReferenceOutdated(reference, disabled)).toBe(false);
      expect(await voiceReferenceOutdated(reference, undefined)).toBe(false);
    }
  });

  it("com o recurso ligado, refaz o que veio sem referência por configuração ou de outro mecanismo", async () => {
    expect(await voiceReferenceOutdated(null, enabled)).toBe(true);
    expect(await voiceReferenceOutdated({ status: "unused", reason: "no-key" }, enabled)).toBe(true);
    expect(await voiceReferenceOutdated({ status: "unused", reason: "not-authorized" }, enabled)).toBe(true);
    expect(await voiceReferenceOutdated({ ...used, mechanism: "outro.r0" }, enabled)).toBe(true);
    expect(await voiceReferenceOutdated(used, enabled)).toBe(false);
    expect(await voiceReferenceOutdated({ status: "unused", reason: "provider-failure" }, enabled)).toBe(false);
    expect(await voiceReferenceOutdated({ status: "unused", reason: "timeline" }, enabled)).toBe(false);
  });
});
