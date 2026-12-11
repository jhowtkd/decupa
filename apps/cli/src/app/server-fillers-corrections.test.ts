import { cpSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readlink, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const inject = vi.hoisted(() => ({
  failPath: "", rejectLink: false,
  swap: undefined as ((phase: "antes" | "depois") => void) | undefined,
  prepared: undefined as (() => Promise<void>) | undefined,
  removing: undefined as (() => Promise<void>) | undefined,
  separateOut: "",
}));
function failWrite(path: string) {
  if (basename(path) === inject.failPath) {
    inject.failPath = ""; throw Object.assign(Error("ENOSPC simulado"), { code: "ENOSPC" });
  }
}
vi.mock("node:fs/promises", async importOriginal => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return { ...original,
    link: async (...args: Parameters<typeof original.link>) => {
      if (inject.rejectLink) throw Object.assign(Error("EPERM simulado"), { code: "EPERM" });
      await original.link(...args);
    },
    writeFile: async (...args: Parameters<typeof original.writeFile>) => {
      failWrite(String(args[0]));
      await original.writeFile(...args);
    },
    rm: async (...args: Parameters<typeof original.rm>) => {
      if (basename(String(args[0])).startsWith("generation-")) await inject.removing?.();
      await original.rm(...args);
    },
    rename: async (...args: Parameters<typeof original.rename>) => {
      const inOut = (path: unknown) => !relative(inject.separateOut, String(path)).startsWith(`..${sep}`);
      if (inject.separateOut && inOut(args[0]) !== inOut(args[1])) {
        throw Object.assign(Error("EXDEV simulado"), { code: "EXDEV" });
      }
      await original.rename(...args);
    },
    symlink: async (...args: Parameters<typeof original.symlink>) => {
      await original.symlink(...args);
      if (basename(String(args[1])) === ".current") await inject.prepared?.();
    },
  };
});
vi.mock("node:fs", async importOriginal => {
  const original = await importOriginal<typeof import("node:fs")>();
  return { ...original, renameSync: (...args: Parameters<typeof original.renameSync>) => {
    const swap = basename(String(args[0])) === ".current" && inject.swap;
    if (swap) swap("antes");
    original.renameSync(...args);
    if (swap) swap("depois");
  } };
});
vi.mock("@decupa/cache", async importOriginal => {
  const original = await importOriginal<typeof import("@decupa/cache")>();
  return { ...original, publishAtomic: async (...args: Parameters<typeof original.publishAtomic>) => {
    failWrite(args[0]);
    return original.publishAtomic(...args);
  } };
});
vi.mock("./pipeline.ts", async importOriginal => {
  const original = await importOriginal<typeof import("./pipeline.ts")>();
  return { ...original, preflight: async () => {}, ensureAudioProxy: async () => false,
    runIngest: async () => ({ warning: "aviso original da ingestão" }) };
});
import { cleanupFixture } from "./cleanup-fillers.test-helper.ts";
import { startApp } from "./server.ts";
import type { Review } from "./review.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  inject.failPath = ""; inject.rejectLink = false; inject.swap = undefined; inject.prepared = undefined;
  inject.removing = undefined; inject.separateOut = "";
  await close?.(); close = undefined;
});
async function boot(extra?: Parameters<typeof cleanupFixture>[1]) { const f = await cleanupFixture(true, extra); close = f.app.close; return f; }
const reviewOf = async (response: Response): Promise<Review> => { expect(response.status).toBe(200); return (await response.json() as { review: Review }).review; };
const success = () => vi.fn<typeof fetch>(async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  return new Response(JSON.stringify({ model: body.model, answers: Object.fromEntries(Object.keys(body.questions).map(id => [id, { type: "noul", noul: 0.8 }])) }));
});
const jobOf = async (base: string) => (await (await fetch(base)).json()) as {
  stage: string; error?: string; review: Review; desiredGeneration: number; warning?: string; fillerWarning?: string; fillerNotesPending: boolean; fillerNotes?: { score: number | null }[];
};

it("falha transitória ao carregar índice permite nova tentativa na mesma sessão", async () => {
  const f = await boot(), path = join(f.dir, "out", "speech_index.json"), previous = await readFile(path, "utf8");
  await unlink(path); expect((await f.post("/keep", { keepList: "u001" })).status).toBe(500);
  await writeFile(path, previous);
  const review = await reviewOf(await f.post("/keep", { keepList: "u001" }));
  expect(review.generation).toBe(1); expect(review.fillers.supported).toBe(true);
  expect(f.spans).toHaveLength(1);
});

it.each(["JSON de decisão", "configuração de decisão", "parse estrito do índice"])("%s inválido conserva plano/review legados com aviso", async kind => {
  const f = await boot({ ambiguous: true, fetchImpl: success() });
  if (kind.includes("decisão")) {
    await mkdir(join(f.configDir, ".decupa"), { recursive: true });
    await writeFile(join(f.configDir, ".decupa", "decision.json"), kind.startsWith("JSON") ? "{" : JSON.stringify({ mode: "inexistente" }));
  } else {
    const path = join(f.dir, "out", "speech_index.json"), index = JSON.parse(await readFile(path, "utf8"));
    index.units[0].words[1].start = "inválido"; await writeFile(path, JSON.stringify(index));
  }
  const review = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  expect(review.fillers.supported).toBe(false); expect(review.fillers.groups).toEqual([]);
  expect(review.units).toHaveLength(2); expect(review.joins[0]?.isFiller).toBe(true);
  expect(review.fillers).toMatchObject({ count: 1, totalSeconds: 0.2 });
  expect(f.calls.at(-1)!.args.slice(-2)).toEqual(["--drop-fillers", "hard"]);
  expect((await jobOf(f.base)).fillerWarning).toContain("indisponíveis");
});

it.each([true, false])("confidence ausente usa hard; null explícito conserva suporte (ausente=%s)", async absent => {
  const f = await boot(), path = join(f.dir, "transcript.json"), transcript = JSON.parse(await readFile(path, "utf8"));
  if (absent) delete transcript.segments[0].words[1].confidence; else transcript.segments[0].words[1].confidence = null;
  const text = JSON.stringify(transcript); await writeFile(path, text);
  const indexPath = join(f.dir, "out", "speech_index.json"), index = JSON.parse(await readFile(indexPath, "utf8"));
  index.transcript_sha256 = createHash("sha256").update(text).digest("hex"); await writeFile(indexPath, JSON.stringify(index));
  const review = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  expect(review.fillers.supported).toBe(!absent);
  if (absent) {
    expect(f.calls.at(-1)!.args.slice(-2)).toEqual(["--drop-fillers", "hard"]);
    expect(review.fillers.totalSeconds).toBeCloseTo(0.2);
    expect(review.fillers.warnings).toContain("transcrição antiga: para cortar cacoetes por palavra, refaça a transcrição");
    expect((await jobOf(f.base)).warning ?? "").not.toContain("transcrição antiga");
  } else {
    expect(f.calls.at(-1)!.args).not.toContain("--drop-fillers"); expect(f.spans.at(-1)).toEqual([]);
    expect(review.fillers.groups[0]!.items[0]!.status).toBe("abstain");
  }
});

async function restart(f: Awaited<ReturnType<typeof boot>>, workDir = f.dir, autoStart = false) {
  const app = await startApp({ ...f.options, workDir, autoStart }); close = app.close;
  const base = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
  if (autoStart) await vi.waitFor(async () => expect((await jobOf(base)).stage).toBe("ready"));
  return { app, base };
}

async function downloadableCut(base: string): Promise<{ ids: string[]; cutsFiller: boolean }> {
  const res = await fetch(base + "/download/transcript");
  expect(res.status).toBe(200);
  return res.json() as Promise<{ ids: string[]; cutsFiller: boolean }>;
}

function markTranscript(f: Awaited<ReturnType<typeof boot>>) {
  const exec = f.options.executor, run = exec.run.bind(exec);
  exec.run = async call => {
    const result = await run(call), out = call.env?.DECUPA_CONDENSE_PLAN_OUT;
    if (out && result.code === 0) {
      const plan = JSON.parse(await readFile(join(out, "condense_plan.json"), "utf8"));
      await writeFile(join(out, "condensed_transcript.json"), JSON.stringify({
        ids: plan.clips[0].unit_ids, cutsFiller: Boolean(plan.removed.filler_items.length),
      }));
    }
    return result;
  };
}

const edits = [
  { path: "keep.txt", route: "/keep", ids: ["u001"], cutsFiller: true },
  { path: "fillers.json", route: "/fillers", ids: ["u001", "u002"], cutsFiller: false },
];
const oldCut = { ids: ["u001", "u002"], cutsFiller: true };

function editBody(route: string, review: Review) {
  const candidate = review.fillers.groups[0]!.items[0]!;
  return route === "/keep" ? { keepList: "u001" } : { kept: [{ candidateId: candidate.id, wordIds: candidate.wordIds }] };
}

function pauseAt(phase: "prepared" | "removing", error?: Error) {
  let markPrepared!: () => void, release!: () => void;
  const prepared = new Promise<void>(resolve => { markPrepared = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  inject[phase] = async () => {
    inject[phase] = undefined;
    markPrepared(); await gate;
    if (error) throw error;
  };
  const wait = (pending: Promise<Response>) =>
    Promise.race([prepared, pending.then(res => { throw Error(`edição terminou antes da pausa: ${res.status}`); })]);
  return { wait, release };
}

it.each(edits)("ENOSPC em $path recusa o save e reabre o mesmo corte baixável", async ({ path, route }) => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  expect(await downloadableCut(f.base)).toEqual(oldCut);

  inject.failPath = path;
  const response = await f.post(route, editBody(route, first));
  expect.soft(inject.failPath).toBe("");
  expect.soft(response.status).toBe(500);
  expect.soft((await jobOf(f.base)).review).toEqual(first);
  await f.app.close();

  const outputOnly = await restart(f);
  const beforeEditor = await downloadableCut(outputOnly.base);
  expect.soft(beforeEditor).toEqual(oldCut);
  await outputOnly.app.close();

  const reopened = await restart(f, f.dir, true);
  const current = await jobOf(reopened.base);
  expect(current.warning).toContain("aviso original da ingestão");
  expect(current.review.units.filter(u => u.kept).map(u => u.id)).toEqual(oldCut.ids);
  expect(current.review.fillers.groups[0]!.items[0]!.status).toBe("cut");
  expect(await downloadableCut(reopened.base)).toEqual(beforeEditor);
});

it.each([...edits, { path: "fillers-spans-2.json", route: "/keep" }])("save após ENOSPC em $path não reaplica a edição recusada", async ({ path, route }) => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  inject.failPath = path;
  expect((await f.post(route, editBody(route, first))).status).toBe(500);
  expect(inject.failPath).toBe("");
  if (path === "fillers-spans-2.json") expect(f.spans).toHaveLength(1);
  expect(await downloadableCut(f.base)).toEqual(oldCut);

  const changedKeep = route === "/fillers", nextRoute = changedKeep ? "/keep" : "/fillers";
  const next = await reviewOf(await f.post(nextRoute, editBody(nextRoute, first)));
  const expected = changedKeep ? { ids: ["u001"], cutsFiller: true } : { ids: oldCut.ids, cutsFiller: false };
  expect.soft(next.generation).toBe(first.generation + 2);
  expect.soft(await downloadableCut(f.base)).toEqual(expected);
  expect(await readFile(join(f.dir, "keep.txt"), "utf8")).toBe(changedKeep ? "u001\n" : "u001-u002\n");
});

it("save só de cacoetes após ENOSPC na troca final mantém apenas o trecho publicado", async () => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001" }));
  const published = { ids: ["u001"], cutsFiller: true };
  expect(await downloadableCut(f.base)).toEqual(published);

  inject.swap = phase => {
    if (phase === "antes") {
      inject.swap = undefined;
      throw Object.assign(Error("ENOSPC simulado"), { code: "ENOSPC" });
    }
  };
  expect((await f.post("/keep", { keepList: "u001-u002" })).status).toBe(500);
  expect(inject.swap).toBeUndefined();
  expect(await downloadableCut(f.base)).toEqual(published);

  await reviewOf(await f.post("/fillers", editBody("/fillers", first)));
  expect(await downloadableCut(f.base)).toEqual({ ids: ["u001"], cutsFiller: false });
});

it.each([
  { phase: "prepared", timing: "na preparação" },
  { phase: "removing", timing: "na remoção da pasta temporária" },
] as const)("falha de gravação não descarta pedido mais novo que chega $timing", async ({ phase }) => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  const error = Object.assign(Error("ENOSPC simulado"), { code: "ENOSPC" });
  if (phase === "removing") inject.failPath = "keep.txt";
  const { wait, release } = pauseAt(phase, phase === "prepared" ? error : undefined);
  const pending = f.post("/keep", editBody("/keep", first));
  let newer: Promise<Response> | undefined;
  try {
    await wait(pending);
    expect(await downloadableCut(f.base)).toEqual(oldCut);
    newer = f.post("/fillers", editBody("/fillers", first));
    await vi.waitFor(async () => expect((await jobOf(f.base)).desiredGeneration).toBe(first.generation + 2));
    release();
    const reviews = await Promise.all([pending, newer].map(p => p.then(reviewOf)));
    expect(reviews.map(r => r.generation)).toEqual([first.generation + 2, first.generation + 2]);
    expect(await downloadableCut(f.base)).toEqual({ ids: ["u001"], cutsFiller: false });
  } finally { release(); await Promise.allSettled([pending, newer]); }
});

it("migra seleção e decisões legadas mesmo quando o volume recusa hardlinks", async () => {
  const f = await boot(); markTranscript(f);
  const index = JSON.parse(await readFile(join(f.dir, "out", "speech_index.json"), "utf8"));
  const keep = join(f.dir, "keep.txt"), fillers = join(f.dir, "fillers.json");
  const saved = JSON.stringify({ transcriptSha256: index.transcript_sha256, cut: [],
    kept: [{ candidateId: "hesitation:u001:w1", wordIds: ["u001:w1"], texts: ["hã"] }] });
  await writeFile(keep, "u001\n"); await writeFile(fillers, saved);
  inject.rejectLink = true;
  const beforeSwap = vi.fn(() => {
    expect(readFileSync(keep, "utf8")).toBe("u001\n");
    expect(readFileSync(fillers, "utf8")).toBe(saved);
  });
  inject.swap = phase => { if (phase === "antes") beforeSwap(); };

  const review = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  expect(beforeSwap).toHaveBeenCalledOnce();
  expect(review.fillers.groups[0]!.items[0]!.status).toBe("kept");
  expect(await downloadableCut(f.base)).toEqual({ ids: oldCut.ids, cutsFiller: false });
  expect(await readFile(keep, "utf8")).toBe("u001-u002\n");
});

it("migra caminhos legados quando out está em outro volume", async () => {
  const f = await boot(); markTranscript(f);
  await writeFile(join(f.dir, "keep.txt"), "u001\n");
  inject.separateOut = join(f.dir, "out");
  inject.rejectLink = true;

  const response = await f.post("/keep", { keepList: "u001-u002" });
  const result = await response.json() as { error?: string };
  expect(response.status, result.error).toBe(200);
  expect(await readFile(join(f.dir, "keep.txt"), "utf8")).toBe("u001-u002\n");
  expect(await downloadableCut(f.base)).toEqual(oldCut);
});

it.each(edits)("cancelar após preparar fillers.json não publica a edição em $path", async ({ route }) => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  const files = ["out/condense_plan.json", "keep.txt", "fillers.json"];
  const readPublished = () => Promise.all(files.map(name => readFile(join(f.dir, name), "utf8")));
  const before = await readPublished();
  const current = join(f.dir, "out", ".cleanup-plans", "current");
  const generation = await readlink(current);
  const { wait, release } = pauseAt("prepared");

  const pending = f.post(route, editBody(route, first));
  try {
    await wait(pending);
    expect((await f.post("/cancel", {})).status).toBe(200);
    release();
    expect.soft((await pending).status).toBe(500);
    expect.soft(await readlink(current)).toBe(generation);
    expect.soft(await downloadableCut(f.base)).toEqual(oldCut);
    expect(await readPublished()).toEqual(before);
  } finally { release(); await pending.catch(() => {}); }
});

it.each(edits)("reinício antes e depois da troca publica $path junto ao corte baixável", async ({ route, ids, cutsFiller }) => {
  const f = await boot(); markTranscript(f);
  const first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  const snapshots = await mkdtemp(join(tmpdir(), "decupa-cleanup-swap-"));
  try {
    inject.swap = phase => cpSync(f.dir, join(snapshots, phase), { recursive: true, verbatimSymlinks: true });
    await reviewOf(await f.post(route, editBody(route, first)));
    inject.swap = undefined;
    await f.app.close();

    for (const phase of ["antes", "depois"]) {
      const workDir = join(snapshots, phase), expected = phase === "antes" ? oldCut : { ids, cutsFiller };
      const outputOnly = await restart(f, workDir);
      expect.soft(await downloadableCut(outputOnly.base)).toEqual(expected);
      await outputOnly.app.close();

      const reopened = await restart(f, workDir, true);
      const review = (await jobOf(reopened.base)).review;
      expect.soft(review.units.filter(u => u.kept).map(u => u.id)).toEqual(expected.ids);
      expect.soft(review.fillers.groups[0]!.items[0]!.status).toBe(expected.cutsFiller ? "cut" : "kept");
      expect.soft(await downloadableCut(reopened.base)).toEqual(expected);
      await reopened.app.close();
    }
  } finally { await close?.(); await rm(snapshots, { recursive: true, force: true }); }
});

it.each(["sem cliente", "429"])("reabrir com Jev configurado pontua depois de sessão %s", async previous => {
  const fetchImpl = previous === "429" ? vi.fn<typeof fetch>(async () => new Response("simulado", { status: 429 })) : undefined;
  const f = await boot({ ambiguous: true, decision: { mode: "observe", model: "jev-configured" }, fetchImpl });
  await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  if (fetchImpl) await vi.waitFor(async () => expect((await jobOf(f.base)).fillerNotes?.[0]?.score).toBe(null));
  else { expect((await jobOf(f.base)).fillerNotes).toEqual([]); expect((await jobOf(f.base)).fillerNotesPending).toBe(false); }
  await expect(readFile(join(f.dir, "fillers-notes.json"))).rejects.toMatchObject({ code: "ENOENT" });
  await f.app.close();
  const configured = success(), app = await startApp({ ...f.options, fetchImpl: configured,
    env: { ...f.options.env, DECUPA_TYPESAFE: "1", TYPESAFE_API_KEY: "fake" } }); close = app.close;
  const base = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
  await reviewOf(await fetch(base + "/keep", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keepList: "u001-u002" }) }));
  await vi.waitFor(async () => expect((await jobOf(base)).fillerNotes?.[0]?.score).toBe(0.8));
  expect(configured).toHaveBeenCalledTimes(1); expect((await jobOf(base)).fillerNotesPending).toBe(false);
});

it("GET publica pendência apenas enquanto Jev trabalha; desmarcar/remarcar unidade reutiliza nota", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; }), started = new Promise<void>(r => { entered = r; }), reply = success();
  const fetchImpl = vi.fn<typeof fetch>(async (...args) => { entered(); await gate; return reply(...args); });
  const f = await boot({ ambiguous: true, decision: { mode: "observe", model: "jev-configured" }, fetchImpl });
  await reviewOf(await f.post("/keep", { keepList: "u001-u002" })); await started;
  expect((await jobOf(f.base)).fillerNotesPending).toBe(true);
  release(); await vi.waitFor(async () => expect((await jobOf(f.base)).fillerNotesPending).toBe(false));
  expect((await jobOf(f.base)).fillerNotes?.[0]?.score).toBe(0.8);
  await f.post("/keep", { keepList: "u002" }); expect((await jobOf(f.base)).fillerNotes).toEqual([]);
  await f.post("/keep", { keepList: "u001-u002" });
  await vi.waitFor(async () => expect((await jobOf(f.base)).fillerNotes?.[0]?.score).toBe(0.8));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each(["JSON de decisão", "configuração de decisão", "índice", "índice sem hardlink"])("fallback por %s conserva decisão salva sem regravar; reparo e reabertura a reaplicam", async kind => {
  const f = await boot(), first = await reviewOf(await f.post("/keep", { keepList: "u001-u002" }));
  const c = first.fillers.groups[0]!.items[0]!;
  await reviewOf(await f.post("/fillers", { kept: [{ candidateId: c.id, wordIds: c.wordIds }] }));
  const file = join(f.dir, "fillers.json"), saved = await readFile(file, "utf8"), beforeStat = await stat(file, { bigint: true });
  const indexFile = join(f.dir, "out", "speech_index.json"), originalIndex = await readFile(indexFile, "utf8");
  const decisionFile = join(f.configDir, ".decupa", "decision.json");
  await f.app.close();
  if (kind.startsWith("índice")) {
    const index = JSON.parse(originalIndex); index.units[0].words[1].start = "inválido"; await writeFile(indexFile, JSON.stringify(index));
  } else {
    await mkdir(join(f.configDir, ".decupa"), { recursive: true });
    await writeFile(decisionFile, kind === "JSON de decisão" ? "{" : JSON.stringify({ mode: "inexistente" }));
  }
  const restart = async () => {
    const app = await startApp(f.options); close = app.close;
    const base = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
    return { app, post: (keepList: string) => fetch(base + "/keep", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keepList }) }) };
  };
  const fallback = await restart();
  inject.rejectLink = kind === "índice sem hardlink";
  for (const keepList of ["u001", "u001-u002"]) {
    expect((await reviewOf(await fallback.post(keepList))).fillers.supported).toBe(false);
    expect(await readFile(file, "utf8")).toBe(saved);
    if (!inject.rejectLink) expect((await stat(file, { bigint: true })).mtimeNs).toBe(beforeStat.mtimeNs);
  }
  expect(await readFile(join(f.dir, "keep.txt"), "utf8")).toBe("u001-u002\n");
  await fallback.app.close();
  if (kind.startsWith("índice")) await writeFile(indexFile, originalIndex); else await unlink(decisionFile);
  const repaired = await restart(), review = await reviewOf(await repaired.post("u001-u002"));
  expect(review.fillers.supported).toBe(true);
  expect(review.fillers.groups[0]!.items[0]).toMatchObject({ id: c.id, status: "kept" });
  expect(f.spans.at(-1)).toEqual([]);
});

it("ingest com índice vazio volta à mensagem acionável de vídeo sem fala", async () => {
  const f = await boot(); await f.app.close();
  await writeFile(join(f.dir, "out", "speech_index.json"), JSON.stringify({ units: [] }));
  const app = await startApp({ ...f.options, autoStart: true }); close = app.close;
  const base = `http://127.0.0.1:${app.port}/jobs/${app.jobId}`;
  await vi.waitFor(async () => {
    const current = await jobOf(base); expect(current.stage).toBe("error");
    expect(current.error).toBe("nenhuma unidade de fala para cortar: a transcrição deste vídeo não trouxe fala que o motor aproveite. Confira se o áudio tem voz em português.");
  });
  expect(f.spans).toEqual([]);
});

it.each([true, false])("aviso legado tem um lugar só (cartão visível=%s)", async visible => {
  const f = await boot(), indexFile = join(f.dir, "out", "speech_index.json"), index = JSON.parse(await readFile(indexFile, "utf8"));
  if (visible) {
    const path = join(f.dir, "transcript.json"), transcript = JSON.parse(await readFile(path, "utf8"));
    delete transcript.segments[0].words[1].confidence;
    const text = JSON.stringify(transcript); await writeFile(path, text);
    index.transcript_sha256 = createHash("sha256").update(text).digest("hex");
  } else for (const unit of index.units) unit.words = [];
  await writeFile(indexFile, JSON.stringify(index));
  const review = await reviewOf(await f.post("/keep", { keepList: "u001-u002" })), current = await jobOf(f.base);
  expect(review.fillers.groups.length > 0).toBe(visible); expect(review.fillers.supported).toBe(false);
  const warning = visible ? "transcrição antiga: para cortar cacoetes por palavra, refaça a transcrição"
    : "índice ou transcrição sem palavras; cacoetes por palavra indisponíveis";
  expect(review.fillers.warnings.filter(w => w === warning)).toHaveLength(1);
  expect((current.warning ?? "").includes(warning)).toBe(!visible);
});
