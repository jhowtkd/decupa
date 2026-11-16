import { ProviderHttpError } from "../../../packages/triage/src/openai-retry.ts";

/** A causa da falha visual deve aparecer sem ecoar corpo ou chave do provedor. */
export function inspectFailure(error: unknown): { message: string; permanent: boolean } {
  const message = error instanceof Error ? error.message : "";
  if (/OPENAI_API_KEY/.test(message)) return { message: "visão: chave OpenAI ausente", permanent: true };
  if (error instanceof ProviderHttpError) {
    if (error.status === 401 || error.status === 403) return { message: "visão: chave OpenAI recusada", permanent: true };
    if (error.code === "insufficient_quota") return { message: "visão: cota OpenAI esgotada", permanent: true };
  }
  if (message === "visão: tempo total de tentativas esgotado") return { message, permanent: false };
  return { message: "inspect: resposta inválida, para revisão", permanent: false };
}
