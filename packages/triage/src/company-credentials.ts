import { readCredentials, writeCredentials, type Credentials } from "./credentials.ts";

function extrasFromEnv(env: Record<string, string | undefined>): Pick<Credentials, "typesafeApiKey" | "typesafe" | "openaiApiKey"> {
  const typesafeApiKey = env.DECUPA_COMPANY_TYPESAFE_API_KEY?.trim() || env.TYPESAFE_API_KEY?.trim();
  const openaiApiKey = env.DECUPA_COMPANY_OPENAI_API_KEY?.trim();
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
  const enabled = configured && (flag !== undefined ? env.DECUPA_TYPESAFE === "1" : stored?.typesafe === true);
  const source: "environment" | "user" | "project" | "credentials" | "default" = flag ? "environment" : stored?.typesafe !== undefined ? stored.typesafeSource ?? "credentials"
    : env.TYPESAFE_API_KEY?.trim() ? "environment" : stored?.typesafeApiKey ? stored.typesafeApiKeySource ?? "credentials" : "default";
  return { configured, enabled, source,
    notice: disabled || enabled ? null : configured ? "Decisões automáticas desligadas: ative o Jev →"
      : "Decisões automáticas desligadas: o Jev está sem chave. Configure →" };
}

export function resolveVoiceIsolation(env: Record<string, string | undefined>, stored?: Credentials & {
  voiceIsolationSource?: "user" | "project"; elevenlabsApiKeySource?: "user" | "project";
} | null) {
  const configured = Boolean(env.ELEVENLABS_API_KEY?.trim() || stored?.elevenlabsApiKey);
  const flag = env.DECUPA_VOICE_ISOLATION?.trim() || undefined;
  const authorized = flag !== undefined ? env.DECUPA_VOICE_ISOLATION === "1" : stored?.voiceIsolation === true;
  const source: "environment" | "user" | "project" | "credentials" | "default" = flag ? "environment" : stored?.voiceIsolation !== undefined ? stored.voiceIsolationSource ?? "credentials"
    : env.ELEVENLABS_API_KEY?.trim() ? "environment" : stored?.elevenlabsApiKey ? stored.elevenlabsApiKeySource ?? "credentials" : "default";
  return { configured, authorized, enabled: configured && authorized, source };
}

export function voiceIsolationAccess(env: Record<string, string | undefined>, stored?: Credentials | null):
  { apiKey: string } | { reason: "no-key" | "not-authorized" } {
  const apiKey = env.ELEVENLABS_API_KEY?.trim() || stored?.elevenlabsApiKey;
  if (!apiKey) return { reason: "no-key" };
  return resolveVoiceIsolation(env, stored).enabled ? { apiKey } : { reason: "not-authorized" };
}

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

export function companyCredentialsFromEnv(
  env: Record<string, string | undefined> = process.env,
): Credentials | null {
  const extra = extrasFromEnv(env);
  return Object.keys(extra).length ? extra : null;
}

export async function installCompanyCredentials(
  dir: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ status: "installed" | "skipped" | "absent" }> {
  const extra = extrasFromEnv(env);
  const existing = await readCredentials(dir);
  if (existing) {
    const missing = {
      ...(!existing.typesafeApiKey && extra.typesafeApiKey
        ? { typesafeApiKey: extra.typesafeApiKey, typesafe: existing.typesafe ?? extra.typesafe } : {}),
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
