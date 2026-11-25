import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_KEPT_REVISIONS = 3;

export type RetentionOptions = {
  revisions?: number;
};

export type PruneResult = {
  deleted: string[];
};

const REV_DIR = /^rev-(\d+)$/;
const REV_HISTORY = /^rev-(\d+)\.json$/;
const EXPORTED = /^\d+$/;
const PREVIEW_KEY = /^[0-9a-f]{64}$/;

export const PREVIEW_CACHE_MARKER = "preview-cache.json";

async function chaveDaPrevia(revDir: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(revDir, PREVIEW_CACHE_MARKER), "utf8"));
    const key = typeof parsed === "object" && parsed !== null ? (parsed as { key?: unknown }).key : null;
    return typeof key === "string" && PREVIEW_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

function motivo(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function inteiro(valor: unknown): number | null {
  return typeof valor === "number" && Number.isInteger(valor) && valor >= 0 ? valor : null;
}

function passosDaPilha(undo: unknown): Set<number> {
  const pilha = typeof undo === "object" && undo !== null ? undo as Record<string, unknown> : {};
  const passos = [pilha["steps"], pilha["redo"]].flatMap((lista) => Array.isArray(lista) ? lista as unknown[] : []);
  return new Set(passos.map((passo: unknown) =>
    typeof passo === "object" && passo !== null ? inteiro((passo as Record<string, unknown>)["revision"]) : null,
  ).filter((n): n is number => n !== null));
}

async function ehDiretorioReal(path: string): Promise<boolean> {
  const st = await lstat(path).catch(() => null);
  return st !== null && st.isDirectory() && !st.isSymbolicLink();
}

async function ehArquivoReal(path: string): Promise<boolean> {
  const st = await lstat(path).catch(() => null);
  return st !== null && st.isFile() && !st.isSymbolicLink();
}

export async function pruneProject(
  dir: string,
  keep: RetentionOptions = {},
): Promise<PruneResult> {
  const k = keep.revisions ?? DEFAULT_KEPT_REVISIONS;

  if (!Number.isSafeInteger(k) || k < 0) throw new Error("retenção: revisions deve ser inteiro não negativo");
  for (const path of [dir, join(dir, "history"), join(dir, "exports"), join(dir, "preview-cache")]) {
    const st = await lstat(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return null;
      throw err;
    });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) {
      throw new Error(`retenção: diretório inválido ou simbólico: ${path}; nada foi podado`);
    }
  }

  let bruto: string;
  try {
    bruto = await readFile(join(dir, "project.json"), "utf8");
  } catch {
    throw new Error(`retenção: project.json ausente ou ilegível em ${dir}; nada foi podado`);
  }
  let projeto: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(bruto);
    if (typeof parsed !== "object" || parsed === null) throw new Error("inválido");
    projeto = parsed as Record<string, unknown>;
  } catch {
    throw new Error(`retenção: project.json inválido em ${dir}; nada foi podado`);
  }
  const atual = inteiro(projeto["revision"]);
  if (atual === null) {
    throw new Error(`retenção: project.json sem revisão atual em ${dir}; nada foi podado`);
  }
  const protegidas = new Set<number>([atual]);
  for (const campo of ["previewRevision", "finalApprovedRevision"] as const) {
    const n = inteiro(projeto[campo]);
    if (n !== null) protegidas.add(n);
  }
  const artefato = projeto["previewArtifact"];
  if (typeof artefato === "object" && artefato !== null) {
    const n = inteiro((artefato as Record<string, unknown>)["revision"]);
    if (n !== null) protegidas.add(n);
  }

  const exportadas = new Set<number>();
  const entradasExports = await readdir(join(dir, "exports")).catch(() => null);
  if (entradasExports !== null) {
    for (const nome of entradasExports) {
      if (!EXPORTED.test(nome)) continue;
      if (await ehDiretorioReal(join(dir, "exports", nome))) {
        exportadas.add(Number(nome));
      }
    }
  }

  const entradasRaiz = await readdir(dir).catch(() => {
    throw new Error(`retenção: não foi possível listar ${dir}; nada foi podado`);
  });
  const dirsRev = new Map<number, string>();
  for (const nome of entradasRaiz) {
    const m = REV_DIR.exec(nome);
    if (!m) continue;
    if (await ehDiretorioReal(join(dir, nome))) {
      dirsRev.set(Number(m[1]), nome);
    }
  }
  const entradasHistory = await readdir(join(dir, "history")).catch(() => null);
  const arquivosHistory = new Map<number, string>();
  if (entradasHistory !== null) {
    for (const nome of entradasHistory) {
      const m = REV_HISTORY.exec(nome);
      if (!m) continue;
      if (await ehArquivoReal(join(dir, "history", nome))) {
        arquivosHistory.set(Number(m[1]), nome);
      }
    }
  }

  const conhecidas = new Set<number>([...dirsRev.keys(), ...arquivosHistory.keys()]);
  const recentes = [...conhecidas].sort((a, b) => b - a).slice(0, Math.max(0, k));
  const manter = new Set<number>([...protegidas, ...exportadas, ...recentes]);

  const alvos: string[] = [];
  for (const [n, nome] of [...dirsRev.entries()].sort((a, b) => a[0] - b[0])) {
    if (!manter.has(n)) alvos.push(nome);
  }
  const pilha = passosDaPilha(projeto["undo"]);
  for (const [n, nome] of [...arquivosHistory.entries()].sort((a, b) => a[0] - b[0])) {
    if (!manter.has(n) && !pilha.has(n)) alvos.push(`history/${nome}`);
  }
  const chavesMantidas = new Set<string>();
  for (const n of manter) {
    const nome = dirsRev.get(n);
    const chave = nome ? await chaveDaPrevia(join(dir, nome)) : null;
    if (chave) chavesMantidas.add(chave);
  }
  const entradasCache = await readdir(join(dir, "preview-cache")).catch(() => null);
  for (const nome of [...(entradasCache ?? [])].sort()) {
    if (!PREVIEW_KEY.test(nome) || chavesMantidas.has(nome)) continue;
    if (await ehDiretorioReal(join(dir, "preview-cache", nome))) alvos.push(`preview-cache/${nome}`);
  }

  const deleted: string[] = [];
  const falhas: string[] = [];
  for (const relativo of alvos) {
    try {
      const st = await lstat(join(dir, relativo)).catch(() => null);
      if (st === null || st.isSymbolicLink()) continue;
      await rm(join(dir, relativo), { recursive: true, force: true });
      deleted.push(relativo);
    } catch (err) {
      falhas.push(`${relativo}: ${motivo(err)}`);
    }
  }
  if (falhas.length > 0) {
    throw new Error(`falha ao podar derivados do projeto: ${falhas.join("; ")}`);
  }
  return { deleted };
}
