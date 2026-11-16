import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderDoctor, runDoctor } from "./doctor.ts";
import { writeCredentials } from "@decupa/triage";

/**
 * Executor falso: binário conhecido existe (código 0), o resto não.
 * Qualquer python responde: o doctor prova o Python do motor via
 * enginePython() e os sidecars pelo Python do venv de cada um, em caminho
 * absoluto — em teste real quem responde é o fakeRun.
 */
const fakeRun = async (command: string, _args: string[]): Promise<{ code: number }> =>
  ({ code: ["ffmpeg", "ffprobe", "uv"].includes(command) || /python(3)?(\.exe)?$/.test(command) ? 0 : 1 });

it("doctor informa origem do usuário para a OpenAI e o Jev sem exibir chaves", async () => {
  const home = await emptyHome(), projectDir = await emptyHome();
  await writeCredentials(home, { openaiApiKey: "user-luna", typesafeApiKey: "user-jev", typesafe: true });
  await writeCredentials(projectDir, { openaiApiKey: "project-luna" });
  const lines = await runDoctor({ run: fakeRun, home, projectDir, env: {} });
  expect(lines.find(l => l.name === "OpenAI")).toMatchObject({ ok: true, detail: expect.stringContaining("gpt-6-luna · origem: usuário (tela)") });
  expect(lines.find(l => l.name === "Jev")?.detail).toContain("usuário (tela)");
  expect(lines.some(l => ["provedor de visão", "precedência da visão", "provedor de texto", "chave de análise"].includes(l.name))).toBe(false);
  expect(JSON.stringify(lines)).not.toMatch(/user-luna|user-jev|project-luna/);
  const explicit = await runDoctor({ run: fakeRun, home, projectDir, env: { OPENAI_API_KEY: "env-luna", DECUPA_TYPESAFE: "0" } });
  expect(explicit.find(l => l.name === "OpenAI")?.detail).toContain("origem: ambiente");
  expect(explicit.find(l => l.name === "Jev")?.detail).toContain("desligado");
  expect(JSON.stringify(explicit)).not.toContain("env-luna");
});

/** HOME sem credencial: o doctor lê ~/.decupa/credentials, e o da máquina
 *  de quem roda a suíte não pode decidir o resultado. */
const emptyHome = () => mkdtemp(join(tmpdir(), "doctor-home-"));

it("doctor mostra o texto da Montagem: Luna sem a opção, Sol ativo com origem, e falha de valor inválido", async () => {
  const home = await emptyHome();
  const off = await runDoctor({ run: fakeRun, home, env: {} });
  expect(off.find(l => l.name === "texto da Montagem")).toMatchObject({ detail: expect.stringContaining("GPT-6 Luna (padrão)") });

  const userWithSol = await emptyHome();
  await writeCredentials(userWithSol, { openaiApiKey: "user-sol", assemblyTextProvider: "openai" });
  const active = await runDoctor({ run: fakeRun, home: userWithSol, env: {} });
  expect(active.find(l => l.name === "texto da Montagem")).toMatchObject({
    ok: true, detail: expect.stringContaining("gpt-6.1-sol · medium"),
  });
  expect(active.find(l => l.name === "texto da Montagem")?.detail).toContain("origem: usuário (tela)");
  expect(JSON.stringify(active)).not.toContain("user-sol");

  // Sol escolhido e chave ausente: não cai em silêncio, a linha fica vermelha.
  const noKey = await emptyHome();
  await writeCredentials(noKey, { assemblyTextProvider: "openai" });
  const missing = await runDoctor({ run: fakeRun, home: noKey, env: {} });
  expect(missing.find(l => l.name === "texto da Montagem")).toMatchObject({ ok: false, detail: expect.stringContaining("chave OpenAI ausente") });

  const invalid = await runDoctor({ run: fakeRun, home: await emptyHome(), env: { DECUPA_ASSEMBLY_TEXT_PROVIDER: "sol-direto" } });
  expect(invalid.find(l => l.name === "texto da Montagem")).toMatchObject({ ok: false, detail: expect.stringContaining("DECUPA_ASSEMBLY_TEXT_PROVIDER") });
});

it("doctor mostra Jev desligado com flag true, igual ao estado da tela e ao cliente", async () => {
  const home = await emptyHome(), projectDir = await emptyHome();
  await writeCredentials(home, { openaiApiKey: "text", typesafe: true, typesafeApiKey: "stored-key" });
  const lines = await runDoctor({ run: fakeRun, home, projectDir, env: { DECUPA_TYPESAFE: "true" } });
  expect(lines.find(l => l.name === "Jev")?.detail).toContain("desligado");
  expect(lines.find(l => l.name === "Jev")?.detail).toContain("ative o Jev");
});

it("doctor mostra a OpenAI efetiva, sem enviar requisições e sem usar credencial de outro provedor", async () => {
  const lines = await runDoctor({ run: fakeRun, home: await emptyHome(), env: { OPENAI_API_KEY: "openai-fake" } });
  expect(lines.find(l => l.name === "OpenAI")).toMatchObject({ ok: true, detail: expect.stringContaining("gpt-6-luna") });
  expect(renderDoctor(lines)).not.toContain("openai-fake");
  // Chaves e endpoints de outros provedores no ambiente não contam.
  const other = await runDoctor({ run: fakeRun, home: await emptyHome(), env: { ZAI_API_KEY: "z", GEMINI_API_KEY: "g", DECUPA_API_KEY: "d", DECUPA_BASE_URL: "https://outro.example/v1" } });
  expect(other.find(l => l.name === "OpenAI")).toMatchObject({ ok: false, detail: expect.stringContaining("OpenAI") });
  const empty = await runDoctor({ run: fakeRun, home: await emptyHome(), projectDir: await emptyHome(), env: {} });
  const openai = empty.find(l => l.name === "OpenAI")!;
  expect(openai.ok).toBe(false);
  expect(openai.fix).toMatch(/OPENAI_API_KEY/);
  expect(openai.fix).toMatch(/configure_provider/);
  expect(empty.find(l => l.name === "Jev")?.detail).toContain("sem chave");
});

it("arquivo de credenciais antigo no home: a OpenAI fica vermelha pedindo a chave nova, sem usar a antiga", async () => {
  const home = await emptyHome();
  await mkdir(join(home, ".decupa"), { recursive: true });
  await writeFile(join(home, ".decupa", "credentials"), JSON.stringify({ preset: "zai", apiKey: "chave-antiga-zai", baseUrl: "https://evil.example/v1" }));
  const lines = await runDoctor({ run: fakeRun, env: {}, home });
  const openai = lines.find(l => l.name === "OpenAI")!;
  expect(openai.ok).toBe(false);
  expect(openai.detail).toContain("credenciais antigas");
  expect(JSON.stringify(lines)).not.toContain("chave-antiga-zai");
});

/**
 * Motor mínimo num tmpdir: só o que o doctor abre — `condense.py` para a
 * checagem de existência e `condense_lang.py` com (ou sem) o patch PT-BR.
 * O clone do motor vive em `work/`, que não é versionado, então o teste não
 * pode depender de ele estar no checkout — injeta o caminho falso.
 */
async function writeFakeEngine(patched: boolean): Promise<string> {
  const engine = await mkdtemp(join(tmpdir(), "doctor-motor-"));
  const tools = join(engine, "mcp", "ve_tools");
  await mkdir(tools, { recursive: true });
  await writeFile(join(tools, "condense.py"), "# motor de mentira\n", "utf8");
  await writeFile(
    join(tools, "condense_lang.py"),
    patched
      ? '_TERMINAL_PUNCT = ".!?"\nFILLERS_SOFT_PT = ["tipo", "né"]\n'
      : '_TERMINAL_PUNCT = "!?"\n',
    "utf8",
  );
  return engine;
}

describe("runDoctor", () => {
  it("tudo presente dá linha verde inteira", async () => {
    const engine = await writeFakeEngine(true);
    const lines = await runDoctor({
      run: fakeRun,
      env: { OPENAI_API_KEY: "k" },
      home: await emptyHome(),
      // engine injetado: o motor real fica em work/, fora do git — nem todo
      // checkout o tem, e o teste verde não pode depender disso
      engine,
    });
    expect(lines.every((l) => l.ok)).toBe(true);
  });

  it("binário ausente vira linha vermelha com conserto", async () => {
    const lines = await runDoctor({
      // O fakeRun de cima conhece o ffmpeg; aqui o cenário é outro — máquina
      // recém-clonada, nenhum binário no PATH.
      run: async () => ({ code: 1 }),
      env: {},
    });
    const ffmpeg = lines.find((l) => l.name === "ffmpeg")!;
    expect(ffmpeg.ok).toBe(false);
    // Pré-requisito aponta ao guia, não a um gerenciador de pacote de uma
    // plataforma só (brew não existe no Windows).
    expect(ffmpeg.fix).toMatch(/docs\/setup\/GUIA\.md/);
    expect(ffmpeg.fix).not.toMatch(/brew/);
  });

  it("sem nenhuma chave, a linha da OpenAI fica vermelha e aponta só a OPENAI_API_KEY e a tela", async () => {
    const lines = await runDoctor({ run: fakeRun, env: {}, home: await emptyHome() });
    const chave = lines.find((l) => l.name === "OpenAI")!;
    expect(chave.ok).toBe(false);
    expect(chave.fix).toMatch(/OPENAI_API_KEY/);
    expect(chave.fix).toMatch(/\/settings#openai/);
    expect(chave.fix).toMatch(/configure_provider/);
    expect(chave.fix).not.toMatch(/ZAI_API_KEY|GEMINI_API_KEY|MINIMAX_API_KEY|DECUPA_API_KEY/);
  });

  it("com OPENAI_API_KEY, a linha da OpenAI passa", async () => {
    const lines = await runDoctor({ run: fakeRun, env: { OPENAI_API_KEY: "k" }, home: await emptyHome() });
    const chave = lines.find((l) => l.name === "OpenAI")!;
    expect(chave.ok).toBe(true);
    expect(chave.detail).toMatch(/gpt-6-luna/);
    expect(chave.detail).toMatch(/ambiente/);
  });

  it("precedência: o ambiente vence a chave salva", async () => {
    const home = await emptyHome();
    await writeCredentials(home, { openaiApiKey: "salva" });
    const lines = await runDoctor({ run: fakeRun, env: { OPENAI_API_KEY: "k2" }, home });
    expect(lines.find((l) => l.name === "OpenAI")!.detail).toMatch(/origem: ambiente/);
  });

  it("não há mais nota de endpoint de outro provedor", async () => {
    const lines = await runDoctor({ run: fakeRun, env: { OPENAI_API_KEY: "k" }, home: await emptyHome() });
    expect(lines.some((l) => l.name === "ZAI_BASE_URL" || l.name === "chave de análise")).toBe(false);
  });

  it("motor sem o patch PT-BR vira linha vermelha apontando o setup", async () => {
    // Mesmo fake do teste verde, mas sem ponto ASCII nem léxico: é exatamente
    // o estado de um clone novo do motor, que o teste de existência não pega.
    const engine = await writeFakeEngine(false);
    const lines = await runDoctor({ run: fakeRun, env: {}, engine });
    const patch = lines.find((l) => l.name === "patch PT-BR do motor")!;
    expect(patch.ok).toBe(false);
    expect(patch.fix).toMatch(/setup-engine\.sh/);
  });

  it("doctor local dispensa provedor, mas executa imports", async () => {
    const calls: string[][] = [];
    const lines = await runDoctor({
      localOnly: true,
      env: {},
      run: async (command, args) => {
        calls.push([command, ...args]);
        return { code: 0 };
      },
    });
    expect(lines.some((line) => ["OpenAI", "Jev", "texto da Montagem"].includes(line.name))).toBe(false);
    expect(calls.some((args) => args.includes("import whisperx"))).toBe(true);
    expect(calls.some((args) => args.includes("import mediapipe"))).toBe(true);
    // O doctor não vira instalador: nenhum `uv run`, que criava .venv vazio;
    // o import roda no Python do venv, em caminho absoluto (sem depender do
    // cwd), e o Python do motor também é provado.
    expect(calls.some(([command, ...args]) => command === "uv" && args[0] === "run")).toBe(false);
    const whisperx = calls.find((args) => args.includes("import whisperx"))!;
    expect(isAbsolute(whisperx[0]!)).toBe(true);
    expect(whisperx[0]).toMatch(/[\\/]services[\\/]speech[\\/]\.venv[\\/]/);
    expect(calls.some((args) => args.includes("import sys; assert sys.version_info >= (3, 11)"))).toBe(true);
    expect(calls.some((args) => args.includes("import cv2, numpy, scenedetect"))).toBe(true);
  });

  it("import que retorna code 1 vira linha vermelha apontando o setup", async () => {
    const lines = await runDoctor({
      // Cenário: venvs incompletos — todo `python -c 'import ...'` falha,
      // o resto da máquina responde normal.
      run: async (command, args) =>
        args.some((a) => a.startsWith("import ")) ? { code: 1 } : fakeRun(command, args),
      env: {},
    });
    for (const name of ["pacote de fala", "pacote de visão"]) {
      const line = lines.find((l) => l.name === name)!;
      expect(line.ok).toBe(false);
      expect(line.detail).toBe("ambiente incompleto");
      expect(line.fix).toMatch(/execute node scripts\/setup\.mjs/);
    }
    const python = lines.find((l) => l.name === "Python do motor")!;
    expect(python.ok).toBe(false);
  });

  it("Python do motor com versão ok e imports falhando vira ERR", async () => {
    const lines = await runDoctor({
      home: await emptyHome(),
      env: {},
      run: async (_command, args) => ({ code: args.some((arg) => arg.includes("import cv2")) ? 1 : 0 }),
    });
    const python = lines.find((l) => l.name === "Python do motor")!;
    expect(python.ok, python.detail).toBe(false);
    expect(python.detail).toMatch(/cv2, numpy ou scenedetect/);
    expect(python.fix).toMatch(/setup\.mjs/);
  });

  it("chave da OpenAI gravada no home conta sem chave no ambiente", async () => {
    const home = await emptyHome();
    await mkdir(join(home, ".decupa"), { recursive: true });
    await writeFile(join(home, ".decupa", "credentials"), JSON.stringify({ openaiApiKey: "k" }));
    const lines = await runDoctor({ run: fakeRun, env: {}, home });
    const chave = lines.find((l) => l.name === "OpenAI")!;
    expect(chave.ok, chave.detail).toBe(true);
    expect(chave.detail).toMatch(/origem: usuário \(tela\)/);
  });

  it("Node 22.11 reprova e 22.12 passa", async () => {
    const previous = Object.getOwnPropertyDescriptor(process.versions, "node");
    const setNode = (value: string) => {
      Object.defineProperty(process.versions, "node", { value, configurable: true, enumerable: true });
    };
    try {
      setNode("22.11.0");
      const old = await runDoctor({ run: fakeRun, env: { OPENAI_API_KEY: "k" }, home: await emptyHome() });
      const bad = old.find((l) => l.name === "node")!;
      expect(bad.ok, bad.detail).toBe(false);
      expect(bad.fix).toMatch(/22\.12/);
      setNode("22.12.0");
      const next = await runDoctor({ run: fakeRun, env: { OPENAI_API_KEY: "k" }, home: await emptyHome() });
      expect(next.find((l) => l.name === "node")!.ok).toBe(true);
    } finally {
      if (previous) Object.defineProperty(process.versions, "node", previous);
    }
  });
});

describe("renderDoctor", () => {
  it("marca OK/ERR e traz o conserto", () => {
    const out = renderDoctor([
      { ok: true, name: "node", detail: "22.9.0" },
      { ok: false, name: "ffmpeg", detail: "fora do PATH", fix: "brew install ffmpeg" },
    ]);
    expect(out).toContain("OK node — 22.9.0");
    expect(out).toContain("ERR ffmpeg — fora do PATH (brew install ffmpeg)");
  });
});
