import type { Interval } from "@decupa/core";

export function trimTrailingSilence(opts: {
  silences: Interval[];
  startMs: number;
  endMs: number;
  minDurationMs?: number;
  tailMs?: number;
}): number {
  const { silences, startMs, endMs } = opts;
  const minDurationMs = opts.minDurationMs ?? 120;
  const tailMs = opts.tailMs ?? 60;

  if (endMs <= startMs || silences.length === 0) return endMs;

  for (const silence of silences) {
    if (silence.startMs <= startMs) continue;
    if (silence.startMs >= endMs) break;

    const trimmed = silence.startMs + tailMs;
    const floor = startMs + minDurationMs;
    return Math.round(Math.min(endMs, Math.max(trimmed, floor)));
  }

  return endMs;
}
