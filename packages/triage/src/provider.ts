/** O Decupa conversa só com a OpenAI (texto, imagem e Montagem) e com o Jev. */
export const OPENAI_BASE = "https://api.openai.com/v1/chat/completions";
/** Análise de texto da Limpeza e da Montagem padrão: um modelo só, sem escolha do usuário. */
export const OPENAI_TEXT_MODEL = "gpt-6-luna";
export const OPENAI_VISUAL_MODEL = "gpt-6-luna";
export const OPENAI_VISUAL_BASE = OPENAI_BASE;
export const OPENAI_ASSEMBLY_TEXT_MODEL = "gpt-6.1-sol";
export const OPENAI_ASSEMBLY_TEXT_EFFORT = "medium";
export const OPENAI_ASSEMBLY_TEXT_BASE = OPENAI_BASE;
export const OPENAI_ASSEMBLY_TEXT_TIMEOUT_MS = 300_000;
// Comporta 120/240/480 s, a compatibilidade JSON e as retentativas do texto atual.
export const OPENAI_ASSEMBLY_TEXT_TOTAL_TIMEOUT_MS = 1_800_000;

/** "openai" = Sol (escolha explícita); "text" = o modelo padrão (Luna). */
export type AssemblyTextProvider = "openai" | "text";
export type AssemblyTextSelection = {
  provider: AssemblyTextProvider;
  source: "environment" | "credentials" | "user" | "project" | "default";
  configured: boolean;
};

export const OPENAI_MISSING_NOTICE = "Falta a chave da OpenAI: a análise não roda. Configure →";
export const OPENAI_LEGACY_NOTICE = "As credenciais antigas (outro provedor) não são mais usadas. Informe a chave da OpenAI →";

type StoredOpenAi = { openaiApiKey?: string; openaiApiKeySource?: "user" | "project"; legacyProvider?: boolean } | null | undefined;

/** A única chave de IA de texto/imagem: ambiente primeiro, depois o arquivo. Nunca a chave de outro provedor. */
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
  // Um arquivo antigo (z.ai, Gemini, MiniMax ou endpoint próprio) não quebra a abertura: só pede a chave nova.
  return { configured: false, source: "default", notice: stored?.legacyProvider ? OPENAI_LEGACY_NOTICE : OPENAI_MISSING_NOTICE };
}

/** Sol exige escolha explícita; ter a chave não autoriza o modelo mais caro. */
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
  // Um projeto recebido não autoriza enviar texto nem cobrar na conta do usuário.
  const saved = stored?.assemblyTextProviderSource === "project" && stored.assemblyTextProvider === "openai" ? undefined : stored?.assemblyTextProvider;
  const provider = value || saved || "text";
  const source = value ? "environment" : saved ? stored?.assemblyTextProviderSource ?? "credentials" : "default";
  return { provider, source, configured };
}
