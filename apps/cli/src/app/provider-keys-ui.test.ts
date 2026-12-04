import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { keyProviderState, withVisualNotice } from "./provider-visual.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
function documentStub() {
  const elements = new Map<string, any>();
  const getElementById = (id: string) => {
    if (!elements.has(id)) elements.set(id, { value: "", checked: false, textContent: "", required: false, disabled: false, querySelector: () => ({ disabled: false }) });
    return elements.get(id)!;
  };
  return { getElementById };
}
async function settingsScript() {
  const html = await readFile(new URL("./settings.html", import.meta.url), "utf8");
  return html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
}
const ready = () => new Promise(resolve => setImmediate(resolve));

it("primeira tela pede só a chave da OpenAI, com a do Jev opcional, e envia as escolhas reais do formulário", async () => {
  const html = await readFile(new URL("./provider-setup.html", import.meta.url), "utf8"), document = documentStub();
  let reloads = 0; const bodies: any[] = [];
  const fetch = async (_url: string, opts: RequestInit) => { bodies.push(JSON.parse(String(opts.body))); return new Response('{"configured":true}'); };
  new Script(html.match(/<script>([\s\S]*?)<\/script>/)![1]!).runInNewContext({ document, fetch, location: { reload: () => reloads++ } });
  for (const [id, value] of Object.entries({ openaiKey: "luna", jevKey: "jev" })) document.getElementById(id).value = value;
  await document.getElementById("setup").onsubmit({ preventDefault() {} });
  expect(bodies[0]).toEqual({ openaiApiKey: "luna", typesafeApiKey: "jev", typesafe: true });
  expect(document.getElementById("openaiKey").value).toBe(""); expect(document.getElementById("jevKey").value).toBe(""); expect(reloads).toBe(1);
  document.getElementById("noJev").checked = true;
  await document.getElementById("setup").onsubmit({ preventDefault() {} });
  expect(bodies[1]).toMatchObject({ typesafe: false });
  expect(html).not.toMatch(/preset|Z\.ai|Gemini|MiniMax|endpoint/i);
});

it("primeira tela em branco omite consentimento e chave Jev", async () => {
  const html = await readFile(new URL("./provider-setup.html", import.meta.url), "utf8"), document = documentStub();
  const bodies: any[] = [];
  const fetch = async (_url: string, opts: RequestInit) => { bodies.push(JSON.parse(String(opts.body))); return new Response('{"configured":true}'); };
  new Script(html.match(/<script>([\s\S]*?)<\/script>/)![1]!).runInNewContext({ document, fetch, location: { reload() {} } });
  await document.getElementById("setup").onsubmit({ preventDefault() {} });
  expect(bodies[0]).not.toHaveProperty("typesafe"); expect(bodies[0]).not.toHaveProperty("typesafeApiKey");
  document.getElementById("noJev").checked = true;
  await document.getElementById("setup").onsubmit({ preventDefault() {} });
  expect(bodies[1]).toHaveProperty("typesafe", false);
});

it("tela de configurações tem só três seções, OpenAI, Jev e ElevenLabs, sem campos de preset, modelo ou endpoint", async () => {
  const html = await readFile(new URL("./settings.html", import.meta.url), "utf8");
  expect(html).toContain('<nav aria-label="Seções das configurações"><a href="#openai">OpenAI</a><a href="#jev">Jev</a><a href="#elevenlabs">ElevenLabs</a></nav>');
  expect(html.match(/<section /g)).toHaveLength(3);
  for (const id of ["preset", "model", "endpoint", "textKey", "textForm", "textImages", "testText"]) expect(html).not.toContain(`id="${id}"`);
  expect(html).not.toMatch(/Z\.ai|Gemini|MiniMax|GLM/i);
});

it("tela de configurações salva cada seção sem reenviar a outra chave (OpenAI e Jev via jevForm)", async () => {
  const script = await settingsScript(), document = documentStub();
  const bodies: any[] = [], state = keyProviderState({}, { openaiApiKey: "hidden", typesafeApiKey: "hidden", typesafe: true });
  const fetch = async (_url: string, opts?: RequestInit) => { if (opts?.method === "POST") bodies.push(JSON.parse(String(opts.body))); return new Response(JSON.stringify(state)); };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  document.getElementById("openaiKey").value = "luna-new"; document.getElementById("jevKey").value = "jev-new";
  await document.getElementById("visual").onsubmit({ preventDefault() {}, target: document.getElementById("visual") });
  await document.getElementById("jevForm").onsubmit({ preventDefault() {}, target: document.getElementById("jevForm") });
  expect(bodies).toEqual([{ section: "openai", openaiApiKey: "luna-new" }, { section: "jev", typesafeApiKey: "jev-new", typesafe: true }]);
  expect(document.getElementById("state").textContent).toContain("Chave da OpenAI configurada");
  expect(document.getElementById("jevState").textContent).toContain("Jev configurado");
  for (const id of ["removeVisual", "removeJev"]) await document.getElementById(id).onclick();
  expect(bodies.slice(2)).toEqual([{ section: "openai", removeKey: true }, { section: "jev", removeKey: true }]);
});

it("salvar a seção OpenAI preserva a chave digitada em memória da seção Jev, e vice-versa", async () => {
  const script = await settingsScript(), document = documentStub();
  let stored: import("@decupa/triage").Credentials = { openaiApiKey: "hidden", typesafeApiKey: "hidden", typesafe: true };
  const fetch = async (_url: string, opts?: RequestInit) => {
    if (opts?.method === "POST") { const { section: _section, ...fields } = JSON.parse(String(opts.body)); stored = { ...stored, ...fields }; }
    return new Response(JSON.stringify(keyProviderState({}, stored)));
  };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  Object.assign(document.getElementById("openaiKey"), { value: "openai-in-memory" });
  Object.assign(document.getElementById("assemblyText"), { value: "openai" });
  Object.assign(document.getElementById("jevKey"), { value: "jev-in-memory" });
  Object.assign(document.getElementById("noJev"), { checked: true });
  await document.getElementById("jevForm").onsubmit({ preventDefault() {}, target: document.getElementById("jevForm") });
  expect([document.getElementById("openaiKey").value, document.getElementById("assemblyText").value, document.getElementById("jevKey").value, document.getElementById("noJev").checked])
    .toEqual(["openai-in-memory", "openai", "", true]);
  Object.assign(document.getElementById("jevKey"), { value: "jev-in-memory-2" });
  await document.getElementById("visual").onsubmit({ preventDefault() {}, target: document.getElementById("visual") });
  expect([document.getElementById("openaiKey").value, document.getElementById("jevKey").value]).toEqual(["", "jev-in-memory-2"]);
});

it("edições feitas enquanto o POST está pendente sobrevivem à resposta da seção salva", async () => {
  const script = await settingsScript(), document = documentStub();
  const initial = keyProviderState({}, { openaiApiKey: "hidden", typesafeApiKey: "hidden", typesafe: true });
  let release!: (response: Response) => void;
  const fetch = async (_url: string, opts?: RequestInit) => opts?.method === "POST"
    ? await new Promise<Response>(resolve => { release = resolve; })
    : new Response(JSON.stringify(initial));
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  document.getElementById("openaiKey").value = "submitted-key";
  const pending = document.getElementById("visual").onsubmit({ preventDefault() {}, target: document.getElementById("visual") });
  document.getElementById("openaiKey").value = "newer-key";
  document.getElementById("jevKey").value = "newer-jev-key";
  release(new Response(JSON.stringify(keyProviderState({}, { openaiApiKey: "saved-key", typesafe: true }))));
  await pending;
  expect({ openai: document.getElementById("openaiKey").value, jev: document.getElementById("jevKey").value }).toEqual({ openai: "newer-key", jev: "newer-jev-key" });
});

it("rascunhos de credenciais não chamam localStorage nem sessionStorage", async () => {
  const script = await settingsScript(), document = documentStub();
  const storageCalls: string[] = [];
  const storage = (name: string) => new Proxy({}, { get: (_target, method) => (..._args: unknown[]) => { storageCalls.push(`${name}.${String(method)}`); } });
  const fetch = async () => new Response(JSON.stringify(keyProviderState({}, { typesafe: true })));
  new Script(script).runInNewContext({ document, fetch, localStorage: storage("localStorage"), sessionStorage: storage("sessionStorage") });
  await ready();
  document.getElementById("openaiKey").value = "draft-secret";
  document.getElementById("jevKey").value = "draft-secret";
  expect(storageCalls).toEqual([]);
});

it("select do texto da Montagem reflete o estado e envia a escolha junto da chave", async () => {
  const script = await settingsScript(), document = documentStub();
  const bodies: any[] = [];
  const state = keyProviderState({}, { openaiApiKey: "hidden", assemblyTextProvider: "openai" });
  const fetch = async (_url: string, opts?: RequestInit) => { if (opts?.method === "POST") bodies.push(JSON.parse(String(opts.body))); return new Response(JSON.stringify(state)); };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  expect(document.getElementById("assemblyText").value).toBe("openai");
  expect(document.getElementById("assemblyTextState").textContent).toContain("GPT-6.1 Sol");
  document.getElementById("assemblyText").value = "text";
  document.getElementById("openaiKey").value = "luna-new";
  await document.getElementById("visual").onsubmit({ preventDefault() {}, target: document.getElementById("visual") });
  expect(bodies).toEqual([{ section: "openai", openaiApiKey: "luna-new", assemblyTextProvider: "text" }]);
});

it("select do texto da Montagem avisa que a chave da OpenAI está ausente quando o Sol foi escolhido sem ela", async () => {
  const script = await settingsScript(), document = documentStub();
  const state = keyProviderState({}, { assemblyTextProvider: "openai" });
  const fetch = async () => new Response(JSON.stringify(state));
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  expect(document.getElementById("assemblyText").value).toBe("openai");
  expect(document.getElementById("assemblyTextState").textContent).toContain("chave OpenAI está ausente");
});

it("escolher Sol, remover a chave e salvar de novo omite a escolha conservada", async () => {
  const script = await settingsScript(), document = documentStub();
  let stored: import("@decupa/triage").Credentials = { typesafe: false };
  const bodies: any[] = [];
  const fetch = async (_url: string, opts?: RequestInit) => {
    if (opts?.method === "POST") {
      const body = JSON.parse(String(opts.body)); bodies.push(body);
      if (body.removeKey) delete stored.openaiApiKey;
      else {
        if (body.openaiApiKey) stored.openaiApiKey = body.openaiApiKey;
        if (body.assemblyTextProvider) stored.assemblyTextProvider = body.assemblyTextProvider;
      }
    }
    return new Response(JSON.stringify(keyProviderState({}, stored)));
  };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  const submit = () => document.getElementById("visual").onsubmit({ preventDefault() {}, target: document.getElementById("visual") });
  document.getElementById("assemblyText").value = "openai";
  document.getElementById("openaiKey").value = "fake-key-1234567890123";
  await submit(); expect(bodies[0]).toHaveProperty("assemblyTextProvider", "openai");
  await document.getElementById("removeVisual").onclick();
  expect(document.getElementById("assemblyText").value).toBe("openai");
  expect(document.getElementById("assemblyTextState").textContent).toContain("chave OpenAI está ausente");
  await submit();
  expect(bodies[2]).toEqual({ section: "openai", openaiApiKey: "" });
  expect(stored).toMatchObject({ assemblyTextProvider: "openai" });
  expect(document.getElementById("message").textContent).toContain("Configuração salva");
});

it("banner atualiza o aviso e some após a configuração", async () => {
  let height = 96;
  const setProperty = vi.fn(), link = { textContent: "" }, banner = { hidden: false, querySelector: () => link, getBoundingClientRect: () => ({ height }) };
  let state = keyProviderState({}, null);
  vi.stubGlobal("document", { getElementById: () => banner, documentElement: { style: { setProperty } } }); vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(state)));
  const { refreshVisualNotice } = await import("./visual-notice.js"); await refreshVisualNotice();
  expect(link.textContent).toBe("Chaves de IA pendentes: OpenAI, Jev →"); expect(banner.hidden).toBe(false);
  expect(setProperty).toHaveBeenLastCalledWith("--visual-notice-height", "96px");
  height = 144; await refreshVisualNotice();
  expect(setProperty).toHaveBeenLastCalledWith("--visual-notice-height", "144px");
  state = keyProviderState({}, { openaiApiKey: "fake", typesafe: false }); await refreshVisualNotice();
  expect(banner.hidden).toBe(true); expect(link.textContent).toBe("");
  expect(setProperty).toHaveBeenLastCalledWith("--visual-notice-height", "0px");
});

it("arquivo antigo (outro provedor) mostra o aviso para informar a chave da OpenAI, sem usar a chave antiga", async () => {
  const state = keyProviderState({}, { legacyProvider: true, typesafe: false });
  expect(state.openai).toMatchObject({ configured: false });
  expect(state.notice).toContain("credenciais antigas");
  expect(JSON.stringify(state)).not.toMatch(/apiKey|sk-/);
});

it("credencial do Jev guardada não marca Não usar: a tela permite ativar o Jev sem reenviar a chave (jevForm)", async () => {
  const script = await settingsScript(), document = documentStub();
  const state = keyProviderState({}, { openaiApiKey: "hidden", typesafeApiKey: "legacy-hidden-key" });
  const bodies: unknown[] = [];
  const fetch = async (_url: string, opts?: RequestInit) => { if (opts?.method === "POST") bodies.push(JSON.parse(String(opts.body))); return new Response(JSON.stringify(state)); };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  expect(document.getElementById("noJev").checked).toBe(false);
  expect(document.getElementById("jevState").textContent).toContain("ative o Jev");
  expect(document.getElementById("jevKey").value).toBe("");
  await document.getElementById("jevForm").onsubmit({ preventDefault() {}, target: document.getElementById("jevForm") });
  expect(bodies).toEqual([{ section: "jev", typesafeApiKey: "", typesafe: true }]);
});

it("Limpeza empilha o toast acima da altura medida do aviso, sem mudar a posição quando oculto", async () => {
  const page = await readFile(new URL("./page.html", import.meta.url), "utf8");
  const html = withVisualNotice(page, "Chaves de IA pendentes: OpenAI, Jev →");
  expect(html).toMatch(/#toast\s*\{[^}]*z-index:\s*40/s);
  expect(html).toMatch(/#visual-provider-notice\{[^}]*z-index:35/);
  expect(html).toContain("body:has(#visual-provider-notice:not([hidden])) #toast{bottom:calc(32px + var(--visual-notice-height,64px))}");
  expect(withVisualNotice(page, null)).toContain('id="visual-provider-notice" role="status" hidden');
});

it("o teste do Jev fica desabilitado na marcação, sem chamada de teste disponível; o da OpenAI não", async () => {
  const html = await readFile(new URL("./settings.html", import.meta.url), "utf8");
  expect(html).toMatch(/<button id="testJev" type="button" disabled/);
  expect(html).not.toMatch(/<button id="testVisual" type="button" disabled/);
  expect(html).toContain("Este provedor não oferece teste sem custo");
});

it("testVisual consulta /settings/test com a chave digitada e mostra mensagem e origem", async () => {
  const script = await settingsScript(), document = documentStub();
  const calls: any[] = [];
  const state = keyProviderState({}, { openaiApiKey: "hidden" });
  const fetch = async (url: string, opts?: RequestInit) => {
    if (url === "/settings/test") { calls.push(JSON.parse(String(opts?.body))); return new Response(JSON.stringify({ available: true, source: "input", message: "Chave funcionando" })); }
    return new Response(JSON.stringify(state));
  };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  document.getElementById("openaiKey").value = "typed-fake-key-1234567890";
  await document.getElementById("testVisual").onclick();
  expect(calls).toEqual([{ section: "openai", key: "typed-fake-key-1234567890" }]);
  expect(document.getElementById("message").textContent).toBe("Chave funcionando");
  expect(document.getElementById("visualTestSource").textContent).toContain("chave digitada");
});

it("testVisual sem chave digitada testa a chave em uso (sem campo 'key' no corpo)", async () => {
  const script = await settingsScript(), document = documentStub();
  const calls: any[] = [];
  const state = keyProviderState({}, { openaiApiKey: "hidden" });
  const fetch = async (url: string, opts?: RequestInit) => {
    if (url === "/settings/test") { calls.push(JSON.parse(String(opts?.body))); return new Response(JSON.stringify({ available: true, source: "environment", message: "Chave funcionando" })); }
    return new Response(JSON.stringify(state));
  };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  await document.getElementById("testVisual").onclick();
  expect(calls).toEqual([{ section: "openai" }]);
});


it.each(["./page.html", "./assembly/page.html"])("banner de %s preserva falta OpenAI e ativação Jev na página e na atualização", async (page) => {
  const state = keyProviderState({}, { typesafeApiKey: "jev-fake-key" });
  const html = withVisualNotice(await readFile(new URL(page, import.meta.url), "utf8"), state.notice);
  const initial = html.match(/<aside id="visual-provider-notice"[^>]*>([\s\S]*?)<\/aside>/)![1]!;
  expect(initial).toContain("Falta a chave da OpenAI");
  expect(initial).toContain("ative o Jev");
  expect(initial).not.toContain("jev-fake-key");
  const link = { textContent: "", href: "" }, banner = { hidden: true, querySelector: () => link, getBoundingClientRect: () => ({ height: 144 }) };
  vi.stubGlobal("document", { getElementById: () => banner, documentElement: { style: { setProperty: vi.fn() } } });
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(state)));
  const { refreshVisualNotice } = await import("./visual-notice.js");
  await refreshVisualNotice();
  expect(banner.hidden).toBe(false);
  expect(link.textContent).toContain("Falta a chave da OpenAI");
  expect(link.textContent).toContain("ative o Jev");
  expect(link.href).toBe("/settings#openai");
  expect(state.jev.enabled).toBe(false);
});

it("seção da voz isolada diz o que sai do computador e quanto custa, parte desmarcada e salva a chave com a autorização", async () => {
  const html = await readFile(new URL("./settings.html", import.meta.url), "utf8");
  const section = html.match(/<section id="elevenlabs"[\s\S]*?<\/section>/)![0];
  for (const text of ["envia o áudio de cada mídia nova ao Voice Isolator da ElevenLabs", "continuam com o áudio original",
    "1.000 créditos por minuto", "1 hora e 500 MB", "Autorizo enviar o áudio à ElevenLabs"]) expect(section).toContain(text);
  expect(section).toContain('<input id="elevenlabsKey" type="password" autocomplete="off"');

  const script = await settingsScript(), document = documentStub();
  let state = keyProviderState({}, { openaiApiKey: "hidden", elevenlabsApiKey: "hidden-eleven" });
  const bodies: unknown[] = [];
  const fetch = async (_url: string, opts?: RequestInit) => { if (opts?.method === "POST") bodies.push(JSON.parse(String(opts.body))); return new Response(JSON.stringify(state)); };
  new Script(script).runInNewContext({ document, fetch });
  await ready();
  expect(document.getElementById("voiceIsolation").checked).toBe(false);
  expect(document.getElementById("elevenlabsState").textContent).toBe("Origem: credenciais. Chave salva, envio não autorizado: os cortes usam o áudio original.");

  document.getElementById("voiceIsolation").checked = true; document.getElementById("elevenlabsKey").value = "eleven-new";
  document.getElementById("openaiKey").value = "luna-rascunho";
  state = keyProviderState({}, { openaiApiKey: "hidden", elevenlabsApiKey: "hidden-eleven", voiceIsolation: true });
  await document.getElementById("elevenlabsForm").onsubmit({ preventDefault() {}, target: document.getElementById("elevenlabsForm") });
  expect(bodies).toEqual([{ section: "elevenlabs", elevenlabsApiKey: "eleven-new", voiceIsolation: true }]);
  expect(document.getElementById("elevenlabsKey").value).toBe("");
  expect(document.getElementById("openaiKey").value).toBe("luna-rascunho");
  expect(document.getElementById("elevenlabsState").textContent).toContain("Envio autorizado");
  expect(document.getElementById("elevenlabsMessage").textContent).toContain("Configuração salva");

  await document.getElementById("removeElevenlabs").onclick();
  expect(bodies[1]).toEqual({ section: "elevenlabs", removeKey: true });
});
