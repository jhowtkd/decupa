import { dirname } from "node:path";
import { credentialsPath, readCredentials, type Credentials } from "./credentials.ts";
import { mtimeCached } from "./config-cache.ts";
export type AnalysisCredentials = Credentials & {
  openaiApiKeySource?: "user" | "project";
  assemblyTextProviderSource?: "user" | "project";
  typesafeSource?: "user" | "project";
  typesafeApiKeySource?: "user" | "project";
  elevenlabsApiKeySource?: "user" | "project";
  voiceIsolationSource?: "user" | "project";
};

export async function readAnalysisCredentials(dir: string, userDir: string,
  read: typeof readCredentials = readCredentials): Promise<AnalysisCredentials | null> {
  const project = await read(dir).catch(() => null);
  const user = dir === userDir ? project : await read(userDir).catch(() => null);
  if (!project && !user) return null;
  const out: AnalysisCredentials = {};
  if (project?.legacyProvider || user?.legacyProvider) out.legacyProvider = true;
  const openaiApiKey = user?.openaiApiKey ?? project?.openaiApiKey;
  if (openaiApiKey) { out.openaiApiKey = openaiApiKey; out.openaiApiKeySource = user?.openaiApiKey ? "user" : "project"; }
  const assemblyTextProvider = user?.assemblyTextProvider ?? (project?.assemblyTextProvider === "text" ? "text" : undefined);
  if (assemblyTextProvider) { out.assemblyTextProvider = assemblyTextProvider; out.assemblyTextProviderSource = user?.assemblyTextProvider ? "user" : "project"; }
  const typesafeApiKey = user?.typesafeApiKey ?? project?.typesafeApiKey;
  const typesafe = user?.typesafe ?? project?.typesafe;
  if (typesafeApiKey) { out.typesafeApiKey = typesafeApiKey; out.typesafeApiKeySource = user?.typesafeApiKey ? "user" : "project"; }
  if (typesafe !== undefined) { out.typesafe = typesafe; out.typesafeSource = user?.typesafe !== undefined ? "user" : "project"; }
  const elevenlabsApiKey = user?.elevenlabsApiKey ?? project?.elevenlabsApiKey;
  const voiceIsolation = user?.voiceIsolation ?? (project?.voiceIsolation === false ? false : undefined);
  if (elevenlabsApiKey) { out.elevenlabsApiKey = elevenlabsApiKey; out.elevenlabsApiKeySource = user?.elevenlabsApiKey ? "user" : "project"; }
  if (voiceIsolation !== undefined) { out.voiceIsolation = voiceIsolation; out.voiceIsolationSource = user?.voiceIsolation !== undefined ? "user" : "project"; }
  return out;
}

export function createCredentialsReader(load: typeof readCredentials = readCredentials) {
  const cached = mtimeCached(path => load(dirname(dirname(path))).catch(() => null));
  return Object.assign((dir: string) => cached(credentialsPath(dir)), {
    invalidate: (dir: string): void => { cached.invalidate(credentialsPath(dir)); },
  });
}
