import { expect, it } from "vitest";
import { readAnalysisCredentials } from "./analysis-credentials.ts";
import type { Credentials } from "./credentials.ts";
import { resolveAssemblyTextProvider } from "./provider.ts";
import { resolveVoiceIsolation } from "./company-credentials.ts";

const project: Credentials = { openaiApiKey: "project-openai" };

it("assemblyTextProvider do usuário vence o do projeto, com a origem marcada 'user'", async () => {
  const user: Credentials = { openaiApiKey: "user-openai", assemblyTextProvider: "openai" };
  const read = async (dir: string) => (dir === "/user" ? user : { ...project, assemblyTextProvider: "text" as const });
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).toMatchObject({ assemblyTextProvider: "openai", assemblyTextProviderSource: "user" });
});

it("sem escolha do usuário, usa text do projeto com origem 'project'", async () => {
  const user: Credentials = { openaiApiKey: "user-openai" };
  const read = async (dir: string) => (dir === "/user" ? user : { ...project, assemblyTextProvider: "text" as const });
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).toMatchObject({ assemblyTextProvider: "text", assemblyTextProviderSource: "project" });
});

it("projeto recebido com openai não ativa o Sol com a chave do usuário", async () => {
  const user: Credentials = { openaiApiKey: "user-openai" };
  const read = async (dir: string) => dir === "/user" ? user : { ...project, assemblyTextProvider: "openai" as const };
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).not.toHaveProperty("assemblyTextProvider");
  expect(result).not.toHaveProperty("assemblyTextProviderSource");
  expect(resolveAssemblyTextProvider({}, result)).toEqual({ provider: "text", source: "default", configured: true });
  expect(resolveAssemblyTextProvider({ DECUPA_ASSEMBLY_TEXT_PROVIDER: "openai" }, result)).toMatchObject({ provider: "openai", source: "environment" });
});

it("nenhum dos dois configurou: o campo e a origem ficam ausentes", async () => {
  const read = async (dir: string) => (dir === "/user" ? { openaiApiKey: "user-openai" } : project);
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).not.toHaveProperty("assemblyTextProvider");
  expect(result).not.toHaveProperty("assemblyTextProviderSource");
});

it("a chave da OpenAI do usuário vence a do projeto, com a origem marcada", async () => {
  const user: Credentials = { openaiApiKey: "user-openai", assemblyTextProvider: "openai" };
  const read = async (dir: string) => (dir === "/user" ? user : { openaiApiKey: "project-openai" });
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).toMatchObject({ openaiApiKey: "user-openai", openaiApiKeySource: "user", assemblyTextProvider: "openai", assemblyTextProviderSource: "user" });
});

it("credenciais antigas no projeto ou no usuário só marcam legacyProvider; nada do outro provedor passa", async () => {
  const old = { legacyProvider: true as const };
  const read = async (dir: string) => (dir === "/user" ? { ...old, typesafeApiKey: "jev" } : old);
  const result = await readAnalysisCredentials("/project", "/user", read);
  expect(result).toMatchObject({ legacyProvider: true, typesafeApiKey: "jev" });
  expect(result).not.toHaveProperty("apiKey");
  expect(result).not.toHaveProperty("preset");
  expect(result).not.toHaveProperty("openaiApiKey");
});

it("a autorização da voz isolada só vale quando é do usuário: projeto recebido não liga o envio, mas pode desligar", async () => {
  const merged = (user: Credentials, received: Credentials) =>
    readAnalysisCredentials("/project", "/user", async (dir: string) => (dir === "/user" ? user : received));
  const forced = await merged({ elevenlabsApiKey: "user-eleven" }, { elevenlabsApiKey: "project-eleven", voiceIsolation: true });
  expect(forced).toMatchObject({ elevenlabsApiKey: "user-eleven", elevenlabsApiKeySource: "user" });
  expect(forced).not.toHaveProperty("voiceIsolation");
  expect(resolveVoiceIsolation({}, forced)).toMatchObject({ configured: true, authorized: false, enabled: false });

  const chosen = await merged({ voiceIsolation: true }, { elevenlabsApiKey: "project-eleven", voiceIsolation: false });
  expect(chosen).toMatchObject({ voiceIsolation: true, voiceIsolationSource: "user" });
  expect(chosen).not.toHaveProperty("elevenlabsApiKey");
  expect(resolveVoiceIsolation({ DECUPA_VOICE_ISOLATION: "1" }, chosen)).toMatchObject({ configured: false, enabled: false });

  const off = await merged({ elevenlabsApiKey: "user-eleven" }, { voiceIsolation: false });
  expect(off).toMatchObject({ voiceIsolation: false, voiceIsolationSource: "project" });
});
