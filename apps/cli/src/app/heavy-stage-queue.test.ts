import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coordinatorForProject, createFileCoordinator } from "@decupa/coordinator";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { audioProxyPath, ensureAudioProxy, runRender, type Executor } from "./pipeline.ts";
import { startApp } from "./server.ts";
import { claimWorkDir } from "./session.ts";
import type { Recipe } from "./templates/types.ts";

const env = { DECUPA_JOB_CONCURRENCY: "1" };
const videoPath = join(FIXTURES, "clip.mp4");
const ok = { code: 0, stdout: "", stderr: "" };
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "decupa-heavy-stages-")); });
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const waitFor = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5_000 });

it.each(["falha no índice", "fechamento"] as const)("Limpeza enfileira áudio e índice sem bloquear preflight: %s", async (scenario) => {
  const coordinatorDir = join(root, "queue");
  const queue = createFileCoordinator(coordinatorDir, { limit: 1, pollMs: 5 });
  const other = { id: "render", videoPath, workDir: join(root, "render") };
  const cleanup = { id: "cleanup", videoPath, workDir: join(root, "cleanup") };
  const engine = join(root, "engine", "mcp", "ve_tools");
  vi.stubEnv("VE_PLUGIN_ROOT", join(root, "engine"));
  await mkdir(engine, { recursive: true });
  await writeFile(join(engine, "condense.py"), "");
  await writeFile(join(engine, "condense_lang.py"), '_TERMINAL_PUNCT = "."\nFILLERS_SOFT_PT = []\n');
  await claimWorkDir(cleanup.workDir, videoPath);
  await writeFile(join(cleanup.workDir, "transcript.json"), JSON.stringify({ segments: [{ text: "oi" }] }));

  const started: string[] = [];
  const releaseRender = deferred();
  let preflight = false;
  const executor: Executor = {
    async run(call) {
      if (call.args.includes("render")) {
        started.push("render");
        await releaseRender.promise;
      } else if (call.args.includes("index")) {
        expect(await queue.holders!()).toMatchObject([{ stage: "indexing" }]);
        started.push("indexing");
        return { ...ok, code: 17 };
      } else if (call.args.includes("aac")) {
        expect(await queue.holders!()).toMatchObject([{ stage: "audio-proxy" }]);
        started.push("audio-proxy");
        await writeFile(call.args.at(-1)!, "fake audio");
      } else if (call.command === "uv" && call.args.includes("--version")) {
        preflight = true;
      }
      return ok;
    },
  };
  const render = runRender(other, join(root, "render.mp4"), executor, coordinatorForProject(queue, other.id));
  let app: Awaited<ReturnType<typeof startApp>> | undefined;
  try {
    await waitFor(() => expect(started).toEqual(["render"]));
    app = await startApp({ input: videoPath, workDir: cleanup.workDir, coordinatorDir, providerConfigDir: join(root, "config"), executor, port: 0, env });
    const jobUrl = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
    await (await fetch(jobUrl)).json();
    await waitFor(async () => {
      expect(preflight).toBe(true);
      expect((await queue.queue!()).map(entry => entry.stage).sort()).toEqual(["audio-proxy", "indexing"]);
    });
    expect(started).toEqual(["render"]);
    if (scenario === "fechamento") {
      let closed = false;
      const closing = app.close().then(() => { closed = true; });
      await waitFor(() => expect(closed).toBe(true));
      await closing;
      expect(started).toEqual(["render"]);
      expect(await queue.queue!()).toEqual([]);
      expect(await queue.holders!()).toMatchObject([{ stage: "rendering", projectId: other.id }]);
      app = undefined;
      return;
    }

    releaseRender.resolve();
    await waitFor(async () => {
      const state = await (await fetch(jobUrl)).json();
      expect(state).toMatchObject({ stage: "error", error: expect.stringContaining("código 17") });
      await access(audioProxyPath(cleanup));
    });
    await runRender(other, join(root, "render.mp4"), executor, queue);
    expect(started.slice(1, -1).sort()).toEqual(["audio-proxy", "indexing"]);
    expect(await queue.holders!()).toEqual([]);
  } finally {
    releaseRender.resolve();
    await Promise.all([render, app?.close()]);
  }
});

it("Receitas usam a fila para fala, índice e frames, mas não para rede, cache visual nem síntese", async () => {
  const coordinatorDir = join(root, "queue");
  const queue = createFileCoordinator(coordinatorDir, { limit: 1, pollMs: 5 });
  const other = { id: "render", videoPath, workDir: join(root, "render") };
  const releaseRender = deferred();
  const releaseVision = deferred();
  const releaseNextRender = deferred();
  const started: string[] = [];
  const executor: Executor = {
    async run(call) {
      if (call.args.includes("render")) {
        started.push("render");
        await (started.length === 1 ? releaseRender.promise : releaseNextRender.promise);
      } else if (call.args.includes("condense-prep")) {
        expect(await queue.holders!()).toMatchObject([{ stage: "transcribing" }]);
        started.push("transcribing");
        await writeFile(call.args.at(-1)!, JSON.stringify({ segments: [{ text: "oi" }] }));
      } else if (call.args.includes("index")) {
        expect(await queue.holders!()).toMatchObject([{ stage: "indexing" }]);
        started.push("indexing");
        await writeFile(join(call.env!.CLAUDE_PROJECT_DIR!, "out", "speech_index.json"), JSON.stringify({
          units: [{ id: "u001", index: 0, start: 0, end: 1, duration: 1, text: "oi" }],
        }));
      } else if (call.command === "ffmpeg" && call.args.at(-1)?.endsWith(".jpg")) {
        expect(await queue.holders!()).toMatchObject([{ stage: "visual" }]);
        started.push("frames");
        const pattern = call.args.at(-1)!;
        await writeFile(pattern.replace("%03d", "001"), "fake frame");
      }
      return ok;
    },
  };
  const fetchImpl: typeof fetch = async (_input, init) => {
    const { messages } = JSON.parse(String(init?.body)) as { messages: { content: { type: string }[] }[] };
    const vision = messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url"));
    started.push(vision ? "vision request" : "synthesis");
    if (vision) await releaseVision.promise;
    const content = vision
      ? { spans: [{ id: "v", start: 0, end: 3, text: "cena", confidence: "observed", tags: [] }] }
      : { rules: [] };
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }] }));
  };
  const projectsRoot = join(root, "projects");
  await mkdir(projectsRoot);
  const app = await startApp({
    projectsRoot, coordinatorDir, providerConfigDir: join(root, "config"), port: 0, executor,
    env: { ...env, OPENAI_API_KEY: "fixture-not-a-secret" }, fetchImpl, selectFn: async () => ({ paths: [videoPath] }),
  });
  const render = () => runRender(other, join(root, "render.mp4"), executor, coordinatorForProject(queue, other.id));
  const first = render();
  let next: Promise<string> | undefined;
  try {
    await waitFor(() => expect(started).toEqual(["render"]));
    const base = `http://127.0.0.1:${app.port}/templates/api`;
    const post = (url: string, body: object) => fetch(url, { method: "POST", body: JSON.stringify(body) });
    const { recipe } = await (await post(base, { name: "Base" })).json() as { recipe: Recipe };
    const recipeUrl = `${base}/${recipe.id}`;
    expect((await post(recipeUrl + "/analyze", { baseRevision: recipe.revision, modelOptIn: true, visualOptIn: true })).status).toBe(202);
    await waitFor(async () => expect(await queue.queue!()).toMatchObject([{ stage: "transcribing" }]));
    expect(started).toEqual(["render"]);

    releaseRender.resolve();
    await waitFor(() => expect(started).toEqual(["render", "transcribing", "indexing", "frames", "vision request"]));
    next = render();
    await waitFor(() => expect(started.at(-1)).toBe("render"));
    releaseVision.resolve();
    await waitFor(async () => {
      const { recipe: current } = await (await fetch(recipeUrl)).json() as { recipe: Recipe };
      expect(current.analysis).toMatchObject({ status: "ready" });
    });
    expect(started.at(-1)).toBe("synthesis");
    expect(await queue.holders!()).toMatchObject([{ stage: "rendering", projectId: other.id }]);
  } finally {
    releaseRender.resolve();
    releaseVision.resolve();
    releaseNextRender.resolve();
    await Promise.all([first, next]);
    await app.close();
  }
});

it("cancelar o encode ativo só libera a vaga quando o subprocesso sai", async () => {
  const queue = createFileCoordinator(join(root, "queue"), { limit: 1, pollMs: 5 });
  const ctrl = new AbortController();
  const stopped = deferred();
  const proxyJob = { id: "proxy", videoPath, workDir: root, signal: ctrl.signal };
  const renderJob = { ...proxyJob, id: "outro", signal: undefined };
  let encodeSignal: AbortSignal | undefined;
  const encode = ensureAudioProxy(proxyJob, { async run(call) {
    encodeSignal = call.signal;
    await stopped.promise;
    return { ...ok, code: 1 };
  } }, coordinatorForProject(queue, proxyJob.id));
  let render: Promise<string> | undefined;
  try {
    await waitFor(() => expect(encodeSignal).toBe(ctrl.signal));
    render = runRender(renderJob, join(root, "render.mp4"), { async run() { return ok; } }, coordinatorForProject(queue, renderJob.id));
    await waitFor(async () => expect(await queue.queue!()).toMatchObject([{ stage: "rendering", projectId: renderJob.id }]));
    ctrl.abort();
    expect(encodeSignal?.aborted).toBe(true);
    expect(await queue.holders!()).toMatchObject([{ stage: "audio-proxy", projectId: proxyJob.id }]);
    stopped.resolve();
    await expect(encode).resolves.toBe(false);
    await expect(render).resolves.toBe(join(root, "render.mp4"));
  } finally {
    ctrl.abort();
    stopped.resolve();
    await Promise.all([encode, render]);
  }
});

it("cancelar antes de adquirir a vaga retorna false sem disparar o encoder", async () => {
  const queue = createFileCoordinator(join(root, "queue"), { limit: 1, pollMs: 5 });
  const ctrl = new AbortController();
  const stopRender = deferred();
  const render = queue.withSlot({ stage: "rendering" }, () => stopRender.promise);
  const executor = { run: vi.fn(async () => ok) };
  let encode: Promise<boolean> | undefined;
  try {
    await waitFor(async () => expect(await queue.holders!()).toMatchObject([{ stage: "rendering" }]));
    encode = ensureAudioProxy({ id: "proxy", videoPath, workDir: root, signal: ctrl.signal }, executor, queue);
    await waitFor(async () => expect(await queue.queue!()).toMatchObject([{ stage: "audio-proxy" }]));
    ctrl.abort();
    await expect(encode).resolves.toBe(false);
    expect(executor.run).not.toHaveBeenCalled();
    expect(await queue.queue!()).toEqual([]);
  } finally {
    ctrl.abort();
    stopRender.resolve();
    await Promise.all([render, encode]);
  }
});
