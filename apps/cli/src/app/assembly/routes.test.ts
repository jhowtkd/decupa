import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { runInNewContext } from "node:vm";
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, unlink, writeFile, appendFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createFileCoordinator, type FileCoordinator } from "@decupa/coordinator";
import { afterEach, expect, it, vi } from "vitest";
import { FIXTURES } from "../../../../../tests/fixtures/global-setup.ts";
import { writeTimelineReference } from "../../../../../tests/fixtures/timeline-reference.ts";
import type { Executor } from "../pipeline.ts";
import { startApp } from "../server.ts";
import { mediaWork } from "./media-work.ts";
import { applyCanvasPolicy } from "./canvas.ts";
import { effectiveWords } from "./editor/montage.js";
import { paidBlockedReason, PAID_BLOCKED, blankProject, publishCorrection, createAssemblyRuntime } from "./routes.ts";
import { fixtureAssembly } from "./fixture.ts";
import { applyHistorySnapshot } from "./revisions.ts";
import { buildOtio } from "./otio.ts";
import { compileScenes } from "./scenes.ts";
import type { Assembly, Project, Source } from "./types.ts";
import { createProject, loadProject, readHistorySnapshot, saveProject } from "./store.ts";

let stop: (() => Promise<void>) | null = null;
afterEach(async () => { await stop?.(); stop = null; });

const INDEX = {
  units: [{
    id: "u001", index: 1, start: 0, end: 1, duration: 1,
    text: "olá", has_terminal_punct: true, is_question: false,
    word_count: 1, cps: 1, lead_gap: 0,
    disfluency: { hard: [], soft: [], stutter: [] },
  }],
};

function indexingExec(): Executor {
  return {
    async run(call) {
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      const output = call.args.at(-1);
      if (call.command === "ffmpeg" && output?.includes("%03d")) {
        await writeFile(output.replace("%03d", "000"), "frame");
      }
      if (work && call.args.includes("index")) {
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "speech_index.json"), `${JSON.stringify(INDEX)}\n`);
      }
      if (!(await writeTimelineReference(call)) && work) {
        await copyFile(join(FIXTURES, "clip.mp4"), join(work, "reference.mp4"));
      }
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
}

async function boot(
  selectPaths: string[] = [],
  extras: {
    templatesRoot?: string;
    executor?: Executor;
    describeClient?: { send(content: unknown[], signal?: AbortSignal): Promise<string> };
    allowPaidVisual?: boolean;
    allowPaidModel?: boolean;
    proposeSend?: (content: unknown[], signal?: AbortSignal) => Promise<string>;
    speech?: import("../pipeline.ts").IngestSpeech;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "assembly-routes-"));
  const clip = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), clip);
  const app = await startApp({
    projectDir: dir,
    port: 0,
    selectFn: async () => ({ paths: selectPaths.length ? selectPaths : [clip] }),
    ...extras,
  });
  stop = app.close;
  return { app, dir, clip, base: `http://127.0.0.1:${app.port}` };
}

it("GET do projeto devolve montagem vazia", async () => {
  const { base, app } = await boot();
  const res = await fetch(`${base}/project`);
  expect(res.status).toBe(200);
  const body = await res.json() as { project: { id: string; revision: number } };
  expect(body.project.id).toBe(app.jobId);
  expect(body.project.revision).toBe(0);
});

it("POST com baseRevision antiga devolve 409 e não altera o arquivo", async () => {
  const { base } = await boot();
  const first = await fetch(`${base}/project/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, kind: "brief", text: "um", targetSeconds: 10 }),
  });
  expect(first.status).toBe(200);
  const again = await fetch(`${base}/project/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, kind: "brief", text: "dois", targetSeconds: 10 }),
  });
  expect(again.status).toBe(409);
  const current = await (await fetch(`${base}/project`)).json() as { project: { input: { text: string }; revision: number } };
  expect(current.project.input.text).toBe("um");
  expect(current.project.revision).toBe(1);
});

it("recusa Origin de outra página", async () => {
  const { base } = await boot();
  const res = await fetch(`${base}/project/input`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://evil.example" },
    body: JSON.stringify({ baseRevision: 0, kind: "brief", text: "x", targetSeconds: 1 }),
  });
  expect(res.status).toBe(403);
});

it("guarda e reabre briefing sem duração alvo e permite definir um alvo depois", async () => {
  const { base, dir } = await boot();
  let revision = 0;
  for (const targetSeconds of [0, 120, 0]) {
    const res = await fetch(`${base}/project/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: revision, kind: "brief", text: "seguir o conteúdo", targetSeconds }),
    });
    expect(res.status).toBe(200);
    const loaded = await loadProject(dir);
    expect(loaded.input).toEqual({ kind: "brief", text: "seguir o conteúdo", targetSeconds });
    expect(loaded.revision).toBe(++revision);
  }
});

it("seleção preserva alterações feitas enquanto o seletor está aberto", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-select-"));
  const app = await startApp({
    projectDir: dir,
    port: 0,
    selectFn: async () => {
      await saveProject(dir, 0, (current) => ({
        ...current,
        revision: current.revision + 1,
        assembly: { ...current.assembly, revision: current.revision + 1 },
        input: { ...current.input, text: "briefing atualizado" },
      }));
      return { paths: [join(FIXTURES, "clip.mp4")] };
    },
  });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  await selectClip(base);
  const project = await loadProject(dir);
  expect(project.revision).toBe(2);
  expect(project.input.text).toBe("briefing atualizado");
  expect(project.assembly.sources[0]?.id).toMatch(/^src-/);
  await selectClip(base, 0);
  expect((await loadProject(dir)).assembly.sources).toHaveLength(1);
});

it("recusa body inválido e maior que 1 MiB", async () => {
  const { base } = await boot();
  const bad = await fetch(`${base}/project/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  expect(bad.status).toBe(400);
  const huge = await fetch(`${base}/project/input`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(1024 * 1024 + 20),
  });
  expect(huge.status).toBe(413);
});

it("recusa mídia de fonte ausente e path arbitrário", async () => {
  const { base } = await boot();
  expect((await fetch(`${base}/project/media/inexistente`)).status).toBe(404);
  expect((await fetch(`${base}/project/media/${encodeURIComponent("../secrets")}`)).status).toBe(404);
});

it("serve a página de montagem, não a de limpeza", async () => {
  const { base } = await boot();
  const html = await (await fetch(base)).text();
  const css = await (await fetch(`${base}/page.css`)).text();
  const js = await (await fetch(`${base}/page.js`)).text();
  const rail = await (await fetch(`${base}/editor/rail.js`)).text();
  const contexto = await (await fetch(`${base}/editor/contexto.js`)).text();
  expect(html).toContain("decupa · montagem");
  expect(html).not.toContain("decupa · limpar fala");
  expect(html).toContain('id="topbar"');
  expect(html).toContain('id="status"');
  expect(html).toContain('id="rail"');
  expect(html).toContain('id="texto"');
  expect(html).toContain('id="contexto"');
  expect(html).toContain('id="faixa"');
  expect(css).toContain(".riscado");
  expect(js).toContain('import(projectPath("editor/rail.js"))');
  expect(js).toContain("scheduleAutoPreview");
  expect(contexto).toContain("previewPlayer");
  expect(contexto).toContain('projectPath("project/preview/');
  expect(contexto).toContain("Preparar montagem");
  expect(rail).toContain("Retomar");
  expect(contexto).toContain("download");
  expect(html).not.toContain("approve-structure");
});

it("serve módulos editor sem build", async () => {
  const { base } = await boot();
  const res = await fetch(`${base}/editor/state.js`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/javascript");
  const bad = await fetch(`${base}/editor/..%2F..%2Fwords.ts`);
  expect([403, 404]).toContain(bad.status);
});

it("serve a prévia registrada pela rota própria sem oferecê-la como download exportado", async () => {
  const { base, dir } = await boot();
  await mkdir(join(dir, "rev-2"), { recursive: true });
  await copyFile(join(FIXTURES, "clip.mp4"), join(dir, "rev-2", "reference.mp4"));
  const sha256 = createHash("sha256").update(await readFile(join(dir, "rev-2", "reference.mp4"))).digest("hex");
  await saveProject(dir, 0, current => ({ ...current, previewRevision: 2,
    previewArtifact: { revision: 2, relativePath: "rev-2/reference.mp4", sha256, assemblySha256: "b".repeat(64) } }));
  expect((await fetch(`${base}/project/output/2/mp4`)).status).toBe(404);
  const res = await fetch(`${base}/project/preview/2`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("video/mp4");
  expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
});

it("não chama o provedor visual sem visual=true mesmo com cliente injetado", async () => {
  let called = 0;
  const { base, clip } = await boot([], {
    executor: indexingExec(),
    allowPaidVisual: true,
    describeClient: {
      async send() {
        called += 1;
        return JSON.stringify({ spans: [] });
      },
    },
  });
  const selected = await fetch(`${base}/project/select`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0 }),
  });
  expect(selected.status).toBe(200);
  const opened = await (await fetch(`${base}/project`)).json() as {
    project: { assembly: { sources: { id: string }[] } };
  };
  expect(opened.project.assembly.sources[0]).toBeTruthy();
  void clip;
  const res = await fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sourceIds: opened.project.assembly.sources.map((s) => s.id),
      visual: false,
    }),
  });
  expect(res.status).toBe(200);
  expect(called).toBe(0);
});

it("marcar Fala transcreve só áudio e adia imagens para a montagem", async () => {
  const worker = vi.fn(async () => ({
    language: "pt",
    words: [{ text: "oi", startMs: 0, endMs: 40, confidence: 1, sentenceIndex: 0 }],
    unaligned: [],
  }));
  const send = vi.fn(async () => { throw new Error("imagens devem aguardar a montagem"); });
  const executor = indexingExec();
  const run = vi.spyOn(executor, "run");
  const { base, dir } = await boot([], {
    executor,
    describeClient: { send },
    speech: { worker, extract: async () => {}, detectSilence: async () => [] },
  });
  await selectClip(base);
  let project = ((await (await fetch(`${base}/project`)).json()) as { project: Project }).project;
  const sourceIds = project.assembly.sources.map((source) => source.id);
  for (const role of ["support", "both", "speech"]) {
    const res = await fetch(`${base}/project/source-role`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: project.revision, sourceIds, role }),
    });
    expect(res.status).toBe(200);
    project = ((await res.json()) as { project: Project }).project;
    expect(worker).toHaveBeenCalledTimes(role === "speech" ? 1 : 0);
  }
  expect(project.analyses[0]?.status).toBe("ready");
  expect(project.analyses[0]?.speech.length).toBeGreaterThan(0);
  expect(project.analyses[0]?.words[0]?.text).toBe("oi");
  expect(project.analyses[0]?.visual).toEqual([]);
  const again = await fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceIds, visual: true }),
  });
  expect(again.status).toBe(200);
  expect(worker).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(run.mock.calls.some(([call]) => call.command === "ffmpeg" && call.args.some((arg) => arg.includes("%03d")))).toBe(false);
  const visual = [{
    id: "visual-1", sourceId: sourceIds[0]!, start: 0, end: 0.04,
    text: "pessoa falando", confidence: "observed" as const, tags: [],
  }];
  await saveProject(dir, project.revision, (current) => ({
    ...current,
    analyses: current.analyses.map((analysis) => ({ ...analysis, visual })),
  }));
  const execCalls = run.mock.calls.length;
  const marked = await fetch(`${base}/project/source-role`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: project.revision, sourceIds, role: "speech" }),
  });
  expect(marked.status).toBe(200);
  expect(((await marked.json()) as { project: Project }).project.analyses[0]?.visual).toEqual(visual);
  expect(run.mock.calls).toHaveLength(execCalls);
});

it("POST /analyze no serviço residente usa o worker e não spawnam transcribe.py", async () => {
  const workerCalls: string[] = [];
  const { base, clip } = await boot([], {
    executor: indexingExec(),
    speech: {
      worker: async (req) => {
        workerCalls.push(req.taskId);
        return {
          language: req.language,
          words: [{ text: "oi", startMs: 0, endMs: 40, confidence: 1, sentenceIndex: 0 }],
          unaligned: [],
        };
      },
      extract: async () => {},
      detectSilence: async () => [],
    },
  });
  await fetch(`${base}/project/select`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0 }),
  });
  const opened = await (await fetch(`${base}/project`)).json() as {
    project: { assembly: { sources: { id: string; path: string }[] } };
  };
  const res = await fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sourceIds: opened.project.assembly.sources.map((s) => s.id),
      visual: false,
    }),
  });
  expect(res.status).toBe(200);
  const stored = opened.project.assembly.sources[0]?.path;
  expect(stored).toBeTruthy();
  expect(workerCalls).toHaveLength(1);
  expect(workerCalls[0]!.split("#")[0]).toBe(stored);
  expect(stored).toBe(await realpath(clip));
});

it("POST /project/cancel cancela só o worker da fonte em análise", async () => {
  let resume!: () => void;
  const started = new Promise<void>((resolve) => { resume = resolve; });
  const cancelled: string[] = [];
  const { base } = await boot([], {
    executor: indexingExec(),
    speech: {
      worker: async (req) => {
        await new Promise<void>((_resolve, reject) => {
          const fail = (): void => {
            cancelled.push(req.taskId);
            reject(new Error(`tarefa cancelada: ${req.taskId}`));
          };
          if (req.signal?.aborted) {
            fail();
            return;
          }
          req.signal?.addEventListener("abort", fail, { once: true });
          resume();
        });
        return {
          language: "pt",
          words: [],
          unaligned: [],
        };
      },
      extract: async () => {},
      detectSilence: async () => [],
    },
  });
  await fetch(`${base}/project/select`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0 }),
  });
  const opened = await (await fetch(`${base}/project`)).json() as {
    project: { assembly: { sources: { id: string; path: string }[] } };
  };
  const stored = opened.project.assembly.sources[0]?.path;
  const analyze = fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sourceIds: opened.project.assembly.sources.map((s) => s.id),
      visual: false,
    }),
  });
  await started;
  const removal = await fetch(`${base}/project/source-remove`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 1, sourceId: opened.project.assembly.sources[0]!.id }),
  });
  expect(removal.status).toBe(409);
  expect((await removal.json() as { error: string }).error).toContain("processamento");
  const cancel = await fetch(`${base}/project/cancel`, { method: "POST" });
  expect(cancel.status).toBe(200);
  expect((await cancel.json() as { operation: { stage: string } }).operation.stage).toBe("cancelled");
  await analyze;
  expect(cancelled).toHaveLength(1);
  expect(cancelled[0]!.split("#")[0]).toBe(stored);
});

it("recusa visual pago sem autorização explícita mesmo com cliente", async () => {
  const { base } = await boot([], {
    executor: indexingExec(),
    describeClient: { async send() { throw new Error("não deveria chamar"); } },
  });
  const selected = await selectClip(base);
  const sourceIds = selected.project.assembly.sources.map((source) => source.id);
  await fetch(`${base}/project/source-role`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: selected.project.revision, sourceIds, role: "support" }),
  });
  const res = await fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceIds, visual: true }),
  });
  expect(res.status).toBe(402);
});

it("gate pago do percurso: bloqueia sem autorização, libera com opt-in ou permissão", () => {
  const withVideo = {
    ...blankProject("gate"),
    assembly: { ...blankProject("gate").assembly, sources: [fixtureAssembly().sources[0]!] },
  };
  const transports = { proposeSend: "x", describeClient: "x" };
  expect(
    paidBlockedReason(withVideo, {}, { modelOptIn: false, visualOptIn: false, needsModel: true }),
  ).toBe(PAID_BLOCKED);
  expect(
    paidBlockedReason(withVideo, transports, { modelOptIn: true, visualOptIn: false, needsModel: true }),
  ).toBe(PAID_BLOCKED);
  expect(
    paidBlockedReason(withVideo, transports, { modelOptIn: true, visualOptIn: true, needsModel: true }),
  ).toBeNull();
  expect(
    paidBlockedReason(
      withVideo,
      { allowPaidModel: true, allowPaidVisual: true, ...transports },
      { modelOptIn: false, visualOptIn: false, needsModel: true },
    ),
  ).toBeNull();
  const permitted = {
    ...withVideo,
    permissions: { model: true, visual: true },
  };
  expect(
    paidBlockedReason(permitted, transports, { modelOptIn: false, visualOptIn: false, needsModel: true }),
  ).toBeNull();
  const audioOnly = {
    ...blankProject("gate-audio"),
    assembly: { ...blankProject("gate-audio").assembly, sources: [] },
  };
  expect(
    paidBlockedReason(audioOnly, { proposeSend: "x" }, { modelOptIn: true, visualOptIn: false, needsModel: true }),
  ).toBeNull();
});

it("prepare sem autorização devolve 402 sem chamar o provedor", async () => {
  let called = 0;
  const { base } = await boot([], {
    executor: indexingExec(),
    proposeSend: async () => {
      called += 1;
      return "{}";
    },
    describeClient: {
      async send() {
        called += 1;
        return JSON.stringify({ spans: [] });
      },
    },
  });
  const res = await fetch(`${base}/project/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, request: "montar tudo" }),
  });
  expect(res.status).toBe(402);
  expect(called).toBe(0);
});

it("prepare com opt-in devolve 202 e interrompe sem fala em projeto vazio", async () => {
  const { base } = await boot([], {
    executor: indexingExec(),
    proposeSend: async () => "{}",
    describeClient: {
      async send() {
        return JSON.stringify({ spans: [] });
      },
    },
  });
  const started = await fetch(`${base}/project/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, request: "montar tudo", modelOptIn: true, visualOptIn: true }),
  });
  expect(started.status).toBe(202);
  let status: string | null = null;
  for (let i = 0; i < 50 && !status; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const poll = (await (await fetch(`${base}/project`)).json()) as {
      project: { preparation: { status: string } | null };
    };
    if (poll.project.preparation && poll.project.preparation.status !== "running") {
      status = poll.project.preparation.status;
    }
  }
  expect(status).toBe("interrupted");
  await vi.waitFor(async () => {
    const finished = await (await fetch(`${base}/project`)).json() as { operation: { stage: string; error: string } };
    expect(finished.operation).toMatchObject({ stage: "error", error: "sem fala transcrita nas fontes incluídas" });
  });
});

it("grava análise por arquivo e conserva a primeira se a segunda falha", async () => {
  const clipB = async (dir: string) => {
    const path = join(dir, "apoio.mp4");
    await copyFile(join(FIXTURES, "clip.mp4"), path);
    return path;
  };
  const dir = await mkdtemp(join(tmpdir(), "assembly-routes-"));
  const speech = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), speech);
  const support = await clipB(dir);
  await appendFile(support, Buffer.from("x"));
  let indexes = 0;
  const app = await startApp({
    projectDir: dir,
    inputs: [speech, support],
    port: 0,
    executor: {
      async run(call) {
        const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
        if (work && call.args.includes("index")) {
          indexes += 1;
          if (indexes > 1) throw new Error("falha no segundo arquivo");
          await mkdir(join(work, "out"), { recursive: true });
          await writeFile(join(work, "out", "speech_index.json"), `${JSON.stringify(INDEX)}\n`);
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  const opened = await (await fetch(`${base}/project`)).json() as {
    project: { assembly: { sources: { id: string }[] } };
  };
  const res = await fetch(`${base}/project/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceIds: opened.project.assembly.sources.map((s) => s.id) }),
  });
  expect(res.status).toBe(200);
  const body = await res.json() as {
    project: { analyses: { sourceId: string; status: string; speech: unknown[] }[] };
  };
  expect(body.project.analyses.length).toBe(2);
  expect(body.project.analyses[0]!.speech.length).toBeGreaterThan(0);
  expect(body.project.analyses[1]!.status).toBe("error");
});

it.each([
  { cenário: "sem prévia", revisãoLegada: false },
  { cenário: "revisão registrada sem artefato", revisãoLegada: true },
])("a consulta conserva a falha de prévia ($cenário)", async ({ revisãoLegada }) => {
  const { base, dir } = await boot();
  const { project } = await selectClip(base);
  if (revisãoLegada) {
    await saveProject(dir, project.revision, (current) => ({ ...current, previewRevision: current.revision }));
  }
  await unlink(project.assembly.sources[0]!.path);
  const failed = await fetch(`${base}/project/preview`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: project.revision }),
  });
  expect(failed.status).toBe(500);
  expect(await failed.json()).toMatchObject({ error: expect.stringContaining("mídia ausente") });
  const snapshot = await fetch(`${base}/project`);
  expect(await snapshot.json()).toMatchObject({
    project: { revision: project.revision, previewRevision: revisãoLegada ? project.revision : null, previewArtifact: null },
    previewFailure: { revision: project.revision, error: expect.stringContaining("mídia ausente") },
  });
  expect((await fetch(`${base}/project/cancel`, { method: "POST" })).status).toBe(200);
  expect(await (await fetch(`${base}/project`)).json()).toMatchObject({
    project: { revision: project.revision },
    operation: { stage: "cancelled" },
    previewFailure: { revision: project.revision, error: expect.stringContaining("mídia ausente") },
  });
});

it("duas prévias da mesma revisão usam pastas de trabalho distintas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-routes-"));
  const clip = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), clip);
  const workDirs: string[] = [];
  const app = await startApp({
    projectDir: dir,
    inputs: [clip],
    port: 0,
    executor: {
      async run(call) {
        const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
        workDirs.push(work);
        if (!(await writeTimelineReference(call)) && work) {
          await copyFile(join(FIXTURES, "clip.mp4"), join(work, "reference.mp4"));
        }
        await new Promise((r) => setTimeout(r, 40));
        return { code: 0, stdout: "ok", stderr: "" };
      },
    },
  });
  stop = app.close;
  const opened = await loadProject(dir);
  await saveProject(dir, opened.revision, (current) => {
    const source = current.assembly.sources[0];
    const fps = current.assembly.fps.num / current.assembly.fps.den;
    const frames = source ? Math.round(source.durationSeconds * fps) : 0;
    const placed = (id: string) => ({
      id, sceneId: "s1", sourceId: source?.id ?? "a",
      sourceStartSeconds: 0, startFrame: 0, durationFrames: frames,
    });
    return {
      ...current,
      scenes: [{
        id: "s1", objective: "abrir", rationale: "tema", speechIds: [], takes: [],
        visualEvidenceIds: [], support: [], gaps: [],
      }],
      assembly: source ? {
        ...current.assembly,
        tracks: current.assembly.tracks.map((track) => (
          track.name === "V2" ? track : { ...track, clips: [placed(track.kind === "Audio" ? "a1-fala" : "v1-fala")] }
        )),
      } : current.assembly,
    };
  });
  const loaded = await loadProject(dir);
  const url = `http://127.0.0.1:${app.port}`;
  const [a, b] = await Promise.all([
    fetch(`${url}/project/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: loaded.revision }),
    }),
    fetch(`${url}/project/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: loaded.revision }),
    }),
  ]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(new Set(workDirs).size).toBeGreaterThan(1);
});

it("prévia cancelada na fila não lança render pela rota", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-routes-"));
  const clip = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), clip);
  const calls: { command: string; args: string[] }[] = [];
  const app = await startApp({
    projectDir: dir,
    inputs: [clip],
    port: 0,
    executor: {
      async run(call) {
        calls.push({ command: call.command, args: call.args });
        const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
        if (work && call.command === "python3") {
          await writeTimelineReference(call);
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    },
  });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  const opened = await loadProject(dir);
  let release!: () => void;
  const holderGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const holding = mediaWork.run(() => holderGate);
  try {
    const previewed = fetch(`${base}/project/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: opened.revision }),
    });
    await vi.waitFor(() => {
      expect(mediaWork.waiting).toBeGreaterThanOrEqual(1);
    }, { timeout: 10_000 });
    const cancelled = await fetch(`${base}/project/cancel`, { method: "POST" });
    expect(cancelled.status).toBe(200);
    release();
    const res = await previewed;
    expect(res.status).not.toBe(200);
    expect(((await res.json()) as { error?: string }).error ?? "").toMatch(/cancelad|aborted/i);
    expect(calls.filter((c) => c.command === "python3")).toHaveLength(0);
    expect(calls.filter((c) => c.command === "ffmpeg" && (c.args.at(-1) ?? "").includes("hw-"))).toHaveLength(0);
    const state = await (await fetch(`${base}/project`)).json() as { operation: { stage: string } };
    expect(state.operation.stage).toBe("cancelled");
  } finally {
    release();
    await holding.catch(() => undefined);
  }
});

type ProjectSummary = {
  project: {
    revision: number;
    assembly: { sources: { id: string; name: string; path: string; included: boolean; role: string }[] };
  };
};

async function selectClip(base: string, baseRevision = 0): Promise<ProjectSummary> {
  const res = await fetch(`${base}/project/select`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as ProjectSummary;
}

async function importBytes(
  base: string,
  name: string,
  baseRevision: number,
  bytes: Uint8Array,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${base}/project/import?name=${encodeURIComponent(name)}&baseRevision=${baseRevision}`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-file-size": String(bytes.length),
      ...extraHeaders,
    },
    body: bytes,
  });
}

it("busca trecho do proxy por Range e serve miniatura", async () => {
  const { base } = await boot();
  const selected = await selectClip(base);
  const id = selected.project.assembly.sources[0]!.id;
  const full = await fetch(`${base}/project/media/${id}?view=playback`);
  expect(full.status).toBe(200);
  const part = await fetch(`${base}/project/media/${id}?view=playback`, {
    headers: { range: "bytes=0-99" },
  });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toMatch(/^bytes 0-99\//);
  const thumb = await fetch(`${base}/project/thumbnail/${id}`);
  expect(thumb.status).toBe(200);
  expect(thumb.headers.get("content-type")).toBe("image/jpeg");
});

it("falha de proxy não publica parcial e nomeia a fonte", async () => {
  const { base } = await boot([], {
    executor: {
      async run() { return { code: 1, stdout: "", stderr: "boom" }; },
    },
  });
  const selected = await selectClip(base);
  const id = selected.project.assembly.sources[0]!.id;
  const res = await fetch(`${base}/project/media/${id}?view=playback`);
  expect(res.status).toBe(409);
  expect(await res.text()).toContain(id);
});

it("mídia ausente e substituída viram erro com ID, sem render", async () => {
  const calls: { args: string[] }[] = [];
  const { base, clip } = await boot([], {
    executor: { async run(call: { args: string[] }) { calls.push(call); return { code: 0, stdout: "", stderr: "" }; } },
  });
  const selected = await selectClip(base);
  const id = selected.project.assembly.sources[0]!.id;
  await unlink(clip);
  expect((await fetch(`${base}/project/media/${id}`)).status).toBe(404);
  expect((await fetch(`${base}/project/media/${id}?view=playback`)).status).toBe(404);
  await copyFile(join(FIXTURES, "edited.wav"), clip);
  const sub = await fetch(`${base}/project/media/${id}?view=playback`);
  expect(sub.status).toBe(409);
  expect(await sub.text()).toContain(id);
  expect(calls).toHaveLength(0);
});

it("importa por stream, reutiliza por hash e recusa entrada inválida", async () => {
  const { base } = await boot();
  const bytes = await readFile(join(FIXTURES, "clip.mp4"));
  const first = await importBytes(base, "fala.mp4", 0, bytes);
  expect(first.status).toBe(200);
  const firstBody = (await first.json()) as ProjectSummary & { source: { id: string; name: string } };
  expect(firstBody.source.name).toBe("fala.mp4");
  const stored = firstBody.project.assembly.sources[0]!;
  expect(stored.path).toContain("imports");
  expect(stored.path).not.toContain("fala.mp4");
  expect(firstBody.project.revision).toBe(1);
  const second = await importBytes(base, "outro-nome.mp4", 1, bytes);
  const secondBody = (await second.json()) as { reused: boolean; source: { id: string } };
  expect(second.status).toBe(200);
  expect(secondBody.reused).toBe(true);
  expect(secondBody.source.id).toBe(firstBody.source.id);
  expect((await importBytes(base, "../x.mp4", 1, bytes)).status).toBe(400);
  const noSize = await fetch(`${base}/project/import?name=a.mp4&baseRevision=1`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: bytes,
  });
  expect(noSize.status).toBe(400);
  const txt = Buffer.from("não é mídia");
  expect((await importBytes(base, "nota.txt", 1, txt)).status).toBe(400);
});

it("upload abortado não registra fonte nem deixa .part", async () => {
  const { base, dir } = await boot();
  const bytes = await readFile(join(FIXTURES, "clip.mp4"));
  const controller = new AbortController();
  const req = fetch(`${base}/project/import?name=grande.mp4&baseRevision=0`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-file-size": String(bytes.length * 10),
    },
    body: bytes,
    signal: controller.signal,
  });
  controller.abort();
  await expect(req).rejects.toThrow();
  await vi.waitFor(async () => {
    const files = await readdir(join(dir, "imports")).catch(() => [] as string[]);
    expect(files.filter((file) => file.endsWith(".part"))).toEqual([]);
  }, { timeout: 10_000 });
  const body = (await (await fetch(`${base}/project`)).json()) as ProjectSummary;
  expect(body.project.revision).toBe(0);
  expect(body.project.assembly.sources).toEqual([]);
});

it("lote e categorias: selection e role em lote e singular", async () => {
  const { base } = await boot([], { executor: indexingExec() });
  const clip = await readFile(join(FIXTURES, "clip.mp4"));
  const wav = await readFile(join(FIXTURES, "edited.wav"));
  const one = (await (await importBytes(base, "um.mp4", 0, clip)).json()) as { source: { id: string } };
  const two = (await (await importBytes(base, "dois.wav", 1, wav)).json()) as { source: { id: string } };
  const roleBatch = await fetch(`${base}/project/source-role`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 2, sourceIds: [one.source.id, two.source.id], role: "support" }),
  });
  expect(roleBatch.status).toBe(200);
  const roles = ((await roleBatch.json()) as ProjectSummary).project.assembly.sources;
  expect(roles.map((source) => source.role)).toEqual(["support", "support"]);
  const roleOne = await fetch(`${base}/project/source-role`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 3, sourceId: one.source.id, role: "speech" }),
  });
  expect(roleOne.status).toBe(200);
  const single = await fetch(`${base}/project/source-selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 4, sourceIds: [two.source.id], included: false }),
  });
  expect(single.status).toBe(200);
  const sources = ((await single.json()) as ProjectSummary).project.assembly.sources;
  expect(sources.find((source) => source.id === two.source.id)!.included).toBe(false);
  expect(sources.find((source) => source.id === one.source.id)!.included).toBe(true);
  const unknown = await fetch(`${base}/project/source-selection`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 5, sourceIds: ["fantasma"], included: false }),
  });
  expect(unknown.status).toBe(404);
});

it("remove material sem apagar arquivo/cache e reimporta com identidade nova", async () => {
  const { base, dir } = await boot([], { executor: indexingExec() });
  const clip = await readFile(join(FIXTURES, "clip.mp4"));
  const wav = await readFile(join(FIXTURES, "edited.wav"));
  await importBytes(base, "um.mp4", 0, clip);
  await importBytes(base, "dois.wav", 1, wav);
  const before = await loadProject(dir);
  const [one, two] = before.assembly.sources;
  const cache = join(dir, "analysis", "cache-preservado.json");
  await mkdir(join(dir, "analysis"), { recursive: true });
  await writeFile(cache, "cache local");
  await saveProject(dir, before.revision, (project) => ({
    ...project,
    analyses: project.assembly.sources.map((source) => ({
      sourceId: source.id, key: source.sha256, status: "ready", speech: [], visual: [],
      words: [], wordsStatus: "ready", visualCoverage: { requested: [], returned: [], missing: [] },
    })),
    corrections: [{ id: "correction-1", sourceId: one!.id, start: 0, end: 0.04, text: "oi", status: "aligned", words: [] }],
  }));
  const remove = (sourceId: string, baseRevision: number) => fetch(`${base}/project/source-remove`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision, sourceId }),
  });
  expect((await remove(one!.id, 1)).status).toBe(409);
  expect((await remove("fantasma", 2)).status).toBe(404);
  expect((await remove(one!.id, 2)).status).toBe(200);
  const after = await loadProject(dir);
  expect(after.revision).toBe(3);
  expect(after.assembly.sources).toEqual([two]);
  expect(after.assembly.canvasSourceId).toBeNull();
  expect(after.analyses.map((analysis) => analysis.sourceId)).toEqual([two!.id]);
  expect(after.corrections).toEqual([]);
  expect(await readFile(one!.path)).toEqual(clip);
  expect(await readFile(cache, "utf8")).toBe("cache local");
  expect(await readFile(join(FIXTURES, "clip.mp4"))).toEqual(clip);
  const imported = await importBytes(base, "de-novo.mp4", 3, clip);
  expect(imported.status).toBe(200);
  const reloaded = await loadProject(dir);
  const ids = reloaded.assembly.sources.map((source) => source.id);
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain(one!.id);
  expect(ids).toContain(two!.id);
  expect((await remove(two!.id, 4)).status).toBe(200);
  expect((await remove(ids.find((id) => id !== two!.id)!, 5)).status).toBe(200);
  expect((await loadProject(dir)).assembly.sources).toEqual([]);
});

it.each(["take", "clip", "visual"])("bloqueia remoção de material usado em %s", async (usage) => {
  const { base, dir } = await boot();
  const project = blankProject("em-uso");
  project.assembly = fixtureAssembly();
  const source = project.assembly.sources[0]!;
  if (usage !== "clip") project.assembly.tracks = project.assembly.tracks.map((track) => ({ ...track, clips: [] }));
  if (usage === "take") {
    project.scenes = [{ id: "scene-1", objective: "abertura", rationale: "tema", speechIds: [],
      takes: [{ id: "take-1", sourceId: source.id, speechId: null, start: 0, end: 1, removed: [], protected: [] }],
      support: [], visualEvidenceIds: [], gaps: [] }];
  }
  if (usage === "visual") {
    project.analyses = [{ sourceId: source.id, key: "key", status: "ready", speech: [], words: [], wordsStatus: "ready",
      visual: [{ id: "visual-1", sourceId: source.id, start: 0, end: 1, text: "imagem", confidence: "observed", tags: [] }],
      visualCoverage: { requested: [], returned: [], missing: [] } }];
    project.scenes = [{ id: "scene-1", objective: "abertura", rationale: "tema", speechIds: [], takes: [],
      support: [{ visualId: "visual-1", offsetFrames: 0, durationFrames: 1 }], visualEvidenceIds: [], gaps: [] }];
  }
  await saveProject(dir, 0, () => project);
  const before = await loadProject(dir);
  const res = await fetch(`${base}/project/source-remove`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseRevision: 0, sourceId: source.id }),
  });
  expect(res.status).toBe(409);
  expect((await res.json() as { error: string }).error).toContain("material em uso");
  expect(await loadProject(dir)).toEqual(before);
});

it("publishCorrection faz rebase e publica quando a revisão avançou por edição concorrente", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-corr-rebase-"));
  const p = blankProject("p1");
  p.assembly.sources.push({ ...fixtureAssembly().sources[0]!, id: "src1" });
  p.analyses.push({
    sourceId: "src1", key: "k", speech: [], visual: [], status: "ready", words: [
      { id: "src1:h:w0", sourceId: "src1", start: 0, end: 1, text: "errada", confidence: 0.9 },
    ], wordsStatus: "ready", visualCoverage: { requested: [], returned: [], missing: [] },
  });
  p.corrections.push({
    id: "corr-1", sourceId: "src1", start: 0, end: 1, text: "certa", status: "pending", words: [],
  });
  await createProject(dir, p);

  await saveProject(dir, 0, (curr) => ({ ...curr, revision: 1 }));

  await publishCorrection(dir, 0, "corr-1", {
    words: [{ text: "certa", start: 0, end: 1, confidence: 0.95 }],
  });

  const final = await loadProject(dir);
  const corr = final.corrections.find((c) => c.id === "corr-1");
  expect(corr?.status).toBe("aligned");
  expect(corr?.words[0]?.text).toBe("certa");
});

it("corrige fala pelo worker residente, preserva offset e reutiliza o WAV temporário", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-align-worker-"));
  const clip = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), clip);
  const coordinator = createFileCoordinator(join(dir, "coordinator"), { limit: 1 });
  const withSlot = vi.spyOn(coordinator, "withSlot");
  let alignedWav = "";
  const worker = vi.fn(async (req: import("@decupa/transcript").SpeechWorkerRequest) => {
    expect(req.operation).toBe("align");
    if (req.operation !== "align") throw new Error("esperava operação align");
    expect(req.text).toBe("fala nova");
    expect(req.wav).toContain("decupa-snap-");
    alignedWav = req.wav;
    await access(req.wav);
    return {
      language: "pt",
      words: [
        { text: "fala", startMs: 100, endMs: 220, confidence: 0.9, sentenceIndex: 0 },
        { text: "nova", startMs: 250, endMs: 430, confidence: 0.8, sentenceIndex: 0 },
      ],
      unaligned: [],
    };
  });
  const app = await startApp({
    projectDir: dir,
    port: 0,
    selectFn: async () => ({ paths: [clip] }),
    executor: indexingExec(),
    speech: { worker, coordinator, extract: async () => {}, detectSilence: async () => [] },
  });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  const opened = await selectClip(base);
  const source = opened.project.assembly.sources[0]!;
  const start = 0.2;
  const end = 0.8;
  const edit = await fetch(`${base}/project/edit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      baseRevision: opened.project.revision,
      action: { type: "correct", sourceId: source.id, start, end, text: "fala nova" },
    }),
  });

  expect(edit.status).toBe(202);
  await vi.waitFor(async () => {
    const project = await loadProject(dir);
    expect(project.corrections[0]?.status).toBe("aligned");
  });

  const result = await loadProject(dir);
  const correction = result.corrections[0]!;
  expect(worker).toHaveBeenCalledTimes(1);
  expect(worker).toHaveBeenCalledWith(expect.objectContaining({
    operation: "align", text: "fala nova", language: "pt", wav: alignedWav,
  }));
  expect(withSlot).toHaveBeenCalledWith(
    { stage: "speech", priority: "interactive", signal: expect.any(AbortSignal) },
    expect.any(Function),
  );
  expect(correction.status).toBe("aligned");
  expect(correction.words.map(({ start: wordStart, end: wordEnd }) => [wordStart, wordEnd])).toEqual([
    [0.3, 0.42], [0.45, 0.63],
  ]);
  await expect(access(alignedWav)).rejects.toThrow();
});

it("preserva a nova correção e a legenda quando o alinhamento desfeito termina primeiro", async () => {
  let finishDiscarded!: () => void;
  let finishReplacement!: () => void;
  const discarded = new Promise<void>((resolve) => { finishDiscarded = resolve; });
  const replacement = new Promise<void>((resolve) => { finishReplacement = resolve; });
  const worker = vi.fn(async (req: import("@decupa/transcript").SpeechWorkerRequest) => {
    if (req.operation !== "align") throw new Error("esperava operação align");
    await (req.text === "descartada" ? discarded : replacement);
    return {
      language: "pt",
      words: [{ text: req.text, startMs: 80, endMs: 240, confidence: 0.9, sentenceIndex: 0 }],
      unaligned: [],
    };
  });
  const { base, dir, clip } = await boot([], { speech: {
    worker,
    coordinator: createFileCoordinator(await mkdtemp(join(tmpdir(), "assembly-align-queue-")), { limit: 1 }),
    extract: async () => {},
    detectSilence: async () => [],
  } });
  const post = async (route: string, body: unknown, status = 200): Promise<Project> => {
    const res = await fetch(`${base}/project/${route}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect(res.status).toBe(status);
    return (await res.json() as { project: Project }).project;
  };
  const source = { ...fixtureAssembly().sources[0]!, path: clip };
  const initial = await loadProject(dir);
  initial.assembly.sources = [source];
  initial.analyses = [{
    sourceId: source.id, key: "k", status: "ready", speech: [], visual: [], wordsStatus: "ready",
    words: [{ id: "w1", sourceId: source.id, text: "original", confidence: 0.9, start: 0.2, end: 0.5 }],
    visualCoverage: { requested: [], returned: [], missing: [] },
  }];
  initial.scenes = [{
    id: "s1", objective: "", rationale: "", speechIds: [], support: [], visualEvidenceIds: [], gaps: [],
    takes: [{ id: "t1", sourceId: source.id, speechId: null, start: 0, end: 1, removed: [], protected: [] }],
  }];
  initial.assembly = compileScenes(initial, initial.scenes);
  await saveProject(dir, initial.revision, () => initial);
  const correct = (baseRevision: number, text: string) => post("edit", {
    baseRevision, action: { type: "correct", sourceId: source.id, start: 0.2, end: 0.5, text },
  }, 202);
  const editWords = (project: Project) => effectiveWords(project, source.id).map((word: { text: string }) => word.text);
  const subtitleWords = async (revision: number) => {
    const res = await fetch(`${base}/project/subtitles/${revision}/json`);
    expect(res.status).toBe(200);
    return (await res.json() as { cues: { text: string }[] }).cues.map((cue) => cue.text);
  };

  try {
    const first = await correct(initial.revision, "descartada");
    await vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(1), { timeout: 5000 });
    const undone = await post("undo", { baseRevision: first.revision, revision: initial.revision });
    expect(undone.corrections).toEqual([]);

    const second = await correct(undone.revision, "nova");
    expect(second.corrections[0]).toMatchObject({ status: "pending", text: "nova", words: [] });
    finishDiscarded();
    await vi.waitFor(async () => {
      const current = await loadProject(dir);
      expect(editWords(current)).toEqual(["original"]);
      expect(worker).toHaveBeenCalledTimes(2);
    }, { timeout: 5000 });
    expect(second.corrections[0]!.id).not.toBe(first.corrections[0]!.id);
    expect(worker.mock.calls.map(([req]) => req.taskId)).toEqual([
      expect.stringMatching(first.corrections[0]!.id), expect.stringMatching(second.corrections[0]!.id),
    ]);
    expect(await subtitleWords(second.revision)).toEqual(["original"]);

    const edited = await post("input", {
      baseRevision: second.revision, kind: "brief", text: "novo briefing", targetSeconds: 20,
    });
    expect(edited.revision).toBeGreaterThan(second.revision);
    expect(edited.corrections).toEqual(second.corrections);
    finishReplacement();

    await vi.waitFor(async () => {
      const current = await loadProject(dir);
      expect(current.corrections).toMatchObject([{ id: second.corrections[0]!.id, text: "nova", status: "aligned" }]);
    }, { timeout: 5000 });
    const response = await fetch(`${base}/project`);
    expect(response.status).toBe(200);
    const { project: final } = await response.json() as { project: Project };
    expect(final.revision).toBe(edited.revision);
    expect(final.input.text).toBe("novo briefing");
    expect(editWords(final)).toEqual(["nova"]);
    expect(await subtitleWords(final.revision)).toEqual(["nova"]);
  } finally {
    finishDiscarded();
    finishReplacement();
  }
});

it("correção não publica palavras quando o alinhamento não cobre o texto solicitado", async () => {
  const { base, dir } = await boot([], {
    executor: indexingExec(),
    speech: {
      worker: async () => ({
        language: "pt",
        words: [{ text: "outra", startMs: 100, endMs: 300, confidence: 0.9, sentenceIndex: 0 }],
        unaligned: ["fala"],
      }),
      extract: async () => {},
      detectSilence: async () => [],
    },
  });
  const opened = await selectClip(base);
  const source = opened.project.assembly.sources[0]!;
  const edit = await fetch(`${base}/project/edit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      baseRevision: opened.project.revision,
      action: { type: "correct", sourceId: source.id, start: 0, end: 0.5, text: "fala nova" },
    }),
  });
  expect(edit.status).toBe(202);
  await vi.waitFor(async () => {
    const project = await loadProject(dir);
    expect(project.corrections[0]?.status).toBe("error");
  });
  const correction = (await loadProject(dir)).corrections[0]!;
  expect(correction.error).toMatch(/sem correspondência no áudio/);
  expect(correction.words).toEqual([]);
});

it("GET /project não trata prepare em voo como reinício do servidor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-inflight-prep-"));
  const speech = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), speech);
  let release!: (value: string) => void;
  const blocked = new Promise<string>((resolve) => {
    release = resolve;
  });
  const app = await startApp({
    projectDir: dir,
    inputs: [speech],
    port: 0,
    executor: indexingExec(),
    proposeSend: () => blocked,
    describeClient: {
      async send() {
        return JSON.stringify({
          spans: [{ start: 0, end: 3, text: "pessoa falando", confidence: "observed", tags: [] }],
        });
      },
    },
  });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  const opened = await (await fetch(`${base}/project`)).json() as { project: { revision: number } };
  const started = await fetch(`${base}/project/prepare`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      baseRevision: opened.project.revision,
      request: "montar tudo",
      modelOptIn: true,
      visualOptIn: true,
    }),
  });
  expect(started.status).toBe(202);
  let sawRunning = false;
  let pollsAfterRunning = 0;
  const deadline = Date.now() + 15_000;
  while (pollsAfterRunning < 10 && Date.now() < deadline) {
    const poll = (await (await fetch(`${base}/project`)).json()) as {
      project: { preparation: { status: string; error?: string } | null };
    };
    if (poll.project.preparation) {
      expect(poll.project.preparation.error ?? "").not.toContain("servidor reiniciado");
      if (poll.project.preparation.status === "running") sawRunning = true;
    }
    if (sawRunning) pollsAfterRunning += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  expect(sawRunning).toBe(true);
  release(JSON.stringify({
    scenes: [{ id: "sc-1", objective: "Abertura", selections: [{ speechId: "x" }] }],
    changedSceneIds: ["sc-1"],
    explanation: "ok",
  }));
});

it("GET /project reconcilia status running órfão para interrupted após reinício do servidor", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-orphan-run-"));
  const p = blankProject("p1");
  p.assembly.sources.push({ ...fixtureAssembly().sources[0]!, id: "src1" });
  p.preparation = {
    id: "prep-stale", revision: 0, mode: "prepare", request: "teste",
    status: "running", stage: "media", sources: {},
  };
  await createProject(dir, p);

  const app = await startApp({ projectDir: dir, port: 0 });
  stop = app.close;
  const res = await fetch(`http://127.0.0.1:${app.port}/project`);
  const body = await res.json() as { project: { preparation?: { status?: string; error?: string } } };
  expect(body.project.preparation?.status).toBe("interrupted");
  expect(body.project.preparation?.error).toContain("servidor reiniciado");
});

it("publishCorrection assenta error quando o save não é conflito de revisão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-corr-err-"));
  const p = blankProject("p1");
  p.assembly.sources.push({ ...fixtureAssembly().sources[0]!, id: "src1" });
  p.corrections.push({
    id: "corr-1", sourceId: "src1", start: 0, end: 1, text: "certa", status: "pending", words: [],
  });
  await createProject(dir, p);
  await publishCorrection(dir, 0, "corr-1", {
    words: [{ text: "certa", start: 0, end: 1, confidence: 0.95, cutStart: -1, cutEnd: 1 }],
  });
  const final = await loadProject(dir);
  const corr = final.corrections.find((c) => c.id === "corr-1");
  expect(corr?.status).toBe("error");
  expect(corr?.error?.length).toBeGreaterThan(0);
});

it("GET /project relança pending órfão e assenta error se a fonte falhar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-corr-resume-"));
  const p = blankProject("p1");
  p.assembly.sources.push({ ...fixtureAssembly().sources[0]!, id: "src1" });
  p.corrections.push({
    id: "corr-stale", sourceId: "src1", start: 0, end: 1, text: "certa", status: "pending", words: [],
  });
  await createProject(dir, p);
  const app = await startApp({ projectDir: dir, port: 0 });
  stop = app.close;
  await fetch(`http://127.0.0.1:${app.port}/project`);
  let settled: { status?: string } | undefined;
  for (let i = 0; i < 50 && !settled; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const body = await (await fetch(`http://127.0.0.1:${app.port}/project`)).json() as {
      project: { corrections: { id: string; status: string }[] };
    };
    const corr = body.project.corrections.find((c) => c.id === "corr-stale");
    if (corr && corr.status !== "pending") settled = corr;
  }
  expect(settled?.status).toBe("error");
});

it("canvas vem do primeiro vídeo mesmo com áudio já cadastrado", () => {
  const audio: Source = {
    ...fixtureAssembly().sources[0]!,
    id: "wav",
    hasVideo: false,
    hasAudio: true,
    width: null,
    height: null,
    fps: null,
    role: "speech",
  };
  const video: Source = {
    ...fixtureAssembly().sources[0]!,
    id: "cam",
    hasVideo: true,
    hasAudio: true,
    width: 1920,
    height: 1080,
    fps: { num: 30000, den: 1001 },
    role: "speech",
  };
  let p = blankProject("p1");
  expect(p.assembly.width).toBe(320);
  p = {
    ...p,
    assembly: { ...p.assembly, sources: [audio] },
  };
  const afterAudio = applyCanvasPolicy(p);
  expect(afterAudio.assembly.width).toBe(320);
  const afterVideo = applyCanvasPolicy({
    ...afterAudio,
    assembly: { ...afterAudio.assembly, sources: [audio, video] },
  });
  expect(afterVideo.assembly.width).toBe(1920);
  expect(afterVideo.assembly.height).toBe(1080);
  expect(afterVideo.assembly.fps).toEqual({ num: 30000, den: 1001 });
  expect(afterVideo.assembly.canvasSourceId).toBe("cam");
  const second = { ...video, id: "cam2", width: 640, height: 360, fps: { num: 25, den: 1 } };
  const afterSecond = applyCanvasPolicy({
    ...afterVideo,
    assembly: { ...afterVideo.assembly, sources: [audio, video, second] },
  });
  expect(afterSecond.assembly.width).toBe(1920);
  expect(afterSecond.assembly.fps).toEqual({ num: 30000, den: 1001 });
});

type RespostaDireta = { status: number; corpo: Record<string, unknown> };

async function chamadaDireta(
  dir: string,
  caminho: string,
  corpo: unknown,
): Promise<RespostaDireta> {
  const runtime = createAssemblyRuntime(dir, {
    exec: { run: async () => ({ code: 0, stdout: "", stderr: "" }) },
    port: () => 0,
  });
  const carga = Buffer.from(JSON.stringify(corpo));
  const req = {
    method: "POST",
    url: caminho,
    headers: {},
    async *[Symbol.asyncIterator]() {
      yield carga;
    },
  };
  let status = 0;
  let texto = "";
  const res = {
    writeHead(codigo: number) { status = codigo; },
    end(parte?: unknown) { if (typeof parte === "string") texto = parte; },
  };
  await runtime.handle(
    req as unknown as IncomingMessage,
    res as unknown as ServerResponse,
  );
  return { status, corpo: JSON.parse(texto) as Record<string, unknown> };
}

function projetoComCorte(): { projeto: Project; cenaOriginal: Project["scenes"][number] } {
  const projeto = blankProject("p1");
  projeto.assembly.sources.push({ ...fixtureAssembly().sources[0]!, id: "src1", durationSeconds: 10 });
  projeto.analyses.push({
    sourceId: "src1",
    key: "k",
    speech: [
      { id: "src1:u001", sourceId: "src1", start: 0, end: 2, text: "fala um" },
      { id: "src1:u002", sourceId: "src1", start: 2, end: 4, text: "fala dois" },
    ],
    visual: [],
    status: "ready",
    words: [
      { id: "w1", sourceId: "src1", start: 0, end: 1, text: "fala", confidence: 0.9 },
      { id: "w2", sourceId: "src1", start: 1, end: 2, text: "um", confidence: 0.9 },
    ],
    wordsStatus: "ready",
    visualCoverage: { requested: [], returned: [], missing: [] },
  });
  const cenaOriginal: Project["scenes"][number] = {
    id: "s1",
    objective: "abrir",
    rationale: "tema",
    speechIds: ["src1:u001"],
    takes: [{
      id: "t1", sourceId: "src1", speechId: "src1:u001",
      start: 0, end: 2, removed: [{ start: 0, end: 0.5 }], protected: [],
    }],
    visualEvidenceIds: [],
    support: [],
    gaps: [],
  };
  projeto.scenes.push(cenaOriginal);
  return { projeto, cenaOriginal };
}

it("apply fotografa o histórico: undo restaura takes/cortes anteriores", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-apply-snap-"));
  const { projeto, cenaOriginal } = projetoComCorte();
  projeto.proposal = {
    id: "prop-1",
    baseRevision: 0,
    changedSceneIds: ["s1"],
    explanation: "troca a fala da cena",
    scenes: [{
      id: "s1", objective: "abrir de novo", rationale: "tema",
      selections: [{ speechId: "src1:u002" }], support: [], gaps: [],
    }],
  } as unknown as Project["proposal"];
  await createProject(dir, projeto);

  const resposta = await chamadaDireta(dir, "/project/apply", { baseRevision: 0, proposalId: "prop-1" });
  expect(resposta.status).toBe(200);

  const atual = await loadProject(dir);
  expect(atual.revision).toBe(1);
  expect(atual.scenes[0]!.takes.map((take) => take.id)).toEqual(["s1:src1:u002"]);

  const snap = await readHistorySnapshot(dir, 0);
  expect(snap.scenes).toEqual([cenaOriginal]);

  const desfeito = applyHistorySnapshot(atual, snap);
  expect(desfeito.scenes).toEqual([cenaOriginal]);
  expect(desfeito.scenes[0]!.takes[0]!.removed).toEqual([{ start: 0, end: 0.5 }]);
});

it("apply com proposta ausente retorna 409 sem quebrar o fluxo de undo seguinte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-apply-409-"));
  const { projeto, cenaOriginal } = projetoComCorte();
  await createProject(dir, projeto);

  const falha = await chamadaDireta(dir, "/project/apply", { baseRevision: 0, proposalId: "prop-fantasma" });
  expect(falha.status).toBe(409);

  const intacto = await loadProject(dir);
  expect(intacto.revision).toBe(0);
  expect(intacto.scenes).toEqual([cenaOriginal]);

  const editado = await chamadaDireta(dir, "/project/edit", {
    baseRevision: 0,
    action: { type: "remove", sceneId: "s1", takeId: "t1", wordIds: ["w1"] },
  });
  expect(editado.status).toBe(200);

  const desfeito = await chamadaDireta(dir, "/project/undo", { baseRevision: 1, revision: 0 });
  expect(desfeito.status).toBe(200);
  const final = await loadProject(dir);
  expect(final.revision).toBe(2);
  expect(final.scenes).toEqual([cenaOriginal]);
});


it("importação sem conexão informa recuperação, interrompe o lote e libera o seletor", async () => {
  const js = await readFile(new URL("./page.js", import.meta.url), "utf8");
  const source = js.slice(js.indexOf("async function importFiles("), js.indexOf("/* ---- Fiação ---- */"));
  const drop = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
  const ui = { label: null, error: null };
  const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  const importFiles = runInNewContext(source + "; importFiles", {
    document: { getElementById: () => drop }, ui, fetch, TypeError,
    project: () => ({ revision: 0 }), renderStatus: vi.fn(),
  });
  await expect(importFiles([{ name: "primeiro.MOV", size: 10 }, { name: "segundo.MOV", size: 10 }])).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ui.error).toContain("Sem conexão com o Decupa");
  expect(ui.error).toContain("mesmo projeto");
  expect(ui.label).toBeNull();
  expect((ui as typeof ui & { importing: boolean }).importing).toBe(false);
  expect(drop.removeAttribute).toHaveBeenCalledWith("aria-disabled");
});


it("bloqueia mutações durante importação e sincroniza revisão após conflito sem repetir escrita", async () => {
  const js = await readFile(new URL("./page.js", import.meta.url), "utf8");
  const source = js.slice(js.indexOf("async function call("), js.indexOf("const api ="));
  const ui = { importing: true, error: null };
  const client = { call: vi.fn() };
  const state = { set: vi.fn(), get: vi.fn() };
  const call = runInNewContext(source + "; call", { ui, client, state, renderStatus: vi.fn(), maybeScheduleAutoPreview: vi.fn() });
  const opts = { method: "POST", body: JSON.stringify({ baseRevision: 1 }) };
  expect((await call("/project/source-role", opts)).res.ok).toBe(false);
  expect(client.call).not.toHaveBeenCalled();
  expect(ui.error).toContain("Aguarde o envio");
  ui.importing = false;
  client.call.mockResolvedValueOnce({ res: { ok: false, status: 409 }, body: { error: "revisão desatualizada" } });
  client.call.mockResolvedValueOnce({ res: { ok: true }, body: { project: { revision: 3 } } });
  await call("/project/source-role", opts);
  expect(client.call).toHaveBeenCalledTimes(2);
  expect(client.call).toHaveBeenLastCalledWith("project");
  expect(state.set).toHaveBeenCalledWith("project", { revision: 3 });
});

it("GET deriva Desfazer da pilha persistida e trata histórico corrompido como sem desfazer", async()=>{
  const {dir,base,app}=await boot();
  expect((await (await fetch(`${base}/project`)).json() as {undoRevision:number|null}).undoRevision).toBeNull();
  const p=await loadProject(dir);
  const {writeHistorySnapshot}=await import("./store.ts");
  const {recordUndo}=await import("./undo.ts");
  await writeHistorySnapshot(dir,p);
  await saveProject(dir,p.revision,recordUndo(p,{...p,revision:1,assembly:{...p.assembly,revision:1}},"Tirar trecho"));
  await app.close();
  const reopened=await startApp({projectDir:dir,port:0});stop=reopened.close;
  const url=`http://127.0.0.1:${reopened.port}/project`;
  const ok=await (await fetch(url)).json() as {undoRevision:number|null;project:Project};
  expect(ok.undoRevision).toBe(0);
  expect(ok.project.undo).toEqual({head:1,steps:[{revision:0,label:"Tirar trecho"}]});
  await writeFile(join(dir,"history","rev-0.json"),"{quebrado");
  const corrupt=await fetch(url);
  expect(corrupt.status).toBe(200);
  expect((await corrupt.json() as {undoRevision:number|null}).undoRevision).toBeNull();
});

it("edita apoio por HTTP, protege revisão e restaura por undo",async()=>{
  const {base,dir}=await boot();
  const p=await loadProject(dir);p.assembly=fixtureAssembly();
  p.analyses=[{sourceId:"a",key:"k",status:"ready",words:[],wordsStatus:"missing",visualCoverage:{requested:[],returned:[],missing:[]},speech:[{id:"a:s",sourceId:"a",start:0,end:3,text:"tema"}],visual:[{id:"b:v",sourceId:"b",start:0,end:2,text:"público",confidence:"observed",tags:[]}]}];
  const {validateProposal,compileScenes}=await import("./scenes.ts");
  p.scenes=validateProposal({id:"p",baseRevision:0,changedSceneIds:["s"],scenes:[{id:"s",speechIds:["a:s"]}]},p).scenes;
  p.assembly=compileScenes(p,p.scenes);await saveProject(dir,0,()=>p);
  const before=await (await fetch(`${base}/project`)).json() as {brollCandidates:{entries:unknown[]}[];project:Project};
  expect(before.brollCandidates[0]!.entries).toEqual([{visualId:"b:v",offsetFrames:0,durationFrames:50}]);
  expect(JSON.stringify(before.brollCandidates)).not.toContain("path");
  const post=(path:string,body:unknown)=>fetch(`${base}/project/${path}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const body={baseRevision:0,action:{type:"set-support",sceneId:"s",support:[{visualId:"b:v",offsetFrames:25,durationFrames:25}]}};
  expect((await post("edit",body)).status).toBe(200);
  expect((await post("edit",body)).status).toBe(409);
  const undo=await post("undo",{baseRevision:1,revision:0});expect(undo.status).toBe(200);
  const restored=await loadProject(dir);expect(restored.scenes[0]!.support).toEqual([]);expect(restored.revision).toBe(2);expect(restored.finalApprovedRevision).toBeNull();
});


it("novo projeto abre vazio e preserva projeto e mídia anteriores", async () => {
  const root = await mkdtemp(join(tmpdir(), "assembly-new-root-"));
  const dir = join(root, "anterior");
  await mkdir(dir);
  await createProject(dir, blankProject("anterior"));
  const app = await startApp({ projectsRoot: root, projectId: "anterior", projectDir: dir, port: 0, executor: indexingExec() });
  stop = app.close;
  const base = `http://127.0.0.1:${app.port}`;
  await fetch(`${base}/project/input`, {method: "POST", headers: {"content-type":"application/json"},
    body: JSON.stringify({baseRevision:0,kind:"brief",text:"Projeto anterior",targetSeconds:60})});
  const before = await readFile(join(dir, "project.json"), "utf8");
  const res = await fetch(`${base}/project/new`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ nome: "Projeto novo", fluxo: "montagem" }),
  });
  expect(res.status).toBe(201);
  const {url} = await res.json() as {url:string};
  const next = await (await fetch(`${base}${url}project`)).json() as {project:Project};
  expect(next.project.revision).toBe(0);
  expect(next.project.assembly.sources).toEqual([]);
  expect(next.project.scenes).toEqual([]);
  expect(next.project.input.text).toBe("");
  expect(await readFile(join(dir,"project.json"),"utf8")).toBe(before);
  const html = await (await fetch(`${base}${url}`)).text();
  expect(html).toContain('id="newProject"');
});

it("template gera candidata sem mudar montagem; aceite muda revisão e recusa stale",async()=>{
 const {saveRecipe}=await import("../templates/store.ts");
 const templatesRoot=await mkdtemp(join(tmpdir(),"template-library-"));
 const recipe:import("../templates/types.ts").Recipe={id:"11111111-1111-4111-8111-111111111111",revision:1,name:"Evento",status:"draft",source:{path:"/tmp/reference.mp4",sha256:"a".repeat(64),durationSeconds:2},analysis:{status:"ready",stage:"complete"},rules:[]};
 await saveRecipe(templatesRoot,recipe,null);await saveRecipe(templatesRoot,{...recipe,status:"approved"},1);
 const {base,dir}=await boot([],{templatesRoot,allowPaidModel:true,proposeSend:async()=>JSON.stringify({changedSceneIds:["s1"],scenes:[{id:"s1",objective:"abertura",rationale:"fala",selections:[{speechId:"u"}],support:[],gaps:[]}],templateReport:[],explanation:"receita"})});
 const p=await loadProject(dir);p.assembly=fixtureAssembly();p.assembly.revision=p.revision;p.analyses=[{sourceId:"a",key:"k",status:"ready",speech:[{id:"u",sourceId:"a",start:0,end:1,text:"tema"}],visual:[],words:[],wordsStatus:"missing",visualCoverage:{requested:[],returned:[],missing:[]}}];
 p.assembly.sources=p.assembly.sources.filter(s=>s.id==="a");p.assembly.tracks.forEach(t=>t.clips=[]);
 await saveProject(dir,p.revision,()=>p);
 const r=await fetch(base+"/project/template-proposal",{method:"POST",body:JSON.stringify({baseRevision:p.revision,templateId:recipe.id,templateRevision:1,modelOptIn:true})});
 expect(r.status).toBe(200);const data=await r.json() as any;
 expect((await loadProject(dir)).scenes).toHaveLength(0);
 const accepted=await fetch(base+"/project/template-accept",{method:"POST",body:JSON.stringify({baseRevision:p.revision,proposalId:data.templateProposal.id})});
 expect(accepted.status).toBe(200);expect((await loadProject(dir)).template?.id).toBe(recipe.id);
 expect((await fetch(base+"/project/template-accept",{method:"POST",body:JSON.stringify({baseRevision:p.revision,proposalId:data.templateProposal.id})})).status).toBe(409);
});

it("relatório do template acompanha aceite/rejeição/desfazer (#68)",async()=>{
 const {saveRecipe}=await import("../templates/store.ts");
 const templatesRoot=await mkdtemp(join(tmpdir(),"template-library-"));
 const rule=(id:string,enabled=true)=>({id,category:"narrative" as const,observation:"obs",instruction:`inst ${id}`,enabled,confidence:"observed" as const,evidence:[{start:0,end:1}]});
 const recipe:import("../templates/types.ts").Recipe={id:"22222222-2222-4222-8222-222222222222",revision:1,name:"Evento",status:"draft",source:{path:"/tmp/reference.mp4",sha256:"a".repeat(64),durationSeconds:2},analysis:{status:"ready",stage:"complete"},rules:[rule("r1"),rule("r2"),rule("r3",false)]};
 await saveRecipe(templatesRoot,recipe,null);await saveRecipe(templatesRoot,{...recipe,status:"approved"},1);
 const proposeBody=()=>JSON.stringify({changedSceneIds:["s1"],scenes:[{id:"s1",objective:"abertura",rationale:"fala",animationNotes:[{id:"n1",description:"lower third",destination:"Resolve"}],selections:[{speechId:"u"}],support:[],gaps:[]}],templateReport:[{ruleId:"r1",status:"applied",reason:"regra seguida",sceneIds:["s1"]},{ruleId:"r2",status:"unavailable",reason:"material sem variação"}],explanation:"receita"});
 const {base,dir}=await boot([],{templatesRoot,allowPaidModel:true,proposeSend:async()=>proposeBody()});
 const p=await loadProject(dir);p.assembly=fixtureAssembly();p.assembly.revision=p.revision;p.analyses=[{sourceId:"a",key:"k",status:"ready",speech:[{id:"u",sourceId:"a",start:0,end:1,text:"tema"}],visual:[],words:[],wordsStatus:"missing",visualCoverage:{requested:[],returned:[],missing:[]}}];
 p.assembly.sources=p.assembly.sources.filter(s=>s.id==="a");p.assembly.tracks.forEach(t=>t.clips=[]);
 await saveProject(dir,p.revision,()=>p);
 type Report={recipe:{id:string;revision:number}|null;rules:{ruleId:string;status:string;sceneIds:string[]|null}[];animations:{id:string;sceneId:string;durationFrames:number}[]};
 const getReport=async()=>((await (await fetch(base+"/project")).json()) as {templateReport:Report}).templateReport;
 expect(await getReport()).toEqual({recipe:null,rules:[],animations:[]});
 const first=await fetch(base+"/project/template-proposal",{method:"POST",body:JSON.stringify({baseRevision:p.revision,templateId:recipe.id,templateRevision:1,modelOptIn:true})});
 expect(first.status).toBe(200);const d1=await first.json() as any;
 const cur=await loadProject(dir);
 expect((await fetch(base+"/project/template-reject",{method:"POST",body:JSON.stringify({baseRevision:cur.revision,proposalId:d1.templateProposal.id})})).status).toBe(200);
 expect(await getReport()).toEqual({recipe:null,rules:[],animations:[]});
 expect((await loadProject(dir)).template).toBeFalsy();
 const cur2=await loadProject(dir);
 const second=await fetch(base+"/project/template-proposal",{method:"POST",body:JSON.stringify({baseRevision:cur2.revision,templateId:recipe.id,templateRevision:1,modelOptIn:true})});
 const d2=await second.json() as any;
 const accepted=await fetch(base+"/project/template-accept",{method:"POST",body:JSON.stringify({baseRevision:cur2.revision,proposalId:d2.templateProposal.id})});
 expect(accepted.status).toBe(200);
 const report=await getReport();
 expect(report.recipe).toEqual({id:recipe.id,revision:1,name:"Evento"});
 expect(report.rules.map(r=>r.ruleId)).toEqual(["r1","r2"]);
 expect(report.rules[0]).toMatchObject({status:"applied",reason:"regra seguida",sceneIds:["s1"]});
 expect(report.rules[1]).toMatchObject({status:"unavailable",sceneIds:null});
 expect(report.animations).toEqual([{id:"n1",description:"lower third",destination:"Resolve",sceneId:"s1",startFrame:0,durationFrames:25}]);
 const cur3=await loadProject(dir);
 const undo=await fetch(base+"/project/undo",{method:"POST",body:JSON.stringify({baseRevision:cur3.revision,revision:cur3.revision-1})});
 expect(undo.status).toBe(200);
 expect(await getReport()).toEqual({recipe:null,rules:[],animations:[]});
});

const SHA_FALA = "a".repeat(64);
const SHA_APOIO = "b".repeat(64);
const TRECHOS_FALA = [[10, 14], [20, 30]];

function segundosNaFonte(
  clips: { sourceStartSeconds: number; durationFrames: number }[],
  fps: { num: number; den: number },
): number[][] {
  return clips.map((clip) => [
    clip.sourceStartSeconds,
    clip.sourceStartSeconds + (clip.durationFrames * fps.den) / fps.num,
  ]);
}

function segundosOtio(assembly: Assembly, trackName: string): number[][] {
  const doc = JSON.parse(buildOtio(assembly)) as {
    tracks: {
      children: {
        name: string;
        children: {
          OTIO_SCHEMA: string;
          source_range: {
            start_time: { value: number; rate: number };
            duration: { value: number; rate: number };
          };
        }[];
      }[];
    };
  };
  const track = doc.tracks.children.find((item) => item.name === trackName);
  if (!track) throw new Error(`pista ${trackName} ausente no OTIO`);
  return track.children
    .filter((item) => item.OTIO_SCHEMA === "Clip.1")
    .map((item) => {
      const start = item.source_range.start_time.value / item.source_range.start_time.rate;
      const duration = item.source_range.duration.value / item.source_range.duration.rate;
      return [start, start + duration];
    });
}

function projetoCompiladoEm30(sourceFps: { num: number; den: number }): Project {
  const projeto = blankProject("p-fps");
  projeto.revision = 1;
  projeto.assembly.revision = 1;
  projeto.assembly.fps = { num: 30, den: 1 };
  projeto.assembly.width = 1920;
  projeto.assembly.height = 1080;
  projeto.assembly.canvasManual = true;
  projeto.assembly.canvasSourceId = null;
  projeto.assembly.sources = [
    {
      id: "fala", path: "/tmp/decupa-fps-fala.mp4", sha256: SHA_FALA, durationSeconds: 100,
      hasVideo: true, hasAudio: true, fps: sourceFps, width: 1920, height: 1080,
      role: "speech", included: true, name: "fala.mp4",
    },
    {
      id: "apoio", path: "/tmp/decupa-fps-apoio.mp4", sha256: SHA_APOIO, durationSeconds: 100,
      hasVideo: true, hasAudio: false, fps: sourceFps, width: 1920, height: 1080,
      role: "support", included: true, name: "apoio.mp4",
    },
  ];
  projeto.analyses = [{
    sourceId: "apoio", key: "k", status: "ready", speech: [],
    visual: [{
      id: "apoio:v0", sourceId: "apoio", start: 0, end: 10, text: "plano",
      confidence: "observed", tags: [],
    }],
    words: [], wordsStatus: "missing",
    visualCoverage: { requested: [], returned: [], missing: [] },
  }];
  projeto.scenes = [{
    id: "c1", objective: "meio", rationale: "", speechIds: [],
    takes: [{
      id: "t1", sourceId: "fala", speechId: null,
      start: 10, end: 30, removed: [{ start: 14, end: 20 }], protected: [],
    }],
    visualEvidenceIds: ["apoio:v0"],
    support: [{ visualId: "apoio:v0", offsetFrames: 30, durationFrames: 60 }],
    gaps: [],
  }];
  projeto.assembly = { ...compileScenes(projeto, projeto.scenes), revision: 1 };
  return projeto;
}

function confereTempoA25(project: Project): void {
  const fps = { num: 25, den: 1 };
  expect(project.assembly.fps).toEqual(fps);
  const v1 = project.assembly.tracks.find((track) => track.name === "V1")!.clips;
  const a1 = project.assembly.tracks.find((track) => track.name === "A1")!.clips;
  const v2 = project.assembly.tracks.find((track) => track.name === "V2")!.clips;
  expect(segundosNaFonte(v1, fps)).toEqual(TRECHOS_FALA);
  expect(segundosNaFonte(a1, fps)).toEqual(TRECHOS_FALA);
  expect(v1[0]!.startFrame).toBe(0);
  expect(v2).toEqual([expect.objectContaining({
    startFrame: v1[0]!.startFrame + 25,
    durationFrames: 50,
  })]);
  expect(project.scenes[0]!.support).toEqual([
    { visualId: "apoio:v0", offsetFrames: 25, durationFrames: 50 },
  ]);
  expect(segundosOtio(project.assembly, "V1")).toEqual(TRECHOS_FALA);
  expect(segundosOtio(project.assembly, "A1")).toEqual(TRECHOS_FALA);
}

it("troca manual de 30 fps para 25 recompila fala, apoio e OTIO no mesmo tempo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-fps-manual-"));
  await createProject(dir, projetoCompiladoEm30({ num: 30, den: 1 }));
  const resposta = await chamadaDireta(dir, "/project/settings", {
    baseRevision: 1,
    fps: { num: 25, den: 1 },
    width: 1920,
    height: 1080,
  });
  expect(resposta.status).toBe(200);
  const salvo = await loadProject(dir);
  expect(salvo.revision).toBe(2);
  expect(salvo.assembly.canvasSourceId).toBeNull();
  expect(salvo.assembly.canvasManual).toBe(true);
  confereTempoA25(salvo);
});

it("troca de formato por sourceId recompila quando o fps da fonte difere do canvas", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-fps-source-"));
  await createProject(dir, projetoCompiladoEm30({ num: 25, den: 1 }));
  const antes = await loadProject(dir);
  expect(antes.assembly.fps).toEqual({ num: 30, den: 1 });
  const resposta = await chamadaDireta(dir, "/project/settings", {
    baseRevision: 1,
    sourceId: "fala",
  });
  expect(resposta.status).toBe(200);
  const salvo = await loadProject(dir);
  expect(salvo.revision).toBe(2);
  expect(salvo.assembly.canvasSourceId).toBe("fala");
  expect(salvo.assembly.width).toBe(1920);
  expect(salvo.assembly.height).toBe(1080);
  confereTempoA25(salvo);
});

function projetoComFalaAjustavel(): Project {
  const assembly = fixtureAssembly();
  assembly.revision = 0;
  const words = ["oi", "é", "tipo", "tema", "valeu"].map((text, i) => ({
    id: `a:w${i}`, sourceId: "a", text, confidence: null,
    start: i * 0.4, end: i * 0.4 + 0.3,
  }));
  return {
    version: 2,
    id: "p-fala",
    revision: 0,
    input: { kind: "brief", text: "tema", targetSeconds: 2 },
    assembly,
    scenes: [{
      id: "s1", objective: "abrir", rationale: "tema", speechIds: ["u1"],
      takes: [{
        id: "t1", sourceId: "a", speechId: "u1",
        start: 0, end: 2, removed: [], protected: [],
      }],
      visualEvidenceIds: [], support: [], gaps: [],
    }],
    analyses: [{
      sourceId: "a", key: "k", status: "ready",
      speech: [{ id: "u1", sourceId: "a", start: 0, end: 2, text: "oi é tipo tema valeu" }],
      visual: [],
      words, wordsStatus: "ready",
      visualCoverage: { requested: [], returned: [], missing: [] },
    }],
    proposal: null,
    previewRevision: null,
    finalApprovedRevision: null,
    corrections: [],
    preparation: null,
    permissions: { model: true, visual: false },
    previewArtifact: null,
  };
}

async function postNoRuntime(
  runtime: ReturnType<typeof createAssemblyRuntime>,
  dir: string,
  caminho: string,
  corpo: unknown,
): Promise<RespostaDireta> {
  const carga = Buffer.from(JSON.stringify(corpo));
  const req = {
    method: "POST",
    url: caminho,
    headers: {},
    async *[Symbol.asyncIterator]() {
      yield carga;
    },
  };
  let status = 0;
  let texto = "";
  const res = {
    writeHead(codigo: number) { status = codigo; },
    end(parte?: unknown) { if (typeof parte === "string") texto = parte; },
  };
  await runtime.handle(
    req as unknown as IncomingMessage,
    res as unknown as ServerResponse,
  );
  return { status, corpo: JSON.parse(texto) as Record<string, unknown> };
}

async function heldMediaRuntime(dir: string, mediaPath: string, coordinator?: FileCoordinator) {
  const mediaId = createHash("sha256").update(await readFile(mediaPath)).digest("hex");
  let workerStarted!: () => void;
  const workerReady = new Promise<void>((resolve) => { workerStarted = resolve; });
  let workerAborted = false;
  const runtime = createAssemblyRuntime(dir, {
    exec: { run: async () => ({ code: 0, stdout: "", stderr: "" }) },
    port: () => 0,
    coordinator,
    speech: {
      worker: async (req) => {
        workerStarted();
        await new Promise<void>((_resolve, reject) => {
          const aborted = () => { workerAborted = true; reject(new Error("cancelado")); };
          if (req.signal?.aborted) return aborted();
          req.signal?.addEventListener("abort", aborted, { once: true });
        });
        return { language: "pt", words: [], unaligned: [] };
      },
      extract: async () => {},
      detectSilence: async () => [],
    },
    media: {
      getMedia: async (id) => id === mediaId ? {
        id, path: mediaPath, nome: "nova.mp4", tamanho: 1, duracao: 1, criadoEm: Date.now(),
      } : null,
    },
  });
  return { runtime, mediaId, workerReady, wasWorkerAborted: () => workerAborted };
}

it("adicionar Mídia durante análise mantém a operação e deixa o preparo pendente", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-media-pending-"));
  const sourcePath = join(dir, "fala.mp4");
  const pendingPath = join(dir, "nova.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), sourcePath);
  await copyFile(join(FIXTURES, "tone-gap.wav"), pendingPath);
  const project = blankProject("p1");
  await createProject(dir, project);
  const { runtime, mediaId, workerReady, wasWorkerAborted } = await heldMediaRuntime(dir, pendingPath);
  const opened = await runtime.ensureProject([sourcePath]);
  const sourceId = opened.assembly.sources[0]!.id;
  const analyzing = postNoRuntime(runtime, dir, "/project/analyze", { sourceIds: [sourceId], visual: false });
  await workerReady;
  const add = await postNoRuntime(runtime, dir, "/project/media", { baseRevision: opened.revision, mediaId });
  expect(add.status).toBe(202);
  expect(add.corpo.pendingPreparation).toBe(true);
  expect((add.corpo.operation as { stage: string }).stage).toBe("analyzing");
  const cancel = await postNoRuntime(runtime, dir, "/project/cancel", {});
  expect(cancel.status).toBe(200);
  expect((cancel.corpo.operation as { stage: string }).stage).toBe("cancelled");
  await analyzing;
  expect(wasWorkerAborted()).toBe(true);
  await runtime.close();
});

it("adicionar Mídia sem operação agenda a análise na fila e permite cancelá-la", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-media-analysis-"));
  const mediaPath = join(dir, "nova.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), mediaPath);
  const { runtime, mediaId, workerReady, wasWorkerAborted } = await heldMediaRuntime(
    dir,
    mediaPath,
    createFileCoordinator(join(dir, "coordinator"), { limit: 1 }),
  );
  await createProject(dir, blankProject("p1"));
  const add = await postNoRuntime(runtime, dir, "/project/media", { baseRevision: 0, mediaId });
  expect(add.status).toBe(202);
  expect(add.corpo.pendingPreparation).toBeUndefined();
  expect(["queued", "analyzing"]).toContain((add.corpo.operation as { stage: string }).stage);
  await workerReady;
  const cancel = await postNoRuntime(runtime, dir, "/project/cancel", {});
  expect(cancel.status).toBe(200);
  expect((cancel.corpo.operation as { stage: string }).stage).toBe("cancelled");
  expect(wasWorkerAborted()).toBe(true);
  await runtime.close();
});

it("segundo speech-proposal enquanto o primeiro espera o modelo recebe 409 e não aborta o primeiro", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-speech-flight-"));
  await createProject(dir, projetoComFalaAjustavel());
  const modelo = JSON.stringify({ cuts: [{ wordIds: ["a:w2"], reason: "muleta" }] });
  let release: (value: string) => void = () => {};
  const gate = new Promise<string>((resolve) => { release = resolve; });
  const signals: AbortSignal[] = [];
  let calls = 0;
  const proposeSend = async (_content: unknown[], signal?: AbortSignal) => {
    calls += 1;
    if (signal) signals.push(signal);
    return gate;
  };
  const runtime = createAssemblyRuntime(dir, {
    exec: { run: async () => ({ code: 0, stdout: "", stderr: "" }) },
    port: () => 0,
    allowPaidModel: true,
    proposeSend,
  });
  const pedido = { baseRevision: 0, sourceId: "a", speechId: "u1", request: "tira a muleta" };
  const primeiroP = postNoRuntime(runtime, dir, "/project/speech-proposal", pedido)
    .catch((err: unknown): RespostaDireta => ({
      status: 0,
      corpo: { error: err instanceof Error ? err.message : String(err) },
    }));
  for (let i = 0; i < 50 && calls < 1; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(calls).toBe(1);
  let segundo: RespostaDireta | undefined;
  const segundoP = postNoRuntime(runtime, dir, "/project/speech-proposal", pedido)
    .then((resposta) => { segundo = resposta; return resposta; });
  for (let i = 0; i < 50 && !segundo && calls === 1; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(calls).toBe(1);
  expect(signals[0]!.aborted).toBe(false);
  expect(segundo?.status).toBe(409);
  expect(segundo?.corpo.error).toBe(
    "Já há um ajuste de fala em andamento. Aguarde a resposta antes de pedir outro.",
  );
  release(modelo);
  const primeiro = await primeiroP;
  expect(primeiro.status).toBe(200);
  expect(primeiro.corpo.speechProposal).toEqual(expect.objectContaining({
    scope: expect.objectContaining({ sourceId: "a", speechId: "u1" }),
  }));
  expect(signals[0]!.aborted).toBe(false);
  expect(calls).toBe(1);
  const terceiro = await postNoRuntime(runtime, dir, "/project/speech-proposal", pedido);
  expect(terceiro.status).toBe(200);
  expect(terceiro.corpo.speechProposal).not.toBeNull();
  expect(calls).toBe(2);
  await segundoP;
});

const runFile = promisify(execFile);

function montagemAudioEm25(): Project {
  const projeto = blankProject("p-import");
  projeto.assembly.sources = [
    {
      id: "audio", path: "/tmp/decupa-import-audio.wav", sha256: "c".repeat(64),
      durationSeconds: 100, hasVideo: false, hasAudio: true, fps: null,
      width: null, height: null, role: "speech", included: true, name: "audio.wav",
    },
    {
      id: "apoio", path: "/tmp/decupa-import-apoio.mp4", sha256: "d".repeat(64),
      durationSeconds: 20, hasVideo: false, hasAudio: false, fps: null,
      width: null, height: null, role: "support", included: true, name: "apoio.mp4",
    },
  ];
  projeto.analyses = [{
    sourceId: "apoio", key: "k", status: "ready", speech: [],
    visual: [{
      id: "apoio:v0", sourceId: "apoio", start: 0, end: 10, text: "plano",
      confidence: "observed", tags: [],
    }],
    words: [], wordsStatus: "missing",
    visualCoverage: { requested: [], returned: [], missing: [] },
  }];
  projeto.scenes = [{
    id: "c1", objective: "meio", rationale: "", speechIds: [],
    takes: [{
      id: "t1", sourceId: "audio", speechId: null,
      start: 10, end: 30, removed: [{ start: 14, end: 20 }], protected: [],
    }],
    visualEvidenceIds: ["apoio:v0"],
    support: [{ visualId: "apoio:v0", offsetFrames: 25, durationFrames: 50 }],
    gaps: [],
  }];
  projeto.assembly = { ...compileScenes(projeto, projeto.scenes), revision: 0 };
  return projeto;
}

async function videoEm30(dir: string): Promise<string> {
  const path = join(dir, "fala-30.mp4");
  await runFile("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    path,
  ], { timeout: 20_000 });
  return path;
}

function confereImportacao30(project: Project, revisionAntes: number): void {
  const fps = { num: 30, den: 1 };
  expect(project.assembly.fps).toEqual(fps);
  const a1 = project.assembly.tracks.find((track) => track.name === "A1")!.clips;
  expect(segundosNaFonte(a1, fps)).toEqual(TRECHOS_FALA);
  expect(segundosOtio(project.assembly, "A1")).toEqual(TRECHOS_FALA);
  expect(project.scenes[0]!.support).toEqual([
    { visualId: "apoio:v0", offsetFrames: 30, durationFrames: 60 },
  ]);
  const video = project.assembly.sources.find((source) => source.hasVideo);
  expect(video?.role).toBe("speech");
  expect(project.assembly.canvasSourceId).toBe(video?.id);
  expect(project.revision).toBe(revisionAntes + 1);
  expect(project.assembly.revision).toBe(revisionAntes + 1);
}

it("importar o primeiro vídeo por /project/select recompila o áudio e o apoio no mesmo tempo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-import-select-"));
  await createProject(dir, montagemAudioEm25());
  const antes = await loadProject(dir);
  expect(antes.assembly.canvasSourceId).toBeUndefined();
  expect(antes.assembly.fps).toEqual({ num: 25, den: 1 });
  expect(antes.revision).toBe(0);
  const video = await videoEm30(dir);
  const runtime = createAssemblyRuntime(dir, {
    exec: { run: async () => ({ code: 0, stdout: "", stderr: "" }) },
    port: () => 0,
    selectFn: async () => ({ paths: [video] }),
  });
  const resposta = await postNoRuntime(runtime, dir, "/project/select", { baseRevision: 0 });
  expect(resposta.status).toBe(200);
  confereImportacao30(await loadProject(dir), 0);
});

it("importar o primeiro vídeo por ensureProject recompila o áudio e o apoio no mesmo tempo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-import-ensure-"));
  await createProject(dir, montagemAudioEm25());
  const antes = await loadProject(dir);
  expect(antes.assembly.canvasSourceId).toBeUndefined();
  const video = await videoEm30(dir);
  const runtime = createAssemblyRuntime(dir, {
    exec: { run: async () => ({ code: 0, stdout: "", stderr: "" }) },
    port: () => 0,
  });
  const project = await runtime.ensureProject([video]);
  confereImportacao30(project, 0);
  confereImportacao30(await loadProject(dir), 0);
});
