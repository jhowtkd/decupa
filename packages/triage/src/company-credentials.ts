import { readCredentials, writeCredentials, type Credentials } from "./credentials.ts";

function extrasFromEnv(env: Record<string, string | undefined>): Pick<Credentials, "typesafeApiKey" | "typesafe" | "openaiApiKey"> {
  const typesafeApiKey = env.DECUPA_COMPANY_TYPESAFE_API_KEY?.trim() || env.TYPESAFE_API_KEY?.trim();
  const openaiApiKey = env.DECUPA_COMPANY_OPENAI_API_KEY?.trim();
  // Ter uma chave não é consentimento para chamadas pagas, nem no provisionamento.
  const typesafe = env.DECUPA_TYPESAFE === "1" ? true : env.DECUPA_TYPESAFE === "0" ? false : undefined;
  return { ...(typesafeApiKey ? { typesafeApiKey, ...(typesafe !== undefined ? { typesafe } : {}) } : {}),
    ...(openaiApiKey ? { openaiApiKey } : {}) };
}

export function resolveTypeSafe(env: Record<string, string | undefined>, stored?: Credentials & {
  typesafeSource?: "user" | "project"; typesafeApiKeySource?: "user" | "project";
} | null) {
  const configured = Boolean(env.TYPESAFE_API_KEY?.trim() || stored?.typesafeApiKey);
  const flag = env.DECUPA_TYPESAFE?.trim() || undefined;
  const disabled = flag !== undefined ? flag === "0" : stored?.typesafe === false;
  // O estado deve exigir o mesmo valor literal que a criação do cliente.
  const enabled = configured && (flag !== undefined ? env.DECUPA_TYPESAFE === "1" : stored?.typesafe === true);
  const source: "environment" | "user" | "project" | "credentials" | "default" = flag ? "environment" : stored?.typesafe !== undefined ? stored.typesafeSource ?? "credentials"
    : env.TYPESAFE_API_KEY?.trim() ? "environment" : stored?.typesafeApiKey ? stored.typesafeApiKeySource ?? "credentials" : "default";
  return { configured, enabled, source,
    notice: disabled || enabled ? null : configured ? "Decisões automáticas desligadas: ative o Jev →"
      : "Decisões automáticas desligadas: o Jev está sem chave. Configure →" };
}

/** Completa o env da sessão com Jev gravado em ~/.decupa/credentials. */
export function envWithStoredTypeSafe(
  env: Record<string, string | undefined>,
  stored: Credentials | null | undefined,
): Record<string, string | undefined> {
  const next = { ...env };
  if (!next.TYPESAFE_API_KEY?.trim() && stored?.typesafeApiKey) {
    next.TYPESAFE_API_KEY = stored.typesafeApiKey;
  }
  if (!next.DECUPA_TYPESAFE?.trim()) {
    const selected = resolveTypeSafe(env, stored);
    if (stored?.typesafe === false) next.DECUPA_TYPESAFE = "0";
    else if (selected.enabled) next.DECUPA_TYPESAFE = "1";
  }
  return next;
}

/**
 * Credencial da empresa a partir do ambiente: a chave da OpenAI e as do Jev.
 * Não lê disco. Não loga a chave. Sem nenhuma delas, devolve null.
 */
export function companyCredentialsFromEnv(
  env: Record<string, string | undefined> = process.env,
): Credentials | null {
  const extra = extrasFromEnv(env);
  return Object.keys(extra).length ? extra : null;
}

/**
 * Grava `dir/.decupa/credentials` a partir do ambiente. Completa apenas
 * chaves opcionais ausentes; conserva as escolhas do usuário. Ausência de chave
 * continua pedindo o formulário.
 */
export async function installCompanyCredentials(
  dir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ status: "installed" | "skipped" | "absent" }> {
  const extra = extrasFromEnv(env);
  const existing = await readCredentials(dir);
  if (existing) {
    // Luna de empresa só entra na primeira configuração. Remover pela tela
    // não pode ser desfeito na próxima subida pelo ambiente da instalação.
    const missing = {
      ...(!existing.typesafeApiKey && extra.typesafeApiKey
        ? { typesafeApiKey: extra.typesafeApiKey, typesafe: existing.typesafe ?? extra.typesafe } : {}),
      // Arquivo da versão antiga não tem chave da OpenAI: a da empresa preenche a lacuna.
      ...(existing.legacyProvider && !existing.openaiApiKey && extra.openaiApiKey ? { openaiApiKey: extra.openaiApiKey } : {}),
    };
    if (Object.keys(missing).length) {
      await writeCredentials(dir, { ...existing, ...missing });
      return { status: "installed" };
    }
    return { status: "skipped" };
  }
  const creds = companyCredentialsFromEnv(env);
  if (!creds) return { status: "absent" };
  await writeCredentials(dir, creds);
  return { status: "installed" };
}
