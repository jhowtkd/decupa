import { renameSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readlink, rename, rm, symlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const files = ["condense_plan.json", "condensed_transcript.json", "condense_timeline.json", "condense_script.md", "condense_redline.json"];
const rootName = ".cleanup-plans";
const absent = (error: NodeJS.ErrnoException): undefined => {
  if (error.code !== "ENOENT") throw error;
};

export async function readCleanupArtifact<T>(path: string, read: (path: string) => Promise<T>): Promise<T> {
  const current = join(dirname(path), rootName, "current");
  let attempted: string | undefined;
  for (;;) {
    try {
      return await read(path);
    } catch (error) {
      absent(error as NodeJS.ErrnoException);
      const generation = await readlink(current).catch(absent);
      if (!generation || generation === attempted) throw error;
      attempted = generation;
    }
  }
}

export async function stageCleanupArtifacts(workDir: string) {
  const out = resolve(workDir, "out");
  const root = join(out, rootName);
  await mkdir(root, { recursive: true });
  const staged = await mkdtemp(join(root, "generation-"));
  const stagedOut = join(staged, "out");
  await mkdir(stagedOut);
  const current = join(root, "current");
  const pending = join(staged, ".current");
  let published = false;
  let previous: string | undefined;

  return {
    dir: stagedOut,
    prepare: async (): Promise<void> => {
      previous = await readlink(current).catch(absent);
      if (!previous) {
        const legacy = await mkdtemp(join(root, "legacy-"));
        const legacyOut = join(legacy, "out");
        await mkdir(legacyOut);
        await Promise.all(files.map(name => copyFile(join(out, name), join(legacyOut, name)).catch(absent)));
        previous = basename(legacy);
        await symlink(previous, current);
      }
      for (const name of files) {
        const path = join(out, name);
        const target = join(rootName, "current", "out", name);
        const existing = await readlink(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EINVAL" && error.code !== "ENOENT") throw error;
        });
        if (existing !== target) {
          const link = join(staged, `.${name}`);
          await symlink(target, link);
          await rename(link, path);
        }
      }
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
