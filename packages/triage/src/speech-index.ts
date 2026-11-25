export interface IndexWord { text: string; start: number; end: number }

export interface IndexUnit {
  id: string;
  index: number;
  start: number;
  end: number;
  duration: number;
  text: string;
  hasTerminalPunct: boolean;
  isQuestion: boolean;
  words?: IndexWord[];
  opensWithConnective?: string | null;
  nearDuplicateOf: string | null;
  similarity: number | null;
  wordCount: number;
  cps: number;
  leadGap: number;
  speaker: string | null;
  disfluency: { hard: unknown[]; soft: unknown[]; stutter: unknown[] };
}

export interface TopicRun {
  keyword: string;
  unitIds: string[];
}

export interface TrimCandidate {
  id: string;
  seconds: number;
  text: string;
  reasons: string[];
}

export interface SpeechIndex {
  transcriptSha256?: string | null;
  units: IndexUnit[];
  topicRuns: TopicRun[];
  trimCandidates: TrimCandidate[];
  losslessFloorSeconds: number;
  sourceDurationSeconds: number;
}

function num(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`speech_index.json: campo ${field} veio "${String(value)}" e não é número`);
  }
  return n;
}

export function parseSpeechIndex(raw: unknown): SpeechIndex {
  const root = raw as Record<string, unknown>;
  const rawUnits = root?.units;
  if (!Array.isArray(rawUnits)) {
    throw new Error("speech_index.json sem `units` — rode `condense.py index` antes da triagem");
  }
  const units: IndexUnit[] = rawUnits
    .map((u: Record<string, unknown>) => ({
      id: String(u.id),
      index: num(u.index, "index"),
      start: num(u.start, "start"),
      end: num(u.end, "end"),
      duration: num(u.duration, "duration"),
      text: String(u.text ?? ""),
      hasTerminalPunct: Boolean(u.has_terminal_punct),
      isQuestion: Boolean(u.is_question),
      words: Array.isArray(u.words) ? u.words.map((w: Record<string, unknown>) => ({
        text: String(w.text ?? ""), start: num(w.start, "words.start"), end: num(w.end, "words.end"),
      })) : [],
      opensWithConnective: u.opens_with_connective == null ? null : String(u.opens_with_connective),
      nearDuplicateOf: u.near_duplicate_of == null || u.near_duplicate_of === ""
        ? null
        : String(u.near_duplicate_of),
      similarity: u.similarity == null || u.similarity === "" ? null : num(u.similarity, "similarity"),
      wordCount: num(u.word_count ?? 0, "word_count"),
      cps: num(u.cps ?? 0, "cps"),
      leadGap: num(u.lead_gap ?? 0, "lead_gap"),
      speaker: u.speaker == null || u.speaker === "" ? null : String(u.speaker),
      disfluency: parseDisfluency(u.disfluency),
    }))
    .sort((a, b) => a.index - b.index);

  const rawRuns = Array.isArray(root.topic_runs) ? root.topic_runs : [];
  const topicRuns: TopicRun[] = rawRuns.map((r: Record<string, unknown>) => ({
    keyword: String(r.keyword),
    unitIds: (r.unit_ids as string[] | undefined ?? []).map(String),
  }));

  const rawTrim = Array.isArray(root.trim_candidates) ? root.trim_candidates : [];
  const trimCandidates: TrimCandidate[] = rawTrim.map((t: Record<string, unknown>) => ({
    id: String(t.id),
    seconds: Number(t.seconds ?? 0),
    text: String(t.text ?? ""),
    reasons: Array.isArray(t.reasons) ? t.reasons.map(String) : [],
  }));

  const budget = (root.budget ?? {}) as Record<string, unknown>;
  return {
    transcriptSha256: root.transcript_sha256 == null ? null : String(root.transcript_sha256),
    units,
    topicRuns,
    trimCandidates,
    losslessFloorSeconds: Number(budget.lossless_floor_seconds ?? 0),
    sourceDurationSeconds: Number(root.source_duration ?? 0),
  };
}

function parseDisfluency(raw: unknown): IndexUnit["disfluency"] {
  const d = (raw ?? {}) as Record<string, unknown>;
  const spans = (value: unknown, kind: string): unknown[] => Array.isArray(value) ? value.map(span => {
    if (!span || typeof span !== "object") return span;
    const s = span as Record<string, unknown>;
    return { ...s, start: num(s.start, `disfluency.${kind}.start`), end: num(s.end, `disfluency.${kind}.end`),
      ...(s.char_start === undefined ? {} : { char_start: num(s.char_start, `disfluency.${kind}.char_start`) }),
      ...(s.char_end === undefined ? {} : { char_end: num(s.char_end, `disfluency.${kind}.char_end`) }) };
  }) : [];
  return {
    hard: spans(d.hard, "hard"),
    soft: spans(d.soft, "soft"),
    stutter: spans(d.stutter, "stutter"),
  };
}

export function looksLikeDeadAir(reasons: string[]): boolean {
  return reasons.some((r) => /very slow|almost no content|dead air/i.test(r));
}

export function unitByIdOrThrow(index: SpeechIndex, id: string): IndexUnit {
  const found = index.units.find((u) => u.id === id);
  if (!found) throw new Error(`unidade ${id} não existe no índice`);
  return found;
}

export function unitsById(index: SpeechIndex): Map<string, IndexUnit> {
  return new Map(index.units.map((u) => [u.id, u] as const));
}

export function topicSpan(index: SpeechIndex): { first: number; last: number } | null {
  const byId = unitsById(index);
  const indices: number[] = [];
  for (const run of index.topicRuns) {
    for (const id of run.unitIds) {
      const unit = byId.get(id);
      if (unit) indices.push(unit.index);
    }
  }
  if (indices.length === 0) return null;
  return { first: Math.min(...indices), last: Math.max(...indices) };
}
