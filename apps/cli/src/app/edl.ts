export interface EdlClip {
  start: number;
  end: number;
}

function framesToDropFrameTimecode(frameNumber: number): string {
  const FRAMES_PER_MINUTE = 1798;
  const FRAMES_PER_10_MINUTES = 17982;
  let frames = frameNumber;
  if (frames < 0) frames = 0;
  const d = Math.floor(frames / FRAMES_PER_10_MINUTES);
  const m = frames % FRAMES_PER_10_MINUTES;
  if (m > 1) {
    frames += 18 * d + 2 * Math.floor((m - 2) / FRAMES_PER_MINUTE);
  } else {
    frames += 18 * d;
  }
  const f = frames % 30;
  const s = Math.floor(frames / 30) % 60;
  const min = Math.floor(Math.floor(frames / 30) / 60) % 60;
  const h = Math.floor(Math.floor(Math.floor(frames / 30) / 60) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(min)}:${pad(s)};${pad(f)}`;
}

export function timecode(seconds: number, fps: number, dropFrame = false): string {
  return framesTimecode(Math.round(seconds * fps), fps, dropFrame);
}

function framesTimecode(totalFrames: number, fps: number, dropFrame: boolean): string {
  if (dropFrame) return framesToDropFrameTimecode(totalFrames);
  const frame = totalFrames % fps;
  const whole = Math.floor(totalFrames / fps);
  const parts = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60, frame];
  return parts.map((n) => String(n).padStart(2, "0")).join(":");
}

export function buildEdl(opts: {
  clips: EdlClip[];
  fps: number;
  title: string;
  sourceName?: string;
  sourceStartFrames?: number;
}): string {
  const { clips, fps, title } = opts;
  const sourceName = opts.sourceName ?? title;
  if (clips.length === 0) throw new Error("nenhum clipe para exportar");

  const isDropFrame = Math.abs(fps - 29.97) < 0.01;
  if (!Number.isInteger(fps) && !isDropFrame) {
    throw new Error(
      `frame rate ${fps} não é suportado no EDL. Suportados: fps inteiro (non-drop-frame) ` +
      "ou 29.97 (drop-frame); para outros fracionários utilize exportação OTIO.",
    );
  }

  const lines = [
    `TITLE: ${title}`,
    isDropFrame ? "FCM: DROP FRAME" : "FCM: NON-DROP FRAME",
    "",
  ];
  let recordFrames = 0;
  const sourceStart = opts.sourceStartFrames ?? 0;

  clips.forEach((clip, i) => {
    const sourceIn = Math.round(clip.start * fps);
    const sourceOut = Math.round(clip.end * fps);
    const durationFrames = sourceOut - sourceIn;
    const recordIn = recordFrames / fps;
    const recordOut = (recordFrames + durationFrames) / fps;
    lines.push(
      `${String(i + 1).padStart(3, "0")}  AX       V     C        ` +
      `${framesTimecode(sourceStart + sourceIn, fps, isDropFrame)} ` +
      `${framesTimecode(sourceStart + sourceOut, fps, isDropFrame)} ` +
      `${timecode(recordIn, fps, isDropFrame)} ${timecode(recordOut, fps, isDropFrame)}`,
    );
    lines.push(`* FROM CLIP NAME: ${sourceName}`);
    recordFrames += durationFrames;
  });

  return `${lines.join("\n")}\n`;
}
