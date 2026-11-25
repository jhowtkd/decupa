import type { SpeechIndex } from "./speech-index.ts";

export function keepListFrom(index: SpeechIndex, droppedIds: Set<string>): string {
  const kept = index.units.filter((u) => !droppedIds.has(u.id));
  if (kept.length === 0) {
    throw new Error("a triagem descartou todas as unidades — nenhuma unidade sobrou para o corte");
  }

  const ranges: string[] = [];
  let runStart = kept[0]!;
  let previous = kept[0]!;

  for (const unit of kept.slice(1)) {
    if (unit.index !== previous.index + 1) {
      ranges.push(runStart.id === previous.id ? runStart.id : `${runStart.id}-${previous.id}`);
      runStart = unit;
    }
    previous = unit;
  }
  ranges.push(runStart.id === previous.id ? runStart.id : `${runStart.id}-${previous.id}`);

  return ranges.join(" ");
}
