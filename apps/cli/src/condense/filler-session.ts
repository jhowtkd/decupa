import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { publishAtomic } from "@decupa/cache";
import { mergeFillerDecisions, type FillerDecisions } from "./fillers.ts";
import { keepPath } from "../app/session.ts";
import { snapshotCleanupFile } from "./cleanup-artifacts.ts";

export type CleanupState = { generation: number; keepList: string; fillers: FillerDecisions };
const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";
async function read(path: string): Promise<string | null> { return readFile(path, "utf8").catch(e => { if (absent(e)) return null; throw e; }); }
async function restore(path: string, value: string | null): Promise<void> {
  if (value !== null) await publishAtomic(path, value);
  else await unlink(path).catch(e => { if (!absent(e)) throw e; });
}

export async function recoverFillerSession(dir: string): Promise<void> {
  const path = join(dir, ".fillers-session-pending.json"), raw = await read(path);
  if (raw === null) return;
  const previous = JSON.parse(raw) as { keep: string | null; fillers: string | null };
  if ((previous.keep !== null && typeof previous.keep !== "string") || (previous.fillers !== null && typeof previous.fillers !== "string")) throw Error("diário da sessão de cacoetes inválido");
  await restore(keepPath(dir), previous.keep);
  await restore(join(dir, "fillers.json"), previous.fillers);
  await unlink(path);
}

export async function stageFillerSession(dir: string, state: CleanupState, transcriptSha256: string, preserveFrom?: string): Promise<void> {
  await publishAtomic(keepPath(dir), `${state.keepList.trim()}\n`, { durable: true });
  const fillers = join(dir, "fillers.json");
  if (preserveFrom !== undefined) {
    await snapshotCleanupFile(join(preserveFrom, "fillers.json"), fillers);
  } else {
    await publishAtomic(fillers, `${JSON.stringify({ transcriptSha256, ...state.fillers }, null, 2)}\n`, { durable: true });
  }
}

export class CleanupPlanQueue {
  desired: CleanupState;
  private published: CleanupState;
  private flight: Promise<void> | null = null;
  private readonly execute: (state: CleanupState, current: () => boolean, markPublished: () => void) => Promise<void>;
  get planning(): boolean { return this.flight !== null; }
  constructor(initial: CleanupState, execute: CleanupPlanQueue["execute"]) {
    this.published = this.desired = structuredClone(initial); this.execute = execute;
  }
  update(patch: { keepList?: string; fillers?: Partial<FillerDecisions> }): Promise<void> {
    this.desired = { generation: this.desired.generation + 1,
      keepList: patch.keepList ?? this.desired.keepList,
      fillers: patch.fillers ? mergeFillerDecisions(this.desired.fillers, patch.fillers) : this.desired.fillers };
    if (!this.flight) {
      const flight = Promise.resolve().then(async () => {
        for (;;) {
          const state = structuredClone(this.desired);
          const current = () => state.generation === this.desired.generation;
          try { await this.execute(state, current, () => { this.published = state; }); }
          catch (error) {
            if (current()) {
              this.desired = { ...this.published, generation: state.generation };
              this.flight = null;
              throw error;
            }
          }
          if (current()) { this.flight = null; return; }
        }
      }).finally(() => { if (this.flight === flight) this.flight = null; });
      this.flight = flight;
    }
    return this.flight;
  }
}
