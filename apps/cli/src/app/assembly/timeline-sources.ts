import type { Assembly, Project } from "./types.ts";

export class TimelineSourceConflictError extends Error {}

export function timelineSourceConflict(assembly: Assembly, excluding?: ReadonlySet<string>): string | undefined {
  const sources = new Map(assembly.sources
    .filter(source => excluding ? excluding.has(source.id) : !source.included)
    .map(source => [source.id, source.name]));
  if (!sources.size) return;
  for (const track of assembly.tracks) {
    for (const clip of track.clips) {
      const name = sources.get(clip.sourceId);
      if (name === undefined) continue;
      return excluding
        ? `O material “${name}” está em uso na pista ${track.name}. Retire seus clipes da timeline antes de deixá-lo fora da montagem.`
        : `O material excluído “${name}” ainda está na pista ${track.name}. Retire seus clipes da timeline ou inclua o material novamente.`;
    }
  }
}

export function assertTimelineSources(assembly: Assembly, excluding?: ReadonlySet<string>): void {
  const conflict = timelineSourceConflict(assembly, excluding);
  if (conflict) throw new TimelineSourceConflictError(conflict);
}

export function assertProjectOutput(project: Project, revision = project.revision): void {
  const blocked = project.blockedOutputRevisions?.[revision];
  if (blocked) throw new TimelineSourceConflictError(revision === project.revision ? blocked
    : `A saída da v${revision} foi bloqueada por material excluído na timeline. Gere e aprove a prévia da montagem atual.`);
  if (revision === project.revision) assertTimelineSources(project.assembly);
}
