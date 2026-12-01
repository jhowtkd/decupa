import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileCoordinator } from "@decupa/coordinator";
import { DEFAULT_SAMPLE_RATE, extractAudio, readPcm } from "@decupa/media";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installEngine } from "../../../../scripts/setup.mjs";
import { runIngest, SpawnExecutor, TASK_ID_SPEECH_SUFFIX, transcriptTaskId, type Executor } from "./pipeline.ts";
import { startApp } from "./server.ts";
import { claimWorkDir } from "./session.ts";

const run = promisify(execFile);
let root: string;
let engine: string;
let multi: string;
const real = new SpawnExecutor();
const exec: Executor = {
  run: (call) => call.command === "uv"
    ? Promise.resolve({ code: call.cwd?.endsWith("/vision") ? 1 : 0, stdout: "", stderr: "" })
    : real.run(call),
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "decupa-primeira-faixa-"));
  engine = join(root, "work", "video-agent-kit-plugin");
  multi = join(root, "duas-faixas.mkv");
  await cp("scripts/engine", join(root, "scripts", "engine"), { recursive: true });
  await installEngine(root);
  vi.stubEnv("VE_PLUGIN_ROOT", engine);
  await run("ffmpeg", [
    "-v", "error",
    "-f", "lavfi", "-i", "color=size=160x90:rate=25:duration=3",
    "-f", "lavfi", "-i", "aevalsrc=if(between(t\\,1\\,2)\\,0\\,0.12*sin(2*PI*440*t)):d=3",
    "-f", "lavfi", "-i", "aevalsrc=0.7*sin(2*PI*880*t)|0.7*sin(2*PI*880*t):d=3",
    "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0",
    "-disposition:a:0", "0", "-disposition:a:1", "default",
    "-c:v", "libx264", "-c:a", "pcm_s16le", multi,
  ]);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});

async function frequency(path: string): Promise<number> {
  const pcm = (await readPcm({ input: path })).slice(DEFAULT_SAMPLE_RATE / 5, DEFAULT_SAMPLE_RATE * 3 / 5);
  expect(pcm.length).toBe(DEFAULT_SAMPLE_RATE * 2 / 5);
  return pcm.reduce((n, sample, i) => n + Number(sample > 0 && pcm[i - 1]! <= 0), 0) * DEFAULT_SAMPLE_RATE / pcm.length;
}

async function ready(base: string) {
  await expect.poll(async () => (await (await fetch(base)).json()), { timeout: 15_000 })
    .toMatchObject({ stage: "ready" });
}

it("renova os derivados antigos e usa a primeira faixa no WAV, nas medidas, na prévia, na triagem e no render", async () => {
  const { stdout: disposition } = await run("ffprobe", [
    "-v", "error", "-select_streams", "a", "-show_entries", "stream_disposition=default", "-of", "csv=p=0", multi,
  ]);
  expect(disposition.trim().split("\n")).toEqual(["0", "1"]);
  const workDir = join(root, "limpeza");
  await claimWorkDir(workDir, multi);
  await mkdir(join(workDir, "out", "triage_cache"), { recursive: true });
  const legacy = [
    "transcript.json", "keep.txt", "fillers.json", "fillers-notes.json", ".fillers-session-pending.json",
    "corte.mp4", "out/speech_index.json", "out/visual_index.json",
    "out/condense_plan.json", "out/triage.json", "out/triage_cache/legacy.json",
  ];
  await Promise.all(legacy.map(name => writeFile(join(workDir, name), "segunda faixa")));
  await run("ffmpeg", [
    "-v", "error", "-i", multi, "-map", "0:v:0", "-map", "0:a:1", "-c:v", "copy", "-c:a", "aac",
    join(workDir, "triage-proxy.mp4"),
  ]);

  const coordinator = createFileCoordinator(join(root, "speech"));
  const oldTask = transcriptTaskId(multi, await stat(multi)) + TASK_ID_SPEECH_SUFFIX;
  const oldResult = {
    language: "pt", words: [{ text: "Segunda faixa.", startMs: 150, endMs: 1400, confidence: 1, sentenceIndex: 0 }], unaligned: [],
  };
  await coordinator.run({ id: oldTask, stage: "speech", build: () => oldResult });
  const seen: string[] = [];
  const opts = {
    input: multi, workDir, port: 0, executor: exec,
    env: { VE_PLUGIN_ROOT: engine, OPENAI_API_KEY: "chave-ficticia-sem-acesso" },
    providerConfigDir: join(root, "config"),
    speech: {
      coordinator,
      async worker(req: { taskId: string; wav: string }) {
        seen.push(req.taskId);
        expect(Math.abs(await frequency(req.wav) - 440)).toBeLessThan(3);
        return { ...oldResult, words: [{ ...oldResult.words[0]!, text: "Primeira faixa." }] };
      },
    },
    async triageFn({ videoPath }: { videoPath: string }) {
      expect(Math.abs(await frequency(videoPath) - 440)).toBeLessThan(3);
      return { keepList: "u001" };
    },
  };
  const app = await startApp(opts);
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const job = `${base}/jobs/${app.jobId}`;
    await ready(job);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(oldTask);
    const json = async (name: string) => JSON.parse(await readFile(join(workDir, name), "utf8"));
    expect(await json("transcript.json")).toMatchObject({
      segments: [{ text: "Primeira faixa.", words: [{ end: expect.closeTo(1.06, 2) }] }],
    });
    expect(await json("out/speech_index.json")).toMatchObject({
      audio: { pause_count: 1, silence_seconds: expect.closeTo(1, 2), mean_volume_db: expect.closeTo(-23.2, 0), max_volume_db: expect.closeTo(-18.4, 0) },
    });
    expect(await json("out/condense_plan.json")).toMatchObject({
      clips: [{ speech_end: expect.closeTo(1.06, 2), out_edge: "snapped_to_silence" }],
    });
    expect(await (await fetch(job)).json()).toMatchObject({ audio: true });
    const playback = await fetch(`${base}/media/audio`);
    expect(playback.status).toBe(200);
    const preview = join(root, "preview.m4a");
    await writeFile(preview, Buffer.from(await playback.arrayBuffer()));
    expect(Math.abs(await frequency(preview) - 440)).toBeLessThan(3);

    const triage = await fetch(`${job}/triage`, { method: "POST" });
    expect(triage.status, await triage.text()).toBe(200);
    const exported = await fetch(`${job}/export`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "mp4" }),
    });
    expect(exported.status, await exported.text()).toBe(200);
    expect(Math.abs(await frequency(join(workDir, "corte.mp4")) - 440)).toBeLessThan(3);
    for (const name of legacy) expect(await readFile(join(workDir, ".decupa", "legacy-audio", name), "utf8")).toBe("segunda faixa");
    expect(Math.abs(await frequency(join(workDir, ".decupa", "legacy-audio", "triage-proxy.mp4")) - 880)).toBeLessThan(3);
    await expect(stat(join(workDir, "out", "triage_cache", "legacy.json"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await app.close(); }

  const reopened = await startApp(opts);
  try {
    await ready(`http://127.0.0.1:${reopened.port}/jobs/${reopened.jobId}`);
    expect(seen).toHaveLength(1);
    expect(Math.abs(await frequency(join(workDir, "corte.mp4")) - 440)).toBeLessThan(3);
  } finally { await reopened.close(); }
});

it("não libera a revisão multifaixa se a prévia da primeira faixa falhar", async () => {
  const worker = vi.fn(async () => { throw new Error("a transcrição não deveria começar"); });
  const app = await startApp({
    input: multi, workDir: join(root, "sem-previa"), port: 0, speech: { worker },
    env: { VE_PLUGIN_ROOT: engine }, providerConfigDir: join(root, "config"),
    executor: {
      run: (call) => call.args.at(-1)?.endsWith(".tmp.m4a")
        ? Promise.resolve({ code: 1, stdout: "", stderr: "" })
        : exec.run(call),
    },
  });
  try {
    const url = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
    await expect.poll(async () => (await (await fetch(url)).json())).toMatchObject({
      stage: "error", audio: false, error: expect.stringContaining("prévia da primeira faixa"),
    });
    expect(worker).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it("não invalida a transcrição legada de uma fonte com uma faixa", async () => {
  const input = join(root, "uma-faixa.mkv");
  await run("ffmpeg", ["-v", "error", "-i", multi, "-map", "0:v:0", "-map", "0:a:0", "-c", "copy", input]);
  const workDir = join(root, "limpeza-uma-faixa");
  await claimWorkDir(workDir, input);
  const transcript = JSON.stringify({
    segments: [{ start: 0.15, end: 1, text: "Original.", words: [{ start: 0.15, end: 1, text: "Original." }] }],
  });
  await writeFile(join(workDir, "transcript.json"), transcript);
  const worker = vi.fn(async () => { throw new Error("a transcrição legada deveria ser reutilizada"); });
  const app = await startApp({
    input, workDir, port: 0, executor: exec, speech: { worker },
    env: { VE_PLUGIN_ROOT: engine }, providerConfigDir: join(root, "config"),
  });
  try {
    await ready(`http://127.0.0.1:${app.port}/jobs/${app.jobId}`);
    expect(worker).not.toHaveBeenCalled();
    expect(await readFile(join(workDir, "transcript.json"), "utf8")).toBe(transcript);
    await expect(stat(join(workDir, ".decupa", "legacy-audio"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await app.close(); }
});

it("mantém a seleção anterior fora da Limpeza para não misturar com a análise da Montagem", async () => {
  const workDir = join(root, "montagem");
  await mkdir(workDir);
  const legacyWav = join(workDir, "legado.wav");
  await extractAudio({ input: multi, output: legacyWav });
  expect(Math.abs(await frequency(legacyWav) - 880)).toBeLessThan(3);
  await runIngest({ id: "montagem", videoPath: multi, workDir }, exec, () => {}, undefined, undefined, {
    async worker({ wav }) {
      expect(Math.abs(await frequency(wav) - 880)).toBeLessThan(3);
      return { language: "pt", words: [{ text: "Padrão.", startMs: 150, endMs: 1400, confidence: 1, sentenceIndex: 0 }], unaligned: [] };
    },
  }, undefined, { visual: false });
  const index = JSON.parse(await readFile(join(workDir, "out", "speech_index.json"), "utf8"));
  expect(index).toMatchObject({ audio: { pause_count: 0, max_volume_db: expect.closeTo(-3.1, 0) } });
});
