import { describe, expect, it } from "vitest";
import { isRetryable, OpenAiCompatClient } from "./openai-compat.ts";

const body = (message: Record<string, unknown>, finish = "stop") => ({
  choices: [{ finish_reason: finish, index: 0, message }],
});

describe("isRetryable", () => {
  it("repete 503 e tempo esgotado, não 400", () => {
    expect(isRetryable(new Error("HTTP 503 de o provedor"))).toBe(true);
    expect(isRetryable(new Error("tempo esgotado depois de 20s esperando o provedor"))).toBe(true);
    expect(isRetryable(new Error("HTTP 400 de o provedor"))).toBe(false);
  });
});

describe("OpenAiCompatClient", () => {
  it("devolve o content de um 200", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify(body({ content: '{"ok":true}' })), { status: 200 })) as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1/chat/completions", model: "m", fetchImpl,
    });
    await expect(client.send([{ type: "text", text: "oi" }])).resolves.toBe('{"ok":true}');
  });

  it("tenta de novo depois de um 503", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      if (n === 1) return new Response("{}", { status: 503 });
      return new Response(JSON.stringify(body({ content: '{"ok":true}' })), { status: 200 });
    }) as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1", model: "m", fetchImpl,
    });
    await expect(client.send(["oi"])).resolves.toBe('{"ok":true}');
    expect(n).toBe(2);
  });

  it("não retenta HTTP 400", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      return new Response("bad", { status: 400 });
    }) as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1", model: "m", fetchImpl, retries: 2,
    });
    await expect(client.send(["oi"])).rejects.toThrow(/HTTP 400/);
    expect(n).toBe(1);
  });

  it("repete sem response_format quando o endpoint recusa json_object", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      n += 1;
      bodies.push(JSON.parse(String(init.body)));
      if (n === 1) {
        return new Response(JSON.stringify({
          error: { message: "Unknown parameter: response_format" },
        }), { status: 400 });
      }
      return new Response(JSON.stringify(body({ content: '{"ok":true}' })), { status: 200 });
    }) as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1", model: "m", fetchImpl, retries: 0,
    });
    await expect(client.send(["oi"])).resolves.toBe('{"ok":true}');
    expect(bodies[0]).toHaveProperty("response_format");
    expect(bodies[1]).not.toHaveProperty("response_format");
  });

  it("estoura no timeout", async () => {
    const fetchImpl = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      })) as unknown as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1", model: "m",
      fetchImpl, timeoutMs: 20, retries: 0,
    });
    await expect(client.send(["oi"])).rejects.toThrow(/tempo esgotado/);
  });

  it("timeout cresce com o teto de tokens", async () => {
    // 64k é 4× o orçamento de 16k: 1s de base vira 4s, senão a chamada morre cedo.
    const fetchImpl = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      })) as unknown as typeof fetch;
    const client = new OpenAiCompatClient({
      apiKey: "k", baseUrl: "https://example.test/v1", model: "m",
      fetchImpl, timeoutMs: 1000, maxTokens: 64000, retries: 0,
    });
    await expect(client.send(["oi"])).rejects.toThrow(/depois de 4s/);
  }, 15_000);
});

it("o perfil default não manda reasoning_effort nem escolhe o esforço pelo nome do modelo", async () => {
  const payloads: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(body({ content: "{}" })));
  }) as typeof fetch;
  for (const model of ["gpt-6-luna", "outro-modelo"]) {
    await new OpenAiCompatClient({ apiKey: "k", baseUrl: "https://example.test", model, fetchImpl }).send([{ type: "text", text: "montar" }]);
  }
  for (const payload of payloads) expect(payload).not.toHaveProperty("reasoning_effort");
});
