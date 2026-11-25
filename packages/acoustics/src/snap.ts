import type { EnergyEnvelope } from "./envelope.ts";

export interface SnapResult {
  ms: number;
  movedByMs: number;
}

export function snapCut(opts: {
  envelope: EnergyEnvelope;
  targetMs: number;
  windowMs?: number;
}): SnapResult {
  const { envelope, targetMs } = opts;
  const windowMs = opts.windowMs ?? 120;
  const { hopMs, rms } = envelope;

  if (rms.length === 0) return { ms: targetMs, movedByMs: 0 };

  const targetFrame = Math.min(Math.max(0, Math.round(targetMs / hopMs)), rms.length - 1);
  const radius = Math.round(windowMs / hopMs);
  const lo = Math.max(0, targetFrame - radius);
  const hi = Math.min(rms.length - 1, targetFrame + radius);

  let bestFrame = Math.min(Math.max(targetFrame, lo), hi);
  let bestEnergy = rms[bestFrame]!;
  let bestDistance = Math.abs(bestFrame - targetFrame);

  for (let frame = lo; frame <= hi; frame++) {
    const energy = rms[frame]!;
    const distance = Math.abs(frame - targetFrame);
    if (energy < bestEnergy || (energy === bestEnergy && distance < bestDistance)) {
      bestFrame = frame;
      bestEnergy = energy;
      bestDistance = distance;
    }
  }

  const ms = bestFrame * hopMs;
  return { ms, movedByMs: ms - targetMs };
}
