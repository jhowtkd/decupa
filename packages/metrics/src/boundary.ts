export interface BoundaryError {
  n: number;
  p50Ms: number;
  p90Ms: number;
  maxMs: number;
  meanMs: number;
  unmatched: number;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  );
  return sorted[index]!;
}

export function boundaryError(opts: {
  predicted: number[];
  truth: number[];
  toleranceMs?: number;
}): BoundaryError {
  const toleranceMs = opts.toleranceMs ?? 500;
  const predicted = [...opts.predicted].sort((a, b) => a - b);

  const errors: number[] = [];
  let unmatched = 0;

  for (const target of opts.truth) {
    let best = Number.POSITIVE_INFINITY;
    for (const candidate of predicted) {
      const distance = Math.abs(candidate - target);
      if (distance < best) best = distance;
      if (candidate > target && distance > best) break;
    }
    if (best <= toleranceMs) errors.push(best);
    else unmatched++;
  }

  errors.sort((a, b) => a - b);
  const mean = errors.length === 0
    ? 0
    : errors.reduce((sum, e) => sum + e, 0) / errors.length;

  return {
    n: errors.length,
    p50Ms: percentile(errors, 0.5),
    p90Ms: percentile(errors, 0.9),
    maxMs: errors.length === 0 ? 0 : errors[errors.length - 1]!,
    meanMs: mean,
    unmatched,
  };
}
