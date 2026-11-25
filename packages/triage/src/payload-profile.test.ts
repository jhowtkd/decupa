import { expect, it } from "vitest";
import { payloadProfile, payloadProfileKey } from "./payload-profile.ts";

const DEFAULT_PROFILE_JSON = '{"profile":"default","protocol":"chat-completions","inputMode":"frames","effort":"model-default","detail":"provider-default","format":"json_object","budgetField":"max_tokens","maxTokens":16000,"budgetGrowth":"double-to-64000","store":"provider-default"}';
const DEFAULT_PROFILE_HASH = "532a08238655e7c1e369dd5c4d8b151bab82247b54ae2b98e9b68722a6ef4293";
const NONE_PROFILE_JSON = '{"profile":"openai-reasoning-none","protocol":"chat-completions","inputMode":"frames","effort":"none","detail":"auto","format":"json_object","budgetField":"max_completion_tokens","maxTokens":16000,"budgetGrowth":"fixed","store":false}';
const NONE_PROFILE_HASH = "1e95ed34f3d4cb15945527c675465b22dd9937c747d068e386b9c5264e628702";

it("default: objeto e chave de cache idênticos byte a byte ao baseline d1e1c4d", () => {
  expect(JSON.stringify(payloadProfile({}))).toBe(DEFAULT_PROFILE_JSON);
  expect(payloadProfileKey({})).toBe(DEFAULT_PROFILE_HASH);
  expect(payloadProfile({ inputMode: "text", model: "gpt-6-luna" })).toMatchObject({ effort: "model-default" });
  expect(payloadProfile({ jsonObject: false })).toMatchObject({ format: "text" });
});

it("openai-reasoning-none: objeto e chave de cache idênticos byte a byte ao baseline d1e1c4d", () => {
  expect(JSON.stringify(payloadProfile({ profile: "openai-reasoning-none" }))).toBe(NONE_PROFILE_JSON);
  expect(payloadProfileKey({ profile: "openai-reasoning-none" })).toBe(NONE_PROFILE_HASH);
});

it("openai-reasoning-medium tem perfil próprio: texto, esforço medium, orçamento que dobra", () => {
  expect(payloadProfile({ profile: "openai-reasoning-medium" })).toEqual({
    profile: "openai-reasoning-medium", protocol: "chat-completions", inputMode: "text",
    effort: "medium", detail: "provider-default", format: "json_object",
    budgetField: "max_completion_tokens", maxTokens: 16_000, budgetGrowth: "double-to-64000", store: false,
  });
  expect(payloadProfile({ profile: "openai-reasoning-medium", inputMode: "frames" })).toMatchObject({ detail: "provider-default", inputMode: "frames" });
});

it("a chave do perfil medium nunca colide com default/none/outro orçamento, e os dois baselines nunca colidem com medium", () => {
  const medium = payloadProfileKey({ profile: "openai-reasoning-medium" });
  expect(new Set([DEFAULT_PROFILE_HASH, NONE_PROFILE_HASH, medium]).size).toBe(3);
  expect(payloadProfileKey({ profile: "openai-reasoning-medium", maxTokens: 32_000 })).not.toBe(medium);
});
