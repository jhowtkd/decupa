import { randomUUID } from "node:crypto";
import { compileScenes } from "./scenes.ts";
import type { Assembly, Project, Scene, SourceRange, SpeechTake } from "./types.ts";
import { effectiveWords, invalidatePreview, normalizeRanges, overlaps, subtractRanges } from "./words.ts";

export type RhythmProfileId = "natural" | "direto";

export type RhythmProfile = {
  id: RhythmProfileId;
  name: string;
  description: string;
  minPauseSeconds: number;
  keepSeconds: number;
  edgeSeconds: number;
};

export const RHYTHM_PROFILES: Record<RhythmProfileId, RhythmProfile> = {
  natural: {
    id: "natural",
    name: "Natural",
    description: "mantém a respiração: pausas até 0,9s intactas; as maiores encolhem para ~0,45s",
    minPauseSeconds: 0.9,
    keepSeconds: 0.45,
    edgeSeconds: 0.08,
  },
  direto: {
    id: "direto",
    name: "Direto",
    description: "sem gordura: pausas acima de 0,35s encolhem para ~0,15s",
    minPauseSeconds: 0.35,
    keepSeconds: 0.15,
    edgeSeconds: 0.05,
  },
};

export function rhythmProfile(id: string): RhythmProfile {
  const profile = RHYTHM_PROFILES[id as RhythmProfileId];
  if (!profile) throw new Error(`perfil de ritmo desconhecido: ${id}`);
  return profile;
}

export type RhythmPause = SourceRange & {
  duration: number;
  keep: number;
  protectedPart: boolean;
};

export function rhythmPauses(
  project: Project,
  take: SpeechTake,
  profile: RhythmProfile,
): { pauses: RhythmPause[]; cuts: SourceRange[] } | null {
  const analysis = project.analyses.find((item) => item.sourceId === take.sourceId);
  if (analysis?.wordsStatus !== "ready") return null;
  const words = effectiveWords(project, take.sourceId)
    .filter((word) => word.start < take.end && word.end > take.start);
  const pauses: RhythmPause[] = [];
  const cuts: SourceRange[] = [];
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]!;
    const next = words[i]!;
    const gapStart = Math.max(take.start, prev.cutEnd ?? prev.end);
    const gapEnd = Math.min(take.end, next.cutStart ?? next.start);
    const duration = gapEnd - gapStart;
    if (duration <= 0.02) continue;
    if (duration <= profile.minPauseSeconds) {
      pauses.push({ start: gapStart, end: gapEnd, duration, keep: duration, protectedPart: false });
      continue;
    }
    const keep = Math.min(profile.keepSeconds, duration);
    const cut: SourceRange = {
      start: gapStart + profile.edgeSeconds + keep / 2,
      end: gapEnd - profile.edgeSeconds - keep / 2,
    };
    const allowed = subtractRanges([cut], take.protected);
    const applied = allowed.length && cut.start < cut.end ? allowed : [];
    if (!applied.length) {
      pauses.push({
        start: gapStart, end: gapEnd, duration, keep: duration,
        protectedPart: overlaps(cut, take.protected),
      });
      continue;
    }
    cuts.push(...applied);
    const kept = duration - applied.reduce((total, range) => total + (range.end - range.start), 0);
    pauses.push({
      start: gapStart,
      end: gapEnd,
      duration,
      keep: kept,
      protectedPart: applied.length !== 1
        || applied[0]!.start !== cut.start || applied[0]!.end !== cut.end,
    });
  }
  return { pauses, cuts: normalizeRanges(cuts) };
}

type RhythmTakePlan = {
  sceneId: string;
  takeId: string;
  sourceId: string;
  pauses: RhythmPause[];
  cuts: SourceRange[];
  removedSeconds: number;
};

export type RhythmProposal = {
  id: string;
  baseRevision: number;
  profileId: RhythmProfileId;
  takes: RhythmTakePlan[];
  unaligned: { takeId: string; sourceId: string }[];
  beforeSeconds: number;
  afterSeconds: number;
  sample: { sceneId: string; takeId: string; start: number; end: number } | null;
};

const rangesDuration = (ranges: SourceRange[]): number =>
  ranges.reduce((total, range) => total + (range.end - range.start), 0);

const SAMPLE_SECONDS = 15;

export function buildRhythmProposal(
  project: Project,
  profileId: RhythmProfileId,
  id = randomUUID(),
): RhythmProposal {
  const profile = rhythmProfile(profileId);
  const takes: RhythmTakePlan[] = [];
  const unaligned: RhythmProposal["unaligned"] = [];
  let beforeSeconds = 0;
  let afterSeconds = 0;
  let best: { sceneId: string; takeId: string; start: number; end: number; saved: number } | null = null;
  for (const scene of project.scenes) {
    for (const take of scene.takes) {
      const plan = rhythmPauses(project, take, profile);
      if (plan === null) {
        unaligned.push({ takeId: take.id, sourceId: take.sourceId });
        continue;
      }
      const base = subtractRanges(take.removed, take.rhythm?.removed ?? []);
      const afterRemoved = normalizeRanges([...base, ...plan.cuts]);
      beforeSeconds += take.end - take.start - rangesDuration(take.removed);
      afterSeconds += take.end - take.start - rangesDuration(afterRemoved);
      const saved = rangesDuration(plan.cuts);
      takes.push({
        sceneId: scene.id,
        takeId: take.id,
        sourceId: take.sourceId,
        pauses: plan.pauses,
        cuts: plan.cuts,
        removedSeconds: saved,
      });
      if (saved > 0 && (best === null || saved > best.saved)) {
        const first = plan.pauses.find((pause) => pause.keep < pause.duration);
        if (first) {
          const start = Math.max(take.start, first.start - 1);
          best = {
            sceneId: scene.id,
            takeId: take.id,
            start,
            end: Math.min(take.end, start + SAMPLE_SECONDS),
            saved,
          };
        }
      }
    }
  }
  return {
    id,
    baseRevision: project.revision,
    profileId,
    takes,
    unaligned,
    beforeSeconds,
    afterSeconds,
    sample: best ? { sceneId: best.sceneId, takeId: best.takeId, start: best.start, end: best.end } : null,
  };
}

export function applyRhythmProposal(project: Project, proposal: RhythmProposal): Project {
  if (proposal.baseRevision !== project.revision) {
    throw new Error(`proposta com revisão desatualizada: base ${proposal.baseRevision}, atual ${project.revision}`);
  }
  const profile = rhythmProfile(proposal.profileId);
  const updates: { sceneId: string; takeId: string; cuts: SourceRange[] }[] = [];
  for (const plan of proposal.takes) {
    updates.push({ sceneId: plan.sceneId, takeId: plan.takeId, cuts: plan.cuts });
  }
  const cut = applyRhythmCuts(project, updates, profile.id);
  if (cut === project) return project;
  const next = invalidatePreview(cut);
  return {
    ...next,
    assembly: {
      ...compileScenes(next, next.scenes),
      revision: next.revision,
      rhythmProfile: profile.id,
    },
  };
}

export function applyRhythmCuts(
  project: Project,
  updates: { sceneId: string; takeId: string; cuts: SourceRange[] }[],
  profileId: string,
): Project {
  let next = project;
  let touched = false;
  const byScene = new Map<string, Map<string, SpeechTake>>();
  for (const { sceneId, takeId, cuts } of updates) {
    const scene = next.scenes.find((item) => item.id === sceneId);
    const take = scene?.takes.find((item) => item.id === takeId);
    if (!scene || !take) continue;
    const base = subtractRanges(take.removed, take.rhythm?.removed ?? []);
    const allowed = subtractRanges(subtractRanges(cuts, take.protected), base);
    const removed = normalizeRanges([...base, ...allowed]);
    const same = removed.length === take.removed.length
      && removed.every((range, i) => range.start === take.removed[i]!.start && range.end === take.removed[i]!.end);
    const rhythmSame = take.rhythm?.profile === profileId
      && allowed.length === (take.rhythm?.removed.length ?? 0)
      && allowed.every((range, i) => range.start === take.rhythm!.removed[i]!.start && range.end === take.rhythm!.removed[i]!.end);
    if (same && rhythmSame) continue;
    touched = true;
    if (!byScene.has(sceneId)) byScene.set(sceneId, new Map());
    byScene.get(sceneId)!.set(takeId, {
      ...take,
      removed,
      rhythm: { profile: profileId, removed: normalizeRanges(allowed) },
    });
  }
  if (!touched) return project;
  return {
    ...next,
    scenes: next.scenes.map((scene) => {
      const changed = byScene.get(scene.id);
      if (!changed) return scene;
      return {
        ...scene,
        takes: scene.takes.map((take) => changed.get(take.id) ?? take),
      };
    }),
  };
}

export function rhythmSampleAssembly(
  project: Project,
  proposal: RhythmProposal,
  which: "antes" | "depois",
): Assembly | null {
  const sample = proposal.sample;
  if (!sample) return null;
  const scene = project.scenes.find((item) => item.id === sample.sceneId);
  const take = scene?.takes.find((item) => item.id === sample.takeId);
  if (!scene || !take) return null;
  const clip = (ranges: SourceRange[]): SourceRange[] => ranges
    .map((range) => ({
      start: Math.max(range.start, sample.start),
      end: Math.min(range.end, sample.end),
    }))
    .filter((range) => range.start < range.end);
  const removed = which === "depois"
    ? normalizeRanges([
      ...subtractRanges(take.removed, take.rhythm?.removed ?? []),
      ...(proposal.takes.find((plan) => plan.takeId === take.id)?.cuts ?? []),
    ])
    : take.removed;
  const excerptScene: Scene = {
    id: scene.id,
    objective: `amostra de ritmo (${which})`,
    rationale: "",
    speechIds: take.speechId ? [take.speechId] : [],
    takes: [{ ...take, start: sample.start, end: sample.end, removed: clip(removed) }],
    visualEvidenceIds: [],
    support: [],
    gaps: [],
  };
  return compileScenes(project, [excerptScene]);
}
