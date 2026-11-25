import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Review } from "./review.ts";
import type { FillerNote } from "@decupa/triage";

export type Stage =
  | "queued" | "transcribing" | "indexing" | "visual" | "planning"
  | "ready" | "error" | "cancelled";

const TERMINAL: ReadonlySet<Stage> = new Set(["error", "cancelled"]);

export interface Job {
  id: string;
  videoPath: string;
  workDir: string;
  stage: Stage;
  error?: string;
  warning?: string;
  progress?: string;
  keepList?: string;
  review?: Review;
  fillerNotes?: FillerNote[];
  fillerNotesPending?: boolean;
  fillerWarning?: string;
}

export function stableCleanupJobId(workDir: string): string {
  const hex = createHash("sha256").update(`decupa-cleanup-job\0${resolve(workDir)}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export class JobStore {
  private readonly jobs = new Map<string, Job>();
  private readonly controllers = new Map<string, AbortController>();

  create(opts: { videoPath: string; workDir: string; id?: string }): Job {
    const job: Job = { id: opts.id ?? randomUUID(), stage: "queued", videoPath: opts.videoPath, workDir: opts.workDir };
    this.jobs.set(job.id, job);
    this.controllers.set(job.id, new AbortController());
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  signal(id: string): AbortSignal | undefined {
    return this.controllers.get(id)?.signal;
  }

  private mutate(id: string, patch: Partial<Job>, force = false): void {
    const job = this.jobs.get(id);
    if (!job) return;
    if (TERMINAL.has(job.stage) && !force) return;
    this.jobs.set(id, { ...job, ...patch });
  }

  setStage(id: string, stage: Stage): void {
    this.mutate(id, { stage, progress: undefined });
  }

  setProgress(id: string, progress: string): void {
    this.mutate(id, { progress: progress.slice(0, 120) });
  }

  setReview(id: string, review: Review, keepList: string): void {
    this.mutate(id, { review, keepList, stage: "ready" });
  }

  setKeepList(id: string, keepList: string): void {
    this.mutate(id, { keepList });
  }

  setFillerNotes(id: string, fillerNotes: FillerNote[]): void {
    this.mutate(id, { fillerNotes });
  }

  setFillerNotesPending(id: string, fillerNotesPending: boolean): void {
    this.mutate(id, { fillerNotesPending });
  }

  setFillerWarning(id: string, fillerWarning: string): void {
    this.mutate(id, { fillerWarning });
  }

  setWarning(id: string, warning: string): void {
    this.mutate(id, { warning });
  }

  fail(id: string, error: string): void {
    if (this.jobs.get(id)?.stage === "cancelled") return;
    this.mutate(id, { stage: "error", error }, true);
  }

  cancel(id: string): void {
    this.mutate(id, { stage: "cancelled" }, true);
    this.controllers.get(id)?.abort();
  }
}
