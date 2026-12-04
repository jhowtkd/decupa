import { execFile } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "generated");

export const TRUTH = {
  toneGapSilence: { startMs: 1000, endMs: 1600 },
  toneGapDurationMs: 2600,
  clipDurationMs: 3000,
  removed: [
    { startMs: 1200, endMs: 2000 },
    { startMs: 3500, endMs: 4100 },
  ],
} as const;

export const NOISY_SPEECH = [[0.4, 1.1], [1.22, 1.9], [2.6, 3.3], [3.42, 4.2], [5, 5.8], [5.95, 6.7], [7.6, 8.4]] as const;

const exists = (p: string) => access(p).then(() => true, () => false);
const ff = (args: string[]) => run("ffmpeg", ["-v", "error", "-y", ...args]);

export default async function setup(): Promise<void> {
  await mkdir(FIXTURES, { recursive: true });

  const clip = join(FIXTURES, "clip.mp4");
  if (!(await exists(clip))) {
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
      clip,
    ]);
  }

  const toneGap = join(FIXTURES, "tone-gap.wav");
  if (!(await exists(toneGap))) {
    await ff([
      "-f", "lavfi", "-i",
      "aevalsrc=exprs='if(between(t,1,1.6),0,0.4*sin(2*PI*440*t))':s=16000:d=2.6",
      "-ac", "1", "-c:a", "pcm_s16le", toneGap,
    ]);
  }

  const raw = join(FIXTURES, "raw.wav");
  if (!(await exists(raw))) {
    await ff([
      "-f", "lavfi", "-i",
      "aevalsrc=exprs='0.35*sin(2*PI*(200+120*t)*t)+0.15*sin(2*PI*(1100-90*t)*t)':s=16000:d=6.0",
      "-ac", "1", "-c:a", "pcm_s16le", raw,
    ]);
  }

  const edited = join(FIXTURES, "edited.wav");
  if (!(await exists(edited))) {
    await ff([
      "-i", raw, "-filter_complex",
      "[0]atrim=0:1.2,asetpts=N/SR/TB[a];" +
      "[0]atrim=2.0:3.5,asetpts=N/SR/TB[b];" +
      "[0]atrim=4.1:6.0,asetpts=N/SR/TB[c];" +
      "[a][b][c]concat=n=3:v=0:a=1",
      "-c:a", "pcm_s16le", edited,
    ]);
  }

  const tc25 = join(FIXTURES, "tc-1h-25.mov");
  if (!(await exists(tc25))) {
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-timecode", "01:00:00:00", "-c:v", "mpeg4", "-c:a", "aac", tc25,
    ]);
  }
  const tcDf = join(FIXTURES, "tc-1h-2997df.mov");
  if (!(await exists(tcDf))) {
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30000/1001:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-timecode", "01:00:00;00", "-c:v", "mpeg4", "-c:a", "aac", tcDf,
    ]);
  }

  const vertical = join(FIXTURES, "vertical-360x640.mov");
  if (!(await exists(vertical))) {
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=360x640:rate=25:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "mpeg4", "-c:a", "aac", vertical,
    ]);
  }
  const rotated = join(FIXTURES, "rotated-90.mov");
  if (!(await exists(rotated))) {
    const src = rotated + ".src.mov";
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "mpeg4", "-c:a", "aac", src,
    ]);
    await ff(["-display_rotation:v:0", "90", "-i", src, "-map", "0", "-c", "copy", rotated]);
    await rm(src);
  }

  const noisyVideo = join(FIXTURES, "noisy-speech.mov");
  if (!(await exists(noisyVideo))) {
    const voice = join(FIXTURES, "noisy-speech-voice.wav");
    const noise = join(FIXTURES, "noisy-speech-noise.wav");
    const noisy = join(FIXTURES, "noisy-speech.wav");
    const gate = NOISY_SPEECH.map(([start, end]) => `between(t,${start},${end})`).join("+");
    await ff(["-f", "lavfi", "-i", `aevalsrc=exprs='0.45*sin(2*PI*190*t)*(${gate})':s=16000:d=9`, "-c:a", "pcm_s16le", voice]);
    await ff([
      "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.25:seed=7:r=16000:d=9",
      "-f", "lavfi", "-i", "sine=frequency=110:sample_rate=16000:duration=9",
      "-filter_complex", "[1]volume=0.4[hum];[0][hum]amix=inputs=2:normalize=0", "-ac", "1", "-c:a", "pcm_s16le", noise,
    ]);
    await ff(["-i", voice, "-i", noise, "-filter_complex", "amix=inputs=2:normalize=0", "-c:a", "pcm_s16le", noisy]);
    await ff(["-i", voice, "-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", join(FIXTURES, "noisy-speech-voice.mp3")]);
    await ff([
      "-f", "lavfi", "-i", "testsrc=size=160x90:rate=25:duration=9", "-i", noisy,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest", noisyVideo,
    ]);
  }
}
