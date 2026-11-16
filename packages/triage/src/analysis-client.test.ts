import { expect, it } from "vitest";
import { analysisClientOptions, assemblyTextClientOptions } from "./analysis-client.ts";
import { OPENAI_ASSEMBLY_TEXT_BASE, OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_BASE, OPENAI_TEXT_MODEL } from "./provider.ts";

// Sem rede: só a montagem das opções.
it("texto e imagem: sempre OpenAI, Luna, perfil sem raciocínio", () => {
  expect(analysisClientOptions({ env: { OPENAI_API_KEY: "k" } })).toMatchObject({
    apiKey: "k", baseUrl: OPENAI_BASE, model: OPENAI_TEXT_MODEL, profile: "openai-reasoning-none", who: "a OpenAI",
  });
});

it("o destino não vem do arquivo: baseUrl, modelo e preset gravados são ignorados", () => {
  const stored = { openaiApiKey: "do-arquivo", baseUrl: "https://evil.example/v1", model: "x", preset: "custom" } as never;
  const opts = analysisClientOptions({ stored, env: {} });
  expect(opts).toMatchObject({ apiKey: "do-arquivo", baseUrl: OPENAI_BASE, model: OPENAI_TEXT_MODEL });
});

it("o ambiente vence a chave gravada", () => {
  expect(analysisClientOptions({ stored: { openaiApiKey: "salva" }, env: { OPENAI_API_KEY: "ambiente" } }).apiKey).toBe("ambiente");
  expect(analysisClientOptions({ stored: { openaiApiKey: "salva" }, env: {} }).apiKey).toBe("salva");
});

it("sem chave da OpenAI falha com mensagem clara, mesmo com chaves de outros provedores no ambiente", () => {
  const foreign = { ZAI_API_KEY: "z", GEMINI_API_KEY: "g", MINIMAX_API_KEY: "m", DECUPA_API_KEY: "d", TYPESAFE_API_KEY: "t" };
  expect(() => analysisClientOptions({ env: foreign })).toThrow(/OPENAI_API_KEY não está setada\. Falta a chave da OpenAI/);
});

it("arquivo antigo: a apiKey antiga NUNCA vira chave da OpenAI e a mensagem explica o motivo", () => {
  const stored = { legacyProvider: true as const };
  const error = (() => { try { analysisClientOptions({ stored, env: {} }); } catch (e) { return e as Error; } })();
  expect(error?.message).toMatch(/credenciais antigas \(outro provedor\) não são mais usadas/);
  // Mesmo que o objeto traga os campos antigos por engano, eles não são lidos.
  expect(() => analysisClientOptions({ stored: { legacyProvider: true, apiKey: "chave-antiga", preset: "zai" } as never, env: {} })).toThrow(/OPENAI_API_KEY/);
});

it("assemblyTextClientOptions: selection 'text' é idêntico ao analysisClientOptions (Luna)", () => {
  const env = { DECUPA_ASSEMBLY_TEXT_PROVIDER: "text", OPENAI_API_KEY: "openai-fake" };
  expect(assemblyTextClientOptions({ env })).toEqual(analysisClientOptions({ env }));
  expect(assemblyTextClientOptions({ env }).profile).toBe("openai-reasoning-none");
});

it("assemblyTextClientOptions: selection 'openai' usa gpt-6.1-sol no perfil medium com a mesma chave", () => {
  const opts = assemblyTextClientOptions({ env: { OPENAI_API_KEY: "openai-fake" }, selection: { provider: "openai", source: "environment", configured: true } });
  expect(opts).toMatchObject({ model: OPENAI_ASSEMBLY_TEXT_MODEL, baseUrl: OPENAI_ASSEMBLY_TEXT_BASE, profile: "openai-reasoning-medium", apiKey: "openai-fake", who: "a OpenAI" });
});

it("assemblyTextClientOptions: ambiente vence a credencial salva", () => {
  const stored = { openaiApiKey: "saved-openai" };
  expect(assemblyTextClientOptions({ stored, env: {}, selection: { provider: "openai", source: "credentials", configured: true } }).apiKey).toBe("saved-openai");
  expect(assemblyTextClientOptions({ stored, env: { OPENAI_API_KEY: "env-openai" }, selection: { provider: "openai", source: "environment", configured: true } }).apiKey).toBe("env-openai");
});

it("assemblyTextClientOptions: sem chave e seleção 'openai', falha explícita (sem cair para outro modelo)", () => {
  expect(() => assemblyTextClientOptions({ env: {}, selection: { provider: "openai", source: "environment", configured: false } })).toThrow(/OPENAI_API_KEY/);
});

it("assemblyTextClientOptions: sem selection explícita, o padrão continua no Luna", () => {
  const opts = assemblyTextClientOptions({ env: { OPENAI_API_KEY: "k" } });
  expect(opts.model).toBe(OPENAI_TEXT_MODEL);
  expect(opts.profile).toBe("openai-reasoning-none");
});
