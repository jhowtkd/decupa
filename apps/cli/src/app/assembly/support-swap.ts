import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { brollCandidates, candidateSupport, type BrollCandidate } from "./broll.ts";
import { compileScenes, visualCatalog } from "./scenes.ts";
import type { Project, Scene } from "./types.ts";
import { replaceSceneSupport } from "./words.ts";

export type SwapCandidate = BrollCandidate & {
  fullCoverage: boolean;
};

export type CurrentSupport = {
  visualId: string;
  sourceId: string;
  sourceName: string | null;
  sourceStart: number;
  sourceEnd: number;
  offsetFrames: number;
  durationFrames: number;
  evidence: string;
};

export type SupportSwapProposal = {
  id: string;
  baseRevision: number;
  scope: { sceneId: string; supportIndex: number };
  request: string;
  current: CurrentSupport;
  candidates: SwapCandidate[];
  gap: string | null;
};

export class SupportSwapCandidateChangedError extends Error {
  constructor() {
    super("a opção de apoio mudou; abra a troca novamente");
  }
}

function currentSupport(project: Project, scene: Scene, index: number): CurrentSupport {
  const entry = scene.support[index];
  if (!entry) throw new Error(`apoio ${index} inexistente na cena ${scene.id}`);
  const span = visualCatalog(project).get(entry.visualId);
  if (!span) throw new Error(`apoio ${entry.visualId} sem evidência na análise`);
  const source = project.assembly.sources.find((item) => item.id === span.sourceId);
  return {
    visualId: entry.visualId,
    sourceId: span.sourceId,
    sourceName: source?.name ?? null,
    sourceStart: span.start,
    sourceEnd: span.end,
    offsetFrames: entry.offsetFrames,
    durationFrames: entry.durationFrames,
    evidence: span.text,
  };
}

export function buildSupportSwapProposal(
  project: Project,
  scopeInput: { sceneId: string; supportIndex: number },
  request: string,
  id = randomUUID(),
): SupportSwapProposal {
  const scene = project.scenes.find((item) => item.id === scopeInput.sceneId);
  if (!scene) throw new Error(`cena ${scopeInput.sceneId} não encontrada`);
  const current = currentSupport(project, scene, scopeInput.supportIndex);
  const fps = project.assembly.fps.num / project.assembly.fps.den;
  const usedVisualIds = new Set(
    project.scenes.flatMap((item) => item.support.map((entry) => entry.visualId)),
  );
  const toFrame = (seconds: number) => Math.round(seconds * fps);
  const currentStart = toFrame(current.sourceStart);
  let frameLimit: number | undefined;
  const sameCut = (candidate: BrollCandidate): boolean => {
    if (candidate.sourceId !== current.sourceId || toFrame(candidate.start) !== currentStart) return false;
    if (frameLimit === undefined) {
      const bare = compileScenes(project, [{ ...scene, support: [] }]);
      const sceneEnd = Math.max(0, ...bare.tracks.flatMap((track) => track.clips.map((clip) =>
        clip.startFrame + clip.durationFrames)));
      const source = project.assembly.sources.find((source) => source.id === current.sourceId)!;
      const sourceEnd = Math.floor(source.durationSeconds * fps + 1e-9);
      frameLimit = Math.min(current.durationFrames, sceneEnd - current.offsetFrames, sourceEnd - currentStart);
    }
    return Math.min(frameLimit, toFrame(candidate.end) - currentStart)
      === Math.min(frameLimit, toFrame(current.sourceEnd) - currentStart);
  };
  const candidates: SwapCandidate[] = brollCandidates(project)
    .filter((candidate) =>
      !candidate.visualIds.includes(current.visualId)
      && !candidate.visualIds.some((id) => usedVisualIds.has(id))
      && !sameCut(candidate)
    )
    .map((candidate) => ({
      ...candidate,
      fullCoverage:
        Math.round(candidate.end * fps) - Math.round(candidate.start * fps) >= current.durationFrames,
    }));
  let gap: string | null = null;
  if (!candidates.length) {
    const eligible = project.assembly.sources
      .filter((source) => source.included && source.hasVideo && source.role !== "speech");
    gap = eligible.length
      ? "sem candidato elegível: as fontes de apoio não têm trecho observado livre para esta troca"
      : "sem candidato elegível: não há fonte de apoio com vídeo incluída e analisada";
  }
  return {
    id,
    baseRevision: project.revision,
    scope: { sceneId: scene.id, supportIndex: scopeInput.supportIndex },
    request,
    current,
    candidates,
    gap,
  };
}

export function applySupportSwap(
  project: Project,
  proposal: SupportSwapProposal,
  candidateId: string,
): Project {
  if (proposal.baseRevision !== project.revision) {
    throw new Error(`proposta com revisão desatualizada: base ${proposal.baseRevision}, atual ${project.revision}`);
  }
  const canonical = brollCandidates(project).find((candidate) => candidate.id === candidateId);
  if (!canonical) throw new Error(`candidato ${candidateId} não é elegível`);
  const proposalCandidate = proposal.candidates.find((candidate) => candidate.id === candidateId);
  if (!proposalCandidate) throw new Error(`candidato ${candidateId} fora da proposta`);
  if (proposalCandidate.sourceId !== canonical.sourceId
    || proposalCandidate.start !== canonical.start
    || proposalCandidate.end !== canonical.end
    || !isDeepStrictEqual(proposalCandidate.visualIds, canonical.visualIds)
  ) {
    throw new SupportSwapCandidateChangedError();
  }
  const scene = project.scenes.find((item) => item.id === proposal.scope.sceneId);
  if (!scene) throw new Error(`cena ${proposal.scope.sceneId} não encontrada`);
  const entry = scene.support[proposal.scope.supportIndex];
  if (!entry) throw new Error("apoio selecionado não existe mais");
  const fps = project.assembly.fps.num / project.assembly.fps.den;
  const durationFrames = Math.min(
    entry.durationFrames,
    Math.round(canonical.end * fps) - Math.round(canonical.start * fps),
  );
  const entries = candidateSupport(project, canonical, entry.offsetFrames, durationFrames);
  const next = replaceSceneSupport(project, scene.id, proposal.scope.supportIndex, entries);
  if (next === project) return project;
  return { ...next, assembly: { ...compileScenes(next, next.scenes), revision: next.revision } };
}
