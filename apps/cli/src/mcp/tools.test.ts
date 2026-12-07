import { access, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeCredentials } from "@decupa/triage";
import { createMcpSession, type StartFn } from "./tools.ts";
import { dispatch } from "./dispatch.ts";
import { encodeFrame, FrameParser } from "./protocol.ts";

describe("protocol frames", () => {
  it("empacota e lê Content-Length", () => {
    const frame = encodeFrame({ jsonrpc: "2.0", id: 1, method: "ping" });
    const parser = new FrameParser();
    const messages = parser.push(frame);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.method).toBe("ping");
  });
});

describe("MCP tools", () => {
  function session(startApp?: StartFn) {
    let _closed = false;
    return createMcpSession({
      doctor: async () => [{ ok: true, name: "node", detail: "22" }],
      startApp: startApp ?? (async (opts) => ({
        port: opts.port ?? 7788,
        close: async () => { _closed = true; },
      })),
      writeCredentials,
      cwd: () => process.cwd(),
    });
  }

  it("doctor devolve linhas", async () => {
    const result = await session().call("doctor") as { ok: boolean; lines: { name: string }[] };
    expect(result.ok).toBe(true);
    expect(result.lines[0]!.name).toBe("node");
  });

  it("start limpar devolve URL sem abrir navegador", async () => {
    const s = session();
    const started = await s.call("start", { mode: "limpar", input: "/tmp/a.mp4" }) as {
      url: string; port: number; mode: string; reused: boolean;
    };
    expect(started.url).toBe("http://127.0.0.1:7788");
    expect(started.mode).toBe("limpar");
    expect(started.reused).toBe(false);
    const again = await s.call("start", { mode: "limpar", input: "/tmp/b.mp4" }) as { reused: boolean };
    expect(again.reused).toBe(true);
    await s.call("stop");
    const status = await s.call("status") as { running: boolean };
    expect(status.running).toBe(false);
  });

  it("start montar exige project", async () => {
    await expect(session().call("start", { mode: "montar" })).rejects.toThrow(/project/);
  });

  it.each([
    { mode: "limpar", input: "/tmp/fala.mp4" },
    { mode: "montar", project: "/tmp/montagem" },
  ])("start $mode só repassa permissões pagas explícitas e nunca inicia o processamento", async (target) => {
    const starts: Parameters<StartFn>[0][] = [];
    for (const flags of [{}, { allowPaidVisual: "true", allowPaidModel: 1 }, { allowPaidModel: true }, { allowPaidVisual: true }]) {
      const s = session(async (opts) => {
        starts.push(opts);
        return { port: 7788, close: async () => {} };
      });
      await s.call("start", { ...target, ...flags });
    }
    expect(starts.map(({ allowPaidModel, allowPaidVisual, autoStart }) => [allowPaidModel, allowPaidVisual, autoStart])).toEqual([
      [false, false, false],
      [false, false, false],
      [true, false, false],
      [false, true, false],
    ]);
  });

  it("start montar devolve a URL do Projeto na mesma Raiz", async () => {
    const result = await session().call("start", { mode: "montar", project: "/tmp/minha-montagem" }) as { url: string };
    expect(result.url).toBe("http://127.0.0.1:7788/projects/minha-montagem/");
  });

  it("MCP limita o ledger ao Projeto avulso por padrão e mantém o escopo Hub explícito", async () => {
    const implicitOptions: Parameters<StartFn>[0][] = [];
    const explicitOptions: Parameters<StartFn>[0][] = [];
    const capture = (received: Parameters<StartFn>[0][]) => async (opts: Parameters<StartFn>[0]) => {
      received.push(opts);
      return { port: opts.port ?? 7788, close: async () => undefined };
    };

    await session(capture(implicitOptions)).call("start", {
      mode: "montar", project: "/tmp/solo/projeto",
    });
    await session(capture(explicitOptions)).call("start", {
      mode: "montar", project: "/tmp/hub/projeto", projectsRoot: "/tmp/hub",
    });

    expect(implicitOptions[0]).toMatchObject({
      projectsRoot: "/tmp/solo", projectDir: "/tmp/solo/projeto", ledgerScope: "project",
    });
    expect(explicitOptions[0]).toMatchObject({
      projectsRoot: "/tmp/hub", projectDir: "/tmp/hub/projeto",
    });
    expect(explicitOptions[0]).not.toHaveProperty("ledgerScope");
  });

  it("configure_provider grava em .decupa só a chave da OpenAI (e a do Jev) e não devolve as chaves", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-mcp-"));
    const result = await session().call("configure_provider", {
      openaiApiKey: "segredo-openai",
      typesafeApiKey: "segredo-jev",
      projectDir: dir,
    }) as { hasOpenAiKey: boolean; hasJevKey: boolean; path: string };
    expect(result.hasOpenAiKey).toBe(true);
    expect(result.hasJevKey).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/segredo-openai|segredo-jev/);
    expect(JSON.parse(await readFile(join(dir, ".decupa", "credentials"), "utf8"))).toEqual({ openaiApiKey: "segredo-openai", typesafeApiKey: "segredo-jev" });
  });

  describe("configure_provider recusa antes de gravar", () => {
    const existe = (p: string) => access(p).then(() => true, () => false);
    async function recusa(args: Record<string, unknown>) {
      const dir = await mkdtemp(join(tmpdir(), "decupa-mcp-"));
      const error = await session()
        .call("configure_provider", { projectDir: dir, ...args })
        .then(() => null, (e: unknown) => e as Error);
      expect(error, "devia recusar").not.toBeNull();
      expect(await existe(join(dir, ".decupa", "credentials"))).toBe(false);
      return error!.message;
    }

    it("sem openaiApiKey", async () => {
      expect(await recusa({})).toMatch(/openaiApiKey/);
      expect(await recusa({ openaiApiKey: "   " })).toMatch(/openaiApiKey/);
    });

    it("preset, modelo, endpoint e apiKey de outro provedor não existem mais", async () => {
      for (const args of [
        { preset: "gemini", apiKey: "k-secreta" },
        { preset: "zai" }, { model: "m" },
        { baseUrl: "https://user:pw@gateway.example/v1?k=SEGREDO", apiKey: "k-secreta" },
      ]) {
        const msg = await recusa({ openaiApiKey: "k-openai", ...args });
        expect(msg).toMatch(/OpenAI e Jev/);
        for (const s of ["pw", "SEGREDO", "k-secreta", "k-openai"]) expect(msg).not.toContain(s);
      }
    });

    it("grava só a OpenAI quando a chave do Jev não vem", async () => {
      const dir = await mkdtemp(join(tmpdir(), "decupa-mcp-"));
      await session().call("configure_provider", { openaiApiKey: "k", projectDir: dir });
      expect(JSON.parse(await readFile(join(dir, ".decupa", "credentials"), "utf8"))).toEqual({ openaiApiKey: "k" });
    });
  });

  it("dispatch initialize e tools/list", async () => {
    const s = session();
    const init = await dispatch({ jsonrpc: "2.0", id: 1, method: "initialize" }, s);
    expect(init?.result).toMatchObject({ serverInfo: { name: "decupa" } });
    const list = await dispatch({ jsonrpc: "2.0", id: 2, method: "tools/list" }, s);
    const tools = (list!.result as { tools: { name: string }[] }).tools.map((t) => t.name);
    expect(tools).toEqual(["doctor", "configure_provider", "start", "status", "stop"]);
  });
});
