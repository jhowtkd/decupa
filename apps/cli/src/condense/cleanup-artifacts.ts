import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, readlink, realpath, rename, rm, stat, symlink } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

const files = ["condense_plan.json", "condensed_transcript.json", "condense_timeline.json", "condense_script.md", "condense_redline.json"];
const sessionFiles = ["keep.txt", "fillers.json"];
const rootName = ".cleanup-plans";
const absent = (error: NodeJS.ErrnoException): undefined => {
  if (error.code !== "ENOENT") throw error;
};
const linkUnavailable = new Set(["EPERM", "EXDEV", "ENOTSUP", "EMLINK", "EACCES"]);

export async function snapshotCleanupFile(source: string, target: string): Promise<void> {
  try {
    const path = await realpath(source);
    try { await link(path, target); }
    catch (error) {
      if (!linkUnavailable.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await copyFile(path, target);
    }
  } catch (error) { absent(error as NodeJS.ErrnoException); }
}

export async function readCleanupGeneration<T>(workDir: string, read: (generation?: string) => Promise<T>): Promise<T> {
  const root = join(workDir, "out", rootName);
  const current = join(root, "current");
  let generation = await readlink(current).catch(absent);
  for (;;) {
    try {
      return await read(generation === undefined ? undefined : join(root, generation));
    } catch (error) {
      absent(error as NodeJS.ErrnoException);
      const next = await readlink(current).catch(absent);
      if (next === generation) throw error;
      generation = next;
    }
  }
}

export function readCleanupArtifact<T>(path: string, read: (path: string) => Promise<T>): Promise<T> {
  return readCleanupGeneration(dirname(dirname(path)), generation =>
    read(generation === undefined ? path : join(generation, "out", basename(path))));
}

export async function cleanupSessionDir(workDir: string, generation?: string): Promise<string> {
  if (generation === undefined) return workDir;
  const session = join(generation, "session");
  if (await stat(session).catch(absent)) return session;
  await stat(generation);
  return workDir;
}

async function snapshotLegacySession(workDir: string, target: string): Promise<void> {
  await mkdir(target);
  for (const name of sessionFiles) await snapshotCleanupFile(join(workDir, name), join(target, name));
}

export async function stageCleanupArtifacts(workDir: string) {
  workDir = resolve(workDir);
  const out = join(workDir, "out");
  const root = join(out, rootName);
  await mkdir(root, { recursive: true });
  const staged = await mkdtemp(join(root, "generation-"));
  const stagedOut = join(staged, "out");
  await mkdir(stagedOut).catch(async error => {
    await rm(staged, { recursive: true, force: true }).catch(() => {});
    throw error;
  });
  const current = join(root, "current");
  const pending = join(staged, ".current");
  let published = false;
  let previous: string | undefined;

  const alias = async (path: string, target: string): Promise<void> => {
    const linkTarget = relative(dirname(path), target);
    const existing = await readlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EINVAL" && error.code !== "ENOENT") throw error;
    });
    if (existing !== linkTarget) {
      const temp = join(dirname(path), `.${basename(path)}-${randomUUID()}`);
      await symlink(linkTarget, temp);
      try { await rename(temp, path); }
      catch (error) {
        await rm(temp, { force: true }).catch(() => {});
        throw error;
      }
    }
  };

  return {
    dir: stagedOut,
    sessionDir: join(staged, "session"),
    prepare: async (): Promise<void> => {
      previous = await readlink(current).catch(absent);
      if (!previous) {
        const legacy = await mkdtemp(join(root, "legacy-"));
        const legacyOut = join(legacy, "out");
        try {
          await mkdir(legacyOut);
          await Promise.all(files.map(name => copyFile(join(out, name), join(legacyOut, name)).catch(absent)));
          await snapshotLegacySession(workDir, join(legacy, "session"));
          await symlink(basename(legacy), current);
        } catch (error) {
          await rm(legacy, { recursive: true, force: true }).catch(() => {});
          throw error;
        }
        previous = basename(legacy);
      } else if (await cleanupSessionDir(workDir, join(root, previous)) === workDir) {
        const legacySession = join(staged, ".legacy-session");
        await snapshotLegacySession(workDir, legacySession);
        await rename(legacySession, join(root, previous, "session"));
      }
      for (const name of files) await alias(join(out, name), join(current, "out", name));
      for (const name of sessionFiles) await alias(join(workDir, name), join(current, "session", name));
      await symlink(basename(staged), pending);
    },
    publish: (): void => {
      renameSync(pending, current);
      published = true;
    },
    close: async (): Promise<void> => {
      if (published && (!previous || !/^(generation|legacy)-[A-Za-z0-9]+$/.test(previous))) return;
      await rm(published ? join(root, previous!) : staged, { recursive: true, force: true }).catch(() => {});
    },
  };
}
