import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import { trimTrailingSilence } from "@decupa/acoustics";
import type { Interval } from "@decupa/core";
import type { Transcript, TranscriptToken } from "@decupa/transcript";

export interface CondenseWord {
  text: string;
  start: number;
  end: number;
  id?: string;
  confidence?: number | null;
}

export interface CondenseSegment {
  start: number;
  end: number;
  text: string;
  words: CondenseWord[];
}

export interface CondenseTranscript {
  segments: CondenseSegment[];
}

export function toCondenseTranscript(
  transcript: Transcript,
  opts: { silences?: Interval[] } = {},
): CondenseTranscript {
  const bySentence = new Map<number, TranscriptToken[]>();
  for (const token of transcript.tokens) {
    const group = bySentence.get(token.sentenceIndex);
    if (group) group.push(token);
    else bySentence.set(token.sentenceIndex, [token]);
  }

  const segments: CondenseSegment[] = [...bySentence.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, tokens]) => {
      const ordered = [...tokens].sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
      const words: CondenseWord[] = ordered.map((t) => {
        const endMs = opts.silences
          ? trimTrailingSilence({ silences: opts.silences, startMs: t.startMs, endMs: t.endMs })
          : t.endMs;
        return { text: t.text, start: t.startMs / 1000, end: endMs / 1000, id: t.id, confidence: t.confidence };
      });
      return {
        start: words[0]!.start,
        end: words[words.length - 1]!.end,
        text: ordered.map((t) => t.text).join(" "),
        words,
      };
    });

  return { segments };
}

export async function writeCondenseTranscript(
  transcript: Transcript,
  outPath: string,
  opts: { silences?: Interval[] } = {},
): Promise<CondenseTranscript> {
  const converted = toCondenseTranscript(transcript, opts);
  const partial = `${outPath}.${process.pid}.${randomUUID()}.partial`;
  try {
    await writeFile(partial, `${JSON.stringify(converted, null, 2)}\n`, "utf8");
    await rename(partial, outPath);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
  return converted;
}
