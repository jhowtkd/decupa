import { expect, it } from "vitest";
import { analysisClientOptions, createVisualClient, visualClientOptions } from "./analysis-client.ts";
import { OPENAI_VISUAL_BASE } from "./provider.ts";
import { payloadProfileKey } from "./payload-profile.ts";

const env = { OPENAI_API_KEY: "openai-fake" };

it("imagem e texto usam a mesma chave, o mesmo modelo e o mesmo destino", () => {
  expect(visualClientOptions({ env })).toEqual(analysisClientOptions({ env }));
  expect(visualClientOptions({ env })).toMatchObject({ model: "gpt-6-luna", baseUrl: OPENAI_VISUAL_BASE, apiKey: "openai-fake" });
});

it("ambiente vence a chave salva", () => {
  expect(visualClientOptions({ stored: { openaiApiKey: "saved-openai" }, env: {} }).apiKey).toBe("saved-openai");
  expect(visualClientOptions({ stored: { openaiApiKey: "saved-openai" }, env }).apiKey).toBe("openai-fake");
});

it("sem chave da OpenAI a imagem não roda, e nenhuma outra chave a substitui", () => {
  expect(() => visualClientOptions({ env: {} })).toThrow(/OPENAI_API_KEY/);
  expect(() => visualClientOptions({ stored: { legacyProvider: true }, env: { ZAI_API_KEY: "z", TYPESAFE_API_KEY: "t" } })).toThrow(/OPENAI_API_KEY/);
});

it("overrides de teste vencem o ambiente", () => {
  expect(visualClientOptions({ apiKey: "fixture", model: "test", baseUrl: "https://fixture.test", env }).model).toBe("test");
});

it("a chave não altera a identidade, mas orçamento e perfil alteram", () => {
  const fetchImpl = (async () => { throw Error("não deve enviar"); }) as typeof fetch;
  const a = createVisualClient({ env, fetchImpl });
  const b = createVisualClient({ env: { OPENAI_API_KEY: "another-fake" }, fetchImpl });
  expect(a.profileKey).toBe(b.profileKey);
  expect(a.profileKey).not.toBe(payloadProfileKey());
  expect(a.profileKey).not.toBe(payloadProfileKey({ profile: "openai-reasoning-none", maxTokens: 10 }));
});
