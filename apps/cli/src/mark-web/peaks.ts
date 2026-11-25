const INT16_MAX = 32_768;

export interface Peaks {
  bucketsPerSecond: number;
  min: Float32Array;
  max: Float32Array;
}

export function computePeaks(
  pcm: Int16Array,
  opts: { sampleRate: number; bucketsPerSecond: number },
): Peaks {
  const { sampleRate, bucketsPerSecond } = opts;
  const bucketSize = Math.max(1, Math.round(sampleRate / bucketsPerSecond));
  const bucketCount = Math.floor(pcm.length / bucketSize);

  const min = new Float32Array(bucketCount);
  const max = new Float32Array(bucketCount);

  for (let bucket = 0; bucket < bucketCount; bucket++) {
    const start = bucket * bucketSize;
    let lo = 0;
    let hi = 0;
    for (let i = start; i < start + bucketSize; i++) {
      const sample = pcm[i]!;
      if (sample < lo) lo = sample;
      if (sample > hi) hi = sample;
    }
    min[bucket] = lo / INT16_MAX;
    max[bucket] = hi / INT16_MAX;
  }

  return { bucketsPerSecond, min, max };
}
