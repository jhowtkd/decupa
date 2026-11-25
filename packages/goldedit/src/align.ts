import { mergeIntervals, type Interval } from "@decupa/core";
import { DEFAULT_SAMPLE_RATE, readPcm } from "@decupa/media";
import { ncc } from "./ncc.ts";

export interface AlignOptions {
  raw: Int16Array;
  edited: Int16Array;
  sampleRate?: number;
  windowMs?: number;
  hopMs?: number;
  maxLookaheadMs?: number;
  minGapMs?: number;
  searchStepSamples?: number;
}

export function alignEdited(opts: AlignOptions): Interval[] {
  const sampleRate = opts.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const windowMs = opts.windowMs ?? 200;
  const hopMs = opts.hopMs ?? 50;
  const maxLookaheadMs = opts.maxLookaheadMs ?? 30_000;
  const minGapMs = opts.minGapMs ?? 120;
  const searchStep = opts.searchStepSamples ?? 8;

  const { raw, edited } = opts;
  const window = Math.round((windowMs * sampleRate) / 1000);
  const hop = Math.round((hopMs * sampleRate) / 1000);
  const lookahead = Math.round((maxLookaheadMs * sampleRate) / 1000);
  const biasCorrectionMs = Math.round(windowMs / 2);
  const toMs = (samples: number) => Math.round((samples * 1000) / sampleRate);

  const gaps: Interval[] = [];
  let cursor = 0;
  let rawEnd: number | undefined;
  let editedEnd = 0;

  for (let editedStart = 0; editedStart + window <= edited.length; editedStart += hop) {
    const searchEnd = Math.min(cursor + lookahead, raw.length - window);
    if (searchEnd < cursor) break;

    let best = cursor;
    let bestScore = -2;

    for (let offset = cursor; offset <= searchEnd; offset += searchStep) {
      const score = ncc(edited, editedStart, raw, offset, window);
      if (score > bestScore) {
        bestScore = score;
        best = offset;
      }
    }

    const refineLo = Math.max(cursor, best - searchStep);
    const refineHi = Math.min(searchEnd, best + searchStep);
    for (let offset = refineLo; offset <= refineHi; offset++) {
      const score = ncc(edited, editedStart, raw, offset, window);
      if (score > bestScore) {
        bestScore = score;
        best = offset;
      }
    }

    if (best > cursor) {
      const bias = editedStart === 0 ? 0 : biasCorrectionMs;
      gaps.push({
        startMs: toMs(cursor) + bias,
        endMs: toMs(best) + bias,
      });
    }
    cursor = best + hop;
    rawEnd = best + window;
    editedEnd = editedStart + window;
  }

  if (rawEnd !== undefined) {
    const tailStart = rawEnd + (edited.length - editedEnd);
    if (tailStart < raw.length) {
      gaps.push({ startMs: toMs(tailStart), endMs: toMs(raw.length) });
    }
  }

  return mergeIntervals(gaps, hopMs).filter(
    (gap) => gap.endMs - gap.startMs >= minGapMs,
  );
}

export async function alignEditedFiles(
  opts: { rawPath: string; editedPath: string } & Omit<AlignOptions, "raw" | "edited">,
): Promise<Interval[]> {
  const { rawPath, editedPath, ...rest } = opts;
  const sampleRate = rest.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const [raw, edited] = await Promise.all([
    readPcm({ input: rawPath, sampleRate }),
    readPcm({ input: editedPath, sampleRate }),
  ]);
  return alignEdited({ raw, edited, ...rest });
}
