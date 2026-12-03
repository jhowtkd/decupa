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
  interpolate?: boolean;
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

  const correlations = new Float64Array(2 * maxLag + 1).fill(Number.NEGATIVE_INFINITY);
  let best = -1;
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
    const index = lag + maxLag;
    correlations[index] = covariance / Math.sqrt(variance * originalVariance);
    if (best < 0 || correlations[index]! > correlations[best]!) best = index;
  }
  if (best < 0) return null;

  const peak = correlations[best]!;
  if (!opts.interpolate) return { lagMs: (best - maxLag) * hopMs, correlation: peak };
  const before = correlations[best - 1] ?? Number.NEGATIVE_INFINITY;
  const after = correlations[best + 1] ?? Number.NEGATIVE_INFINITY;
  const curvature = before - 2 * peak + after;
  const fraction = Number.isFinite(curvature) && curvature < 0 ? (0.5 * (before - after)) / curvature : 0;
  return { lagMs: (best - maxLag + fraction) * hopMs, correlation: peak };
}

export function smoothEnvelope(envelope: EnergyEnvelope, windowMs: number): EnergyEnvelope {
  const taps = Math.max(1, Math.round(windowMs / envelope.hopMs));
  const weights = Float64Array.from({ length: taps }, (_, tap) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (tap + 1)) / (taps + 1)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const rms = new Float32Array(envelope.rms.length);
  for (let frame = 0; frame < rms.length; frame++) {
    let power = 0;
    for (let tap = 0; tap < taps && frame + tap < rms.length; tap++) power += weights[tap]! * envelope.rms[frame + tap]! ** 2;
    rms[frame] = Math.sqrt(power / total);
  }
  return { hopMs: envelope.hopMs, rms };
}
