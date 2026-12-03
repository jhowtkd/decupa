import { spawn } from "node:child_process";
import { access, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detectSilence } from "@decupa/acoustics";
import type { FileCoordinator } from "@decupa/coordinator";
import { readTimecode, selectFrameRate } from "@decupa/media";
import { CancelledError, isCancelledError } from "@decupa/queue";
import { createTracer, type Tracer } from "@decupa/trace";
import { DEFAULT_LANGUAGE, DEFAULT_MODEL, transcribe, type TranscribeDeps } from "@decupa/transcript";

import { runTriage as runTriageLibrary } from "../triage.ts";
import { runCondensePrep } from "../condense/run.ts";
import { enginePython, killTreeNow, terminateTree, terminateTreeAndWait } from "../runtime.ts";
import { parseSourceTimecode, sourceMediaStartSeconds } from "./assembly/timecode.ts";
import type { FillerSpan } from "../condense/fillers.ts";
import { runHeavy } from "./heavy-work.ts";
import { prepareVoiceReference, voiceReferenceAudio, type VoiceReferenceDeps } from "./voice-reference.ts";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecCall {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
}

export interface Executor {
  run(call: ExecCall): Promise<ExecResult>;
}

export interface PipelineJob {
  id: string;
  videoPath: string;
  workDir: string;
  multipleAudioTracks?: boolean;
  signal?: AbortSignal;
}

export interface IngestOptions {
  visual?: boolean;
  hwDecode?: boolean;
  requireSpeech?: boolean;
  coordinator?: FileCoordinator;
}

export const TASK_ID_SPEECH_SUFFIX = "#fala";

export const NO_SPEECH_MESSAGE =
  "a transcrição não encontrou fala neste vídeo. Confira se o áudio tem voz em português; " +
  "o resultado vazio não foi guardado, então abrir o vídeo de novo transcreve outra vez.";

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CancelledError();
}

function eitherSignal(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length <= 1) return present[0];
  return AbortSignal.any(present);
}

async function publishPartial(partial: string, out: string): Promise<void> {
  try {
    await rename(partial, out);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function transcriptTaskId(
  input: string,
  source: { size: number; mtimeMs: number },
  model: string = DEFAULT_MODEL,
  language: string = DEFAULT_LANGUAGE,
): string {
  return `${input}#${source.size}-${source.mtimeMs}#${model}#${language}`;
}

export function visualProxyArgs(input: string, output: string, hwDecode: boolean): string[] {
  return [
    ...(hwDecode ? ["-hwaccel", "videotoolbox"] : []),
    "-i", input,
    "-vf", "fps=4,scale='min(540,iw)':'min(960,ih)':force_original_aspect_ratio=decrease",
    "-c:v", "libx264", "-crf", "32", "-preset", "veryfast",
    "-an", "-y", output,
  ];
}

export type IngestSpeech = {
  worker: NonNullable<TranscribeDeps["worker"]>;
  coordinator?: FileCoordinator;
  extract?: TranscribeDeps["extract"];
  detectSilence?: typeof detectSilence;
  voice?: VoiceReferenceDeps;
};

export const STDERR_TAIL_LIMIT = 2 * 1024 * 1024;

export class SpawnExecutor implements Executor {
  private readonly running = new Set<ReturnType<typeof spawn>>();
  private readonly terminating = new Set<number>();

  run(call: ExecCall): Promise<ExecResult> {
    return new Promise((resolvePromise) => {
      const command = call.command === "python3" ? enginePython() : call.command;
      const child = spawn(command, call.args, {
        env: { ...process.env, ...call.env },
        cwd: call.cwd,
        detached: process.platform !== "win32",
      });
      this.running.add(child);
      const onAbort = (): void => {
        if (child.pid) terminateTree(child.pid);
      };
      if (call.signal?.aborted) onAbort();
      else call.signal?.addEventListener("abort", onAbort, { once: true });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const settle = (result: ExecResult) => {
        if (settled) return;
        settled = true;
        this.running.delete(child);
        call.signal?.removeEventListener("abort", onAbort);
        resolvePromise(result);
      };
      let outRest = "";
      let errRest = "";
      const feed = (chunk: string, rest: string): string => {
        const parts = (rest + chunk).split(/\r?\n|\r/);
        const tail = parts.pop() ?? "";
        for (const line of parts) {
          const clean = line.trim();
          if (clean) call.onLine?.(clean);
        }
        return tail;
      };
      child.stdout?.on("data", (d) => { stdout += String(d); outRest = feed(String(d), outRest); });
      child.stderr?.on("data", (d) => {
        stderr += String(d);
        if (stderr.length > STDERR_TAIL_LIMIT) stderr = "…" + stderr.slice(-STDERR_TAIL_LIMIT);
        errRest = feed(String(d), errRest);
      });
      child.on("error", (err) => {
        settle({ code: 1, stdout: "", stderr: err.message });
      });
      child.on("close", (code) => {
        const remainingOut = outRest.trim();
        if (remainingOut) call.onLine?.(remainingOut);
        const remainingErr = errRest.trim();
        if (remainingErr) call.onLine?.(remainingErr);
        settle({ code: code ?? 1, stdout, stderr });
      });
    });
  }

  killAll(): void {
    void this.terminateAll();
  }

  async terminateAll(graceMs = 2000): Promise<void> {
    const pids = new Set<number>(this.terminating);
    for (const child of this.running) if (child.pid) pids.add(child.pid);
    for (const pid of pids) this.terminating.add(pid);
    await Promise.all([...pids].map((pid) =>
      terminateTreeAndWait(pid, graceMs).finally(() => this.terminating.delete(pid))));
  }

  killNow(): void {
    const pids = new Set<number>(this.terminating);
    for (const child of this.running) if (child.pid) pids.add(child.pid);
    for (const pid of pids) killTreeNow(pid);
  }
}

export class FakeExecutor implements Executor {
  readonly calls: ExecCall[] = [];
  lines: string[] = [];
  maxConcurrent = 0;
  private inFlight = 0;

  private readonly result: Partial<ExecResult>;
  private readonly delayMs: number;

  constructor(result: Partial<ExecResult> = {}, delayMs = 0) {
    this.result = result;
    this.delayMs = delayMs;
  }

  async run(call: ExecCall): Promise<ExecResult> {
    this.calls.push(call);
    for (const line of this.lines) call.onLine?.(line);
    this.inFlight += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.inFlight);
    try {
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      return { code: 0, stdout: "", stderr: "", ...this.result };
    } finally {
      this.inFlight -= 1;
    }
  }
}

function envFor(job: PipelineJob): Record<string, string> {
  return { CLAUDE_PROJECT_DIR: job.workDir, DECUPA_CONDENSE_FIRST_AUDIO: job.multipleAudioTracks ? "1" : "" };
}

async function cutAnalysisEnvFor(job: PipelineJob): Promise<Record<string, string>> {
  const reference = await voiceReferenceAudio(job.workDir);
  return { ...envFor(job), ...(reference ? { DECUPA_CONDENSE_VOICE_REFERENCE: reference } : {}) };
}

async function must(exec: Executor, call: ExecCall, what: string): Promise<ExecResult> {
  const result = await exec.run(call);
  if (result.code !== 0) {
    throwIfAborted(call.signal);
    const detail = (result.stdout + result.stderr).trim().slice(0, 500);
    throw new Error(`${what} falhou (código ${result.code}): ${detail || "sem saída"}`);
  }
  return result;
}

export const transcriptPath = (job: PipelineJob) => join(job.workDir, "transcript.json");
export const planPath = (job: PipelineJob) => join(job.workDir, "out", "condense_plan.json");
export const indexPath = (job: PipelineJob) => join(job.workDir, "out", "speech_index.json");
export const visualIndexPath = (job: PipelineJob) => join(job.workDir, "out", "visual_index.json");
export const visualProxyPath = (job: PipelineJob) => join(job.workDir, "visual-proxy.mp4");
export const audioProxyPath = (job: PipelineJob) => join(job.workDir, "playback.m4a");

export async function ensureAudioProxy(job: PipelineJob, exec: Executor, coordinator?: FileCoordinator): Promise<boolean> {
  const out = audioProxyPath(job);
  if (await stat(out).then((s) => s.size > 0, () => false)) return true;
  if (job.signal?.aborted) return false;
  const tmp = join(job.workDir, `playback.${process.pid}.tmp.m4a`);
  const made = await runHeavy(coordinator, {
    stage: "audio-proxy",
    signal: job.signal,
    build: () => exec.run({
      command: "ffmpeg",
      args: [
        "-v", "error", "-y", "-i", job.videoPath,
        "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart", tmp,
      ],
      signal: job.signal,
    }),
  }).catch(error => {
    if (!isCancelledError(error)) throw error;
    return null;
  });
  if (!made || made.code !== 0 || !(await stat(tmp).then((s) => s.size > 0, () => false))) {
    await unlink(tmp).catch(() => {});
    return false;
  }
  await rename(tmp, out);
  return true;
}

async function transcriptHasNoSegments(job: PipelineJob): Promise<boolean> {
  try {
    const raw = JSON.parse(await readFile(transcriptPath(job), "utf8")) as { segments?: unknown };
    return Array.isArray(raw.segments) && raw.segments.length === 0;
  } catch {
    return false;
  }
}

async function writeEmptySpeechIndex(job: PipelineJob): Promise<void> {
  await mkdir(join(job.workDir, "out"), { recursive: true });
  await writeFile(indexPath(job), `${JSON.stringify({
    units: [],
    topic_runs: [],
    trim_candidates: [],
    budget: { lossless_floor_seconds: 0 },
    source_duration: 0,
  })}\n`, "utf8");
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
export const DEFAULT_ENGINE = join(REPO_ROOT, "work", "video-agent-kit-plugin");
const CONDENSE = join(REPO_ROOT, "scripts", "condense.py");
const VISION_CWD = join(REPO_ROOT, "services", "vision");
const VISION_SCRIPT = join(VISION_CWD, "visual_index.py");
export const SPEECH_SCRIPT = join(REPO_ROOT, "services", "speech", "transcribe.py");
const VISUAL_SKIP = "sidecar de visão não instalado, segue sem visual";
const SPEECH_DIR = dirname(SPEECH_SCRIPT);

const SIDECAR_FUNCTIONAL_IMPORTS: Record<string, string> = {
  fala: "whisperx",
};

export async function assertSidecarSynced(
  exec: Executor,
  dir: string,
  name: string,
  signal?: AbortSignal,
): Promise<void> {
  const functional = SIDECAR_FUNCTIONAL_IMPORTS[name];
  if (process.env.DECUPA_SIDECAR_CHECK === "functional" && functional) {
    const { code } = await exec.run({
      command: join(dir, ".venv", "bin", "python"),
      args: ["-c", `import ${functional}`],
      cwd: dir,
      ...(signal ? { signal } : {}),
    });
    if (code !== 0) {
      throw new Error(
        `o ambiente Python de ${name} está ausente ou incompleto em ${join(dir, ".venv")}. ` +
        "Reconstrua a imagem: docker compose up -d --build decupa",
      );
    }
    return;
  }
  const { code } = await exec.run({
    command: "uv",
    args: ["sync", "--locked", "--check", "--offline"],
    cwd: dir,
    ...(signal ? { signal } : {}),
  });
  if (code !== 0) {
    throw new Error(
      `o ambiente Python de ${name} está ausente ou incompleto em ${join(dir, ".venv")}. ` +
      "Execute primeiro: node scripts/setup.mjs",
    );
  }
}

export async function runIngest(
  job: PipelineJob,
  exec: Executor,
  onStage: (stage: "queued" | "transcribing" | "indexing" | "visual") => void,
  onLine?: (line: string) => void,
  tracer?: Tracer,
  speech?: IngestSpeech,
  signal?: AbortSignal,
  opts: IngestOptions = {},
): Promise<{ warning?: string }> {
  const wantsVisual = opts.visual ?? true;
  const activeTracer = tracer ?? createTracer();
  const coordinator = opts.coordinator;
  const abort = eitherSignal(signal, job.signal);
  const audioTrack = job.multipleAudioTracks ? "first" : undefined;
  throwIfAborted(abort);
  const hasTranscript = await access(transcriptPath(job)).then(() => true, () => false);
  if (!hasTranscript && speech?.voice) {
    const voice = speech.voice;
    onStage("transcribing");
    onLine?.("isolando a voz para a referência dos cortes");
    await activeTracer.run("voice-reference", () => prepareVoiceReference({
      input: job.videoPath, workDir: job.workDir, audioTrack, signal: abort, coordinator,
      onQueued: () => onStage("queued"), onStarted: () => onStage("transcribing"),
    }, voice));
    throwIfAborted(abort);
  }
  if (!hasTranscript) {
    const reference = await voiceReferenceAudio(job.workDir);
    await activeTracer.run("transcribing", async () => {
      await runHeavy(coordinator, {
        stage: "transcribing", signal: abort,
        onQueued: () => onStage("queued"), onStarted: () => onStage("transcribing"),
        build: async () => {
          if (speech?.worker) {
            const worker = speech.worker;
            await runCondensePrep(
              { input: job.videoPath, out: transcriptPath(job), audioTrack },
              {
                transcribe: async (o) => transcribe({
                  ...o,
                  signal: abort,
                  onProgress: onLine,
                  taskId: transcriptTaskId(o.input, await stat(o.input), o.model, o.language)
                    + (job.multipleAudioTracks ? "#audio-first" : "")
                    + (opts.requireSpeech ? TASK_ID_SPEECH_SUFFIX : ""),
                }, {
                  coordinator: speech.coordinator,
                  worker: opts.requireSpeech
                    ? async (req) => {
                      const out = await worker(req);
                      if (out.words.length === 0) throw new Error(NO_SPEECH_MESSAGE);
                      return out;
                    }
                    : worker,
                  extract: speech.extract,
                }),
                detectSilence: (o) => (speech.detectSilence ?? detectSilence)(
                  reference ? { ...o, input: reference, audioTrack: undefined } : o,
                ),
              },
            );
            return;
          }
          await must(exec, {
            command: process.execPath,
            args: [
              "--experimental-strip-types",
              join(REPO_ROOT, "apps", "cli", "src", "index.ts"),
              "condense-prep",
              "--input", job.videoPath,
              "--out", transcriptPath(job),
              ...(audioTrack ? ["--first-audio"] : []),
            ],
            env: envFor(job),
            cwd: REPO_ROOT,
            signal: abort,
            onLine,
          }, "a transcrição");
        },
      });
    });
  }
  throwIfAborted(abort);

  const emptySpeech = await activeTracer.run("indexing", async () => {
    if (await transcriptHasNoSegments(job)) {
      onStage("indexing");
      if (opts.requireSpeech) {
        await unlink(transcriptPath(job)).catch(() => {});
        throw new Error(NO_SPEECH_MESSAGE);
      }
      await writeEmptySpeechIndex(job);
      return true;
    }
    const env = await cutAnalysisEnvFor(job);
    await runHeavy(coordinator, {
      stage: "indexing", signal: abort,
      onQueued: () => onStage("queued"), onStarted: () => onStage("indexing"),
      build: () => must(exec, {
        command: "python3",
        args: [CONDENSE, "index", job.videoPath, transcriptPath(job), "--no-visual-survey"],
        env,
        signal: abort,
        onLine,
      }, "a medição do índice"),
    });
    return false;
  });
  throwIfAborted(abort);

  if (!wantsVisual) return {};

  const warning = await activeTracer.run("visual", async () => {
    if (emptySpeech) {
      onStage("visual");
      return undefined;
    }
    return runHeavy(coordinator, {
      stage: "visual", signal: abort,
      onQueued: () => onStage("queued"), onStarted: () => onStage("visual"),
      build: () => runVisualIndex(job, exec, onLine, opts.hwDecode ?? process.platform === "darwin", abort),
    });
  });
  return warning ? { warning } : {};
}

async function runVisualIndex(
  job: PipelineJob,
  exec: Executor,
  onLine?: (line: string) => void,
  hwDecode = false,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const hasScript = await access(VISION_SCRIPT).then(() => true, () => false);
  if (!hasScript) return VISUAL_SKIP;
  try {
    await assertSidecarSynced(exec, VISION_CWD, "visão", signal);
  } catch (error) {
    throwIfAborted(signal);
    return `${error instanceof Error ? error.message : String(error)} — segue sem visual`;
  }

  const proxy = visualProxyPath(job);
  const hasProxy = await access(proxy).then(() => true, () => false);
  if (!hasProxy) {
    const partial = join(job.workDir, "visual-proxy.partial.mp4");
    const encode = (hw: boolean) => exec.run({
      command: "ffmpeg",
      args: visualProxyArgs(job.videoPath, partial, hw),
      env: envFor(job),
      signal,
      onLine,
    });
    let made = await encode(hwDecode);
    if (made.code !== 0 && hwDecode && !signal?.aborted) made = await encode(false);
    if (made.code !== 0) {
      await unlink(partial).catch(() => {});
      throwIfAborted(signal);
      return VISUAL_SKIP;
    }
    await publishPartial(partial, proxy);
  }
  throwIfAborted(signal);

  const result = await exec.run({
    command: "uv",
    args: [
      "run", "--no-sync", "python", "visual_index.py",
      "--video", proxy,
      "--index", indexPath(job),
      "--fps", "4",
    ],
    env: envFor(job),
    cwd: VISION_CWD,
    signal,
    onLine,
  });
  throwIfAborted(signal);
  if (result.code !== 0) return VISUAL_SKIP;

  const stdout = result.stdout.trim();
  if (!stdout) return undefined;
  try {
    await mkdir(join(job.workDir, "out"), { recursive: true });
    await writeFile(visualIndexPath(job), stdout, "utf8");
  } catch {
    return VISUAL_SKIP;
  }
  return undefined;
}

const KEEP_RANGE = /^u\d+(-u\d+)?$/;

export function keepListError(keepList: string): string | null {
  const bad = keepList.trim().split(/\s+/).filter(Boolean).find((range) => !KEEP_RANGE.test(range));
  if (bad === undefined) return null;
  return `faixa inválida no keep-list: "${bad.slice(0, 40)}". Use o formato "u001-u003 u005".`;
}

export async function runPlan(
  job: PipelineJob,
  keepList: string,
  exec: Executor,
  tracer: Tracer = createTracer(),
  fillers?: { spans: FillerSpan[]; generation: number; supported: boolean; engine?: string },
): Promise<void> {
  const invalid = keepListError(keepList);
  if (invalid) throw new Error(invalid);
  const ranges = keepList.trim().split(/\s+/).filter(Boolean);
  if (ranges.length === 0) {
    throw new Error("keep-list vazio: nada sobraria no corte");
  }
  const dropArgs = ["--drop-fillers", "hard"];
  if (fillers?.supported) {
    const path = join(job.workDir, `fillers-spans-${fillers.generation}.json`);
    await writeFile(path, `${JSON.stringify(fillers.spans)}\n`, "utf8");
    dropArgs.splice(0, dropArgs.length, "--drop-filler-spans", path);
  }
  const env = await cutAnalysisEnvFor(job);
  await tracer.run("planning", async () => {
    await must(exec, {
      command: "python3",
      args: [
        CONDENSE, "plan", job.videoPath,
        "--keep", ...ranges,
        ...dropArgs,
      ],
      env: { ...env, ...(fillers?.engine ? { VE_PLUGIN_ROOT: fillers.engine } : {}) },
      signal: job.signal,
    }, "o plano");
  });
}

export async function makeTriageProxy(
  job: PipelineJob,
  exec: Executor,
  fs: { exists?: (p: string) => Promise<boolean> } = {},
): Promise<string> {
  const out = join(job.workDir, "triage-proxy.mp4");
  const exists = fs.exists ?? (async (p) => access(p).then(() => true, () => false));
  if (await exists(out)) return out;

  const partial = join(job.workDir, "triage-proxy.partial.mp4");
  try {
    await must(exec, {
      command: "ffmpeg",
      args: [
        "-i", job.videoPath,
        ...(job.multipleAudioTracks ? ["-map", "0:v:0", "-map", "0:a:0"] : []),
        "-vf", "fps=1,scale='min(270,iw)':'min(480,ih)':force_original_aspect_ratio=decrease",
        "-c:v", "libx264", "-crf", "32", "-preset", "veryfast",
        "-c:a", "aac", "-b:a", "24k", "-ac", "1",
        "-y", partial,
      ],
      env: envFor(job),
      signal: job.signal,
    }, "a geração do proxy de triagem");
  } catch (error) {
    await unlink(partial).catch(() => {});
    throwIfAborted(job.signal);
    throw error;
  }
  await publishPartial(partial, out);
  return out;
}

export async function runTriage(
  job: PipelineJob,
  exec: Executor,
  triageFn: (opts: {
    indexPath: string;
    videoPath: string;
    outDir: string;
    projectDir?: string;
    signal?: AbortSignal;
  }) => Promise<{ keepList: string }> = runTriageLibrary,
  config: Pick<import("../triage.ts").TriageOptions, "env" | "fetchImpl" | "credentialsDir" | "stored"> = {},
): Promise<string> {
  const proxy = await makeTriageProxy(job, exec);
  const result = await triageFn({
    ...config,
    indexPath: indexPath(job),
    videoPath: proxy,
    outDir: join(job.workDir, "out"),
    projectDir: process.cwd(),
    ...(job.signal ? { signal: job.signal } : {}),
  });
  return result.keepList;
}

export async function engineSupportsFillerSpans(engine: string): Promise<boolean> {
  const source = await readFile(join(engine, "mcp", "ve_tools", "condense.py"), "utf8").catch(() => null);
  return source !== null && /["']drop_filler_spans["']/.test(source);
}

const TERMINAL_PUNCT_RE = /_TERMINAL_PUNCT\s*=\s*"([^"]*)"/;

export async function enginePatchError(engine: string): Promise<string | null> {
  const lang = join(engine, "mcp", "ve_tools", "condense_lang.py");
  const src = await readFile(lang, "utf8").catch(() => null);
  if (src === null) return `não consegui ler ${lang} para conferir o patch de pontuação`;

  const match = TERMINAL_PUNCT_RE.exec(src);
  if (!match) return `não achei \`_TERMINAL_PUNCT\` em ${lang} — motor em versão inesperada`;
  if (!match[1]!.includes(".")) {
    return (
      `o motor em ${engine} está sem o patch de pontuação PT-BR: falta o ponto ASCII ` +
      "em `_TERMINAL_PUNCT` (mcp/ve_tools/condense_lang.py). Sem ele o índice marca " +
      "frase inacabada demais e o corte degrada em silêncio. Rode " +
      "`bash scripts/setup-engine.sh` para reinstalar o motor."
    );
  }

  if (!src.includes("FILLERS_SOFT_PT")) {
    return (
      `o motor em ${engine} está sem o léxico PT-BR: falta \`FILLERS_SOFT_PT\` em ` +
      "`mcp/ve_tools/condense_lang.py`. Rode `bash scripts/setup-engine.sh` para " +
      "reinstalar o motor no commit pinado com o patch aplicado."
    );
  }
  return null;
}

export async function preflight(job: PipelineJob, exec: Executor): Promise<void> {
  const readable = await access(job.videoPath).then(() => true, () => false);
  if (!readable) throw new Error(`não consegui ler o vídeo em ${job.videoPath}`);

  for (const bin of ["ffmpeg", "ffprobe"]) {
    const { code } = await exec.run({ command: bin, args: ["-version"], signal: job.signal });
    if (code !== 0) throw new Error(`${bin} não está no PATH — instale com \`brew install ffmpeg\``);
  }

  const { code: uvCode } = await exec.run({ command: "uv", args: ["--version"], signal: job.signal });
  const hasSpeech = await access(SPEECH_SCRIPT).then(() => true, () => false);
  if (uvCode !== 0 || !hasSpeech) {
    throw new Error(
      "o sidecar de fala está fora do ar — precisa do `uv` no PATH e de " +
      "`services/speech/transcribe.py`. Veja `services/speech/README.md`.",
    );
  }
  await assertSidecarSynced(exec, SPEECH_DIR, "fala");

  const engine = process.env.VE_PLUGIN_ROOT ?? DEFAULT_ENGINE;
  const hasEngine = await access(join(engine, "mcp", "ve_tools", "condense.py"))
    .then(() => true, () => false);
  if (!hasEngine) {
    throw new Error(
      `não achei o motor de condense em ${engine}. Clone jhowtkd/video-agent-kit-plugin ` +
      "lá, ou aponte VE_PLUGIN_ROOT.",
    );
  }

  const patchError = await enginePatchError(engine);
  if (patchError) throw new Error(patchError);
  if (job.multipleAudioTracks) {
    const subtitle = await readFile(join(engine, "mcp", "ve_tools", "subtitle.py"), "utf8").catch(() => "");
    if (!subtitle.includes("DECUPA_CONDENSE_FIRST_AUDIO")) {
      throw new Error("o motor ainda não analisa a primeira faixa de áudio. Atualize com node scripts/setup.mjs --engine-only");
    }
  }
}

export async function probeFps(
  job: PipelineJob,
  exec: Executor,
  opts?: { allowDropFrame?: boolean },
): Promise<number> {
  const { code, stdout } = await exec.run({
    command: "ffprobe",
    args: [
      "-v", "error", "-select_streams", "v:0",
      "-show_entries", "stream=r_frame_rate,avg_frame_rate", "-of", "json",
      job.videoPath,
    ],
    signal: job.signal,
  });
  if (code !== 0) throw new Error("ffprobe não conseguiu ler o frame rate do vídeo");

  let stream: { r_frame_rate?: string; avg_frame_rate?: string } | undefined;
  try {
    stream = (JSON.parse(stdout) as { streams?: typeof stream[] }).streams?.[0];
  } catch {
    stream = undefined;
  }
  const rate = selectFrameRate(stream?.r_frame_rate, stream?.avg_frame_rate);
  if (!rate) throw new Error("ffprobe não achou um frame rate válido no vídeo");
  const fps = rate.num / rate.den;
  if (!Number.isInteger(fps)) {
    if (opts?.allowDropFrame && Math.abs(fps - 29.97) < 0.01) {
      return fps;
    }
    throw new Error(
      `o vídeo tem ${fps.toFixed(2)} fps, e o EDL só gera non-drop-frame com fps inteiro ou 29,97 drop-frame. ` +
      `Para este fps, exporte OTIO (kind "otio"), MP4, ou converta a fonte para fps inteiro antes.`,
    );
  }
  return fps;
}

export async function probeSourceStartSeconds(job: PipelineJob, exec: Executor): Promise<number> {
  const { code, stdout } = await exec.run({
    command: "ffprobe",
    args: [
      "-v", "error",
      "-show_entries", "stream=codec_type,r_frame_rate,avg_frame_rate:stream_tags=timecode:format_tags=timecode",
      "-of", "json",
      job.videoPath,
    ],
    signal: job.signal,
  });
  if (code !== 0) throw new Error("ffprobe não conseguiu ler o timecode do vídeo");
  type Stream = { codec_type?: string; r_frame_rate?: string; avg_frame_rate?: string; tags?: Record<string, string | undefined> };
  let parsed: { streams?: Stream[]; format?: { tags?: Record<string, string | undefined> } };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    throw new Error("ffprobe devolveu uma saída ilegível ao ler o timecode do vídeo");
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const raw = readTimecode(video, parsed.format?.tags, streams);
  if (!raw) return 0;
  const rate = selectFrameRate(video?.r_frame_rate, video?.avg_frame_rate);
  const tc = parseSourceTimecode(raw, rate);
  if (tc.frames == null) {
    throw new Error(
      `o vídeo tem timecode ilegível "${raw}" — corrija a etiqueta na mídia (ex.: ffmpeg -timecode) ` +
      "ou grave a mídia sem timecode",
    );
  }
  return sourceMediaStartSeconds({ fps: rate, timecode: tc }) ?? 0;
}

export async function runRender(
  job: PipelineJob,
  outPath: string,
  exec: Executor,
  coordinator?: FileCoordinator,
  status?: { onQueued?: () => void; onStarted?: () => void },
): Promise<string> {
  await runHeavy(coordinator, {
    stage: "rendering",
    signal: job.signal,
    onQueued: status?.onQueued,
    onStarted: status?.onStarted,
    build: () => must(exec, {
      command: "python3",
      args: [CONDENSE, "render", job.videoPath, outPath],
      env: envFor(job),
      signal: job.signal,
    }, "o render"),
  });
  return outPath;
}
