export const OPENAI_BASE = "https://api.openai.com/v1/chat/completions";
export const OPENAI_TEXT_MODEL = "gpt-6-luna";
export const OPENAI_VISUAL_MODEL = "gpt-6-luna";
export const OPENAI_VISUAL_BASE = OPENAI_BASE;
export const OPENAI_ASSEMBLY_TEXT_MODEL = "gpt-6.1-sol";
export const OPENAI_ASSEMBLY_TEXT_EFFORT = "medium";
export const OPENAI_ASSEMBLY_TEXT_BASE = OPENAI_BASE;
export const OPENAI_ASSEMBLY_TEXT_TIMEOUT_MS = 300_000;
export const OPENAI_ASSEMBLY_TEXT_TOTAL_TIMEOUT_MS = 1_800_000;

export type AssemblyTextProvider = "openai" | "text";
export type AssemblyTextSelection = {
  provider: AssemblyTextProvider;
  source: "environment" | "credentials" | "user" | "project" | "default";
  configured: boolean;
};

export const OPENAI_MISSING_NOTICE = "Falta a chave da OpenAI: a análise não roda. Configure →";
export const OPENAI_LEGACY_NOTICE = "As credenciais antigas (outro provedor) não são mais usadas. Informe a chave da OpenAI →";

type StoredOpenAi = { openaiApiKey?: string; openaiApiKeySource?: "user" | "project"; legacyProvider?: boolean } | null | undefined;

export function openAiKey(env: Record<string, string | undefined>, stored?: StoredOpenAi): string | undefined {
  return env.OPENAI_API_KEY?.trim() || stored?.openaiApiKey?.trim() || undefined;
}

export type OpenAiSelection = {
  configured: boolean;
  source: "environment" | "user" | "project" | "credentials" | "default";
  notice: string | null;
};

export function resolveOpenAi(env: Record<string, string | undefined> = process.env, stored?: StoredOpenAi): OpenAiSelection {
  if (env.OPENAI_API_KEY?.trim()) return { configured: true, source: "environment", notice: null };
  if (stored?.openaiApiKey?.trim()) return { configured: true, source: stored.openaiApiKeySource ?? "credentials", notice: null };
  return { configured: false, source: "default", notice: stored?.legacyProvider ? OPENAI_LEGACY_NOTICE : OPENAI_MISSING_NOTICE };
}

export function resolveAssemblyTextProvider(
  env: Record<string, string | undefined> = process.env,
  stored?: { openaiApiKey?: string; assemblyTextProvider?: AssemblyTextProvider;
    assemblyTextProviderSource?: "user" | "project" } | null,
): AssemblyTextSelection {
  const value = env.DECUPA_ASSEMBLY_TEXT_PROVIDER;
  if (value !== undefined && value !== "" && value !== "openai" && value !== "text") {
    throw new Error('DECUPA_ASSEMBLY_TEXT_PROVIDER aceita somente "openai" ou "text".');
  }
  const configured = Boolean(openAiKey(env, stored));
  const saved = stored?.assemblyTextProviderSource === "project" && stored.assemblyTextProvider === "openai" ? undefined : stored?.assemblyTextProvider;
  const provider = value || saved || "text";
  const source = value ? "environment" : saved ? stored?.assemblyTextProviderSource ?? "credentials" : "default";
  return { provider, source, configured };
}
