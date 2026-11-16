import { readFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { credentialsPath, createCredentialsReader, readAnalysisCredentials, readCredentials, writeCredentials } from "@decupa/triage";
import { providerVisual } from "./provider-visual.ts";
import { startApp } from "./server.ts";

/** fetch (undici) ignora Host; o atacante entra por node:http, que honra o header — mesmo truque de local-guard.test.ts. */
function raw(port: number, path: string, method: string, host: string, extraHeaders: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers: { host, ...extraHeaders } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject); req.end(body);
  });
}

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.restoreAllMocks(); });
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "settings-server-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true })); return dir;
}
const openaiUser = { openaiApiKey: "user-openai-key-1234567890" };

/** Replica a fiação real do server.ts: dir é sempre o diretório do usuário (deste computador); loadStored mescla com o projeto. */
async function boot(userDir: string, projectDir?: string, fetchImpl?: typeof fetch) {
  const readStored = createCredentialsReader();
  const loadStored = () => readAnalysisCredentials(projectDir ?? userDir, userDir, readStored);
  const server = createServer((req, res) => {
    void providerVisual(req, res, { dir: userDir, env: {}, loadStored, invalidateStored: readStored.invalidate, fetchImpl });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  cleanup.push(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base };
}

it("GET /settings renderiza só as duas seções (OpenAI e Jev) sem vazar nenhuma chave salva", async () => {
  const user = await folder();
  await writeCredentials(user, { openaiApiKey: "user-luna-key-1234567890", typesafeApiKey: "user-jev-key-1234567890", typesafe: true });
  const { base } = await boot(user);
  const html = await (await fetch(base + "/settings")).text();
  expect(html).toContain('id="openai"'); expect(html).toContain('id="jev"'); expect(html).not.toContain('id="text"');
  expect(html).not.toMatch(/user-luna-key-1234567890|user-jev-key-1234567890/);
});

it("/provider/keys e /provider/visual redirecionam (307) para /settings, inclusive o GET HTML antigo", async () => {
  const user = await folder();
  await writeCredentials(user, openaiUser);
  const { base } = await boot(user);
  for (const [path, headers] of [["/provider/visual", {}], ["/provider/keys", { accept: "text/html" }]] as const) {
    const response = await fetch(base + path, { headers, redirect: "manual" });
    expect(response.status, path).toBe(307); expect(response.headers.get("location")).toBe("/settings");
  }
  // Sem o cabeçalho HTML, /provider/keys continua devolvendo o JSON do estado (API antiga preservada).
  const json = await fetch(base + "/provider/keys");
  expect(json.status).toBe(200); expect(json.headers.get("content-type")).toContain("application/json");
});

it("sem chave da OpenAI NESTE COMPUTADOR, a leitura de /settings abre (estado efetivo) e o teste do Jev segue sem custo", async () => {
  const user = await folder(), project = await folder();
  await writeCredentials(project, { openaiApiKey: "project-key-1234567890" });
  const { base } = await boot(user, project);
  // R3.1 sem-chave: sem 307 e sem 428 na leitura — a tela abre e o estado
  // mostra o efetivo (projeto), sem vazar a chave.
  const page = await fetch(base + "/settings", { redirect: "manual" });
  expect(page.status).toBe(200); expect(await page.text()).toContain('id="openai"');
  const api = await fetch(base + "/settings/state");
  expect(api.status).toBe(200);
  const state = await api.json() as any;
  expect(state.openai).toMatchObject({ configured: true, source: "project" });
  expect(JSON.stringify(state)).not.toContain("project-key-1234567890");
  const test = await fetch(base + "/settings/test", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: '{"section":"jev"}' });
  expect(test.status).toBe(200); expect(await test.json()).toMatchObject({ available: false });
});

it("sem nenhuma chave nem arquivo, o estado pede a chave da OpenAI e o teste da OpenAI não chama a rede", async () => {
  const user = await folder();
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
  const { base } = await boot(user, undefined, fetchImpl);
  const state = await (await fetch(base + "/settings/state")).json() as any;
  expect(state.openai).toMatchObject({ configured: false, source: "default" }); expect(state.openai.notice).toContain("Falta a chave da OpenAI");
  const test = await fetch(base + "/settings/test", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: '{"section":"openai"}' });
  expect(test.status).toBe(200); expect(await test.json()).toMatchObject({ message: "Configure a chave OpenAI antes de testar." });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("estado efetivo vem do usuário antes do projeto; salvar nunca grava no projeto; o projeto não escolhe o Sol", async () => {
  const user = await folder(), project = await folder();
  await writeCredentials(user, openaiUser);
  await writeCredentials(project, { openaiApiKey: "project-openai-key-1234567890", assemblyTextProvider: "openai" });
  const projectBefore = await readFile(credentialsPath(project), "utf8");
  const { base } = await boot(user, project);
  const state = await (await fetch(base + "/settings/state")).json() as any;
  expect(state.openai).toMatchObject({ configured: true, source: "user" });
  expect(state.assemblyText).toMatchObject({ provider: "text", model: "gpt-6-luna" });
  expect(JSON.stringify(state)).not.toMatch(/project-openai-key-1234567890|user-openai-key-1234567890/);
  const saved = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ section: "openai", openaiApiKey: "new-user-openai-key-1234567890" }) });
  expect(saved.status).toBe(200);
  expect(await readCredentials(user)).toEqual({ openaiApiKey: "new-user-openai-key-1234567890" });
  expect(await readFile(credentialsPath(project), "utf8")).toBe(projectBefore);
});

it("POST em qualquer rota /settings sem o cabeçalho Origin é recusado (403), diferente da API antiga /provider/keys", async () => {
  const user = await folder();
  await writeCredentials(user, openaiUser);
  const { base } = await boot(user);
  const noOrigin = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json" }, body: '{"section":"jev","typesafe":false}' });
  expect(noOrigin.status).toBe(403); expect(await noOrigin.json()).toEqual({ error: "origem não permitida" });
  const legacyNoOrigin = await fetch(base + "/provider/keys", { method: "POST", headers: { "content-type": "application/json" }, body: '{"section":"jev","typesafe":false}' });
  expect(legacyNoOrigin.status).toBe(200);
});

it("corpo não-JSON e corpo acima de 16 KB são recusados em /settings, sem gravar nada", async () => {
  const user = await folder();
  await writeCredentials(user, openaiUser);
  const before = await readFile(credentialsPath(user), "utf8");
  const { base } = await boot(user);
  const notJson = await fetch(base + "/settings", { method: "POST", headers: { origin: base }, body: '{"section":"jev","typesafe":false}' });
  expect(notJson.status).toBe(400);
  const tooBig = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ section: "openai", openaiApiKey: "x".repeat(16_384) }) });
  expect(tooBig.status).toBe(400);
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
});

it("/settings/test exige Origin e nunca grava credenciais mesmo com sucesso", async () => {
  const user = await folder();
  await writeCredentials(user, openaiUser);
  const before = await readFile(credentialsPath(user), "utf8");
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
  const { base } = await boot(user, undefined, fetchImpl);
  const noOrigin = await fetch(base + "/settings/test", { method: "POST", headers: { "content-type": "application/json" }, body: '{"section":"openai"}' });
  expect(noOrigin.status).toBe(403);
  const ok = await fetch(base + "/settings/test", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: '{"section":"openai"}' });
  expect(ok.status).toBe(200); expect(await ok.json()).toMatchObject({ message: "Chave funcionando" });
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
});

it("engrenagem com rótulo acessível 'Configurações' aponta para /settings em todas as telas, incluindo ela mesma", async () => {
  const root = new URL("./", import.meta.url);
  for (const file of ["page.html", "assembly/page.html", "assembly/studio.html", "templates/page.html", "settings.html"]) {
    const html = await readFile(new URL(file, root), "utf8");
    expect(html, file).toMatch(/<a href="\/settings" aria-label="Configurações"/);
  }
});

// A partir daqui, servidor real (startApp): cobre o portão genérico de
// Host/Origin do server.ts, que o `boot()` acima (só providerVisual) não
// exercita — a revisão pediu essa confirmação nas rotas novas.
async function realApp(userDir: string) {
  const dir = await folder();
  const app = await startApp({ projectDir: dir, port: 0, providerConfigDir: userDir, env: {} });
  cleanup.push(() => app.close());
  return { base: `http://127.0.0.1:${app.port}`, port: app.port };
}

it("Host fora da lista recebe 403 em /settings, inclusive no GET, antes de qualquer outra checagem", async () => {
  const user = await folder(); await writeCredentials(user, openaiUser);
  const { port } = await realApp(user);
  const get = await raw(port, "/settings", "GET", "attacker.example");
  expect(get.status).toBe(403); expect(get.body).toMatch(/host não permitido/);
  const post = await raw(port, "/settings", "POST", "attacker.example", { "content-type": "application/json", origin: `http://127.0.0.1:${port}` }, '{"section":"jev","typesafe":false}');
  expect(post.status).toBe(403); expect(post.body).toMatch(/host não permitido/);
});

it("Origin de outra origem (não ausente) recebe 403 em POST /settings, mesmo com Host correto", async () => {
  const user = await folder(); await writeCredentials(user, openaiUser);
  const { base } = await realApp(user);
  const response = await fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: "http://evil.example" }, body: '{"section":"jev","typesafe":false}' });
  expect(response.status).toBe(403); expect(await response.json()).toEqual({ error: "origem não permitida" });
});

it("toda resposta de /settings* proíbe iframe (DENY) e as rotas JSON nunca ficam em cache (no-store)", async () => {
  const user = await folder(); await writeCredentials(user, openaiUser);
  const { base } = await realApp(user);
  const page = await fetch(base + "/settings");
  expect(page.headers.get("x-frame-options")?.toLowerCase()).toBe("deny");
  expect(page.headers.get("cache-control")).toBe("no-store");
  const state = await fetch(base + "/settings/state");
  expect(state.headers.get("x-frame-options")?.toLowerCase()).toBe("deny");
  expect(state.headers.get("cache-control")).toBe("no-store");
});

it("campos de provedor, modelo ou endpoint são recusados (400) pela rota HTTP real, preservando OpenAI/Jev e a permissão 0600; arquivo antigo some na primeira gravação", async () => {
  const user = await folder();
  await writeCredentials(user, { openaiApiKey: "user-luna-key-1234567890", typesafeApiKey: "user-jev-key-1234567890", typesafe: true });
  const { base } = await realApp(user);
  const post = (body: unknown) => fetch(base + "/settings", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) });
  const before = await readFile(credentialsPath(user), "utf8");
  for (const body of [{ section: "text", preset: "zai", apiKey: "k" }, { section: "text", apiKey: "k" }, { section: "openai", preset: "zai", openaiApiKey: "new-openai-key-1234567890" },
    { section: "openai", baseUrl: "https://outro.example/v1/chat/completions", openaiApiKey: "new-openai-key-1234567890" }, { section: "openai", model: "gpt-6.1-sol", openaiApiKey: "new-openai-key-1234567890" }]) {
    const response = await post(body);
    expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: "Não foi possível salvar. Confira os campos e as permissões locais." });
  }
  // Nenhuma tentativa recusada mexeu no arquivo.
  expect(await readFile(credentialsPath(user), "utf8")).toBe(before);
  if (process.platform !== "win32") expect((await stat(credentialsPath(user))).mode & 0o777).toBe(0o600);
  // Trocar só a chave da OpenAI não afeta o Jev.
  const keyOnly = await post({ section: "openai", openaiApiKey: "new-openai-key-1234567890" });
  expect(keyOnly.status).toBe(200);
  expect(await readCredentials(user)).toEqual({ openaiApiKey: "new-openai-key-1234567890", typesafeApiKey: "user-jev-key-1234567890", typesafe: true });
  if (process.platform !== "win32") expect((await stat(credentialsPath(user))).mode & 0o777).toBe(0o600);
});

it("/settings/test não grava nada e não muda o mtime do arquivo de credenciais, nem em erro com chave/corpo fabricados", async () => {
  const user = await folder();
  await writeCredentials(user, openaiUser);
  const path = credentialsPath(user);
  const before = await readFile(path, "utf8"); const beforeStat = await stat(path);
  const logSpies = [vi.spyOn(console, "log").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
  const fetchImpl = vi.fn<typeof fetch>(async () => { throw new TypeError("rede indisponível para fake-leak-key-1234567890"); });
  const dir = await folder();
  const app = await startApp({ projectDir: dir, port: 0, providerConfigDir: user, env: {}, fetchImpl });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${app.port}`;
  const response = await fetch(base + "/settings/test", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ section: "openai", key: "typed-fake-leak-key-1234567890" }) });
  expect(response.status).toBe(200);
  const body = await response.json() as { message: string };
  expect(body.message).toBe("Não foi possível conectar");
  expect(JSON.stringify(body)).not.toContain("typed-fake-leak-key-1234567890");
  for (const spy of logSpies) for (const call of spy.mock.calls) expect(call.join(" ")).not.toContain("typed-fake-leak-key-1234567890");
  expect(await readFile(path, "utf8")).toBe(before);
  expect((await stat(path)).mtimeMs).toBe(beforeStat.mtimeMs);
});
