import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { credentialsPath, readCredentials, readWindowsAcl, writeCredentials } from "./credentials.ts";
import { isRestrictedSddlAcl, parseWhoamiUserSid } from "./windows-acl.ts";

const run = promisify(execFile);
const windowsCommandOptions = { shell: false, windowsHide: true, timeout: 30_000 } as const;

async function expectPrivate(path: string): Promise<void> {
  if (process.platform !== "win32") {
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    return;
  }
  const { stdout } = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"], windowsCommandOptions);
  const sid = parseWhoamiUserSid(stdout);
  expect(isRestrictedSddlAcl(await readWindowsAcl(path), sid)).toBe(true);
}

describe("credentials", () => {
  it("conserva a chave da OpenAI e o Jev, inclusive o desligamento, ao regravar outro campo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-keys-"));
    await writeCredentials(dir, { openaiApiKey: "openai-key", typesafeApiKey: "jev", typesafe: false });
    const path = await writeCredentials(dir, { assemblyTextProvider: "openai" });
    await expectPrivate(path);
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "openai-key", typesafeApiKey: "jev", typesafe: false, assemblyTextProvider: "openai" });
  });

  it("grava e conserva assemblyTextProvider ao regravar outro campo; arquivo sem o campo continua válido", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-assembly-text-"));
    await writeCredentials(dir, { openaiApiKey: "openai-key", assemblyTextProvider: "openai" });
    expect(await readCredentials(dir)).toMatchObject({ assemblyTextProvider: "openai" });
    await writeCredentials(dir, { openaiApiKey: "nova" });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "nova", assemblyTextProvider: "openai" });
    const path = credentialsPath(dir);
    await writeFile(path, JSON.stringify({ openaiApiKey: "sem-campo-novo" }));
    await chmod(path, 0o600);
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "sem-campo-novo" });
  });

  it("recusa valor fora de openai/text e não o lê", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-assembly-text-invalid-"));
    const path = credentialsPath(dir);
    await mkdir(join(dir, ".decupa"), { recursive: true });
    await writeFile(path, JSON.stringify({ openaiApiKey: "k", assemblyTextProvider: "sol-direto" }));
    await chmod(path, 0o600);
    expect(await readCredentials(dir)).not.toHaveProperty("assemblyTextProvider");
  });

  it("grava e lê a chave com o arquivo privado", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-"));
    const path = await writeCredentials(dir, { openaiApiKey: "segredo-teste" });
    expect(path).toBe(credentialsPath(dir));
    await expectPrivate(path);
    expect((await readCredentials(dir))?.openaiApiKey).toBe("segredo-teste");
    expect(await readFile(path, "utf8")).toContain("segredo-teste");
  });

  it("devolve null quando não há arquivo", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-"));
    expect(await readCredentials(dir)).toBeNull();
  });

  it("recusa diretório relativo", () => {
    expect(() => credentialsPath("projeto")).toThrow(/absoluto/);
  });

  it("arquivo ilegível continua sendo erro", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-"));
    await mkdir(join(dir, ".decupa"), { recursive: true });
    await writeFile(credentialsPath(dir), "{não é json");
    await expect(readCredentials(dir)).rejects.toThrow(/ilegíveis/);
  });

  it("restringe permissões existentes antes de reescrever", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-"));
    const path = credentialsPath(dir);
    await writeCredentials(dir, { openaiApiKey: "primeira" });
    if (process.platform === "win32") {
      await run("icacls.exe", [path, "/grant", "*S-1-1-0:R"], windowsCommandOptions);
    } else {
      await chmod(path, 0o644);
    }
    await writeCredentials(dir, { openaiApiKey: "nova" });
    await expectPrivate(path);
    expect((await readCredentials(dir))?.openaiApiKey).toBe("nova");
  });

  it.skipIf(process.platform === "win32")("regrava por arquivo novo e rename, sem truncar o anterior no lugar", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-"));
    const path = await writeCredentials(dir, { openaiApiKey: "primeira" });
    const before = await stat(path);
    await writeCredentials(dir, { openaiApiKey: "nova" });
    expect((await stat(path)).ino).not.toBe(before.ino);
    await expectPrivate(path);
    expect((await readCredentials(dir))?.openaiApiKey).toBe("nova");
  });

  it("conserva a chave do Jev ao reescrever só a da OpenAI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-jev-"));
    await writeCredentials(dir, { openaiApiKey: "analise", typesafeApiKey: "jev-secret", typesafe: true });
    expect((await readCredentials(dir))?.typesafeApiKey).toBe("jev-secret");
    await writeCredentials(dir, { openaiApiKey: "outra" });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "outra", typesafeApiKey: "jev-secret", typesafe: true });
  });

  it("grava a chave da ElevenLabs e a autorização da voz isolada, conserva as duas ao regravar outro campo e remove só a chave", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-elevenlabs-"));
    const path = await writeCredentials(dir, { openaiApiKey: "openai", elevenlabsApiKey: "  eleven-secret ", voiceIsolation: true });
    await expectPrivate(path);
    await writeCredentials(dir, { typesafe: false });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "openai", typesafe: false, elevenlabsApiKey: "eleven-secret", voiceIsolation: true });
    await writeCredentials(dir, { voiceIsolation: false }, { removeKeys: ["elevenlabsApiKey"] });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "openai", typesafe: false, voiceIsolation: false });
    await writeFile(credentialsPath(dir), JSON.stringify({ elevenlabsApiKey: 7, voiceIsolation: "true" }));
    expect(await readCredentials(dir)).toEqual({});
  });

  it("remove só a chave pedida", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-remove-"));
    await writeCredentials(dir, { openaiApiKey: "openai", typesafeApiKey: "jev", typesafe: true });
    await writeCredentials(dir, {}, { removeKeys: ["openaiApiKey"] });
    expect(await readCredentials(dir)).toEqual({ typesafeApiKey: "jev", typesafe: true });
  });
});

describe("arquivo de credenciais antigo (Z.ai, Gemini, MiniMax ou endpoint próprio)", () => {
  const OLD_KEY = "chave-antiga-do-outro-provedor";
  const legacy = { preset: "zai", apiKey: OLD_KEY, baseUrl: "https://outro.example/v1/chat/completions", model: "modelo-antigo", visualProvider: "text" };

  async function legacyDir() {
    const dir = await mkdtemp(join(tmpdir(), "decupa-cred-legacy-"));
    await mkdir(join(dir, ".decupa"), { recursive: true });
    await writeFile(credentialsPath(dir), JSON.stringify(legacy));
    await chmod(credentialsPath(dir), 0o600);
    return dir;
  }

  it("abre sem erro e só marca o arquivo como antigo; nada do outro provedor é lido", async () => {
    const dir = await legacyDir();
    const loaded = await readCredentials(dir);
    expect(loaded).toEqual({ legacyProvider: true });
    expect(JSON.stringify(loaded)).not.toContain(OLD_KEY);
  });

  it("conserva a chave do Jev que já estava no arquivo antigo", async () => {
    const dir = await legacyDir();
    await writeFile(credentialsPath(dir), JSON.stringify({ ...legacy, typesafeApiKey: "jev", typesafe: true, openaiApiKey: "openai" }));
    expect(await readCredentials(dir)).toEqual({ legacyProvider: true, typesafeApiKey: "jev", typesafe: true, openaiApiKey: "openai" });
  });

  it("a próxima gravação descarta os campos antigos do disco", async () => {
    const dir = await legacyDir();
    const path = await writeCredentials(dir, { openaiApiKey: "nova-openai" });
    const disk = await readFile(path, "utf8");
    expect(disk).not.toContain(OLD_KEY);
    expect(disk).not.toContain("preset");
    expect(disk).not.toContain("baseUrl");
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "nova-openai" });
  });
});

it.runIf(process.platform === "win32")("não sobrescreve chave se a proteção Windows falhar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-cred-failure-"));
  const path = await writeCredentials(dir, { openaiApiKey: "anterior" });
  const before = await readFile(path, "utf8");
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = "";
    await expect(writeCredentials(dir, { openaiApiKey: "nova" })).rejects.toThrow(/chave não gravada/);
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
  expect(await readFile(path, "utf8")).toBe(before);
});
