import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateFillerGold, fillerGoldGate, type FillerGoldItem } from "./filler-gold.ts";
import { FILLER_MECHANIC_VERSION, type FillerToken } from "./fillers.ts";

const PATCH = new URL("../../../scripts/engine/local-engine.patch", import.meta.url);
const SETUP = new URL("../../../scripts/setup.mjs", import.meta.url);
const PREVIOUS_LIMPEZA_VERSION = "limpeza:lexical-hard+stutter@b17559e";

/** CRLF e CRCRLF (arquivo convertido duas vezes) viram LF antes de qualquer hash. */
const lf = (text: string): string => text.replace(/\r+\n/g, "\n");

/** Commit do motor que o setup clona (const PIN em scripts/setup.mjs). */
function enginePin(setupSource: string): string {
  const match = /^const PIN = '([0-9a-f]{40})';$/m.exec(lf(setupSource));
  if (!match) throw new Error("const PIN não encontrada em scripts/setup.mjs");
  return match[1];
}

/** O que determina os clipes finais: o pin do motor e o local-engine.patch inteiro. */
function mechanismDigest(pin: string, patch: string): string {
  return createHash("sha256").update(`pin ${pin}\n${lf(patch)}`).digest("hex").slice(0, 12);
}

/** Forma `limpeza:spans.r<revisão manual>@<pin 7>+<digest 12>`; a revisão sobe à mão. */
const versionBody = (pin: string, patch: string): string =>
  `@${pin.slice(0, 7)}+${mechanismDigest(pin, patch)}`;

// Entrada sintética e estável: não depende de nenhuma assinatura real do patch.
const SYNTH_PIN = "0123456789abcdef0123456789abcdef01234567";
const SYNTH_PATCH = [
  "diff --git a/mcp/ve_tools/condense.py b/mcp/ve_tools/condense.py",
  "--- a/mcp/ve_tools/condense.py",
  "+++ b/mcp/ve_tools/condense.py",
  "@@ -1,2 +1,3 @@",
  " ctx",
  "+spans = args.get(\"drop_filler_spans\")",
  " ctx",
  "diff --git a/mcp/ve_tools/render.py b/mcp/ve_tools/render.py",
  "--- a/mcp/ve_tools/render.py",
  "+++ b/mcp/ve_tools/render.py",
  "@@ -10,2 +10,2 @@",
  "-pad = 0.0",
  "+pad = 0.1",
  "",
].join("\n");
const MIN_CLIP_HUNK = [
  "diff --git a/mcp/ve_tools/condense.py b/mcp/ve_tools/condense.py",
  "--- a/mcp/ve_tools/condense.py",
  "+++ b/mcp/ve_tools/condense.py",
  "@@ -90,1 +90,1 @@",
  "-DEFAULT_MIN_CLIP = 0.60",
  "+DEFAULT_MIN_CLIP = 1.50",
  "",
].join("\n");

describe("versão do mecanismo da Limpeza presa ao pin e ao local-engine.patch inteiro", () => {
  const patch = readFileSync(PATCH, "utf8");
  const pin = enginePin(readFileSync(SETUP, "utf8"));

  it("identifica o mecanismo novo pelo pin e pelo patch inteiro, não pelo léxico antigo", () => {
    // Falhou aqui? O patch ou o pin mudou: troque o sufixo em fillers.ts e
    // refaça a escuta humana da Limpeza antes de reaproveitar qualquer ensaio.
    const match = /^limpeza:spans\.r(\d+)(@[0-9a-f]{7}\+[0-9a-f]{12})$/.exec(FILLER_MECHANIC_VERSION.limpeza);
    expect(match, FILLER_MECHANIC_VERSION.limpeza).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(1);
    expect(match?.[2]).toBe(versionBody(pin, patch));
    expect(FILLER_MECHANIC_VERSION.limpeza).not.toBe(PREVIOUS_LIMPEZA_VERSION);
    expect(FILLER_MECHANIC_VERSION.limpeza).not.toContain("lexical-hard");
  });

  it("lê o pin de setup.mjs com qualquer quebra de linha e o patch traz o corte por spans", () => {
    expect(pin).toMatch(/^[0-9a-f]{40}$/);
    expect(enginePin(`a\nconst PIN = '${SYNTH_PIN}';\nb\n`)).toBe(SYNTH_PIN);
    expect(enginePin(`a\r\nconst PIN = '${SYNTH_PIN}';\r\nb\r\n`)).toBe(SYNTH_PIN);
    expect(() => enginePin("sem pin\n")).toThrow("PIN");
    expect(lf(patch)).toContain("drop_filler_spans");
  });

  it("muda a versão com qualquer mudança no patch ou no pin, citando filler_span ou não", () => {
    const baseline = versionBody(SYNTH_PIN, SYNTH_PATCH);
    // Caso do Revisor: hunk válido fora de filler_span (DEFAULT_MIN_CLIP 0,60 → 1,50 s).
    expect(versionBody(SYNTH_PIN, SYNTH_PATCH + MIN_CLIP_HUNK)).not.toBe(baseline);
    expect(versionBody(SYNTH_PIN, SYNTH_PATCH.replace("+pad = 0.1", "+pad = 0.2"))).not.toBe(baseline);
    expect(versionBody(SYNTH_PIN, SYNTH_PATCH.replace("ctx", "contexto"))).not.toBe(baseline);
    expect(versionBody(`${SYNTH_PIN.slice(0, 39)}8`, SYNTH_PATCH)).not.toBe(baseline);
  });

  it("o caso do Revisor no patch real: sem trocar a versão, o vínculo acusa a mudança", () => {
    const changed = patch + (patch.endsWith("\n") ? "" : "\n") + MIN_CLIP_HUNK;
    expect(versionBody(pin, changed)).not.toBe(versionBody(pin, patch));
    expect(FILLER_MECHANIC_VERSION.limpeza.endsWith(versionBody(pin, changed))).toBe(false);
  });

  it("ignora só as quebras de linha: LF, CRLF e CRCRLF dão o mesmo valor", () => {
    const baseline = versionBody(SYNTH_PIN, SYNTH_PATCH);
    const crlf = SYNTH_PATCH.replace(/\n/g, "\r\n");
    expect(versionBody(SYNTH_PIN, crlf)).toBe(baseline);
    expect(versionBody(SYNTH_PIN, crlf.replace(/\n/g, "\r\n"))).toBe(baseline);
    expect(versionBody(pin, patch.replace(/\n/g, "\r\n"))).toBe(versionBody(pin, patch));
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

  it("ensaio ouvido com a versão do head anterior (só hunks filler_span) também deixa de valer", () => {
    const gate = fillerGoldGate(heardLimpezaTagFinal("limpeza:spans@9954cf58fbf0"), cell);
    expect(gate.passed).toBe(false);
    expect(gate.heard).toBe(0);
  });
});
