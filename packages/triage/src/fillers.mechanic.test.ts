import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateFillerGold, fillerGoldGate, type FillerGoldItem } from "./filler-gold.ts";
import { FILLER_MECHANIC_VERSION, type FillerToken } from "./fillers.ts";

const PATCH = new URL("../../../scripts/engine/local-engine.patch", import.meta.url);
const SECTION_FILES = new Set(["mcp/ve_tools/condense.py", "mcp/ve_tools/schemas.py"]);
const PREVIOUS_LIMPEZA_VERSION = "limpeza:lexical-hard+stutter@b17559e";

/** Hunks de condense.py/schemas.py que citam filler_span; só linhas +/-, sem números de linha. */
function spansSection(patch: string): string[] {
  const hunks: string[] = [];
  let file = "";
  let hunk: string[] | null = null;
  const flush = (): void => {
    if (hunk && SECTION_FILES.has(file) && hunk.some(line => line.includes("filler_span"))) {
      hunks.push(`${file}\n${hunk.join("\n")}`);
    }
    hunk = null;
  };
  for (const raw of patch.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("diff --git ")) { flush(); file = line.split(" b/")[1] ?? ""; continue; }
    if (line.startsWith("@@")) { flush(); hunk = []; continue; }
    if (hunk && (line.startsWith("+") || line.startsWith("-"))) hunk.push(line);
  }
  flush();
  return hunks;
}

const sectionHash = (patch: string): string =>
  createHash("sha256").update(spansSection(patch).join("\n@@\n")).digest("hex").slice(0, 12);

describe("versão do mecanismo da Limpeza presa ao trecho drop_filler_spans do patch", () => {
  const patch = readFileSync(PATCH, "utf8");

  it("identifica o mecanismo novo pelo hash do trecho e não pelo léxico antigo", () => {
    // Falhou aqui? O trecho do patch mudou: atualize o sufixo em fillers.ts e
    // refaça a escuta humana da Limpeza antes de reaproveitar qualquer ensaio.
    expect(FILLER_MECHANIC_VERSION.limpeza).toBe(`limpeza:spans@${sectionHash(patch)}`);
    expect(FILLER_MECHANIC_VERSION.limpeza).not.toBe(PREVIOUS_LIMPEZA_VERSION);
    expect(FILLER_MECHANIC_VERSION.limpeza).not.toContain("lexical-hard");
  });

  it("o trecho cobre o plumbing em condense.py, o helper novo e o schema", () => {
    const hunks = spansSection(patch);
    expect(hunks.filter(hunk => hunk.startsWith("mcp/ve_tools/condense.py\n"))).toHaveLength(7);
    expect(hunks.filter(hunk => hunk.startsWith("mcp/ve_tools/schemas.py\n"))).toHaveLength(1);
    expect(hunks.join("\n")).toContain("+def _resolve_filler_spans(");
    expect(hunks.join("\n")).toContain('"drop_filler_spans": {');
  });

  it("muda o hash quando uma linha do trecho muda e ignora o que o trecho não cita", () => {
    const baseline = sectionHash(patch);
    const inside = patch.replace("+def _resolve_filler_spans(", "+def _resolve_filler_spans_x(");
    expect(inside).not.toBe(patch);
    expect(sectionHash(inside)).not.toBe(baseline);
    // Hunk de render.py e fim de arquivo de condense.py não citam filler_span.
    const outside = patch.replace("def video_end_pad(plan: dict) -> float:", "def video_end_pad(plan: dict) -> int:");
    expect(outside).not.toBe(patch);
    expect(sectionHash(outside)).toBe(baseline);
    expect(sectionHash(patch.replace(/\n/g, "\r\n"))).toBe(baseline);
  });
});

// Casos sintéticos só exercem o portão; não são evidência humana nem itens do corpus.
function heardLimpezaTagFinal(version: string): FillerGoldItem[] {
  const words = ["funciona", "né?"];
  const tokens: FillerToken[] = words.map((text, i) => ({
    wordId: `w${i}`, text, start: i + 0.1, end: i + 0.5, aligned: true,
    unitId: "u1", unitEndsWithQuestion: true, isLastInUnit: i === words.length - 1,
    unitWordCount: words.length, nextUnitOpensWithAnswer: false,
    separatorBefore: i ? " " : "",
    prevEnd: i ? i - 0.5 : null, nextStart: i + 1 < words.length ? i + 1.1 : null,
  }));
  return Array.from({ length: 10 }, (_, i) => ({
    id: `synthetic-${i}`, split: "eval", cell: { flow: "limpeza", category: "tag_final" },
    tokens, targetWordIds: ["w1"], editorial: "cut", audio: "ok", reachable: true, control: false,
    method: "human-listening", mechanicVersion: version,
    source: { unitId: "u1", transcriptSha256: "synthetic", labelNote: "simulação de metadados, não evidência" },
  }) as FillerGoldItem);
}

describe("ensaio ouvido com a versão anterior não vale para o mecanismo novo", () => {
  const cell = { flow: "limpeza", category: "tag_final" } as const;

  it("o caso sintético só passa com a versão que o motor tem hoje", () => {
    const heard = heardLimpezaTagFinal(FILLER_MECHANIC_VERSION.limpeza);
    expect(heard.every(item => evaluateFillerGold(item).incorrect_removal === 0)).toBe(true);
    expect(fillerGoldGate(heard, cell)).toMatchObject({ passed: true, heard: 10 });
  });

  it("os mesmos 10 trechos ouvidos com a versão antiga mandam rodar o ensaio de novo", () => {
    const gate = fillerGoldGate(heardLimpezaTagFinal(PREVIOUS_LIMPEZA_VERSION), cell);
    expect(gate.passed).toBe(false);
    expect(gate.heard).toBe(0);
    expect(gate.reasons).toContain("rode o ensaio de novo para esta célula");
  });
});
