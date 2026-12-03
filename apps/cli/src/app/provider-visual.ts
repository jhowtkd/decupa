import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { OPENAI_ASSEMBLY_TEXT_EFFORT, OPENAI_ASSEMBLY_TEXT_MODEL, OPENAI_TEXT_MODEL, resolveAssemblyTextProvider, resolveOpenAi, resolveTypeSafe, resolveVoiceIsolation, type Credentials } from "@decupa/triage";
import { readProviderBody } from "./provider-body.ts";
import { optionalProviderKey } from "./provider-validation.ts";
import { saveProviderFields } from "./provider-store.ts";
import { testProviderKey, NO_FREE_KEY_TEST } from "./settings-test.ts";
import { withStudioShell, type EditorUi } from "./assembly/editor-ui.ts";

export function settingsTokens(css: string): string {
  const boundary = css.indexOf("/* == base == */");
  if (boundary < 0) throw new Error("Tokens de Configurações indisponíveis: falta o marcador de base do CSS.");
  return css.slice(0, boundary);
}

export function validateOpenAiProvider(value: unknown): Pick<Credentials, "openaiApiKey" | "assemblyTextProvider"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Configuração inválida.");
  const v = value as Record<string, unknown>;
  if (v.assemblyTextProvider !== undefined && v.assemblyTextProvider !== "openai" && v.assemblyTextProvider !== "text") throw new Error("Escolha o texto da Montagem.");
  if (v.openaiApiKey === undefined && v.assemblyTextProvider === undefined) throw new Error("Configuração inválida.");
  const openaiApiKey = optionalProviderKey(v.openaiApiKey);
  return { ...(openaiApiKey ? { openaiApiKey } : {}),
    ...(v.assemblyTextProvider !== undefined ? { assemblyTextProvider: v.assemblyTextProvider as Credentials["assemblyTextProvider"] } : {}) };
}

export function validateJevProvider(value: unknown): Pick<Credentials, "typesafeApiKey" | "typesafe"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Configuração inválida.");
  const v = value as Record<string, unknown>;
  if (typeof v.typesafe !== "boolean") throw new Error("Configuração inválida.");
  const typesafeApiKey = optionalProviderKey(v.typesafeApiKey);
  return { typesafe: v.typesafe, ...(typesafeApiKey ? { typesafeApiKey } : {}) };
}

export function validateVoiceIsolationProvider(value: unknown): Pick<Credentials, "elevenlabsApiKey" | "voiceIsolation"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Configuração inválida.");
  const v = value as Record<string, unknown>;
  if (typeof v.voiceIsolation !== "boolean") throw new Error("Configuração inválida.");
  const elevenlabsApiKey = optionalProviderKey(v.elevenlabsApiKey);
  return { voiceIsolation: v.voiceIsolation, ...(elevenlabsApiKey ? { elevenlabsApiKey } : {}) };
}

const SECTIONS = {
  openai: { key: "openaiApiKey", fields: ["openaiApiKey", "assemblyTextProvider"], validate: validateOpenAiProvider, removed: {} },
  jev: { key: "typesafeApiKey", fields: ["typesafeApiKey", "typesafe"], validate: validateJevProvider, removed: { typesafe: false } },
  elevenlabs: { key: "elevenlabsApiKey", fields: ["elevenlabsApiKey", "voiceIsolation"], validate: validateVoiceIsolationProvider, removed: { voiceIsolation: false } },
} as const;

export function keyProviderState(env: Record<string, string | undefined>, stored: Credentials | null) {
  const openai = resolveOpenAi(env, stored), jev = resolveTypeSafe(env, stored);
  const assemblyText = assemblyTextProviderState(env, stored);
  const combined = jev.configured ? `${openai.notice} ${jev.notice}` : "Chaves de IA pendentes: OpenAI, Jev →";
  return { openai, jev, assemblyText, voiceIsolation: resolveVoiceIsolation(env, stored),
    notice: openai.notice && jev.notice ? combined : openai.notice ?? jev.notice };
}

export function assemblyTextProviderState(env: Record<string, string | undefined>, stored: Credentials | null) {
  const selection = resolveAssemblyTextProvider(env, stored);
  const sol = selection.provider === "openai";
  return { ...selection, model: sol ? OPENAI_ASSEMBLY_TEXT_MODEL : OPENAI_TEXT_MODEL, effort: sol ? OPENAI_ASSEMBLY_TEXT_EFFORT : "none" };
}

export async function providerVisual(req: IncomingMessage, res: ServerResponse, opts: {
  dir: string; env: Record<string, string | undefined>; loadStored: () => Promise<Credentials | null>;
  invalidateStored: (dir: string) => void;
  onJevDisabled?: () => void | Promise<void>;
  fetchImpl?: typeof fetch;
  editorUi?: EditorUi;
}): Promise<boolean> {
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  const studio = opts.editorUi === "studio";
  if (req.method === "GET" && path === "/visual-notice.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    res.end(await readFile(new URL("./visual-notice.js", import.meta.url), "utf8"));
    return true;
  }
  if (req.method === "GET" && path === "/settings/tokens.css") {
    const css = settingsTokens(await readFile(new URL("./assembly/page.css", import.meta.url), "utf8"));
    res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
    res.end(css); return true;
  }
  if (studio && req.method === "GET" && path === "/settings/studio.css") {
    res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
    res.end(await readFile(new URL("./settings-studio.css", import.meta.url), "utf8")); return true;
  }
  if (path === "/provider/visual" || (path === "/provider/keys" && req.method === "GET" && req.headers.accept?.includes("text/html"))) {
    res.writeHead(307, { location: "/settings", "cache-control": "no-store" }); res.end(); return true;
  }
  if (!["/provider/keys", "/settings", "/settings/state", "/settings/test"].includes(path)) return false;
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const settingsPage = async () => {
    const html = await readFile(new URL("./settings.html", import.meta.url), "utf8");
    return studio ? withStudioShell(html, "/settings/studio.css") : html;
  };
  const state = async () => ({ ...keyProviderState(opts.env, await opts.loadStored()),
    keyTests: { jev: { available: false, message: NO_FREE_KEY_TEST } } });
  if (path.startsWith("/settings") && req.method !== "GET" && !req.headers.origin) {
    json(403, { error: "origem não permitida" }); return true;
  }
  if (path === "/settings/test") {
    if (req.method !== "POST") { json(405, { error: "Método inválido." }); return true; }
    try {
      const body = await readProviderBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Configuração inválida.");
      json(200, await testProviderKey(body as Record<string, unknown>, opts.env, await opts.loadStored(), opts.fetchImpl));
    } catch { json(400, { error: "Não foi possível testar. Confira os campos." }); }
    return true;
  }
  if (req.method === "GET") {
    if (path === "/settings") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" });
      res.end(await settingsPage());
    } else json(200, await state());
  } else if (req.method === "POST" && path !== "/settings/state") {
    try {
      const body = await readProviderBody(req) as Record<string, unknown>;
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Configuração inválida.");
      const section = body.section;
      const removing = body.removeKey === true;
      if (typeof section !== "string" || !Object.hasOwn(SECTIONS, section)) throw new Error("Configuração inválida.");
      const config = SECTIONS[section as keyof typeof SECTIONS];
      const allowed: string[] = removing ? ["section", "removeKey"] : ["section", ...config.fields];
      if (Object.keys(body).some(key => !allowed.includes(key))) throw new Error("Configuração inválida.");
      const fields: Partial<Credentials> = removing ? { ...config.removed } : config.validate(body);
      await saveProviderFields(opts.dir, fields, removing ? [config.key] : undefined, opts.invalidateStored, async previous => {
        if ("assemblyTextProvider" in fields && fields.assemblyTextProvider === previous.assemblyTextProvider) delete fields.assemblyTextProvider;
        if ("assemblyTextProvider" in fields && fields.assemblyTextProvider === "openai"
          && !(opts.env.OPENAI_API_KEY?.trim() || fields.openaiApiKey || previous.openaiApiKey || (await opts.loadStored())?.openaiApiKey)) throw new Error("Chave OpenAI ausente.");
      });
      const current = await state();
      if (section === "jev" && !current.jev.enabled) await opts.onJevDisabled?.();
      json(200, current);
    } catch { json(400, { error: "Não foi possível salvar. Confira os campos e as permissões locais." }); }
  } else json(405, { error: "Método inválido." });
  return true;
}

export function withVisualNotice(html: string, notice: string | null): string {
  const banner = `<aside id="visual-provider-notice" role="status"${notice ? "" : " hidden"}><a href="/settings#${notice?.includes("OpenAI") ? "openai" : "jev"}">${notice ?? ""}</a></aside>`;
  const style = `<style>#visual-provider-notice{position:fixed;bottom:16px;left:16px;right:16px;z-index:35;padding:12px 16px;background:var(--panel,#191a1d);color:var(--ink,#f0f0ed);border:1px solid var(--line,#303238);border-radius:6px;font:14px/1.5 system-ui}#visual-provider-notice[hidden]{display:none}#visual-provider-notice a{color:inherit}body:has(#visual-provider-notice:not([hidden])) #toast{bottom:calc(32px + var(--visual-notice-height,64px))}</style>`;
  return html.replace("</head>", style + "</head>").replace(/<body[^>]*>/, "$&" + banner)
    .replace("</body>", '<script type="module" src="/visual-notice.js"></script></body>');
}
