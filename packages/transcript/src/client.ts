import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSidecarOutput, type SidecarResult, type SpeechWorkerRequest } from "./transcribe.ts";

const SPEECH_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../services/speech",
);

export const PROGRESS_PREFIX = "DECUPA_PROGRESS ";

export const DEFAULT_WATCHDOG_MS = 10 * 60_000;

export class SpeechWorkerInterruptedError extends Error {
  readonly name = "SpeechWorkerInterruptedError";
}

export type SpeechSpawnOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type SpeechSpawner = (
  command: string,
  args: string[],
  options?: SpeechSpawnOptions,
) => ChildProcess;

export type ResidentSpeechClient = {
  transcribe: (req: SpeechWorkerRequest) => Promise<SidecarResult>;
  cancel: (taskId: string) => void;
  restart: () => void;
  close: () => Promise<void>;
};

type Waiter = {
  resolve: (value: SidecarResult) => void;
  reject: (error: Error) => void;
  progress: (line: string) => void;
};

function parseProgress(raw: string): { taskId: string; line: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const rec = parsed as { taskId?: unknown; stage?: unknown; percent?: unknown };
  if (typeof rec.taskId !== "string" || typeof rec.stage !== "string") return null;
  const percent = typeof rec.percent === "number" && Number.isFinite(rec.percent)
    ? ` ${Math.round(rec.percent)}%`
    : "";
  return { taskId: rec.taskId, line: `${rec.stage}${percent}` };
}

export function createResidentSpeechClient(opts: {
  spawn?: SpeechSpawner;
  speechDir?: string;
  onStderr?: (chunk: string) => void;
  watchdogMs?: number;
  device?: "cpu" | "cuda";
} = {}): ResidentSpeechClient {
  const spawnFn = opts.spawn ?? spawn;
  const speechDir = opts.speechDir ?? SPEECH_DIR;
  const watchdogMs = opts.watchdogMs ?? DEFAULT_WATCHDOG_MS;
  const device = opts.device;
  const onStderr = opts.onStderr ?? ((chunk: string) => {
    process.stderr.write(chunk);
  });
  let child: ChildProcess | null = null;
  let closed = false;
  let buffer = "";
  let errBuffer = "";
  let chain: Promise<unknown> = Promise.resolve();
  const waiters = new Map<string, Waiter>();

  const dispatch = (line: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    const rec = parsed as { taskId?: string; error?: string };
    if (typeof rec.taskId !== "string" || rec.taskId.length === 0) return;
    const waiter = waiters.get(rec.taskId);
    if (!waiter) return;
    waiters.delete(rec.taskId);
    if (typeof rec.error === "string" && rec.error.length > 0) {
      waiter.reject(rec.error === `tarefa cancelada: ${rec.taskId}` || rec.error === "tarefa cancelada"
        ? new SpeechWorkerInterruptedError(rec.error)
        : new Error(rec.error));
      return;
    }
    try {
      waiter.resolve(parseSidecarOutput(line));
    } catch (error) {
      waiter.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const stderrLine = (line: string): void => {
    if (line.startsWith(PROGRESS_PREFIX)) {
      const progress = parseProgress(line.slice(PROGRESS_PREFIX.length));
      if (progress) waiters.get(progress.taskId)?.progress(progress.line);
      return;
    }
    onStderr(`${line}\n`);
  };

  const stop = (error: Error): void => {
    const proc = child;
    child = null;
    buffer = "";
    errBuffer = "";
    for (const [id, waiter] of waiters) {
      waiters.delete(id);
      waiter.reject(error);
    }
    if (!proc) return;
    proc.stdin?.end();
    proc.kill();
  };

  const ensure = (): ChildProcess => {
    if (closed) throw new SpeechWorkerInterruptedError("worker de fala encerrou");
    if (child) return child;
    const proc = spawnFn("uv", ["run", "--no-sync", "python", "worker.py", "--serve"], { cwd: speechDir });
    child = proc;
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      if (child !== proc) return;
      const parts = (errBuffer + String(chunk)).split(/\r?\n|\r/);
      errBuffer = parts.pop() ?? "";
      for (const line of parts) {
        if (line.trim()) stderrLine(line);
      }
    });
    proc.stdout?.on("data", (chunk: Buffer | string) => {
      if (child !== proc) return;
      buffer += String(chunk);
      while (true) {
        const nl = buffer.indexOf("\n");
        if (nl === -1) break;
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) dispatch(line);
      }
    });
    proc.on("error", (error: Error) => {
      if (child !== proc) return;
      child = null;
      buffer = "";
      errBuffer = "";
      for (const [id, waiter] of waiters) {
        waiters.delete(id);
        waiter.reject(error);
      }
    });
    proc.on("exit", () => {
      if (child !== proc) return;
      child = null;
      buffer = "";
      errBuffer = "";
      for (const [id, waiter] of waiters) {
        waiters.delete(id);
        waiter.reject(new Error("worker de fala encerrou"));
      }
    });
    return proc;
  };

  const cancel = (taskId: string): void => {
    if (closed) return;
    const proc = ensure();
    proc.stdin?.write(`${JSON.stringify({
      cmd: "cancel",
      args: { task_id: taskId },
    })}\n`);
  };

  const transcribe = (req: SpeechWorkerRequest): Promise<SidecarResult> => {
    const run = (): Promise<SidecarResult> => new Promise((resolvePromise, reject) => {
      if (req.signal?.aborted) {
        reject(new SpeechWorkerInterruptedError(`tarefa cancelada: ${req.taskId}`));
        return;
      }
      const proc = ensure();
      if (!proc.stdout || !proc.stdin) {
        reject(new Error("worker de fala sem stdin/stdout"));
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = (): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          const minutes = Math.max(1, Math.round(watchdogMs / 60_000));
          stop(new Error(
            `o worker de fala ficou ${minutes} min sem dar sinal de progresso e foi encerrado. ` +
            "Tente de novo; se voltar a travar, confira o áudio do vídeo e a instalação em services/speech.",
          ));
        }, watchdogMs);
      };
      const onAbort = (): void => {
        stop(new SpeechWorkerInterruptedError(`tarefa cancelada: ${req.taskId}`));
      };
      const done = (): void => {
        if (timer) clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
      };
      waiters.set(req.taskId, {
        resolve: (value) => { done(); resolvePromise(value); },
        reject: (error) => { done(); reject(error); },
        progress: (line) => { arm(); req.onProgress?.(line); },
      });
      req.signal?.addEventListener("abort", onAbort, { once: true });
      arm();
      proc.stdin.write(`${JSON.stringify({
        cmd: req.operation ?? "transcribe",
        args: {
          task_id: req.taskId,
          wav: req.wav,
          language: req.language,
          ...(req.operation === "align"
            ? { text: req.text }
            : { model: req.model ?? "small", ...(req.computeType ? { compute_type: req.computeType } : {}) }),
          ...(device ? { device } : {}),
        },
      })}\n`);
    });
    const pending = chain.then(run, run);
    chain = pending.then(() => undefined, () => undefined);
    return pending;
  };

  const restart = (): void => {
    stop(new SpeechWorkerInterruptedError("worker de fala reiniciado"));
  };

  const close = async (): Promise<void> => {
    closed = true;
    stop(new SpeechWorkerInterruptedError("worker de fala encerrou"));
  };

  return { transcribe, cancel, restart, close };
}
