import type { Project, Rate, Source } from "./types.ts";

export function displaySize(source: Pick<Source, "hasVideo" | "width" | "height" | "rotation">): { width: number; height: number } | null {
  if (!source.hasVideo || !source.width || !source.height) return null;
  const quarterTurn = (((source.rotation ?? 0) % 180) + 360) % 180 !== 0;
  return quarterTurn
    ? { width: source.height, height: source.width }
    : { width: source.width, height: source.height };
}

export function principalVideoSource(sources: Source[]): Source | null {
  return sources.find((s) => s.role === "speech" && s.hasVideo)
    ?? sources.find((s) => s.hasVideo)
    ?? null;
}

export function canvasForSource(
  source: Source,
  fallback: { width: number; height: number; fps: Rate },
): { width: number; height: number; fps: Rate } {
  const size = displaySize(source);
  return {
    width: size && size.width % 2 === 0 ? size.width : fallback.width,
    height: size && size.height % 2 === 0 ? size.height : fallback.height,
    fps: source.fps ?? fallback.fps,
  };
}

export function applyCanvasPolicy(project: Project): Project {
  const assembly = project.assembly;
  if (assembly.canvasSourceId !== undefined || assembly.canvasManual) return project;
  const principal = principalVideoSource(assembly.sources);
  if (!principal) return project;
  const canvas = canvasForSource(principal, assembly);
  return {
    ...project,
    assembly: {
      ...assembly,
      ...canvas,
      canvasSourceId: principal.id,
      canvasManual: false,
    },
  };
}
