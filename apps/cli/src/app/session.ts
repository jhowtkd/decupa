import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { withStorageLock } from "./storage-lock.ts";

export const keepPath = (workDir: string) => join(workDir, "keep.txt");

export async function readKeepList(workDir: string): Promise<string | null> {
  const raw = await readFile(keepPath(workDir), "utf8").catch(() => null);
  if (raw === null) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function writeKeepList(workDir: string, keepList: string): Promise<void> {
  await writeFile(keepPath(workDir), `${keepList.trim()}\n`, "utf8");
}

export function initialKeepList(saved: string | null, unitIds: string[]): string {
  if (saved !== null) return saved;
  if (unitIds.length === 0) {
    throw new Error(
      "nenhuma unidade de fala para cortar: a transcrição deste vídeo não trouxe fala que o motor " +
      "aproveite. Confira se o áudio tem voz em português.",
    );
  }
  return `${unitIds[0]}-${unitIds[unitIds.length - 1]}`;
}

export function cleanupWorkDir(input: string): string {
  return join(dirname(input), `.decupa-${basename(input)}`);
}

export interface SourceManifest {
  path: string;
  size: number;
  mtimeMs: number;
  flow?: "limpeza";
  displayName?: string;
  sample?: string;
}

export type StoredSourceManifest = Omit<SourceManifest, "flow"> & { flow?: "limpeza" | "cleanup" };

const SAMPLE_BYTES = 1024 * 1024;

export async function sourceSample(path: string, size: number): Promise<string> {
  const hash = createHash("sha256").update(String(size));
  const handle = await open(path, "r");
  try {
    const length = Math.min(SAMPLE_BYTES, size);
    const buffer = Buffer.alloc(length);
    for (const position of [0, Math.max(0, size - length)]) {
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      hash.update(buffer.subarray(0, filled));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

export const sourceManifestPath = (workDir: string) => join(workDir, "source.json");

export async function readSourceManifest(workDir: string): Promise<StoredSourceManifest | null> {
  try {
    return JSON.parse(await readFile(sourceManifestPath(workDir), "utf8")) as StoredSourceManifest;
  } catch {
    return null;
  }
}

const readManifest = readSourceManifest;

async function writeManifest(workDir: string, manifest: SourceManifest): Promise<void> {
  const partial = `${sourceManifestPath(workDir)}.${process.pid}.${randomUUID()}.partial`;
  try {
    await writeFile(partial, `${JSON.stringify(manifest)}\n`, "utf8");
    await rename(partial, sourceManifestPath(workDir));
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

async function sourceUnchanged(
  workDir: string,
  saved: StoredSourceManifest | null,
  current: SourceManifest,
  refreshManifest = true,
): Promise<boolean> {
  if (!saved || saved.path !== current.path || saved.size !== current.size) return false;
  if (saved.mtimeMs === current.mtimeMs) return true;
  if (!saved.sample) return false;
  const sample = await sourceSample(current.path, current.size).catch(() => null);
  if (sample !== saved.sample) return false;
  if (refreshManifest) await writeManifest(workDir, {
    ...current, sample,
    ...(saved.flow ? { flow: "limpeza" as const } : {}),
    ...(saved.displayName ? { displayName: saved.displayName } : {}),
  }).catch(() => undefined);
  return true;
}

async function freeStaleName(workDir: string, now: number): Promise<string> {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  for (let n = 1; ; n += 1) {
    const candidate = `${workDir}.stale-${stamp}${n > 1 ? `-${n}` : ""}`;
    const taken = await lstat(candidate).then(() => true, () => false);
    if (!taken) return candidate;
  }
}

export async function claimWorkDir(
  workDir: string,
  input: string,
  now: () => number = Date.now,
  metadata: Pick<SourceManifest, "flow" | "displayName"> = { flow: "limpeza", displayName: basename(input) },
): Promise<{ staleDir?: string }> {
  const source = await stat(input).catch(() => null);
  if (!source) return {};
  const current: SourceManifest = { path: input, size: source.size, mtimeMs: source.mtimeMs };
  const saved = await readManifest(workDir);
  if (await sourceUnchanged(workDir, saved, current)) {
    if (saved && (saved.flow !== metadata.flow || saved.displayName !== metadata.displayName)) {
      await writeManifest(workDir, { ...saved, flow: "limpeza", ...metadata });
    }
    return {};
  }

  let staleDir: string | undefined;
  const entries = await readdir(workDir).catch(() => []);
  if (entries.length > 0) {
    staleDir = await freeStaleName(workDir, now());
    await rename(workDir, staleDir);
  }
  await mkdir(workDir, { recursive: true });
  const sample = await sourceSample(input, source.size).catch(() => undefined);
  await writeManifest(workDir, sample ? { ...current, ...metadata, sample } : { ...current, ...metadata });
  return staleDir ? { staleDir } : {};
}

export async function sourceMismatch(workDir: string, input: string, opts: { refreshManifest?: boolean } = {}): Promise<string | null> {
  const source = await stat(input).catch(() => null);
  if (!source) {
    return `não consegui ler o vídeo em ${input}: ele foi movido ou apagado depois que o app abriu. ` +
      "Nada foi gerado. Feche e abra o app de novo.";
  }
  const saved = await readManifest(workDir);
  if (await sourceUnchanged(workDir, saved, { path: input, size: source.size, mtimeMs: source.mtimeMs }, opts.refreshManifest ?? true)) return null;
  return `o vídeo ${basename(input)} mudou depois que o app abriu (tamanho ou data diferentes do que ` +
    "foi transcrito). Nada foi gerado. Feche e abra o app de novo para transcrever a versão nova.";
}

export async function archiveLegacyCleanupAudio(workDir: string, input: string): Promise<string | undefined> {
  const archive = join(workDir, ".decupa", "legacy-audio");
  const marker = join(archive, ".migrated");
  const absent = (error: NodeJS.ErrnoException): false => { if (error.code !== "ENOENT") throw error; return false; };
  return withStorageLock(join(workDir, ".decupa", "legacy-audio.lock"), async () => {
    if (await lstat(marker).then(() => true, absent)) return;
    await mkdir(join(archive, "out"), { recursive: true });
    let moved = false;
    for (const file of [
      "transcript.json", "triage-proxy.mp4", "keep.txt", "fillers.json", "fillers-notes.json",
      ".fillers-session-pending.json", "corte.edl", "corte.otio", "corte.mp4", "corte.srt",
      "out/speech_index.json", "out/speech_index.md", "out/visual_index.json",
      "out/triage.json", "out/triage.md", "out/triage_cache",
      "out/triage-proxy.mp4", "out/triage-proxy.source.sha256",
      "out/condense_plan.json", "out/condense_timeline.json", "out/condense_script.md",
      "out/condensed_transcript.json", "out/condense_redline.json",
      "out/.cleanup-plans",
    ]) {
      const path = join(workDir, file);
      if (resolve(path) === resolve(input)) continue;
      if (await rename(path, join(archive, file)).then(() => true, absent)) moved = true;
    }
    await writeFile(marker, "");
    if (moved) return archive;
  });
}
