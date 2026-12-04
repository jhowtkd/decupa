import { expect, it } from "vitest";
import { assemblyTextProviderState, keyProviderState, validateJevProvider, validateOpenAiProvider, validateVoiceIsolationProvider } from "./provider-visual.ts";

const stored = { openaiApiKey: "openai-fake" };

it("validateOpenAiProvider aceita assemblyTextProvider isolado, sem exigir a chave", () => {
  expect(validateOpenAiProvider({ assemblyTextProvider: "openai" })).toEqual({ assemblyTextProvider: "openai" });
  expect(validateOpenAiProvider({ assemblyTextProvider: "text" })).toEqual({ assemblyTextProvider: "text" });
});

it("validateOpenAiProvider recusa valor fora de openai/text para o texto da Montagem", () => {
  expect(() => validateOpenAiProvider({ assemblyTextProvider: "sol-direto" })).toThrow(/texto da Montagem/);
});

it("validateOpenAiProvider recusa objeto sem nenhum campo reconhecido", () => {
  expect(() => validateOpenAiProvider({})).toThrow();
  expect(() => validateOpenAiProvider(null)).toThrow();
});

it("validateOpenAiProvider combina a chave e o texto da Montagem no mesmo POST", () => {
  const key = "fake-openai-key-1234567890";
  expect(validateOpenAiProvider({ openaiApiKey: key, assemblyTextProvider: "openai" }))
    .toEqual({ openaiApiKey: key, assemblyTextProvider: "openai" });
});

it("validateJevProvider exige a escolha de usar ou não o Jev e aceita a chave", () => {
  expect(validateJevProvider({ typesafe: true, typesafeApiKey: "jev-fake-key-1234567890" })).toEqual({ typesafe: true, typesafeApiKey: "jev-fake-key-1234567890" });
  expect(validateJevProvider({ typesafe: false })).toEqual({ typesafe: false });
  expect(() => validateJevProvider({ typesafeApiKey: "jev-fake-key-1234567890" })).toThrow();
});

it("validateVoiceIsolationProvider exige a escolha de autorizar ou não o envio e aceita a chave", () => {
  expect(validateVoiceIsolationProvider({ voiceIsolation: true, elevenlabsApiKey: "eleven-fake-key-1234567890" }))
    .toEqual({ voiceIsolation: true, elevenlabsApiKey: "eleven-fake-key-1234567890" });
  expect(validateVoiceIsolationProvider({ voiceIsolation: false, elevenlabsApiKey: "" })).toEqual({ voiceIsolation: false });
  expect(() => validateVoiceIsolationProvider({ elevenlabsApiKey: "eleven-fake-key-1234567890" })).toThrow();
  expect(() => validateVoiceIsolationProvider({ voiceIsolation: "true" })).toThrow();
  expect(() => validateVoiceIsolationProvider(null)).toThrow();
});

it("keyProviderState: a voz isolada aparece sem a chave e não entra no aviso de chaves pendentes", () => {
  const off = keyProviderState({}, stored);
  expect(off.voiceIsolation).toEqual({ configured: false, authorized: false, enabled: false, source: "default" });
  const on = keyProviderState({}, { ...stored, elevenlabsApiKey: "eleven-fake-key", voiceIsolation: true });
  expect(on.voiceIsolation).toMatchObject({ configured: true, authorized: true, enabled: true });
  expect(on.notice).toBe(off.notice);
  expect(JSON.stringify(on)).not.toContain("eleven-fake-key");
});

it("assemblyTextProviderState: openai expõe modelo/esforço fixos sem rede", () => {
  const state = assemblyTextProviderState({ DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai", OPENAI_API_KEY: "fake" }, null);
  expect(state).toMatchObject({ provider: "openai", model: "gpt-6.1-sol", effort: "medium", configured: true });
});

it("assemblyTextProviderState: padrão é o Luna, sem esforço de raciocínio", () => {
  expect(assemblyTextProviderState({}, stored)).toMatchObject({ provider: "text", model: "gpt-6-luna", effort: "none" });
  expect(assemblyTextProviderState({}, null)).toMatchObject({ provider: "text", model: "gpt-6-luna", effort: "none" });
});

it("assemblyTextProviderState: Sol escolhido sem chave da OpenAI aparece como não configurado", () => {
  expect(assemblyTextProviderState({}, { assemblyTextProvider: "openai" })).toMatchObject({ provider: "openai", configured: false });
});

it("keyProviderState: sem nenhuma chave, um aviso só pede as duas", () => {
  const state = keyProviderState({}, null);
  expect(state.notice).toContain("Chaves de IA pendentes");
  expect(state.openai.configured).toBe(false);
  expect(state.jev.configured).toBe(false);
});

it("keyProviderState: com a chave da OpenAI configurada, o aviso da OpenAI some", () => {
  const state = keyProviderState({}, stored);
  expect(state.openai).toMatchObject({ configured: true, notice: null });
});

it("keyProviderState: ter a chave do Jev não liga o Jev, e a tela avisa", () => {
  const state = keyProviderState({}, { ...stored, typesafeApiKey: "jev-fake-key" });
  expect(state.jev).toMatchObject({ configured: true, enabled: false });
  expect(state.notice).toContain("ative o Jev");
});

it("keyProviderState: arquivo de versão antiga avisa que as credenciais antigas não são mais usadas e pede a chave da OpenAI", () => {
  const state = keyProviderState({}, { legacyProvider: true });
  expect(state.openai.configured).toBe(false);
  expect(state.openai.notice).toBe("As credenciais antigas (outro provedor) não são mais usadas. Informe a chave da OpenAI →");
});


it("keyProviderState: sem OpenAI e com chave Jev sem escolha explícita preserva os dois avisos", () => {
  const state = keyProviderState({}, { typesafeApiKey: "jev-fake-key" });
  expect(state.notice).toBe("Falta a chave da OpenAI: a análise não roda. Configure → Decisões automáticas desligadas: ative o Jev →");
  expect(state.jev).toMatchObject({ configured: true, enabled: false });
  expect(JSON.stringify(state)).not.toContain("jev-fake-key");
});

it.each([
  { credentials: null, notice: "Chaves de IA pendentes: OpenAI, Jev →", enabled: false },
  { credentials: { openaiApiKey: "fake" }, notice: "Decisões automáticas desligadas: o Jev está sem chave. Configure →", enabled: false },
  { credentials: { typesafeApiKey: "fake", typesafe: false }, notice: "Falta a chave da OpenAI: a análise não roda. Configure →", enabled: false },
  { credentials: { typesafeApiKey: "fake", typesafe: true }, notice: "Falta a chave da OpenAI: a análise não roda. Configure →", enabled: true },
  { credentials: { openaiApiKey: "fake", typesafeApiKey: "fake" }, notice: "Decisões automáticas desligadas: ative o Jev →", enabled: false },
  { credentials: { openaiApiKey: "fake", typesafe: false }, notice: null, enabled: false },
  { credentials: { openaiApiKey: "fake", typesafeApiKey: "fake", typesafe: true }, notice: null, enabled: true },
])("keyProviderState preserva as combinações de aviso: $credentials", ({ credentials, notice, enabled }) => {
  const state = keyProviderState({}, credentials);
  expect(state.notice).toBe(notice);
  expect(state.jev.enabled).toBe(enabled);
});
