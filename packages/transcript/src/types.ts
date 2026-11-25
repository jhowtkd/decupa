export type TokenId = string;

export interface TranscriptToken {
  id: TokenId;
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
  sentenceIndex: number;
  cutStartMs?: number;
  cutEndMs?: number;
}

export interface Transcript {
  language: string;
  tokens: TranscriptToken[];
  unaligned?: string[];
}

export interface RawWord {
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | null;
  sentenceIndex: number;
}
