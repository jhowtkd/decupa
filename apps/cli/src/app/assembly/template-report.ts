import { buildHandoff, type HandoffItem } from "./handoff.ts";
import type { Project } from "./types.ts";

export type TemplateReportRule = {
  ruleId: string;
  category: string;
  instruction: string;
  status: "applied" | "adapted" | "unavailable";
  reason: string;
  sceneIds: string[] | null;
};

export type TemplateReportView = {
  recipe: { id: string; revision: number; name: string } | null;
  rules: TemplateReportRule[];
  animations: HandoffItem[];
};

export function buildTemplateReport(project: Project): TemplateReportView {
  const recipe = project.template ?? null;
  if (!recipe) return { recipe: null, rules: [], animations: [] };
  const existing = new Set(project.scenes.map((scene) => scene.id));
  const entries = new Map((project.templateReport ?? []).map((entry) => [entry.ruleId, entry]));
  const rules = recipe.rules
    .filter((rule) => rule.enabled)
    .map((rule): TemplateReportRule => {
      const entry = entries.get(rule.id);
      const sceneIds = entry?.sceneIds?.filter((id) => existing.has(id)) ?? [];
      return {
        ruleId: rule.id,
        category: rule.category,
        instruction: rule.instruction,
        status: entry?.status ?? "unavailable",
        reason: entry?.reason ?? "sem resultado registrado na proposta aceita",
        sceneIds: sceneIds.length ? sceneIds : null,
      };
    });
  let animations: HandoffItem[] = [];
  try {
    animations = buildHandoff(project);
  } catch {
    animations = [];
  }
  return {
    recipe: { id: recipe.id, revision: recipe.revision, name: recipe.name },
    rules,
    animations,
  };
}
