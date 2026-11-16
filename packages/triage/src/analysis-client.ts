import type { Credentials } from "./credentials.ts";
import { OpenAiCompatClient, type OpenAiCompatOptions } from "./openai-compat.ts";
import { OPENAI_ASSEMBLY_TEXT_BASE, OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_BASE, OPENAI_TEXT_MODEL, openAiKey, resolveAssemblyTextProvider } from "./provider.ts";
import { payloadProfileKey } from "./payload-profile.ts";
import type { AssemblyTextSelection } from "./provider.ts";

export type AnalysisClientOptions = {
  model?: string;
  apiKey?: string;
  /** Só para testes: o destino real é sempre a OpenAI, nunca vem de arquivo ou ambiente. */
  baseUrl?: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  stored?: Credentials | null;
  env?: Record<string, string | undefined>;
};

function missingKeyError(stored: Credentials | null | undefined): Error {
  const why = stored?.legacyProvider
    ? "As credenciais antigas (outro provedor) não são mais usadas."
    : "Falta a chave da OpenAI.";
  return new Error(`OPENAI_API_KEY não está setada. ${why} Configure em /settings#openai ou exporte OPENAI_API_KEY. ` +
    "Sem a chave a análise não roda — monte o keep-list na mão e passe direto pro `condense.py plan`.");
}

/**
 * Cliente de análise (texto e imagem): sempre OpenAI, sempre o modelo padrão.
 * A chave é só a da OpenAI — a apiKey de um arquivo antigo nunca é usada.
 */
export function analysisClientOptions(opts: AnalysisClientOptions = {}): OpenAiCompatOptions {
  const env = opts.env ?? process.env;
  const apiKey = opts.apiKey ?? openAiKey(env, opts.stored);
  if (!apiKey) throw missingKeyError(opts.stored);
  return {
    apiKey, baseUrl: opts.baseUrl ?? OPENAI_BASE, model: opts.model ?? OPENAI_TEXT_MODEL,
    profile: "openai-reasoning-none", who: "a OpenAI", maxTokens: opts.maxTokens,
    fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs, retries: opts.retries,
  };
}

export function createAnalysisClient(opts: AnalysisClientOptions = {}): OpenAiCompatClient {
  return new OpenAiCompatClient(analysisClientOptions(opts));
}

/** Só o texto da Montagem usa Sol, e só por escolha explícita; o padrão é o modelo geral. */
export function assemblyTextClientOptions(opts: AnalysisClientOptions & { selection?: AssemblyTextSelection } = {}): OpenAiCompatOptions {
  const env = opts.env ?? process.env;
  const selection = opts.selection ?? resolveAssemblyTextProvider(env, opts.stored);
  if (selection.provider === "text") return analysisClientOptions(opts);
  const apiKey = opts.apiKey ?? openAiKey(env, opts.stored);
  if (!apiKey) throw new Error("OPENAI_API_KEY não está setada: o texto da Montagem no GPT-6.1 Sol não roda. Configure em /settings#openai.");
  return { apiKey, baseUrl: OPENAI_ASSEMBLY_TEXT_BASE, model: OPENAI_ASSEMBLY_TEXT_MODEL,
    profile: "openai-reasoning-medium", who: "a OpenAI", maxTokens: opts.maxTokens,
    fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs, retries: opts.retries };
}

export type VisualClientOptions = AnalysisClientOptions;

/** Imagem e texto usam o mesmo modelo e a mesma chave. */
export function visualClientOptions(opts: VisualClientOptions = {}): OpenAiCompatOptions {
  return analysisClientOptions(opts);
}

export function createVisualClient(opts: VisualClientOptions = {}) {
  const resolved = visualClientOptions(opts);
  const client = new OpenAiCompatClient(resolved);
  return {
    model: resolved.model, providerKey: resolved.baseUrl, profileKey: payloadProfileKey(resolved), payloadProfile: "openai-reasoning-none" as const,
    send: (content: unknown[], signal?: AbortSignal, onAttempt?: () => void) => client.send(content, signal, onAttempt),
    usage: () => client.usage(),
  };
}
