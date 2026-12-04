import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { credentialsPath, readCredentials, writeCredentials } from "./credentials.ts";
import { companyCredentialsFromEnv, envWithStoredTypeSafe, installCompanyCredentials, resolveTypeSafe, resolveVoiceIsolation, voiceIsolationAccess } from "./company-credentials.ts";
import { readAnalysisCredentials } from "./analysis-credentials.ts";
import { createAssemblyDecisionContext } from "../../../apps/cli/src/app/assembly/assembly-decisions.ts";

describe("companyCredentialsFromEnv", () => {
  it("lê a chave da OpenAI da empresa e a do Jev; OPENAI_API_KEY solta do ambiente não é persistida", () => {
    expect(companyCredentialsFromEnv({ DECUPA_COMPANY_OPENAI_API_KEY: "  company-openai ", OPENAI_API_KEY: "env-openai", TYPESAFE_API_KEY: "jev" }))
      .toEqual({ openaiApiKey: "company-openai", typesafeApiKey: "jev" });
    expect(companyCredentialsFromEnv({ OPENAI_API_KEY: "openai" })).toBeNull();
  });

  it("ignora variáveis de outros provedores: não viram credencial", () => {
    expect(companyCredentialsFromEnv({
      DECUPA_COMPANY_API_KEY: "outra", DECUPA_COMPANY_PRESET: "gemini", ZAI_API_KEY: "z", GEMINI_API_KEY: "g", MINIMAX_API_KEY: "m",
    })).toBeNull();
  });

  it("devolve null sem chave e com string vazia", () => {
    expect(companyCredentialsFromEnv({})).toBeNull();
    expect(companyCredentialsFromEnv({ DECUPA_COMPANY_OPENAI_API_KEY: "  ", TYPESAFE_API_KEY: "" })).toBeNull();
  });

  it("ter a chave do Jev não liga o Jev; só DECUPA_TYPESAFE=1 liga", () => {
    expect(companyCredentialsFromEnv({ TYPESAFE_API_KEY: "jev" })).toEqual({ typesafeApiKey: "jev" });
    expect(companyCredentialsFromEnv({ TYPESAFE_API_KEY: "jev", DECUPA_TYPESAFE: "1" })).toEqual({ typesafeApiKey: "jev", typesafe: true });
    expect(companyCredentialsFromEnv({ TYPESAFE_API_KEY: "jev", DECUPA_TYPESAFE: "0" })).toEqual({ typesafeApiKey: "jev", typesafe: false });
  });
});

describe("installCompanyCredentials", () => {
  it("preenche uma chave do Jev sem reativar uma escolha explícita de desligar", async () => {
    const dir = await mkdtemp(join(tmpdir(), "company-disabled-"));
    await writeCredentials(dir, { openaiApiKey: "user-openai", typesafe: false });
    await installCompanyCredentials(dir, { TYPESAFE_API_KEY: "company-jev" });
    expect(await readCredentials(dir)).toMatchObject({ openaiApiKey: "user-openai", typesafeApiKey: "company-jev", typesafe: false });
  });

  it("a chave da OpenAI da empresa entra só na primeira configuração; ambiente puro não altera arquivo existente", async () => {
    const dir = await mkdtemp(join(tmpdir(), "company-keys-"));
    await writeCredentials(dir, { openaiApiKey: "mine", typesafeApiKey: "old-jev", typesafe: false });
    const before = await readFile(credentialsPath(dir), "utf8");
    for (const env of [{ OPENAI_API_KEY: "env-openai" }, { DECUPA_COMPANY_OPENAI_API_KEY: "company-openai", TYPESAFE_API_KEY: "new-jev" }]) {
      expect(await installCompanyCredentials(dir, env)).toEqual({ status: "skipped" });
      expect(await readFile(credentialsPath(dir), "utf8")).toBe(before);
    }
    const first = await mkdtemp(join(tmpdir(), "company-openai-first-"));
    expect(await installCompanyCredentials(first, { DECUPA_COMPANY_OPENAI_API_KEY: "company-openai" })).toEqual({ status: "installed" });
    expect((await readCredentials(first))?.openaiApiKey).toBe("company-openai");
    const absent = await mkdtemp(join(tmpdir(), "company-openai-only-"));
    expect(await installCompanyCredentials(absent, { OPENAI_API_KEY: "env-openai" })).toEqual({ status: "absent" });
    await expect(readFile(credentialsPath(absent))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("grava no diretório do usuário e restringe permissão", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-"));
    expect(await installCompanyCredentials(dir, { DECUPA_COMPANY_OPENAI_API_KEY: "empresa-secret" })).toEqual({ status: "installed" });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "empresa-secret" });
    if (process.platform !== "win32") {
      expect((await stat(credentialsPath(dir))).mode & 0o777).toBe(0o600);
    }
  });

  it("não sobrescreve a chave já gravada", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-keep-"));
    await writeCredentials(dir, { openaiApiKey: "ja-tinha" });
    expect(await installCompanyCredentials(dir, { DECUPA_COMPANY_OPENAI_API_KEY: "nova" })).toEqual({ status: "skipped" });
    expect((await readCredentials(dir))?.openaiApiKey).toBe("ja-tinha");
  });

  it("arquivo de versão antiga (outro provedor) recebe a chave da OpenAI da empresa, sem usar a chave antiga", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-legacy-"));
    await mkdir(join(dir, ".decupa"), { recursive: true });
    await writeFile(credentialsPath(dir), JSON.stringify({ preset: "zai", apiKey: "chave-antiga-zai", typesafeApiKey: "jev-salvo" }));
    expect(await installCompanyCredentials(dir, { DECUPA_COMPANY_OPENAI_API_KEY: "company-openai" })).toEqual({ status: "installed" });
    const after = await readCredentials(dir);
    expect(after).toMatchObject({ openaiApiKey: "company-openai", typesafeApiKey: "jev-salvo" });
    expect(JSON.stringify(after)).not.toContain("chave-antiga-zai");
    expect(await readFile(credentialsPath(dir), "utf8")).not.toContain("chave-antiga-zai");
  });

  it("não cria arquivo quando o ambiente não tem chave", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-absent-"));
    expect(await installCompanyCredentials(dir, {})).toEqual({ status: "absent" });
    await expect(readFile(credentialsPath(dir))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("grava a chave do Jev junto com a da OpenAI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-jev-"));
    expect(await installCompanyCredentials(dir, {
      DECUPA_COMPANY_OPENAI_API_KEY: "empresa-secret", TYPESAFE_API_KEY: "jev-secret", DECUPA_TYPESAFE: "1",
    })).toEqual({ status: "installed" });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "empresa-secret", typesafeApiKey: "jev-secret", typesafe: true });
  });

  it("acrescenta o Jev num arquivo já gravado, sem trocar a chave da OpenAI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "decupa-company-jev-merge-"));
    await writeCredentials(dir, { openaiApiKey: "ja-tinha" });
    expect(await installCompanyCredentials(dir, {
      DECUPA_COMPANY_OPENAI_API_KEY: "nova", TYPESAFE_API_KEY: "jev-secret", DECUPA_TYPESAFE: "1",
    })).toEqual({ status: "installed" });
    expect(await readCredentials(dir)).toEqual({ openaiApiKey: "ja-tinha", typesafeApiKey: "jev-secret", typesafe: true });
  });
});

describe("envWithStoredTypeSafe", () => {
  it.each(["true", "false", "2", " 1 "])("flag %j desliga no estado e no cliente, mesmo com consentimento salvo", flag => {
    const env = { TYPESAFE_API_KEY: "env-key", DECUPA_TYPESAFE: flag };
    const stored = { typesafe: true, typesafeApiKey: "stored-key" };
    expect(resolveTypeSafe(env, stored)).toMatchObject({ enabled: false, source: "environment", notice: "Decisões automáticas desligadas: ative o Jev →" });
    const context = createAssemblyDecisionContext(null, envWithStoredTypeSafe(env, stored));
    expect(context.mode).toBe("off"); expect(context.client).toBeUndefined();
  });
  it.each([
    [{ TYPESAFE_API_KEY: "env-key" }, null],
    [{}, { typesafeApiKey: "legacy-key" }],
  ])("uma chave sem consentimento fica sem cliente e avisa para ativar %j", (env, stored) => {
    expect(resolveTypeSafe(env, stored)).toMatchObject({ configured: true, enabled: false, notice: "Decisões automáticas desligadas: ative o Jev →" });
    const context = createAssemblyDecisionContext(null, envWithStoredTypeSafe(env, stored));
    expect(context.mode).toBe("off"); expect(context.client).toBeUndefined();
  });
  it("preserva desligamento explícito e ambiente vence chave e flag salvas", () => {
    const stored = { typesafeApiKey: "saved", typesafe: false };
    expect(envWithStoredTypeSafe({}, stored)).toMatchObject({ TYPESAFE_API_KEY: "saved", DECUPA_TYPESAFE: "0" });
    expect(envWithStoredTypeSafe({ TYPESAFE_API_KEY: "env", DECUPA_TYPESAFE: "1" }, stored)).toMatchObject({ TYPESAFE_API_KEY: "env", DECUPA_TYPESAFE: "1" });
    expect(resolveTypeSafe({}, stored)).toMatchObject({ enabled: false, notice: null });
    expect(resolveTypeSafe({ DECUPA_TYPESAFE: "0" }, null).notice).toBeNull();
    expect(resolveTypeSafe({}, null).notice).toContain("sem chave");
  });
  it("preenche TYPESAFE_API_KEY e DECUPA_TYPESAFE a partir do arquivo", () => {
    const env = envWithStoredTypeSafe({}, {
      typesafeApiKey: "jev-secret",
      typesafe: true,
    });
    expect(env.TYPESAFE_API_KEY).toBe("jev-secret");
    expect(env.DECUPA_TYPESAFE).toBe("1");
    expect(envWithStoredTypeSafe({ TYPESAFE_API_KEY: "ja-no-env" }, {
      typesafeApiKey: "jev-secret",
    }).TYPESAFE_API_KEY).toBe("ja-no-env");
  });
});

it("usuário vence a chave da OpenAI e os campos do Jev do projeto", async () => {
  const user = await mkdtemp(join(tmpdir(), "keys-user-")), project = await mkdtemp(join(tmpdir(), "keys-project-"));
  await writeCredentials(project, { openaiApiKey: "project-openai", typesafeApiKey: "project-jev", typesafe: true });
  await writeCredentials(user, { openaiApiKey: "user-openai", typesafeApiKey: "user-jev", typesafe: false });
  expect(await readAnalysisCredentials(project, user)).toMatchObject({ openaiApiKey: "user-openai", typesafeApiKey: "user-jev", typesafe: false, typesafeSource: "user" });
});

describe("resolveVoiceIsolation", () => {
  it.each([
    [{ ELEVENLABS_API_KEY: "env-key" }, null, "environment"],
    [{}, { elevenlabsApiKey: "stored-key" }, "credentials"],
  ] as const)("ter a chave não autoriza o envio do áudio %j", (env, stored, source) => {
    expect(resolveVoiceIsolation(env, stored)).toEqual({ configured: true, authorized: false, enabled: false, source });
    expect(voiceIsolationAccess(env, stored)).toEqual({ reason: "not-authorized" });
  });

  it("sem chave não há envio, mesmo autorizado", () => {
    expect(resolveVoiceIsolation({}, null)).toEqual({ configured: false, authorized: false, enabled: false, source: "default" });
    expect(resolveVoiceIsolation({ DECUPA_VOICE_ISOLATION: "1" }, { voiceIsolation: true })).toMatchObject({ configured: false, authorized: true, enabled: false });
    expect(voiceIsolationAccess({ DECUPA_VOICE_ISOLATION: "1", ELEVENLABS_API_KEY: "  " }, { voiceIsolation: true })).toEqual({ reason: "no-key" });
  });

  it("a autorização salva ou DECUPA_VOICE_ISOLATION=1 liberam, e a chave do ambiente vence a salva", () => {
    const stored = { elevenlabsApiKey: "stored-key", voiceIsolation: true };
    expect(resolveVoiceIsolation({}, stored)).toEqual({ configured: true, authorized: true, enabled: true, source: "credentials" });
    expect(voiceIsolationAccess({}, stored)).toEqual({ apiKey: "stored-key" });
    expect(voiceIsolationAccess({ ELEVENLABS_API_KEY: " env-key " }, stored)).toEqual({ apiKey: "env-key" });
    expect(voiceIsolationAccess({ ELEVENLABS_API_KEY: "env-key", DECUPA_VOICE_ISOLATION: "1" }, null)).toEqual({ apiKey: "env-key" });
    expect(resolveVoiceIsolation({ DECUPA_VOICE_ISOLATION: "1" }, { elevenlabsApiKey: "stored-key", voiceIsolation: false }))
      .toMatchObject({ enabled: true, source: "environment" });
  });

  it.each(["", "   "])("flag vazia %j conta como ausente: vale a escolha salva pelo usuário", flag => {
    const env = { DECUPA_VOICE_ISOLATION: flag };
    expect(resolveVoiceIsolation(env, { elevenlabsApiKey: "stored-key", voiceIsolation: true })).toEqual({ configured: true, authorized: true, enabled: true, source: "credentials" });
    expect(resolveVoiceIsolation(env, { elevenlabsApiKey: "stored-key", voiceIsolation: false })).toMatchObject({ authorized: false, enabled: false });
    expect(voiceIsolationAccess(env, { elevenlabsApiKey: "stored-key" })).toEqual({ reason: "not-authorized" });
  });

  it.each(["0", "true", "2", " 1 "])("flag %j nega o envio mesmo com a autorização salva", flag => {
    const stored = { elevenlabsApiKey: "stored-key", voiceIsolation: true };
    expect(resolveVoiceIsolation({ DECUPA_VOICE_ISOLATION: flag }, stored)).toMatchObject({ authorized: false, enabled: false, source: "environment" });
    expect(voiceIsolationAccess({ DECUPA_VOICE_ISOLATION: flag }, stored)).toEqual({ reason: "not-authorized" });
  });
});
