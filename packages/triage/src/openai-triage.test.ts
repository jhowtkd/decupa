import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  extractTriageFrames,
  MAX_TRIAGE_FRAMES,
  OpenAiTriageModel,
  parseDensityCandidates,
  parseInspectVerdict,
  parseStructureClaims,
  type TriageFrameExtractor,
} from "./openai-triage.ts";
import { OpenAiCompatClient, isRetryable, readChoice } from "./openai-compat.ts";

const body = (message: Record<string, unknown>, finish = "stop") => ({
  choices: [{ finish_reason: finish, index: 0, message }],
});

describe("readChoice", () => {
  it("devolve o content, ignorando o reasoning", () => {
    const raw = body({ content: '{"claims":[]}', reasoning_content: "pensando alto..." });
    expect(readChoice(raw)).toBe('{"claims":[]}');
  });

  it("estoura quando o orçamento acabou dentro do raciocínio", () => {
    const raw = body({ content: "", reasoning_content: "x".repeat(3000) }, "length");
    expect(() => readChoice(raw)).toThrow(/max_tokens/);
  });

  it("estoura com content vazio mesmo quando terminou normalmente", () => {
    expect(() => readChoice(body({ content: "" }))).toThrow(/vazia/);
  });

  it("estoura quando a resposta foi cortada no teto mesmo com content", () => {
    const raw = body({ content: '{"claims":', reasoning_content: "x" }, "length");
    expect(() => readChoice(raw)).toThrow(/Suba max_tokens/);
  });

  it("estoura quando a resposta traz erro no lugar de choices", () => {
    const raw = { error: { code: "insufficient_quota", message: "Insufficient balance" } };
    expect(() => readChoice(raw)).toThrow(/insufficient_quota|Insufficient balance/);
  });

  it("estoura quando não há choices", () => {
    expect(() => readChoice({})).toThrow(/choices/);
  });
});

describe("parseStructureClaims", () => {
  const claim = {
    unit_ids: ["u001", "u002"],
    reason: "preroll",
    restated_by: null,
    note: "falando com o operador",
  };

  it("lê a lista de alegações", () => {
    const out = parseStructureClaims(JSON.stringify({ claims: [claim] }));
    expect(out).toHaveLength(1);
    expect(out[0]!.reason).toBe("preroll");
  });

  it("tolera JSON embrulhado em cerca de markdown", () => {
    const fenced = "```json\n" + JSON.stringify({ claims: [claim] }) + "\n```";
    expect(parseStructureClaims(fenced)).toHaveLength(1);
  });

  it("normaliza restated_by ausente para null", () => {
    const semCampo = { unit_ids: ["u001"], reason: "preroll", note: "" };
    expect(parseStructureClaims(JSON.stringify({ claims: [semCampo] }))[0]!.restated_by).toBeNull();
  });

  it("preserva reason desconhecida em vez de descartar", () => {
    const inventada = { unit_ids: ["u001"], reason: "porque_sim", note: "" };
    const out = parseStructureClaims(JSON.stringify({ claims: [inventada] }));
    expect(out).toHaveLength(1);
    expect(out[0]!.reason).toBe("porque_sim");
  });

  it("estoura quando não há a chave claims, em vez de devolver lista vazia", () => {
    expect(() => parseStructureClaims('{"outra":[]}')).toThrow(/claims/);
  });

  it("objeto vazio também não é lista de alegações", () => {
    expect(() => parseStructureClaims("{}")).toThrow(/claims/);
  });

  it("estoura em JSON malformado, com um pedaço do texto no erro", () => {
    expect(() => parseStructureClaims("desculpe, não consegui")).toThrow(/desculpe/);
  });

  it("descarta entrada sem unit_ids utilizável", () => {
    const ruim = { reason: "preroll", note: "sem ids" };
    expect(parseStructureClaims(JSON.stringify({ claims: [ruim, claim] }))).toHaveLength(1);
  });
});

describe("parseInspectVerdict", () => {
  it("lê decision e note", () => {
    const out = parseInspectVerdict(
      JSON.stringify({ unitId: "u020", decision: "drop", note: "olhou para o lado" }),
      "u020",
    );
    expect(out.decision).toBe("drop");
    expect(out.note).toMatch(/olhou/);
  });

  it("vira unsure se a decisão vier fora do enum", () => {
    expect(parseInspectVerdict('{"decision":"talvez"}', "u001").decision).toBe("unsure");
  });
});

describe("parseDensityCandidates", () => {
  it("lê os candidatos", () => {
    const raw = JSON.stringify({ candidates: [{ unit_ids: ["u007"], note: "repete", rank: 1 }] });
    expect(parseDensityCandidates(raw)[0]!.rank).toBe(1);
  });

  it("converte rank que veio como string", () => {
    const raw = JSON.stringify({ candidates: [{ unit_ids: ["u007"], note: "", rank: "2" }] });
    expect(parseDensityCandidates(raw)[0]!.rank).toBe(2);
  });

  it("empurra candidato sem rank para o fim em vez de virar NaN", () => {
    const raw = JSON.stringify({ candidates: [{ unit_ids: ["u007"], note: "" }] });
    expect(parseDensityCandidates(raw)[0]!.rank).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("estoura sem a chave candidates, em vez de devolver lista vazia", () => {
    expect(() => parseDensityCandidates("{}")).toThrow(/candidates/);
  });
});

const KEY = "sk-test-chave-secreta";
const frames = (n = 3, everySeconds = 5) => ({ dataUrls: Array.from({ length: n }, (_, i) => `data:image/jpeg;base64,FRAME${i}`), everySeconds });
const fakeFrames: TriageFrameExtractor = async () => frames();
const ok = (content = '{"claims":[]}') => new Response(JSON.stringify(body({ content })), { status: 200 });

describe("isRetryable", () => {
  it("repete em 429 e em 5xx", () => {
    expect(isRetryable(new Error("HTTP 429 da OpenAI: rate limit"))).toBe(true);
    expect(isRetryable(new Error("HTTP 503 da OpenAI: upstream"))).toBe(true);
  });

  it("repete em timeout e em falha de rede", () => {
    expect(isRetryable(new Error("tempo esgotado depois de 120s esperando a OpenAI"))).toBe(true);
    expect(isRetryable(new Error("fetch failed"))).toBe(true);
  });

  it("não repete o que repetir não conserta", () => {
    expect(isRetryable(new Error("HTTP 400 da OpenAI: bad request"))).toBe(false);
    expect(isRetryable(new Error("o provedor recusou a chamada (insufficient_quota): sem saldo"))).toBe(false);
  });
});

describe("orçamento de tokens", () => {
  const sendTo = (profile: "openai-reasoning-none" | "openai-reasoning-medium", fetchImpl: typeof fetch, extra: { maxTokens?: number; retries?: number } = {}) =>
    new OpenAiCompatClient({ apiKey: KEY, baseUrl: "https://api.openai.com/v1/chat/completions", model: "m", profile, fetchImpl, retries: 0, ...extra });
  const spent = () => new Response(JSON.stringify(body({ content: "", reasoning_content: "x".repeat(3000) }, "length")));

  it("Sol (raciocínio médio) dobra o orçamento e repete quando o raciocínio comeu tudo", async () => {
    const bodies: Array<Record<string, any>> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1 ? spent() : ok();
    }) as typeof fetch;
    expect(await sendTo("openai-reasoning-medium", fetchImpl).send([{ type: "text", text: "x" }])).toBe('{"claims":[]}');
    expect(bodies[1]!.max_completion_tokens).toBe(bodies[0]!.max_completion_tokens * 2);
    expect(bodies[0]).not.toHaveProperty("max_tokens");
  });

  it("capa o orçamento no teto e não dobra para sempre", async () => {
    const bodies: Array<Record<string, any>> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return spent(); }) as typeof fetch;
    await expect(sendTo("openai-reasoning-medium", fetchImpl, { maxTokens: 50_000 }).send([{ type: "text", text: "x" }])).rejects.toThrow(/max_tokens/);
    expect(bodies.map(b => b.max_completion_tokens)).toEqual([50_000, 64_000]);
  });

  it("Luna (sem raciocínio) não dobra: o erro de orçamento sobe na primeira chamada", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls += 1; return spent(); }) as typeof fetch;
    await expect(sendTo("openai-reasoning-none", fetchImpl).send([{ type: "text", text: "x" }])).rejects.toThrow(/max_tokens/);
    expect(calls).toBe(1);
  });

  it("clampa max_tokens não-positivo para 1", async () => {
    const bodies: Array<Record<string, any>> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return ok(); }) as typeof fetch;
    await sendTo("openai-reasoning-none", fetchImpl, { maxTokens: 0 }).send([{ type: "text", text: "x" }]);
    expect(bodies[0]!.max_completion_tokens).toBe(1);
  });
});

describe("OpenAiTriageModel", () => {
  function capturarPedidos(resposta?: string) {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, any> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return ok(resposta);
    }) as typeof fetch;
    return { calls, fetchImpl };
  }

  it("manda fotogramas como imagens, nunca o vídeo, e o texto com as unidades; chave só no cabeçalho", async () => {
    const { calls, fetchImpl } = capturarPedidos();
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames: fakeFrames });
    await expect(model.structure({ unitsBlock: "u001 oi", videoPath: "/x/proxy.mp4" })).resolves.toEqual([]);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(call.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(call.body.model).toBe("gpt-6-luna");
    expect(call.body.reasoning_effort).toBe("none");
    expect(call.body.store).toBe(false);
    const content = call.body.messages[0].content as Array<{ type: string; text?: string }>;
    expect(call.body.messages).toHaveLength(1);
    expect(content).toEqual([
      ...frames().dataUrls.map(url => ({ type: "image_url", image_url: expect.objectContaining({ url }) })),
      { type: "text", text: expect.any(String) },
    ]);
    expect(content.at(-1)!.text).toContain("u001 oi");
    expect(content.at(-1)!.text).toContain("3 fotogramas");
    expect(JSON.stringify(call.body)).not.toContain(KEY);
  });

  it("inspect manda apenas o fotograma JPEG e o texto da unidade", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-inspect-"));
    try {
      const frame = join(dir, "quadro.jpg");
      await promisify(execFile)("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=size=16x16", "-frames:v", "1", frame]);
      const url = `data:image/jpeg;base64,${(await readFile(frame)).toString("base64")}`;
      const verdict = { unitId: "u020", decision: "drop", note: "olhou para o lado" };
      const { calls, fetchImpl } = capturarPedidos(JSON.stringify(verdict));
      const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl });
      await expect(model.inspect({ unitId: verdict.unitId, frames: [frame] })).resolves.toEqual(verdict);

      expect(calls).toHaveLength(1);
      const messages = calls[0]!.body.messages;
      expect(messages).toHaveLength(1);
      expect(messages[0].content).toEqual([
        { type: "image_url", image_url: expect.objectContaining({ url }) },
        { type: "text", text: expect.stringContaining("unidade: u020") },
      ]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("com um único fotograma (trecho curto) o aviso ao modelo não fala em intervalo", async () => {
    const corpos: Array<{ messages: Array<{ content: Array<{ type: string; text?: string }> }> }> = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { corpos.push(JSON.parse(String(init.body))); return ok(); }) as typeof fetch;
    const extractFrames: TriageFrameExtractor = async () => ({ dataUrls: ["data:image/jpeg;base64,AAAA"], everySeconds: 5 });
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames });
    await model.structure({ unitsBlock: "u001 oi", videoPath: "/x/curto.mp4" });
    const text = corpos[0]!.messages[0]!.content.at(-1)!.text!;
    expect(text).toContain("1 fotograma dele (o primeiro quadro; o trecho é curto)");
    expect(text).not.toContain("um a cada");
  });

  it("extrai os fotogramas uma vez por caminho de vídeo", async () => {
    const extract = vi.fn(fakeFrames);
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl: (async () => ok('{"claims":[],"candidates":[]}')) as typeof fetch, extractFrames: extract });
    await model.structure({ unitsBlock: "u001", videoPath: "/x/a.mp4" });
    await model.density({ unitsBlock: "u001", videoPath: "/x/a.mp4", budgetSeconds: 10 });
    expect(extract).toHaveBeenCalledTimes(1);
    await model.structure({ unitsBlock: "u002", videoPath: "/x/b.mp4" });
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it("cada caminho de vídeo manda os próprios fotogramas", async () => {
    const corpos: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { corpos.push(String(init.body)); return ok(); }) as typeof fetch;
    const extractFrames: TriageFrameExtractor = async (path) => ({ dataUrls: [`data:image/jpeg;base64,${path.includes("a.mp4") ? "AAAA" : "BBBB"}`], everySeconds: 5 });
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames });
    await model.structure({ unitsBlock: "u001", videoPath: "/x/a.mp4" });
    await model.structure({ unitsBlock: "u002", videoPath: "/x/b.mp4" });
    expect(corpos[0]).toContain("AAAA"); expect(corpos[0]).not.toContain("BBBB");
    expect(corpos[1]).toContain("BBBB"); expect(corpos[1]).not.toContain("AAAA");
  });

  it("acumula usage e raciocínio entre chamadas", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      ...body({ content: '{"claims":[],"candidates":[]}', reasoning_content: "think" }),
      usage: { prompt_tokens: 1000, completion_tokens: 40 },
    }))) as typeof fetch;
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames: fakeFrames });
    await model.structure({ unitsBlock: "u001 texto", videoPath: "/x/v.mp4" });
    await model.density({ unitsBlock: "u001 texto", videoPath: "/x/v.mp4", budgetSeconds: 10 });
    expect(model.usage()).toEqual({ calls: 2, promptTokens: 2000, completionTokens: 80, reasoningChars: 10 });
  });

  it("tenta de novo depois de um 503 e devolve a segunda resposta", async () => {
    let chamadas = 0;
    const fetchImpl = (async () => {
      chamadas += 1;
      if (chamadas === 1) return new Response("{}", { status: 503, headers: { "retry-after": "0" } });
      return ok();
    }) as unknown as typeof fetch;
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames: fakeFrames });
    await expect(model.structure({ unitsBlock: "u001 oi", videoPath: "/x/v.mp4" })).resolves.toEqual([]);
    expect(chamadas).toBe(2);
  });

  it("erro da API não vaza a chave", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { code: "invalid_api_key", message: `Incorrect API key provided: ${KEY}` } }), { status: 401 })) as typeof fetch;
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, extractFrames: fakeFrames, retries: 0 });
    const error = await model.structure({ unitsBlock: "u001", videoPath: "/x/v.mp4" }).catch(e => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(KEY);
  });

  it("estoura dizendo que o tempo esgotou, em vez de esperar para sempre", async () => {
    const fetchImpl = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => { init.signal.addEventListener("abort", () => reject(init.signal.reason)); })) as unknown as typeof fetch;
    const model = new OpenAiTriageModel({ apiKey: KEY, fetchImpl, timeoutMs: 20, retries: 0, extractFrames: fakeFrames });
    await expect(model.structure({ unitsBlock: "u001 oi", videoPath: "/x/v.mp4" })).rejects.toThrow(/tempo esgotado/);
  });

  it("sem chave não monta o cliente e não chama a rede", () => {
    expect(() => new OpenAiTriageModel({ env: {}, stored: null })).toThrow(/OPENAI_API_KEY/);
  });
});

describe("extractTriageFrames (ffmpeg real)", () => {
  async function clip(seconds: number): Promise<{ dir: string; path: string }> {
    const dir = await mkdtemp(join(tmpdir(), "decupa-frames-"));
    const path = join(dir, "proxy.mp4");
    await promisify(execFile)("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc=size=320x240:rate=5:duration=${seconds}`, "-pix_fmt", "yuv420p", path]);
    return { dir, path };
  }

  it("um fotograma a cada 5 s, JPEG em data URL", async () => {
    const { dir, path } = await clip(21);
    try {
      const out = await extractTriageFrames(path);
      expect(out.everySeconds).toBe(5);
      expect(out.dataUrls.length).toBeGreaterThanOrEqual(4);
      expect(out.dataUrls.length).toBeLessThanOrEqual(5);
      expect(out.dataUrls.every(u => u.startsWith("data:image/jpeg;base64,"))).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);

  it.each([2, 1, 0.5])("clipe curto de %s s ainda gera pelo menos um fotograma (o primeiro é a reserva do fps=1/5)", async (seconds) => {
    const { dir, path } = await clip(seconds);
    try {
      const out = await extractTriageFrames(path);
      expect(out.dataUrls).toHaveLength(1);
      expect(out.dataUrls[0]!.startsWith("data:image/jpeg;base64,")).toBe(true);
      expect(out.dataUrls[0]!.length).toBeGreaterThan(200);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 60_000);

  it("vídeo longo: no máximo 60 fotogramas, espaçados por igual (intervalo cresce)", async () => {
    const { dir, path } = await clip(700);
    try {
      const out = await extractTriageFrames(path);
      expect(out.dataUrls.length).toBeLessThanOrEqual(MAX_TRIAGE_FRAMES);
      expect(out.everySeconds).toBeGreaterThan(5);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 120_000);

  it("arquivo que não é vídeo dá erro claro, sem chamar a OpenAI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-frames-bad-"));
    const path = join(dir, "x.mp4");
    await writeFile(path, "abc");
    try { await expect(extractTriageFrames(path)).rejects.toThrow(/fotogramas/); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
});
