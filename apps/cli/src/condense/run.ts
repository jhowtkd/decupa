import { detectSilence } from "@decupa/acoustics";
import type { Interval } from "@decupa/core";
import { transcribe, type Transcript } from "@decupa/transcript";
import { writeCondenseTranscript } from "./prepare.ts";

type PrepTranscribeOptions = { input: string; language?: string; model?: string; audioTrack?: "first" };

export interface CondensePrepDeps {
  transcribe: (o: PrepTranscribeOptions) => Promise<Transcript>;
  detectSilence: (o: { input: string; thresholdDb: number; minDurationMs: number; audioTrack?: "first" }, transcript: Transcript) => Promise<Interval[]>;
}

export interface CondensePrepResult {
  segments: number;
  words: number;
  trimmedSeconds: number;
}

export async function runCondensePrep(
  opts: { input: string; out: string; language?: string; model?: string; trim?: boolean; audioTrack?: "first" },
  deps: CondensePrepDeps = { transcribe, detectSilence },
): Promise<CondensePrepResult> {
  const transcript = await deps.transcribe({
    input: opts.input,
    language: opts.language ?? "pt",
    model: opts.model,
    ...(opts.audioTrack ? { audioTrack: opts.audioTrack } : {}),
  });

  const silences = opts.trim === false
    ? undefined
    : await deps.detectSilence({ input: opts.input, thresholdDb: -35, minDurationMs: 150, audioTrack: opts.audioTrack }, transcript);

  const before = transcript.tokens.reduce((n, t) => n + (t.endMs - t.startMs), 0);
  const converted = await writeCondenseTranscript(transcript, opts.out, { silences });
  const after = converted.segments.reduce(
    (n, s) => n + s.words.reduce((m, w) => m + (w.end - w.start) * 1000, 0),
    0,
  );

  return {
    segments: converted.segments.length,
    words: converted.segments.reduce((n, s) => n + s.words.length, 0),
    trimmedSeconds: silences ? (before - after) / 1000 : 0,
  };
}
