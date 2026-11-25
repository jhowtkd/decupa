import type { Rate, Source, SourceTimecode } from "./types.ts";

const TIMECODE = /^(\d{1,2}):(\d{1,2}):(\d{1,2})([:;])(\d{1,2})$/;

export function nominalRate(rate: Rate | null): number | null {
  if (!rate) return null;
  const fps = rate.num / rate.den;
  for (const nominal of [30, 60]) {
    if (Math.abs(fps - nominal) / nominal < 0.0011) return nominal;
  }
  return Math.round(fps);
}

export function parseSourceTimecode(raw: string, rate: Rate | null): SourceTimecode {
  const dropFrame = raw.includes(";");
  const match = TIMECODE.exec(raw.trim());
  if (!match) return { raw, frames: null, dropFrame };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const frames = Number(match[5]);
  const nominal = nominalRate(rate);
  if (hours > 23 || minutes > 59 || seconds > 59 || nominal == null || !rate || frames >= nominal) {
    return { raw, frames: null, dropFrame };
  }
  if (dropFrame) {
    const fps = rate.num / rate.den;
    const isNtsc = nominal % 30 === 0 && Math.abs(fps * 1001 / 1000 - nominal) / nominal < 0.001;
    const droppedPerMinute = nominal / 30 * 2;
    const totalMinutes = hours * 60 + minutes;
    if (!isNtsc || (minutes % 10 !== 0 && seconds === 0 && frames < droppedPerMinute)) {
      return { raw, frames: null, dropFrame };
    }
    const real =
      (totalMinutes * 60 + seconds) * nominal + frames
      - droppedPerMinute * (totalMinutes - Math.floor(totalMinutes / 10));
    return { raw, frames: real, dropFrame };
  }
  return {
    raw,
    frames: (hours * 3600 + minutes * 60 + seconds) * nominal + frames,
    dropFrame,
  };
}

export function sourceMediaStartSeconds(
  source: Pick<Source, "fps"> & { timecode?: SourceTimecode | null },
): number | null {
  const timecode = source.timecode;
  if (!timecode || timecode.frames == null || !source.fps) return null;
  return timecode.frames / (source.fps.num / source.fps.den);
}
