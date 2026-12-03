import type { EnergyEnvelope } from "./envelope.ts";

export interface EnvelopeOffset {
  lagMs: number;
  correlation: number;
}

export function envelopeOffset(opts: {
  original: EnergyEnvelope;
  candidate: EnergyEnvelope;
  startFrame?: number;
  endFrame?: number;
  maxLagMs?: number;
}): EnvelopeOffset | null {
  const { original, candidate } = opts;
  const hopMs = original.hopMs;
  if (candidate.hopMs !== hopMs) throw new Error("envelopes com passos diferentes");
  const maxLag = Math.round((opts.maxLagMs ?? 500) / hopMs);
  const from = Math.max(opts.startFrame ?? 0, maxLag);
  const to = Math.min(opts.endFrame ?? original.rms.length, original.rms.length, candidate.rms.length - maxLag);
  const count = to - from;
  if (count < 2 * maxLag) return null;

  const power = (value: number): number => value * value;
  let originalMean = 0;
  for (let i = from; i < to; i++) originalMean += power(original.rms[i]!);
  originalMean /= count;
  let originalVariance = 0;
  for (let i = from; i < to; i++) originalVariance += power(power(original.rms[i]!) - originalMean);
  if (originalVariance <= Number.EPSILON) return null;

  let best: EnvelopeOffset | null = null;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let mean = 0;
    for (let i = from; i < to; i++) mean += power(candidate.rms[i + lag]!);
    mean /= count;
    let variance = 0;
    let covariance = 0;
    for (let i = from; i < to; i++) {
      const centered = power(candidate.rms[i + lag]!) - mean;
      variance += centered * centered;
      covariance += centered * (power(original.rms[i]!) - originalMean);
    }
    if (variance <= Number.EPSILON) continue;
    const correlation = covariance / Math.sqrt(variance * originalVariance);
    if (!best || correlation > best.correlation) best = { lagMs: lag * hopMs, correlation };
  }
  return best;
}
