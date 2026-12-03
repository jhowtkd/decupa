import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blankProject } from "../assembly/routes.ts";
import { compileScenes, validateProposal } from "../assembly/scenes.ts";
import { createProject } from "../assembly/store.ts";
import type { Analysis } from "../assembly/types.ts";
import { startApp } from "../server.ts";
import { FEEDBACK_TYPES } from "./routes.ts";

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../../..");
const PASSWORD = randomUUID();
const SECRET = randomUUID();
const WINDOW_TOKEN = "token-da-janela-do-plugin";
const LINES: [number, number, string][] = [
  [0.2, 4.2, "Bom dia a todos e obrigado por virem."],
  [5, 11.5, "Essa parte eu vou repetir."],
  [12, 15.5, "A equipe trabalhou muito para chegar aqui."],
];
const executor = { async run() { return { code: 0, stdout: "", stderr: "" }; } };
const stops: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop(); });

async function boot(start = startApp) {
  const base = await mkdtemp(join(tmpdir(), "decupa-feedback-"));
  const root = join(base, "raiz");
  const mediaPath = join(base, "midia", "entrevista.mp4");
  await mkdir(dirname(mediaPath), { recursive: true });
  await writeFile(mediaPath, "mídia sintética do teste de feedback");
  const sha256 = createHash("sha256").update(await readFile(mediaPath)).digest("hex");
  const project = blankProject(randomUUID(), "Entrevista de teste");
  project.assembly.sources = [{
    id: "a", path: mediaPath, sha256, durationSeconds: 24, hasVideo: true, hasAudio: true, fps: { num: 25, den: 1 },
    width: 320, height: 240, role: "speech", included: true, name: "entrevista.mp4",
  }];
  project.analyses = [{
    sourceId: "a", key: "a", status: "ready", wordsStatus: "ready", visual: [],
    visualCoverage: { requested: [], returned: [], missing: [] },
    speech: LINES.map(([start, end, text], index) => ({ id: `a:s${index + 1}`, sourceId: "a", start, end, text })),
    words: LINES.flatMap(([start, end, text], index) => {
      const words = text.split(" ");
      const step = (end - start) / words.length;
      return words.map((word, position) => ({
        id: `a:w${index}-${position}`, sourceId: "a", text: word, confidence: 0.95,
        start: Number((start + position * step).toFixed(3)), end: Number((start + position * step + step * 0.85).toFixed(3)),
      }));
    }),
  } satisfies Analysis];
  project.scenes = validateProposal({
    id: "semente", baseRevision: project.revision, changedSceneIds: ["s1", "s2"],
    scenes: [{ id: "s1", speechIds: ["a:s1"], objective: "Abertura" }, { id: "s2", speechIds: ["a:s3"], objective: "Equipe" }],
  }, project).scenes;
  project.assembly = { ...compileScenes(project, project.scenes), revision: project.revision };
  project.preparation = { id: "preparo", revision: project.revision, mode: "prepare", request: "", status: "ready", stage: "preview", sources: {} };
  await mkdir(join(root, "entrevista"), { recursive: true });
  await createProject(join(root, "entrevista"), project);

  let clock = Date.UTC(2026, 11, 3, 12);
  const app = await start({
    projectsRoot: root, port: 0, autoStart: false, executor, now: () => clock += 1000,
    env: { DECUPA_AUTH_PASSWORD: PASSWORD, DECUPA_SESSION_SECRET: SECRET },
  });
  stops.push(async () => { await app.close(); await rm(base, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${app.port}`;
  const login = await fetch(`${url}/login`, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/json" },
    body: JSON.stringify({ senha: PASSWORD, nome: "Bia da equipe" }),
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const call = (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => fetch(url + path, {
    method, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const saved = async () => (await readdir(join(root, ".decupa", "feedback")).catch(() => [] as string[])).sort();
  return { base, root, url, cookie, call, saved, sha256, mediaPath };
}

const report = (cookie = "") => ({
  tipo: "corte",
  texto: "  Esse trecho devia ter ficado.\n<img src=x onerror=alert(1)>  ",
  item: { id: "a:s2", fonte: "a", inicio: 5, fim: 11.5, texto: "Essa parte eu vou repetir.", fica: false, caminho: "/Users/ana/segredo.mov" },
  senha: PASSWORD, cookie, token: WINDOW_TOKEN,
  contexto: {
    versoes: { plugin: "helper 0123456789ab, janela ba9876543210", resolve: "DaVinci Resolve Studio 21.2.0", sistema: "macOS-15.1-arm64", servidor: "versão forjada" },
    tela: "cortes", projetoResolve: "Aula 12",
    trabalho: { id: "entrevista", revisao: 0, endereco: `https://ana:${PASSWORD}@decupa.exemplo/projects/entrevista/` },
    midias: [{ nome: "entrevista.mp4", segundos: 24, caminho: "/Users/ana/Movies/entrevista.mp4" }, "lixo", { segundos: 3 }],
    senha: PASSWORD, credenciais: { token: WINDOW_TOKEN, cookie },
  },
});

it("grava o relato se a identificação da versão falhar e tenta de novo no próximo envio", async () => {
  vi.resetModules();
  let unavailable = true;
  vi.doMock("node:fs/promises", async (importOriginal) => {
    const fs = await importOriginal<typeof import("node:fs/promises")>();
    return { ...fs, readFile: async (...args: Parameters<typeof fs.readFile>) => {
      if (unavailable && args[0] === join(REPO, "pnpm-lock.yaml")) throw new Error("leitura indisponível");
      return fs.readFile(...args);
    } };
  });
  try {
    const { startApp: start } = await import("../server.ts");
    const { call } = await boot(start);
    const result = await call("/api/feedback", { tipo: "interface", texto: "A janela abriu vazia." });
    expect(result.status).toBe(201);
    const { id } = await result.json() as { id: string };
    const saved = await (await call(`/api/feedback/${id}.json`)).json();
    expect(saved).toMatchObject({ texto: "A janela abriu vazia.", contexto: { versoes: { servidor: null } } });
    unavailable = false;
    const next = await call("/api/feedback", { tipo: "outro", texto: "Segundo relato." });
    expect(next.status).toBe(201);
    const recovered = (await next.json() as { id: string }).id;
    expect(await (await call(`/api/feedback/${recovered}.json`)).json()).toMatchObject({
      contexto: { versoes: { servidor: expect.stringMatching(/\([0-9a-f]{12}\)$/) } },
    });
  } finally {
    vi.doUnmock("node:fs/promises");
  }
});

it("exige sessão e valida tipo, texto e tamanho antes de gravar", async () => {
  const { url, call, saved } = await boot();
  const valid = report();
  const anonymous = await fetch(`${url}/api/feedback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(valid) });
  expect(anonymous.status).toBe(401);
  expect((await fetch(`${url}/api/feedback`)).status).toBe(401);
  expect((await fetch(`${url}/feedback`)).status).toBe(401);

  const refused: [unknown, number, RegExp][] = [
    [{ ...valid, tipo: "inventado" }, 400, /tipo/],
    [{ ...valid, tipo: "toString" }, 400, /tipo/],
    [{ ...valid, tipo: undefined }, 400, /tipo/],
    [{ ...valid, texto: " \n " }, 400, /Escreva/],
    [{ ...valid, texto: 42 }, 400, /Escreva/],
    [{ ...valid, texto: "x".repeat(4001) }, 400, /4000/],
    [{ ...valid, contexto: { excesso: "x".repeat(300_000) } }, 413, /256 KiB/],
    ["[]", 400, /inválido/],
    ["{ quebrado", 400, /inválido/],
  ];
  for (const [body, status, message] of refused) {
    const response = await call("/api/feedback", body);
    expect([response.status, (await response.json() as { error: string }).error]).toEqual([status, expect.stringMatching(message)]);
  }
  expect((await call("/api/feedback", valid, "PUT")).status).toBe(405);
  expect((await call("/api/feedback/20261203T120000000Z-0123abcd.json")).status).toBe(404);
  expect((await call("/api/feedback/..%2F..%2Fentrevista%2Fproject.json")).status).toBe(404);
  expect(await saved()).toEqual([]);
  expect(await (await call("/api/feedback")).json()).toEqual({ tipos: FEEDBACK_TYPES, total: 0, proxima: null, itens: [] });
  expect((await call("/api/feedback", { ...valid, texto: "x".repeat(4000) })).status).toBe(201);
});

it("grava tipo, texto, contexto filtrado e plano de cortes; nenhum segredo ou caminho entra no registro", async () => {
  const { root, call, cookie, sha256, mediaPath } = await boot();
  const created = await call("/api/feedback", report(cookie));
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  const raw = await readFile(join(root, ".decupa", "feedback", `${id}.json`), "utf8");
  const server = (JSON.parse(await readFile(join(REPO, "apps", "cli", "package.json"), "utf8")) as { version: string }).version;
  const record = JSON.parse(raw);
  expect(record).toEqual({
    id, criadoEm: expect.stringMatching(/^2026-12-03T12:\d\d:\d\d\.000Z$/), autor: "Bia da equipe",
    tipo: "corte", texto: "Esse trecho devia ter ficado.\n<img src=x onerror=alert(1)>",
    item: { id: "a:s2", fonte: "a", fonteNome: "entrevista.mp4", sha256, inicio: 5, fim: 11.5, texto: "Essa parte eu vou repetir.", fica: false },
    contexto: {
      versoes: {
        plugin: "helper 0123456789ab, janela ba9876543210", resolve: "DaVinci Resolve Studio 21.2.0", sistema: "macOS-15.1-arm64",
        servidor: expect.stringMatching(new RegExp(`^${server.replaceAll(".", "\\.")} \\([0-9a-f]{12}\\)$`)),
      },
      tela: "cortes", projetoResolve: "Aula 12", trabalho: { id: "entrevista", revisao: 0 },
      midias: [{ nome: "entrevista.mp4", segundos: 24 }],
    },
    plano: {
      revision: 0,
      assembly: {
        name: "Entrevista de teste", fps: { num: 25, den: 1 }, width: 320, height: 240,
        sources: [{ id: "a", name: "entrevista.mp4", sha256, durationSeconds: 24, fps: { num: 25, den: 1 }, role: "speech", included: true }],
        tracks: expect.any(Array),
      },
    },
    tratado: null,
  });
  const cuts = record.plano.assembly.tracks.flatMap((track: { clips: Record<string, unknown>[] }) => track.clips);
  expect(cuts.length).toBeGreaterThan(0);
  for (const cut of cuts) {
    expect(cut).toEqual({
      id: expect.any(String), sceneId: expect.stringMatching(/^s[12]$/), sourceId: "a",
      sourceStartSeconds: expect.any(Number), startFrame: expect.any(Number), durationFrames: expect.any(Number),
    });
  }
  for (const secret of [PASSWORD, SECRET, cookie.split("=")[1]!, WINDOW_TOKEN, "senha", "credenciais", "forjada", mediaPath, "/Users/ana", "caminho", "endereco", "\"path\""]) {
    expect(raw).not.toContain(secret);
  }

  const semProjeto = await call("/api/feedback", { tipo: "interface", texto: "O botão sumiu.", contexto: { trabalho: { id: "../entrevista", revisao: 1 } } });
  const outro = await call("/api/feedback", { tipo: "outro", texto: "Projeto de outro servidor.", item: { texto: "sem fica" }, contexto: { trabalho: { id: "nao-existe", revisao: 7 } } });
  const stored = await Promise.all([semProjeto, outro].map(async response => JSON.parse(await readFile(
    join(root, ".decupa", "feedback", `${(await response.json() as { id: string }).id}.json`), "utf8"))));
  expect(stored.map(entry => [entry.contexto.trabalho, entry.plano, entry.item])).toEqual([[null, null, null], [{ id: "nao-existe", revisao: 7 }, null, null]]);

  const manifest = join(root, "entrevista", "project.json");
  const project = JSON.parse(await readFile(manifest, "utf8"));
  await writeFile(manifest, JSON.stringify({ ...project, revision: 1 }));
  const old = report();
  const response = await call("/api/feedback", { ...old, item: { ...old.item, sha256 } });
  const olderId = (await response.json() as { id: string }).id;
  const older = await (await call(`/api/feedback/${olderId}.json`)).json();
  expect(older).toMatchObject({
    plano: null, contexto: { trabalho: { id: "entrevista", revisao: 0 } },
    item: { id: "a:s2", sha256, inicio: 5, fim: 11.5 },
  });
});

it("a equipe lista, lê, baixa o JSON com os identificadores do caso e marca como tratado", async () => {
  const { root, call, cookie, sha256 } = await boot();
  const first = (await (await call("/api/feedback", report(cookie))).json() as { id: string }).id;
  const second = (await (await call("/api/feedback", { tipo: "interface", texto: "A janela não abriu." })).json() as { id: string }).id;

  const list = await (await call("/api/feedback")).json() as { tipos: unknown; total: number; itens: Record<string, unknown>[] };
  expect([list.tipos, list.total, list.itens.map(entry => entry.id)]).toEqual([FEEDBACK_TYPES, 2, [second, first]]);
  expect(list.itens[1]).toMatchObject({ tipo: "corte", autor: "Bia da equipe", texto: "Esse trecho devia ter ficado.\n<img src=x onerror=alert(1)>", temPlano: true, tratado: null });
  expect(list.itens[0]).toMatchObject({ tipo: "interface", temPlano: false });
  expect(list.itens.some(entry => "plano" in entry)).toBe(false);

  const download = await call(`/api/feedback/${first}.json`);
  expect([download.status, download.headers.get("content-type"), download.headers.get("content-disposition")])
    .toEqual([200, "application/json; charset=utf-8", `attachment; filename="feedback-${first}.json"`]);
  const downloaded = await download.json() as { texto: string; item: Record<string, unknown>; contexto: { trabalho: unknown }; plano: { revision: number; assembly: { sources: { sha256: string }[]; tracks: { clips: { sourceId: string }[] }[] } } };
  expect(downloaded).toEqual(JSON.parse(await readFile(join(root, ".decupa", "feedback", `${first}.json`), "utf8")));
  expect([downloaded.plano.revision, downloaded.contexto.trabalho, downloaded.plano.assembly.sources.map(source => source.sha256)])
    .toEqual([0, { id: "entrevista", revisao: 0 }, [sha256]]);
  expect(downloaded.plano.assembly.tracks.flatMap(track => track.clips).every(cut => cut.sourceId === "a")).toBe(true);
  expect(downloaded.item).toMatchObject({ id: "a:s2", fonte: "a", sha256, inicio: 5, fim: 11.5, fica: false });

  expect((await call(`/api/feedback/${first}`, { tratado: "sim" })).status).toBe(400);
  expect((await call(`/api/feedback/${first}`)).status).toBe(405);
  const done = await call(`/api/feedback/${first}`, { tratado: true });
  expect([done.status, await done.json()]).toEqual([200, expect.objectContaining({ id: first, tratado: { em: expect.stringMatching(/^2026-12-03T/), por: "Bia da equipe" } })]);
  const after = await (await call("/api/feedback")).json() as { itens: { id: string; tratado: unknown }[] };
  expect(after.itens.map(entry => [entry.id, entry.tratado !== null])).toEqual([[second, false], [first, true]]);
  const kept = JSON.parse(await readFile(join(root, ".decupa", "feedback", `${first}.json`), "utf8"));
  expect([kept.texto, kept.plano.assembly.sources[0].sha256, kept.tratado.por]).toEqual([downloaded.texto, sha256, "Bia da equipe"]);
  expect((await (await call(`/api/feedback/${first}`, { tratado: false })).json() as { tratado: unknown }).tratado).toBeNull();
});

it("páginas dão acesso aos relatos antigos sem duplicar os recentes", async () => {
  const { call } = await boot();
  const ids = await Promise.all(Array.from({ length: 51 }, async () => {
    const response = await call("/api/feedback", { tipo: "outro", texto: "Relato de teste" });
    return (await response.json() as { id: string }).id;
  }));
  const page = await (await call("/api/feedback")).json() as { total: number; proxima: string; itens: { id: string }[] };
  expect(page.total).toBe(51);
  expect(page.itens.map(item => item.id)).toEqual(ids.sort().reverse().slice(0, 50));
  const older = await (await call(`/api/feedback?antes=${page.proxima}`)).json() as typeof page;
  expect([older.itens.map(item => item.id), older.proxima]).toEqual([[ids[50]], null]);
  expect((await call("/api/feedback?antes=invalido")).status).toBe(400);
});

it("a lista fica na interface do servidor e escreve o texto sem interpretar marcação", async () => {
  const { url, call } = await boot();
  const page = await call("/feedback");
  expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html; charset=utf-8"]);
  expect(await page.text()).toContain('<script type="module" src="/feedback/page.js"></script>');
  const script = await call("/feedback/page.js");
  expect(script.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
  const source = await script.text();
  expect(source).toContain("node.textContent = text");
  expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/);
  expect((await fetch(`${url}/feedback/page.js`)).status).toBe(401);
  for (const hub of ["page.html", "studio.html"]) {
    expect(await readFile(join(HERE, "..", "hub", hub), "utf8")).toContain('<a href="/feedback">Feedback</a>');
  }
});

it("a janela do plugin oferece exatamente os tipos que o servidor aceita", async () => {
  const html = await readFile(join(REPO, "scripts", "davinci-janela.html"), "utf8");
  const types = /const TYPES = \[([\s\S]*?)\n\];/.exec(html)![1]!;
  expect([...types.matchAll(/\['([a-z]+)',/g)].map(match => match[1])).toEqual(Object.keys(FEEDBACK_TYPES));
});

describe.skipIf(process.platform === "win32")("com o helper do Resolve", () => {
  it("fecha de ponta a ponta: Resolve simulado, janela do plugin, registro, lista da equipe e JSON", async () => {
    const { base, url, call, sha256 } = await boot();
    const text = "Esse trecho devia ter ficado: amarra a cena seguinte.";
    const { stdout } = await run("python3", [join(REPO, "scripts", "davinci-sidecar-e2e.py"), url, base, "Entrevista de teste", text],
      { env: { ...process.env, DECUPA_E2E_SENHA: PASSWORD } });
    const shown = JSON.parse(stdout) as { apontado: Record<string, unknown>; revisao: number };
    expect(shown).toEqual({ apontado: { id: "a:s2", fonte: "a", sha256, inicio: 5, fim: 11.5, texto: "Essa parte eu vou repetir.", fica: false }, revisao: 0 });

    const list = await (await call("/api/feedback")).json() as { itens: { id: string }[] };
    expect(list.itens).toEqual([expect.objectContaining({
      autor: "Editora de teste", tipo: "corte", texto: text, temPlano: true, tratado: null,
      item: { ...shown.apontado, fonteNome: "entrevista.mp4", sha256 },
      contexto: {
        versoes: {
          plugin: expect.stringMatching(/^helper [0-9a-f]{12}, janela [0-9a-f]{12}$/), resolve: "DaVinci Resolve Studio 21.2.0",
          sistema: expect.stringMatching(/\S/), servidor: expect.stringMatching(/^\d/),
        },
        tela: "cortes", projetoResolve: "Entrevista de teste", trabalho: { id: "entrevista", revisao: 0 },
        midias: [{ nome: "entrevista.mp4", segundos: null }],
      },
    })]);
    const downloaded = await (await call(`/api/feedback/${list.itens[0]!.id}.json`)).text();
    expect(JSON.parse(downloaded).plano.assembly.sources).toEqual([expect.objectContaining({ id: "a", sha256 })]);
    for (const secret of [PASSWORD, base, "senha", "token"]) expect(downloaded).not.toContain(secret);
  });
});
