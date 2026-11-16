import { describe, expect, it } from "vitest";
import {
  OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_BASE, OPENAI_LEGACY_NOTICE, OPENAI_MISSING_NOTICE, OPENAI_TEXT_MODEL,
  openAiKey, resolveAssemblyTextProvider, resolveOpenAi,
} from "./provider.ts";

describe("OpenAI fixa", () => {
  it("o destino e os modelos são constantes, sem escolha do usuário", () => {
    expect(OPENAI_BASE).toBe("https://api.openai.com/v1/chat/completions");
    expect(OPENAI_TEXT_MODEL).toBe("gpt-6-luna");
    expect(OPENAI_ASSEMBLY_TEXT_MODEL).toBe("gpt-6.1-sol");
  });
});

describe("openAiKey", () => {
  it("o ambiente vence o arquivo e espaços não contam", () => {
    expect(openAiKey({ OPENAI_API_KEY: "env" }, { openaiApiKey: "file" })).toBe("env");
    expect(openAiKey({ OPENAI_API_KEY: " " }, { openaiApiKey: "file" })).toBe("file");
    expect(openAiKey({}, null)).toBeUndefined();
  });

  it("nenhuma outra chave de IA vira chave da OpenAI", () => {
    const foreign = { ZAI_API_KEY: "z", GEMINI_API_KEY: "g", MINIMAX_API_KEY: "m", DECUPA_API_KEY: "d", TYPESAFE_API_KEY: "t" };
    expect(openAiKey(foreign, { legacyProvider: true })).toBeUndefined();
  });
});

describe("resolveOpenAi", () => {
  it("resolve origem sem expor a chave", () => {
    expect(resolveOpenAi({ OPENAI_API_KEY: "k" }, null)).toEqual({ configured: true, source: "environment", notice: null });
    expect(resolveOpenAi({}, { openaiApiKey: "k" })).toEqual({ configured: true, source: "credentials", notice: null });
    expect(resolveOpenAi({}, { openaiApiKey: "k", openaiApiKeySource: "user" })).toEqual({ configured: true, source: "user", notice: null });
  });

  it("sem chave pede a chave da OpenAI; arquivo antigo explica que as credenciais antigas não valem", () => {
    expect(resolveOpenAi({}, null)).toEqual({ configured: false, source: "default", notice: OPENAI_MISSING_NOTICE });
    expect(resolveOpenAi({}, { legacyProvider: true })).toEqual({ configured: false, source: "default", notice: OPENAI_LEGACY_NOTICE });
  });
});

describe("resolveAssemblyTextProvider", () => {
  it.each([
    [{ DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai", OPENAI_API_KEY: "fake" }, null, "openai", "environment", true],
    [{ DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai" }, null, "openai", "environment", false],
    [{ DECUPA_ASSEMBLY_TEXT_PROVIDER: "text" }, null, "text", "environment", false],
    [{ DECUPA_ASSEMBLY_TEXT_PROVIDER: "text" }, { openaiApiKey: "fake" }, "text", "environment", true],
    [{}, { assemblyTextProvider: "openai", openaiApiKey: "fake" }, "openai", "credentials", true],
    [{}, { assemblyTextProvider: "openai", openaiApiKey: "fake", assemblyTextProviderSource: "user" as const }, "openai", "user", true],
    [{}, { assemblyTextProvider: "openai", openaiApiKey: "fake", assemblyTextProviderSource: "project" as const }, "text", "default", true],
    [{}, null, "text", "default", false],
    [{ DECUPA_ASSEMBLY_TEXT_PROVIDER: "" }, { assemblyTextProvider: "openai", openaiApiKey: "fake" }, "openai", "credentials", true],
  ] as const)("resolve a tabela de escolha %j / %j", (env, stored, provider, source, configured) => {
    expect(resolveAssemblyTextProvider(env, stored)).toEqual({ provider, source, configured });
  });

  it("valor desconhecido falha na subida, antes de qualquer resolução de chave", () => {
    expect(() => resolveAssemblyTextProvider({ DECUPA_ASSEMBLY_TEXT_PROVIDER: "typo" })).toThrow(/DECUPA_ASSEMBLY_TEXT_PROVIDER/);
    expect(() => resolveAssemblyTextProvider({ DECUPA_ASSEMBLY_TEXT_PROVIDER: "typo" })).toThrow(/"openai"|"text"/);
  });

  it("ambiente vence a escolha salva, mesmo pedindo texto sobre uma escolha openai gravada", () => {
    const stored = { assemblyTextProvider: "openai" as const, openaiApiKey: "fake" };
    expect(resolveAssemblyTextProvider({ DECUPA_ASSEMBLY_TEXT_PROVIDER: "text" }, stored)).toMatchObject({ provider: "text", source: "environment" });
  });

  it("ter a chave da OpenAI não autoriza o Sol sem a escolha explícita", () => {
    expect(resolveAssemblyTextProvider({ OPENAI_API_KEY: "fake" }, null)).toEqual({ provider: "text", source: "default", configured: true });
  });
});
