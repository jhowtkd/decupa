import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { StructureClaim } from "./claims.ts";
import { DENSITY_INSTRUCTIONS } from "./density.ts";
import { normalizeInspectVerdict } from "./inspect.ts";
import type {
  DensityCandidate, DensityRequest, InspectRequest, InspectVerdict,
  StructureRequest, TriageModel,
} from "./model.ts";
import { INSPECT_INSTRUCTIONS, STRUCTURE_INSTRUCTIONS } from "./prompt.ts";
import { createAnalysisClient, type AnalysisClientOptions } from "./analysis-client.ts";
import type { AnalysisUsage } from "./openai-compat.ts";

export { isRetryable, readChoice } from "./openai-compat.ts";
export type { AnalysisUsage } from "./openai-compat.ts";

const STRUCTURE_SHAPE = `Responda com um objeto JSON desta forma exata:

{"claims": [
  {"unit_ids": ["u001","u002"], "reason": "preroll", "restated_by": null, "note": "por que isto não é o vídeo"}
]}

"reason" só pode ser um destes: "preroll", "postroll", "aside", "restart_block", "retake", "dead_air", "director_cue".
"restated_by" é null exceto em "restart_block" e "retake". Se nada se encaixar, "claims" é [].`;

const DENSITY_SHAPE = `Responda com um objeto JSON desta forma exata:

{"candidates": [
  {"unit_ids": ["u019"], "note": "por que esta pode sair", "rank": 1}
]}

"rank" é inteiro; 1 sai primeiro. Se nada puder sair, "candidates" é [].`;

const INSPECT_SHAPE = `Responda com um objeto JSON desta forma exata:

{"unitId": "u001", "decision": "unsure", "note": "por que drop, keep ou unsure"}

"decision" só pode ser "drop", "keep" ou "unsure". Nunca devolva tempo.`;

function parseJsonPayload(text: string): Record<string, unknown> {
  const unfenced = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(unfenced) as Record<string, unknown>;
  } catch {
    throw new Error(`a resposta do modelo não é JSON: ${text.slice(0, 200)}`);
  }
}

/**
 * A lista que a forma pede, ou erro. `{}` ou uma chave trocada viravam lista
 * vazia, e a lista vazia ia para o cache como "o modelo não achou nada".
 * Itens que não servem saem; se nenhum servir, a resposta inteira não serve.
 */
function listField(payload: Record<string, unknown>, key: string, text: string): unknown[] {
  const list = payload[key];
  if (!Array.isArray(list)) {
    throw new Error(`a resposta do modelo não tem a lista \`${key}\`: ${text.slice(0, 200)}`);
  }
  return list;
}

function usableItems(list: unknown[], key: string, text: string): any[] {
  const usable = list.filter((c: any) => Array.isArray(c?.unit_ids) && c.unit_ids.length > 0);
  if (list.length > 0 && usable.length === 0) {
    throw new Error(`nenhum item de \`${key}\` na resposta do modelo tem \`unit_ids\`: ${text.slice(0, 200)}`);
  }
  return usable;
}

export function parseStructureClaims(text: string): StructureClaim[] {
  const payload = parseJsonPayload(text);
  const claims = listField(payload, "claims", text);

  return usableItems(claims, "claims", text)
    .map((c: any) => ({
      unit_ids: c.unit_ids.map(String),
      reason: c.reason,
      restated_by: c.restated_by ?? null,
      note: String(c.note ?? ""),
      source: c.source === "mechanical" || c.source === "visual" ? c.source : "model",
    }));
}

export function parseInspectVerdict(text: string, unitId: string): InspectVerdict {
  return normalizeInspectVerdict(parseJsonPayload(text), unitId);
}

export function parseDensityCandidates(text: string): DensityCandidate[] {
  const payload = parseJsonPayload(text);
  const candidates = listField(payload, "candidates", text);

  return usableItems(candidates, "candidates", text)
    .map((c: any) => {
      const rank = Number(c.rank);
      return {
        unit_ids: c.unit_ids.map(String),
        note: String(c.note ?? ""),
        rank: Number.isFinite(rank) ? rank : Number.MAX_SAFE_INTEGER,
      };
    });
}

/**
 * Teto do vídeo em base64 que o planejador de janelas (apps/cli/src/triage.ts)
 * ainda respeita: vídeo maior é triado em trechos. O que vai à OpenAI não é o
 * vídeo, são fotogramas (ver `extractTriageFrames`).
 */
export const MAX_VIDEO_PAYLOAD_BYTES = 5 * 1024 * 1024;

/** Tamanho em base64 de um arquivo de `bytes` bytes. */
export function base64Bytes(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/** A API de chat da OpenAI não aceita `video_url`: o vídeo vira fotogramas JPEG. */
export const TRIAGE_FRAME_INTERVAL_SECONDS = 5;
export const MAX_TRIAGE_FRAMES = 60;

export type TriageFrames = { dataUrls: string[]; everySeconds: number };
export type TriageFrameExtractor = (videoPath: string) => Promise<TriageFrames>;

const run = promisify(execFile);

const FRAME_SCALE = "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease";

/**
 * Fotogramas do proxy de triagem, um a cada 5 s, no máximo 60 por chamada (espaçados por igual).
 * Vídeo ou janela de poucos segundos não chega a cruzar o primeiro intervalo e o `fps=1/5`
 * não emite nada: nesse caso o primeiro quadro é a reserva, para que um vídeo válido
 * nunca fique sem imagem. Só um arquivo realmente vazio ou ilegível ainda falha.
 */
export const extractTriageFrames: TriageFrameExtractor = async (videoPath) => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-triage-frames-"));
  const frameNames = async () => (await readdir(dir)).filter((name) => /^frame-\d+\.jpg$/.test(name)).sort();
  const extractWith = async (filter: string, extra: string[]) => {
    try {
      await run("ffmpeg", [
        "-v", "error", "-i", videoPath, "-vf", filter, ...extra,
        "-an", "-q:v", "5", join(dir, "frame-%04d.jpg"),
      ], { timeout: 120_000, maxBuffer: 1024 * 1024 });
    } catch (error) {
      throw new Error(`não consegui extrair fotogramas do vídeo da triagem: ${error instanceof Error ? error.message.split("\n")[0] : "ffmpeg falhou"}`);
    }
  };
  try {
    await extractWith(`fps=1/${TRIAGE_FRAME_INTERVAL_SECONDS},${FRAME_SCALE}`, []);
    let names = await frameNames();
    if (names.length === 0) {
      await extractWith(FRAME_SCALE, ["-frames:v", "1"]);
      names = await frameNames();
    }
    if (names.length === 0) throw new Error("a extração de fotogramas do vídeo da triagem não produziu nenhum quadro");
    const step = Math.max(1, Math.ceil(names.length / MAX_TRIAGE_FRAMES));
    const picked = names.filter((_, index) => index % step === 0);
    const dataUrls = await Promise.all(picked.map(async (name) => `data:image/jpeg;base64,${(await readFile(join(dir, name))).toString("base64")}`));
    return { dataUrls, everySeconds: TRIAGE_FRAME_INTERVAL_SECONDS * step };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

type Sender = { send(content: unknown[], signal?: AbortSignal): Promise<string>; usage?: () => AnalysisUsage };

export class OpenAiTriageModel implements TriageModel {
  private readonly client: Sender;
  private readonly signal?: AbortSignal;
  private readonly extract: TriageFrameExtractor;
  /** Por caminho: com janelas, cada trecho é um vídeo diferente. */
  private frames: { path: string; frames: TriageFrames } | null = null;

  constructor(opts: AnalysisClientOptions & { client?: Sender; signal?: AbortSignal; extractFrames?: TriageFrameExtractor } = {}) {
    this.client = opts.client ?? createAnalysisClient(opts);
    this.signal = opts.signal;
    this.extract = opts.extractFrames ?? extractTriageFrames;
  }

  private async framesOf(path: string): Promise<TriageFrames> {
    if (this.frames?.path === path) return this.frames.frames;
    const frames = await this.extract(path);
    this.frames = { path, frames };
    return frames;
  }

  private async ask(videoPath: string, instructions: string, text: string): Promise<string> {
    const { dataUrls, everySeconds } = await this.framesOf(videoPath);
    const what = dataUrls.length === 1
      ? "1 fotograma dele (o primeiro quadro; o trecho é curto)"
      : `${dataUrls.length} fotogramas dele, em ordem, um a cada ${everySeconds} segundos`;
    const note = `Em vez do vídeo você recebe ${what}. ` +
      "Eles dão só contexto visual; as unidades de fala abaixo são a referência.";
    return this.client.send([
      ...dataUrls.map((url) => ({ type: "image_url", image_url: { url } })),
      { type: "text", text: `${instructions}\n\n${note}\n\n---\n\n${text}` },
    ], this.signal);
  }

  usage(): AnalysisUsage {
    return this.client.usage?.() ?? { calls: 0, promptTokens: 0, completionTokens: 0, reasoningChars: 0 };
  }

  async structure(req: StructureRequest): Promise<StructureClaim[]> {
    return parseStructureClaims(
      await this.ask(req.videoPath, `${STRUCTURE_INSTRUCTIONS}\n\n${STRUCTURE_SHAPE}`, req.unitsBlock),
    );
  }

  async density(req: DensityRequest): Promise<DensityCandidate[]> {
    return parseDensityCandidates(
      await this.ask(
        req.videoPath,
        `${DENSITY_INSTRUCTIONS}\n\nOrçamento: ${req.budgetSeconds.toFixed(1)} segundos.\n\n${DENSITY_SHAPE}`,
        req.unitsBlock,
      ),
    );
  }

  async inspect(req: InspectRequest): Promise<InspectVerdict> {
    const images: { type: "image_url"; image_url: { url: string } }[] = [];
    for (const frame of req.frames) {
      const bytes = await readFile(frame);
      images.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${bytes.toString("base64")}` },
      });
    }
    const text = await this.client.send([
      ...images,
      { type: "text", text: `${INSPECT_INSTRUCTIONS}\n\n${INSPECT_SHAPE}\n\n---\n\nunidade: ${req.unitId}` },
    ], this.signal);
    return parseInspectVerdict(text, req.unitId);
  }
}
