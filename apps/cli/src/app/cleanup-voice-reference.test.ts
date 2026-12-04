import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { readPcm } from "@decupa/media";
import { afterAll, afterEach, beforeAll, expect, it, vi, type MockInstance } from "vitest";
import { installEngine } from "../../../../scripts/setup.mjs";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { SpawnExecutor, type Executor } from "./pipeline.ts";
import { startApp } from "./server.ts";
import { voiceReferencePath } from "./voice-reference.ts";

const run = promisify(execFile);
const KEY = randomUUID();
const input = join(FIXTURES, "noisy-speech.mov");
const WORDS = [
  ["Bom", 400, 1200, 0], ["dia.", 1220, 2550, 0], ["Vamos", 2600, 3400, 1], ["começar.", 3420, 4950, 1],
  ["Isso", 5000, 5800, 2], ["é", 5950, 7550, 2], ["tudo.", 7600, 8900, 2],
] as const;
const real = new SpawnExecutor();
const exec: Executor = {
  run: (call) => call.command === "uv"
    ? Promise.resolve({ code: call.cwd?.endsWith("/vision") ? 1 : 0, stdout: "", stderr: "" })
    : real.run(call),
};
let root: string;
let engine: string;
let outputs: MockInstance[];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "decupa-voz-isolada-"));
  engine = join(root, "work", "video-agent-kit-plugin");
  await cp("scripts/engine", join(root, "scripts", "engine"), { recursive: true });
  await installEngine(root);
  vi.stubEnv("VE_PLUGIN_ROOT", engine);
  outputs = [
    ...(["log", "info", "warn", "error", "debug"] as const).map((method) => vi.spyOn(console, method)),
    vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"),
  ];
});

afterEach(() => {
  expect(outputs.flatMap((spy) => spy.mock.calls.flat()).map(String).join("\n")).not.toContain(KEY);
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

async function hiss(path: string): Promise<number> {
  const dir = await mkdtemp(join(root, "hiss-"));
  const rms = async (name: string, filter: string[]): Promise<number> => {
    const wav = join(dir, name);
    await run("ffmpeg", ["-v", "error", "-i", path, "-vn", ...filter, "-ar", "16000", "-ac", "1", wav]);
    const pcm = await readPcm({ input: wav });
    return Math.sqrt(pcm.reduce((sum, sample) => sum + sample ** 2, 0) / pcm.length);
  };
  return await rms("agudos.wav", ["-af", "highpass=f=2000"]) / await rms("tudo.wav", []);
}

function provider(status = 200, audio = join(FIXTURES, "noisy-speech-voice.mp3")) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    requests.push(String(url));
    expect(String(url)).toBe("https://api.elevenlabs.io/v1/audio-isolation");
    expect((init!.headers as Record<string, string>)["xi-api-key"]).toBe(KEY);
    if (status !== 200) return new Response(JSON.stringify({ detail: { message: KEY } }), { status });
    return new Response(await readFile(audio), { headers: { "content-type": "audio/mpeg" } });
  };
  return { requests, fetchImpl };
}

const AUTHORIZED = { ELEVENLABS_API_KEY: KEY, DECUPA_VOICE_ISOLATION: "1" };

async function limpeza(name: string, env: Record<string, string>, fetchImpl?: typeof fetch, config = "config", duringAsr?: (workDir: string) => Promise<void>) {
  const workDir = join(root, name);
  const heard: number[] = [];
  const app = await startApp({
    input, workDir, port: 0, executor: exec, fetchImpl,
    env: { VE_PLUGIN_ROOT: engine, OPENAI_API_KEY: "chave-ficticia-sem-acesso", ...env },
    providerConfigDir: join(root, config),
    speech: {
      async worker(req: { wav: string }) {
        await duringAsr?.(workDir);
        heard.push(await hiss(req.wav));
        return {
          language: "pt", unaligned: [],
          words: WORDS.map(([text, startMs, endMs, sentenceIndex]) => ({ text, startMs, endMs, confidence: 1, sentenceIndex })),
        };
      },
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const job = `${base}/jobs/${app.jobId}`;
  await expect.poll(async () => (await (await fetch(job)).json()), { timeout: 30_000 }).toMatchObject({ stage: "ready" });
  const json = async (file: string) => JSON.parse(await readFile(join(workDir, file), "utf8"));
  const transcript = await json("transcript.json") as { segments: { words: { text: string; end: number }[] }[] };
  const plan = await json("out/condense_plan.json") as { clips: { start: number; end: number; in_edge: string; out_edge: string }[] };
  return {
    app, base, job, workDir, heard,
    status: await (await fetch(job)).text(),
    settings: await (await fetch(`${base}/settings/state`, { headers: { accept: "application/json" } })).text(),
    ends: Object.fromEntries(transcript.segments.flatMap((segment) => segment.words).map((word) => [word.text, word.end])),
    pauses: (await json("out/speech_index.json") as { audio: { pause_count: number } }).audio.pause_count,
    clips: plan.clips.map(({ start, end, in_edge, out_edge }) => ({ start, end, in_edge, out_edge })),
  };
}

type Limpeza = Awaited<ReturnType<typeof limpeza>>;
let baseline: Promise<Limpeza> | undefined;
const raw = (): Promise<Limpeza> => baseline ??= limpeza("bruto", {}).then(async (result) => { await result.app.close(); return result; });
const notice = (result: Limpeza): string => (JSON.parse(result.status) as { voiceReference: string }).voiceReference;

async function filesContaining(dir: string, text: string): Promise<string[]> {
  const hits: string[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && (await readFile(join(entry.parentPath, entry.name))).includes(text)) hits.push(join(entry.parentPath, entry.name));
  }
  return hits;
}

it("sem chave, o fluxo de hoje: nenhuma pausa no áudio com ruído, fim de palavra intacto e aviso visível", async () => {
  const result = await raw();
  expect(result.ends).toEqual({ "Bom": 1.2, "dia.": 2.55, "Vamos": 3.4, "começar.": 4.95, "Isso": 5.8, "é": 7.55, "tudo.": 8.9 });
  expect(result.pauses).toBe(0);
  expect(result.clips).toEqual([{ start: 0.35, end: 9, in_edge: "no_silence_nearby", out_edge: "no_silence_nearby" }]);
  expect(notice(result)).toBe("Voz isolada não usada: a chave da ElevenLabs não está configurada. Os cortes vêm do áudio original.");
  await expect(readFile(voiceReferencePath(result.workDir))).rejects.toMatchObject({ code: "ENOENT" });
});

it("com o provedor simulado, os limites dos cortes vêm da voz isolada e a prévia e o render seguem no áudio original", async () => {
  const fake = provider();
  const before = await raw();
  const isolated = await limpeza("isolado", AUTHORIZED, fake.fetchImpl);
  try {
    expect(fake.requests).toHaveLength(1);
    expect(notice(isolated)).toBe("Cortes guiados pela voz isolada. A prévia e a exportação usam o áudio original.");
    expect(isolated.ends).toEqual({ "Bom": 1.2, "dia.": 1.96, "Vamos": 3.4, "começar.": 4.26, "Isso": 5.8, "é": 6.76, "tudo.": 8.46 });
    expect(isolated.pauses).toBe(8);
    expect(isolated.clips).toHaveLength(2);
    expect(isolated.clips.map((clip) => [clip.in_edge, clip.out_edge]).flat()).toEqual(Array(4).fill("snapped_to_silence"));
    expect(isolated.clips).not.toEqual(before.clips);

    const original = await hiss(input);
    expect(isolated.heard).toHaveLength(1);
    expect(isolated.heard[0]).toBeCloseTo(original, 4);
    expect(await hiss(voiceReferencePath(isolated.workDir))).toBeLessThan(original * 0.2);
    const preview = join(root, "preview.m4a");
    await writeFile(preview, Buffer.from(await (await fetch(`${isolated.base}/media/audio`)).arrayBuffer()));
    expect(await hiss(preview)).toBeGreaterThan(original * 0.8);
    const exported = await fetch(`${isolated.job}/export`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "mp4" }),
    });
    expect(exported.status, await exported.text()).toBe(200);
    const render = await hiss(join(isolated.workDir, "corte.mp4"));
    expect(render).toBeGreaterThan(original * 0.8);

    expect(isolated.status).not.toContain(KEY);
    expect(isolated.settings).not.toContain(KEY);
    expect(JSON.parse(isolated.settings)).toMatchObject({ voiceIsolation: { configured: true, authorized: true, enabled: true, source: "environment" } });
    expect(await filesContaining(root, KEY)).toEqual([]);
  } finally { await isolated.app.close(); }

  const down = provider(500);
  const reopened = await limpeza("isolado", AUTHORIZED, down.fetchImpl);
  await reopened.app.close();
  const again = await limpeza("mesma-midia", AUTHORIZED, down.fetchImpl);
  await again.app.close();
  expect(down.requests).toEqual([]);
  expect(reopened.heard).toEqual([]);
  expect(again.ends).toEqual(isolated.ends);
  expect(again.clips).toEqual(isolated.clips);
});

it("descarta a voz isolada que apagou só a primeira palavra de uma fala alinhada", async () => {
  const response = join(root, "sem-primeira-palavra.mp3");
  await run("ffmpeg", ["-v", "error", "-i", join(FIXTURES, "noisy-speech-voice.wav"), "-af", "volume=0:enable='lt(t,1.15)'", "-ar", "44100", response]);
  const fake = provider(200, response);
  const before = await raw();
  const result = await limpeza("palavra-apagada", AUTHORIZED, fake.fetchImpl, "config-palavra-apagada");
  try {
    expect(result.heard).toHaveLength(1);
    expect(fake.requests).toHaveLength(1);
    expect(notice(result)).toContain("a voz isolada não preservou a fala transcrita no original");
    expect(result.ends).toEqual(before.ends);
    expect(result.pauses).toBe(before.pauses);
    expect(result.clips).toEqual(before.clips);
    await expect(readFile(voiceReferencePath(result.workDir))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await result.app.close(); }
});

it("índice e plano usam o original se a referência desaparece antes de medir as pausas", async () => {
  const before = await raw();
  const fake = provider();
  const result = await limpeza("perdeu-flac", AUTHORIZED, fake.fetchImpl, "config-perdeu-flac", work => rm(voiceReferencePath(work)));
  try {
    expect(notice(result)).toContain("não consegui preparar o áudio neste computador");
    expect(result.ends).toEqual(before.ends);
    expect(result.pauses).toBe(before.pauses);
    expect(result.clips).toEqual(before.clips);
    expect(fake.requests).toHaveLength(1);
  } finally { await result.app.close(); }
});

it.each([
  ["sem autorização", { ELEVENLABS_API_KEY: KEY }, 200, 0, "o envio do áudio à ElevenLabs não está autorizado nas Configurações"],
  ["com a ElevenLabs fora do ar", AUTHORIZED, 503, 1, "a ElevenLabs falhou ao isolar a voz"],
  ["com a cota esgotada", AUTHORIZED, 402, 1, "a conta da ElevenLabs está sem créditos ou no limite de uso"],
] as const)("%s, termina igual ao fluxo de hoje e avisa que a voz isolada não foi usada", async (label, env, status, calls, reason) => {
  const fake = provider(status);
  const before = await raw();
  const result = await limpeza(label.replaceAll(" ", "-"), env, fake.fetchImpl, `config-${status}-${calls}`);
  await result.app.close();
  expect(fake.requests).toHaveLength(calls);
  expect(notice(result)).toBe(`Voz isolada não usada: ${reason}. Os cortes vêm do áudio original.`);
  expect(result.ends).toEqual(before.ends);
  expect(result.pauses).toBe(before.pauses);
  expect(result.clips).toEqual(before.clips);
  expect(result.status).not.toContain(KEY);
  expect(await filesContaining(result.workDir, KEY)).toEqual([]);
});

it.each([
  ["index", (transcript: string) => [input, transcript, "--no-visual-survey"]],
  ["plan", () => [input, "--keep", "0-1"]],
] as const)("se a voz isolada some da pasta de trabalho, o %s do motor para com a instrução em vez de medir outro áudio", async (command, args) => {
  const before = await raw();
  const missing = join(root, "sumiu.flac");
  const result = await real.run({
    command: "python3",
    args: ["scripts/condense.py", command, ...args(join(before.workDir, "transcript.json"))],
    env: { CLAUDE_PROJECT_DIR: join(root, `sem-referencia-${command}`), DECUPA_CONDENSE_VOICE_REFERENCE: missing },
  });
  expect(result.code).toBe(2);
  expect(result.stdout).toContain(`[ERROR] a voz isolada que guiou esta análise sumiu de ${missing}.`);
  await expect(readdir(join(root, `sem-referencia-${command}`))).rejects.toMatchObject({ code: "ENOENT" });
});
