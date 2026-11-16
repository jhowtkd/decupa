import { dirname } from "node:path";
import { credentialsPath, readCredentials, type Credentials } from "./credentials.ts";
import { mtimeCached } from "./config-cache.ts";
export type AnalysisCredentials = Credentials & {
  openaiApiKeySource?: "user" | "project";
  assemblyTextProviderSource?: "user" | "project";
  typesafeSource?: "user" | "project";
  typesafeApiKeySource?: "user" | "project";
};

/**
 * Só campos conhecidos passam: nada de provedor, endpoint ou chave antiga de
 * um arquivo (nem de um projeto recebido) chega a quem monta o cliente.
 * A configuração do usuário vence a do projeto.
 */
export async function readAnalysisCredentials(dir: string, userDir: string,
  read: typeof readCredentials = readCredentials): Promise<AnalysisCredentials | null> {
  const project = await read(dir).catch(() => null);
  const user = dir === userDir ? project : await read(userDir).catch(() => null);
  if (!project && !user) return null;
  const out: AnalysisCredentials = {};
  if (project?.legacyProvider || user?.legacyProvider) out.legacyProvider = true;
  const openaiApiKey = user?.openaiApiKey ?? project?.openaiApiKey;
  if (openaiApiKey) { out.openaiApiKey = openaiApiKey; out.openaiApiKeySource = user?.openaiApiKey ? "user" : "project"; }
  // A escolha paga do Sol pertence ao computador, não ao projeto recebido.
  const assemblyTextProvider = user?.assemblyTextProvider ?? (project?.assemblyTextProvider === "text" ? "text" : undefined);
  if (assemblyTextProvider) { out.assemblyTextProvider = assemblyTextProvider; out.assemblyTextProviderSource = user?.assemblyTextProvider ? "user" : "project"; }
  const typesafeApiKey = user?.typesafeApiKey ?? project?.typesafeApiKey;
  const typesafe = user?.typesafe ?? project?.typesafe;
  if (typesafeApiKey) { out.typesafeApiKey = typesafeApiKey; out.typesafeApiKeySource = user?.typesafeApiKey ? "user" : "project"; }
  if (typesafe !== undefined) { out.typesafe = typesafe; out.typesafeSource = user?.typesafe !== undefined ? "user" : "project"; }
  return out;
}

/** A instância pertence ao servidor; não retém configurações de outras sessões. */
export function createCredentialsReader(load: typeof readCredentials = readCredentials) {
  const cached = mtimeCached(path => load(dirname(dirname(path))).catch(() => null));
  return Object.assign((dir: string) => cached(credentialsPath(dir)), {
    invalidate: (dir: string): void => { cached.invalidate(credentialsPath(dir)); },
  });
}
