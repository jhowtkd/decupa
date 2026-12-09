import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  createCredentialsReader, createFillerObserveClient, envWithStoredTypeSafe, mtimeCached, readAnalysisCredentials,
} from "@decupa/triage";
import type { Tracer } from "@decupa/trace";
import { createAssemblyDecisionContext } from "../app/assembly/assembly-decisions.ts";
import { buildReview, type ReviewUnitFlag } from "../app/review.ts";
import { DEFAULT_ENGINE, engineSupportsFillerSpans, indexPath, runPlan, transcriptPath,
  type Executor, type PipelineJob } from "../app/pipeline.ts";
import type { JobStore } from "../app/jobs.ts";
import { initialKeepList, readKeepList } from "../app/session.ts";
import { expandKeepList } from "../app/keeplist.js";
import type { CondenseTranscript } from "./prepare.ts";
import { ambiguousItems, cleanupFillers, emptyDecisions, fillerPatch, selectedFillers, validateSavedFillers, type FillerCatalog } from "./fillers.ts";
import { CleanupPlanQueue, recoverFillerSession, stageFillerSession, type CleanupState } from "./filler-session.ts";
import { cleanupFillerNotes } from "./filler-notes.ts";
import { cleanupSessionDir, readCleanupGeneration, stageCleanupArtifacts } from "./cleanup-artifacts.ts";

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));
const optional = async (path: string): Promise<unknown> => json(path).catch(error => {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
});

export class FillerRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function createCleanupPlanning(opts: { job: PipelineJob; exec: Executor; tracer: Tracer; store: JobStore;
  env: Record<string, string | undefined>; fetchImpl?: typeof fetch; providerConfigDir?: string;
  loadStored?: () => ReturnType<typeof readAnalysisCredentials>;
  visual: () => Promise<unknown>; flags: () => Promise<Record<string, ReviewUnitFlag[]> | undefined> }) {
  const { job, store } = opts;
  const projectDir = process.cwd();
  const readCredentials = createCredentialsReader(), readDecision = mtimeCached(optional);
  let loaded: Promise<void> | null = null, queue: CleanupPlanQueue | null = null;
  let catalog: FillerCatalog, supported = false;
  const warnings = new Map<string, string>();
  const warn = (source: string, message: string): void => {
    if (message) warnings.set(source, message); else warnings.delete(source);
    store.setFillerWarning(job.id, [...warnings.values()].join("; "));
  };
  const failedWarning = "a última mudança não foi aplicada; o corte anterior continua valendo";
  let notes: ReturnType<typeof cleanupFillerNotes> | null = null;
  let noteIds = new Set<string>();
  const signal = job.signal ?? new AbortController().signal;
  const noteContext = async () => {
    const stored = await (opts.loadStored?.() ?? readAnalysisCredentials(projectDir, opts.providerConfigDir ?? homedir(), readCredentials));
    const env = envWithStoredTypeSafe(opts.env, stored);
    const decision = createAssemblyDecisionContext(await readDecision(join(projectDir, ".decupa", "decision.json")), env, opts.fetchImpl);
    const client = decision.client ? createFillerObserveClient({ apiKey: env.TYPESAFE_API_KEY!, model: decision.model, fetchImpl: opts.fetchImpl }) : undefined;
    const key = createHash("sha256").update(JSON.stringify([env.TYPESAFE_API_KEY, env.DECUPA_TYPESAFE, decision.mode, decision.model])).digest("hex");
    return { model: decision.model, client, key };
  };
  const refreshNotes = async (): Promise<void> => {
    if (!notes) return;
    try {
      const config = await noteContext();
      if (!config.client && store.get(job.id)?.fillerNotesPending) notes.cancel();
      else if (store.get(job.id)?.fillerNotesPending) return;
      notes.update(ambiguousItems(catalog, noteIds), ambiguousItems(catalog, new Set(catalog.candidates.map(c => c.unitId)), true), config);
    } catch { warn("notes", "configuração de decisão inválida: notas de cacoetes indisponíveis"); }
  };
  const load = (): Promise<void> => loaded ??= (async () => {
    const rawIndex = await json(indexPath(job)) as { units: { id: string }[]; transcript_sha256?: string };
    if (!Array.isArray(rawIndex?.units)) throw Error("índice sem unidades para planejar");
    if (!rawIndex.units.length) initialKeepList(null, []);
    const rawTranscript = await readFile(transcriptPath(job), "utf8").catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error;
    });
    const hash = rawTranscript === null ? rawIndex.transcript_sha256 ?? "" : createHash("sha256").update(rawTranscript).digest("hex");
    const unavailable = (reason: string): void => {
      catalog = { transcriptSha256: hash, candidates: [], warnings: [reason], legacyReason: reason };
    };
    try { catalog = cleanupFillers(rawIndex, rawTranscript === null ? null : JSON.parse(rawTranscript) as CondenseTranscript, hash); }
    catch { unavailable("índice ou transcrição inválidos: cacoetes por palavra indisponíveis"); }
    const { keepList, savedRaw } = await readCleanupGeneration(job.workDir, async generation => {
      const dir = await cleanupSessionDir(job.workDir, generation);
      if (dir === job.workDir) await recoverFillerSession(dir);
      let savedRaw: unknown;
      try { savedRaw = await optional(join(dir, "fillers.json")); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; catalog.warnings.push("decisões de cacoetes inválidas descartadas"); }
      return { keepList: await readKeepList(dir), savedRaw };
    });
    const capable = await engineSupportsFillerSpans(opts.env.VE_PLUGIN_ROOT ?? DEFAULT_ENGINE);
    let decision: Awaited<ReturnType<typeof noteContext>> | undefined;
    try {
      decision = await noteContext();
    } catch { unavailable("configuração de decisão inválida: cacoetes por palavra indisponíveis"); }
    supported = capable && !catalog.legacyReason;
    const saved = catalog.legacyReason ? { decisions: emptyDecisions(), warnings: [] } : validateSavedFillers(savedRaw, catalog);
    catalog.warnings.push(...saved.warnings);
    warn("catalog", catalog.warnings.filter(w => !catalog.candidates.length || w !== catalog.legacyReason).join("; "));
    if (decision && !catalog.legacyReason) {
      notes = cleanupFillerNotes({ workDir: job.workDir, model: decision.model, signal,
        publish: result => store.setFillerNotes(job.id, result), warn: message => warn("notes", message),
        pending: value => store.setFillerNotesPending(job.id, value) });
    }
    let published: CleanupState = { generation: 0,
      keepList: initialKeepList(keepList, rawIndex.units.map(u => u.id)), fillers: saved.decisions };
    queue = new CleanupPlanQueue(published, async (state, current) => {
      let artifacts: Awaited<ReturnType<typeof stageCleanupArtifacts>> | undefined;
      let writing = false;
      try {
        signal.throwIfAborted();
        store.setStage(job.id, "planning");
        const ids = new Set(expandKeepList(state.keepList));
        writing = true;
        artifacts = await stageCleanupArtifacts(job.workDir);
        writing = false;
        const outputDir = artifacts.dir;
        await runPlan(job, state.keepList, { run: call => opts.exec.run({
          ...call, env: { ...call.env, DECUPA_CONDENSE_PLAN_OUT: outputDir },
        }) }, opts.tracer, {
          generation: state.generation, supported, engine: opts.env.VE_PLUGIN_ROOT ?? DEFAULT_ENGINE, spans: selectedFillers(catalog, state.fillers, ids),
        });
        signal.throwIfAborted();
        await access(join(outputDir, "condensed_transcript.json")).catch(error => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          throw Error("o motor não gerou a transcrição remapeada. Confira o motor com node scripts/setup.mjs --engine-only.");
        });
        const review = buildReview(await json(join(outputDir, "condense_plan.json")), rawIndex, await opts.visual(), await opts.flags(), {
          generation: state.generation, catalog, decisions: state.fillers, supported,
        });
        if (!current()) return;
        writing = true;
        const preserveFrom = catalog.legacyReason
          ? await readCleanupGeneration(job.workDir, generation => cleanupSessionDir(job.workDir, generation))
          : undefined;
        await stageFillerSession(artifacts.sessionDir, state, catalog.transcriptSha256, preserveFrom);
        await artifacts.prepare();
        signal.throwIfAborted();
        if (!current()) return;
        artifacts.publish();
        published = state;
        writing = false;
        store.setReview(job.id, review, state.keepList);
        warn("plan", "");
        noteIds = ids;
        await refreshNotes();
      } catch (error) {
        if (current()) {
          if (writing) queue!.desired = { ...published, generation: state.generation };
          if (store.get(job.id)?.review) {
            store.setStage(job.id, "ready");
            warn("plan", failedWarning);
          } else store.fail(job.id, error instanceof Error ? error.message : String(error));
        }
        throw error;
      } finally {
        await artifacts?.close();
      }
    });
  })().catch(error => { loaded = null; throw error; });
  return {
    replan: async (keepList?: string): Promise<void> => { await load(); return queue!.update(keepList === undefined ? {} : { keepList }); },
    fillers: async (raw: unknown): Promise<void> => {
      await load();
      if (!supported) throw new FillerRequestError(409, catalog.legacyReason ?? "motor sem suporte a corte por palavra; atualize o motor");
      let patch: ReturnType<typeof fillerPatch>;
      try { patch = fillerPatch(raw, catalog); }
      catch (error) { throw new FillerRequestError(400, error instanceof Error ? error.message : String(error)); }
      return queue!.update({ fillers: patch });
    },
    generation: (): number => queue?.desired.generation ?? 0,
    planning: (): boolean => queue?.planning ?? false,
    refreshNotes,
    cancelNotes: (): void => { notes?.cancel(); },
    close: async (): Promise<void> => { await notes?.close(); },
  };
}
