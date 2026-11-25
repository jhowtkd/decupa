import type { RawWord, Transcript, TranscriptToken } from "./types.ts";

export function tokenId(index: number): string {
  return `w_${String(index).padStart(6, "0")}`;
}

export function toTokens(words: RawWord[]): TranscriptToken[] {
  return words.map((word, index) => ({
    id: tokenId(index),
    text: word.text,
    startMs: Math.round(word.startMs),
    endMs: Math.round(word.endMs),
    confidence: word.confidence,
    sentenceIndex: word.sentenceIndex,
  }));
}

export function wordOnsets(transcript: Transcript): number[] {
  return [...new Set(transcript.tokens.map((token) => token.startMs))].sort(
    (a, b) => a - b,
  );
}

export function wordBoundaries(transcript: Transcript): number[] {
  const unique = new Set<number>();
  for (const token of transcript.tokens) {
    unique.add(token.startMs);
    unique.add(token.endMs);
  }
  return [...unique].sort((a, b) => a - b);
}
