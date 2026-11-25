import type { IncomingMessage, ServerResponse } from "node:http";
import { readCredentials, writeCredentials, type Credentials } from "@decupa/triage";
import { validateJevProvider, validateOpenAiProvider } from "./provider-visual.ts";
import { readProviderBody } from "./provider-body.ts";

export function validateProvider(value: unknown): Credentials {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Configuração inválida.");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !["openaiApiKey", "typesafe", "typesafeApiKey"].includes(key))) throw new Error("Configuração inválida.");
  const creds: Credentials = validateOpenAiProvider({ openaiApiKey: v.openaiApiKey });
  if (!creds.openaiApiKey) throw new Error("Informe a chave da OpenAI.");
  if (v.typesafe !== undefined || v.typesafeApiKey !== undefined) {
    const jev = validateJevProvider({ ...v, typesafe: v.typesafe ?? true });
    if (jev.typesafeApiKey) creds.typesafeApiKey = jev.typesafeApiKey;
    if (jev.typesafe === false) creds.typesafe = false;
    else if (jev.typesafeApiKey) creds.typesafe = true;
  }
  return creds;
}

export async function providerSetup(req: IncomingMessage, res: ServerResponse, dir: string,
  read: typeof readCredentials = readCredentials): Promise<boolean> {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  if (path !== "/provider" || req.method !== "POST") return false;
  let configured = false;
  try { configured = Boolean((await read(dir))?.openaiApiKey); } catch {}
  if (configured) { json(409, { error: "Chave da OpenAI já configurada neste computador." }); return true; }
  try {
    const creds = validateProvider(await readProviderBody(req));
    await writeCredentials(dir, creds);
    json(200, { configured: true });
  } catch {
    json(400, { error: "Não foi possível salvar. Confira a chave e as permissões locais." });
  }
  return true;
}
