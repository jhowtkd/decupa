import { copyFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OpenAiTriageModel, type TriageFrameExtractor } from "@decupa/triage";
import { hashFile, probe } from "@decupa/media";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { resolveAppTransports } from "./analysis-transports.ts";
import { analyzeRecipe } from "./templates/analysis.ts";
import type { Recipe } from "./templates/types.ts";
import { fixtureAssembly } from "./assembly/fixture.ts";
import { VISUAL_PROMPT_SPARSE, frameMessage } from "./assembly/model.ts";
import { proposeScenes } from "./assembly/scenes.ts";
import { proposeSpeechAdjustment } from "./assembly/speech-proposal.ts";
import type { Project } from "./assembly/types.ts";
import type { ExecCall } from "./pipeline.ts";

/**
 * A OpenAI recusa com HTTP 400 um pedido em modo json_object cujas mensagens não
 * contêm a palavra "json". O perfil openai-reasoning-none/medium SEMPRE manda
 * response_format json_object, então todo prompt que passa por ele precisa pedir
 * JSON por escrito. Este simulador devolve o mesmo 400 e anota quem foi recusado.
 */
const REFUSAL = "'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.";

function strictOpenAi(answer: (body: any) => unknown = () => ({ claims: [], candidates: [], spans: [], rules: [], cuts: [] })) {
  const refused: string[] = [];
  const bodies: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    const texts: string[] = body.messages.flatMap((m: { content: unknown }) => typeof m.content === "string"
      ? [m.content]
      : (m.content as Array<{ type: string; text?: string }>).filter((part) => part.type === "text").map((part) => part.text ?? ""));
    if (body.response_format?.type === "json_object" && !texts.some((text) => /json/i.test(text))) {
      refused.push(texts.join("\n").slice(0, 80));
      return new Response(JSON.stringify({ error: { message: REFUSAL, type: "invalid_request_error", param: "messages", code: null } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(answer(body)) } }] }));
  }) as unknown as typeof fetch;
  return { fetchImpl, refused, bodies };
}

const env = { OPENAI_API_KEY: "openai-fake" };
const hasImages = (body: any) => body.messages[0].content.some((part: { type: string }) => part.type === "image_url");

it("o simulador recusa mesmo, pelo transporte padrão, um prompt em json_object que não diz json (o prompt antigo da síntese)", async () => {
  const sim = strictOpenAi();
  const transports = resolveAppTransports({ env, fetchImpl: sim.fetchImpl });
  const antigo = "Retorne {rules:[{id,category,observation,instruction,enabled,confidence,evidence:[{start,end}]}]}. Categorias: narrative,speech.";
  await expect(transports.textSend([{ type: "text", text: antigo }])).rejects.toThrow(/json/i);
  expect(sim.bodies[0].response_format).toEqual({ type: "json_object" });
  expect(sim.refused).toHaveLength(1);
});

describe("todo prompt que passa pelo perfil da OpenAI pede JSON por escrito (nenhum 400 do json_object)", () => {
  it("síntese de regras dos Modelos (templates/analysis.ts): o prompt real termina em rascunho, sem 400", async () => {
    const dir = await mkdtemp(join(tmpdir(), "openai-json-synthesis-"));
    const path = join(dir, "base.mp4");
    await copyFile(join(FIXTURES, "clip.mp4"), path);
    const info = await probe(path);
    const recipe: Recipe = {
      id: "11111111-1111-4111-8111-111111111111", revision: 1, name: "Base", status: "draft",
      source: { path, sha256: await hashFile(path), durationSeconds: info.durationMs / 1000 },
      analysis: { status: "pending", stage: "media" }, rules: [],
    };
    const sim = strictOpenAi((body) => hasImages(body)
      ? { spans: [{ id: "v", start: 0, end: recipe.source.durationSeconds, text: "cena", confidence: "observed", tags: [] }] }
      : { rules: [] });
    const exec = { run: async (call: ExecCall) => {
      const pattern = call.args.at(-1)!;
      for (let i = 0; i < 3; i++) await writeFile(pattern.replace("%03d", String(i).padStart(3, "0")), "fake frame");
      return { code: 0, stdout: "", stderr: "" };
    } };
    const transports = resolveAppTransports({ env, fetchImpl: sim.fetchImpl });
    const result = await analyzeRecipe(recipe, {
      workDir: dir, exec, allowModel: true, allowVisual: true, persist: async () => {}, transcribe: async () => [],
      send: transports.textSend, modelKey: transports.textKey, visualClient: transports.visualClient,
    }, new AbortController().signal);
    expect(sim.refused).toEqual([]);
    expect(result.analysis.status).toBe("ready");
    // visão (com imagens) e síntese (só texto) foram as duas chamadas.
    expect(sim.bodies.map(hasImages)).toEqual([true, false]);
  });

  it("descrição visual (VISUAL_PROMPT, COMPACT e SPARSE via frameMessage)", async () => {
    const sim = strictOpenAi();
    const { visualClient } = resolveAppTransports({ env, fetchImpl: sim.fetchImpl });
    const frames = [{ sourceSecond: 0, dataUrl: "data:image/jpeg;base64,AA==" }];
    const window = { start: 0, end: 1, fetchStart: 0 };
    await visualClient.send(frameMessage(frames, window, "baseline"));
    await visualClient.send(frameMessage(frames, window, "compact"));
    await visualClient.send(frameMessage(frames, window, "compact", VISUAL_PROMPT_SPARSE));
    expect(sim.bodies).toHaveLength(3);
    expect(sim.refused).toEqual([]);
  });

  function project(): Project {
    const words = ["oi", "é", "tipo", "tema", "valeu"].map((text, i) => ({
      id: `a:w${i}`, sourceId: "a", text, confidence: null, start: i * 0.4, end: i * 0.4 + 0.3,
    }));
    return {
      version: 2, id: "p1", revision: 7,
      input: { kind: "brief", text: "tema", targetSeconds: 2 },
      assembly: fixtureAssembly(),
      scenes: [{
        id: "s1", objective: "abrir", rationale: "tema", speechIds: ["u1"],
        takes: [{ id: "t1", sourceId: "a", speechId: "u1", start: 0, end: 2, removed: [], protected: [] }],
        visualEvidenceIds: [], support: [], gaps: [],
      }],
      analyses: [{
        sourceId: "a", key: "k",
        speech: [{ id: "u1", sourceId: "a", start: 0, end: 2, text: "oi é tipo tema valeu" }],
        visual: [], status: "ready", words, wordsStatus: "ready",
        visualCoverage: { requested: [], returned: [], missing: [] },
      }],
      proposal: null, previewRevision: 7, finalApprovedRevision: 7, corrections: [], preparation: null,
      permissions: { model: false, visual: false }, previewArtifact: null,
    };
  }

  it("proposta de cenas (scenes.ts) e o reparo de resposta inválida (model-response.ts)", async () => {
    // A resposta vazia reprova na validação: sai o prompt real e depois o de reparo.
    const sim = strictOpenAi();
    const { textSend } = resolveAppTransports({ env, fetchImpl: sim.fetchImpl });
    await proposeScenes(project(), "abrir", new AbortController().signal, { send: textSend }).catch(() => undefined);
    expect(sim.bodies).toHaveLength(2);
    expect(sim.refused).toEqual([]);
  });

  it("ajuste localizado de fala (speech-proposal.ts)", async () => {
    const sim = strictOpenAi((): unknown => ({ cuts: [] }));
    const { textSend } = resolveAppTransports({ env, fetchImpl: sim.fetchImpl });
    await proposeSpeechAdjustment(project(), { sourceId: "a", speechId: "u1" }, "tira a muleta", textSend, new AbortController().signal).catch(() => undefined);
    expect(sim.bodies.length).toBeGreaterThanOrEqual(1);
    expect(sim.refused).toEqual([]);
  });

  it("triagem: estrutura, densidade e inspeção (openai-triage.ts)", async () => {
    const sim = strictOpenAi();
    const extractFrames: TriageFrameExtractor = async () => ({ dataUrls: ["data:image/jpeg;base64,AAAA"], everySeconds: 5 });
    const model = new OpenAiTriageModel({ apiKey: "openai-fake", fetchImpl: sim.fetchImpl, extractFrames });
    const dir = await mkdtemp(join(tmpdir(), "openai-json-triage-"));
    const frame = join(dir, "f.jpg");
    await writeFile(frame, "jpeg");
    await model.structure({ unitsBlock: "u001 oi", videoPath: "/x/v.mp4" }).catch(() => undefined);
    await model.density({ unitsBlock: "u001 oi", videoPath: "/x/v.mp4", budgetSeconds: 10 }).catch(() => undefined);
    await model.inspect({ unitId: "u001", frames: [frame] }).catch(() => undefined);
    expect(sim.bodies).toHaveLength(3);
    expect(sim.refused).toEqual([]);
  });
});
