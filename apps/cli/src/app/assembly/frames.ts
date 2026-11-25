import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Executor } from "../pipeline.ts";
import type { Source } from "./types.ts";

export type VisualWindow = { start: number; end: number; fetchStart: number };

export type VisualFrame = {
  sourceSecond: number;
  dataUrl: string;
};

export async function extractVisualFrames(
  source: Source,
  window: VisualWindow,
  exec: Executor,
  opts?: { signal?: AbortSignal },
): Promise<VisualFrame[]> {
  const tempDir = await mkdtemp(join(tmpdir(), "decupa-frames-"));
  try {
    const pattern = join(tempDir, "frame-%03d.jpg");
    const result = await exec.run({
      command: "ffmpeg",
      args: [
        "-n",
        "-threads", "2",
        "-ss", String(window.fetchStart), "-accurate_seek",
        "-i", source.path,
        "-t", String(window.end - window.fetchStart),
        "-vf", "fps=1,scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease",
        "-filter_threads", "1",
        "-an", "-q:v", "5", pattern,
      ],
      signal: opts?.signal,
    });
    if (result.code !== 0) {
      throw new Error(
        "extração de frames [" + window.fetchStart + ", " + window.end +
        ") falhou (código " + result.code + "): " +
        (result.stderr || result.stdout).trim().slice(0, 300),
      );
    }

    const names = (await readdir(tempDir))
      .filter((name) => /^frame-\d+\.jpg$/.test(name))
      .sort()
      .filter((_, index) => window.fetchStart + index < window.end);
    if (names.length === 0) {
      throw new Error(
        "extração de frames [" + window.fetchStart + ", " + window.end +
        ") não produziu frames",
      );
    }

    return await Promise.all(names.map(async (name, index) => ({
      sourceSecond: window.fetchStart + index,
      dataUrl: "data:image/jpeg;base64," +
        (await readFile(join(tempDir, name))).toString("base64"),
    })));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
