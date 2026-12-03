import { createHash, randomBytes } from "node:crypto";
import { glob, lstat, readFile, readdir } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishAtomic } from "@decupa/cache";
import { requestIdentity } from "../auth.ts";
import { PROJECT_ID_PATTERN } from "../project-root.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../../..");
const MAX_BODY_BYTES = 256 * 1024;
const MAX_TEXT = 4000;
const PAGE_SIZE = 50;
const ID = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;

export const FEEDBACK_TYPES: Record<string, string> = {
  corte: "Corte",
  montagem: "Composição ou montagem",
  transcricao: "Transcrição da fala",
  timeline: "Timeline no Resolve",
  interface: "Interface",
  outro: "Outro",
};

type Json = Record<string, unknown>;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function record(value: unknown): Json | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Json : null;
}

function clip(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function revision(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function json(res: ServerResponse, value: unknown, status = 200): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, "O feedback passa de 256 KiB.");
  let value: Json | null = null;
  try { value = record(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch {}
  if (!value) throw new HttpError(400, "Pedido inválido.");
  return value;
}

function context(raw: unknown) {
  const value = record(raw) ?? {};
  const versions = record(value.versoes) ?? {};
  const job = record(value.trabalho);
  const jobId = clip(job?.id, 300);
  return {
    versoes: { plugin: clip(versions.plugin, 200), resolve: clip(versions.resolve, 200), sistema: clip(versions.sistema, 200) },
    tela: clip(value.tela, 40),
    projetoResolve: clip(value.projetoResolve, 300),
    trabalho: jobId && PROJECT_ID_PATTERN.test(jobId) ? { id: jobId, revisao: revision(job?.revisao) } : null,
    midias: (Array.isArray(value.midias) ? value.midias : []).slice(0, 500).flatMap((entry: unknown) => {
      const media = record(entry);
      const nome = clip(media?.nome, 300);
      return nome ? [{ nome, segundos: finite(media?.segundos) }] : [];
    }),
  };
}

function pointed(raw: unknown) {
  const value = record(raw);
  const texto = clip(value?.texto, 2000);
  if (!value || !texto || typeof value.fica !== "boolean") return null;
  return {
    id: clip(value.id, 200), fonte: clip(value.fonte, 200), inicio: finite(value.inicio), fim: finite(value.fim), texto, fica: value.fica,
    sha256: typeof value.sha256 === "string" && /^[0-9a-f]{64}$/.test(value.sha256) ? value.sha256 : null,
  };
}

function fps(raw: unknown) {
  const rate = record(raw);
  return rate ? { num: finite(rate.num), den: finite(rate.den) } : null;
}

async function plan(projectsRoot: string, id: string, expected: number | null) {
  const dir = resolve(projectsRoot, id);
  if (dirname(dir) !== projectsRoot) return null;
  const manifest = join(dir, "project.json");
  let project: Json | null = null;
  try {
    if (!(await lstat(dir)).isDirectory() || !(await lstat(manifest)).isFile()) return null;
    project = record(JSON.parse(await readFile(manifest, "utf8")));
  } catch {}
  const assembly = record(project?.assembly);
  if (!project || !assembly || !Array.isArray(assembly.sources) || !Array.isArray(assembly.tracks)) return null;
  const current = revision(project.revision);
  if (current === null || (expected !== null && current !== expected)) return null;
  return {
    revision: current,
    assembly: {
      name: clip(assembly.name, 300), fps: fps(assembly.fps), width: finite(assembly.width), height: finite(assembly.height),
      sources: assembly.sources.flatMap((entry: unknown) => {
        const source = record(entry);
        return source ? [{
          id: clip(source.id, 200), name: clip(source.name, 300),
          sha256: typeof source.sha256 === "string" && /^[0-9a-f]{64}$/.test(source.sha256) ? source.sha256 : null,
          durationSeconds: finite(source.durationSeconds), fps: fps(source.fps), role: clip(source.role, 20), included: source.included === true,
        }] : [];
      }),
      tracks: assembly.tracks.flatMap((entry: unknown) => {
        const track = record(entry);
        return track && Array.isArray(track.clips) ? [{
          kind: clip(track.kind, 20), name: clip(track.name, 300),
          clips: track.clips.flatMap((value: unknown) => {
            const cut = record(value);
            return cut ? [{
              id: clip(cut.id, 200), sceneId: clip(cut.sceneId, 200), sourceId: clip(cut.sourceId, 200),
              sourceStartSeconds: finite(cut.sourceStartSeconds), startFrame: finite(cut.startFrame), durationFrames: finite(cut.durationFrames),
            }] : [];
          }),
        }] : [];
      }),
    },
  };
}

let serverVersion: Promise<string | null> | undefined;

function version(): Promise<string | null> {
  serverVersion ??= (async () => {
    const pkg = JSON.parse(await readFile(join(REPO, "apps/cli/package.json"), "utf8")) as { version: string };
    const paths = ["pnpm-lock.yaml"];
    for await (const path of glob(["apps/cli/src/**/*.{ts,js,html,css}", "packages/*/src/**/*.ts"], { cwd: REPO })) {
      if (!/\.(test|gold|test-helper)\./.test(path)) paths.push(path);
    }
    const hash = createHash("sha256");
    for (const path of paths.sort()) hash.update(path).update("\0").update(await readFile(join(REPO, path))).update("\0");
    return `${pkg.version} (${hash.digest("hex").slice(0, 12)})`;
  })().catch(() => {
    serverVersion = undefined;
    return null;
  });
  return serverVersion;
}

function summary(entry: Json): Json {
  const { plano, ...rest } = entry;
  return { ...rest, temPlano: plano !== null && plano !== undefined };
}

export function createFeedbackRoutes(opts: { projectsRoot: string; now?: () => number }) {
  const root = join(opts.projectsRoot, ".decupa", "feedback");
  const now = opts.now ?? Date.now;
  const assets: Record<string, [string, string]> = {
    "/feedback": ["page.html", "text/html"],
    "/feedback/page.js": ["page.js", "application/javascript"],
  };
  const file = (id: string) => join(root, `${id}.json`);

  async function read(id: string): Promise<Json | null> {
    try { return record(JSON.parse(await readFile(file(id), "utf8"))); } catch { return null; }
  }

  function save(entry: Json): Promise<void> {
    return publishAtomic(file(String(entry.id)), `${JSON.stringify(entry, null, 2)}\n`, { durable: true, mode: 0o600 });
  }

  async function create(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const input = await body(req);
    const tipo = typeof input.tipo === "string" && Object.hasOwn(FEEDBACK_TYPES, input.tipo) ? input.tipo : null;
    if (!tipo) throw new HttpError(400, "Escolha o tipo do problema.");
    const texto = typeof input.texto === "string" ? input.texto.trim() : "";
    if (!texto) throw new HttpError(400, "Escreva o que aconteceu.");
    if (texto.length > MAX_TEXT) throw new HttpError(400, `O texto passa de ${MAX_TEXT} caracteres.`);
    const contexto = context(input.contexto);
    const plano = contexto.trabalho ? await plan(opts.projectsRoot, contexto.trabalho.id, contexto.trabalho.revisao) : null;
    const item = pointed(input.item);
    const source = item?.fonte ? plano?.assembly.sources.find(candidate => candidate.id === item.fonte) : undefined;
    const createdAt = new Date(now()).toISOString();
    const id = `${createdAt.replace(/[-:.]/g, "")}-${randomBytes(4).toString("hex")}`;
    await save({
      id, criadoEm: createdAt, autor: requestIdentity(req) ?? null, tipo, texto,
      item: item ? { ...item, fonteNome: source?.name ?? null, sha256: source?.sha256 ?? item.sha256 } : null,
      contexto: { ...contexto, versoes: { ...contexto.versoes, servidor: await version() } },
      plano, tratado: null,
    });
    json(res, { id }, 201);
  }

  async function list(res: ServerResponse, before: string | null): Promise<void> {
    const names = (await readdir(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [] as string[];
      throw error;
    })).filter(name => name.endsWith(".json") && ID.test(name.slice(0, -5))).sort().reverse();
    const page = (before ? names.filter(name => name.slice(0, -5) < before) : names).slice(0, PAGE_SIZE + 1);
    const entries = await Promise.all(page.slice(0, PAGE_SIZE).map(name => read(name.slice(0, -5))));
    const proxima = page.length > PAGE_SIZE ? page[PAGE_SIZE - 1]!.slice(0, -5) : null;
    json(res, { tipos: FEEDBACK_TYPES, total: names.length, proxima, itens: entries.flatMap(entry => entry ? [summary(entry)] : []) });
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (url.pathname === "/api/feedback") {
      if (req.method === "GET") {
        const before = url.searchParams.get("antes");
        if (before !== null && !ID.test(before)) throw new HttpError(400, "Página inválida.");
        return list(res, before);
      }
      if (req.method === "POST") return create(req, res);
      throw new HttpError(405, "Método inválido.");
    }
    const match = /^\/api\/feedback\/([^/]+?)(\.json)?$/.exec(url.pathname);
    const entry = match && ID.test(match[1]!) ? await read(match[1]!) : null;
    if (!match || !entry) throw new HttpError(404, "Feedback não encontrado.");
    if (match[2] && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
        "content-disposition": `attachment; filename="feedback-${match[1]}.json"`,
      });
      res.end(`${JSON.stringify(entry, null, 2)}\n`);
      return;
    }
    if (!match[2] && req.method === "POST") {
      const input = await body(req);
      if (typeof input.tratado !== "boolean") throw new HttpError(400, "Informe se o feedback foi tratado.");
      const next = { ...entry, tratado: input.tratado ? { em: new Date(now()).toISOString(), por: requestIdentity(req) ?? null } : null };
      await save(next);
      json(res, summary(next));
      return;
    }
    throw new HttpError(405, "Método inválido.");
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const asset = assets[url.pathname];
      if (asset) {
        if (req.method !== "GET") { json(res, { error: "Método inválido." }, 405); return true; }
        const text = await readFile(join(HERE, asset[0]), "utf8");
        res.writeHead(200, { "content-type": `${asset[1]}; charset=utf-8`, "cache-control": "no-store" });
        res.end(text);
        return true;
      }
      if (url.pathname !== "/api/feedback" && !url.pathname.startsWith("/api/feedback/")) return false;
      try { await route(req, res, url); }
      catch (error) {
        if (!(error instanceof HttpError)) throw error;
        json(res, { error: error.message }, error.status);
      }
      return true;
    },
  };
}
