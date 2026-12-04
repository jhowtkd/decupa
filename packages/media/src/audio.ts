import { execFile, type ExecFileException } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export const DEFAULT_SAMPLE_RATE = 16_000;

export function extractAudioArgs(opts: {
  input: string;
  output: string;
  sampleRate?: number;
  startSeconds?: number;
  durationSeconds?: number;
  audioTrack?: "first";
  codec?: "flac";
}): string[] {
  const sampleRate = opts.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const args = ["-v", "error", "-y", "-i", opts.input];
  if (opts.startSeconds !== undefined) args.push("-ss", String(opts.startSeconds));
  if (opts.durationSeconds !== undefined) args.push("-t", String(opts.durationSeconds));
  args.push(
    ...(opts.audioTrack === "first" ? ["-map", "0:a:0"] : []),
    "-vn",
    "-ar", String(sampleRate),
    "-ac", "1",
    "-c:a", opts.codec ?? "pcm_s16le",
    opts.output,
  );
  return args;
}

export async function extractAudio(opts: {
  input: string;
  output: string;
  sampleRate?: number;
  startSeconds?: number;
  durationSeconds?: number;
  audioTrack?: "first";
  codec?: "flac";
}): Promise<void> {
  try {
    await run("ffmpeg", extractAudioArgs(opts));
  } catch (cause) {
    throw new Error(`extração de áudio falhou em ${opts.input}`, { cause });
  }
}

export async function readPcm(opts: {
  input: string;
  sampleRate?: number;
}): Promise<Int16Array> {
  const sampleRate = opts.sampleRate ?? DEFAULT_SAMPLE_RATE;
  let stdout: Buffer;
  try {
    ({ stdout } = await run("ffmpeg", [
      "-v", "error",
      "-i", opts.input,
      "-vn",
      "-f", "s16le",
      "-acodec", "pcm_s16le",
      "-ar", String(sampleRate),
      "-ac", "1",
      "-",
    ], { encoding: "buffer", maxBuffer: 1024 * 1024 * 1024 }));
  } catch (cause) {
    throw new Error(`leitura de PCM falhou em ${opts.input}`, { cause });
  }

  const usableBytes = stdout.byteLength - (stdout.byteLength % 2);
  return new Int16Array(
    stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + usableBytes),
  );
}

export async function canDecodeAudio(input: string, signal?: AbortSignal): Promise<boolean> {
  await access(input, constants.R_OK);
  try {
    await run("ffmpeg", ["-v", "error", "-xerror", "-i", input, "-map", "0:a:0", "-f", "null", "-"], { signal });
    return true;
  } catch (error) {
    if (typeof (error as ExecFileException).code !== "number") throw error;
    return false;
  }
}
