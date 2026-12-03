import { execFile, type ExecFileOptions } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AssemblyTextProvider } from "./provider.ts";
import { isRestrictedSddlAcl, parseIcaclsSaveOutput, parseWhoamiUserSid, resolveSddlSid } from "./windows-acl.ts";
import { publishAtomic } from "@decupa/cache";

export type Credentials = {
  typesafeApiKey?: string;
  typesafe?: boolean;
  openaiApiKey?: string;
  assemblyTextProvider?: AssemblyTextProvider;
  elevenlabsApiKey?: string;
  voiceIsolation?: boolean;
  legacyProvider?: true;
};

const FILE = "credentials";
const run = promisify(execFile);

const WINDOWS_COMMAND_OPTIONS: ExecFileOptions = {
  shell: false,
  windowsHide: true,
  timeout: 30_000,
  maxBuffer: 1024 * 1024,
};

export type WindowsCommandRunner = (executable: string, args: string[], options: ExecFileOptions) => Promise<{ stdout: string }>;

const runWindowsCommand: WindowsCommandRunner = async (executable, args, options) => {
  const result = await run(executable, args, { ...options, encoding: "utf8" });
  return { stdout: result.stdout.toString() };
};

export async function readWindowsAcl(path: string, execute: WindowsCommandRunner = runWindowsCommand): Promise<ReturnType<typeof parseIcaclsSaveOutput>> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "decupa-icacls-"));
  const savePath = join(temporaryDirectory, "acl.txt");
  try {
    await execute("icacls.exe", [path, "/save", savePath], WINDOWS_COMMAND_OPTIONS);
    const saved = await readFile(savePath);
    try {
      return parseIcaclsSaveOutput(saved);
    } catch (error) {
      const sample = JSON.stringify(saved.subarray(0, 240).toString("latin1"));
      throw new Error(`ACL do Windows não interpretável: ${sample}`, { cause: error });
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function restrictWindowsCredentials(path: string, execute: WindowsCommandRunner = runWindowsCommand): Promise<void> {
  const { stdout: whoami } = await execute("whoami.exe", ["/user", "/fo", "csv", "/nh"], WINDOWS_COMMAND_OPTIONS);
  const sid = parseWhoamiUserSid(whoami);
  const grant = [path, "/inheritance:r", "/grant:r", `*${sid}:F`];
  await execute("icacls.exe", grant, WINDOWS_COMMAND_OPTIONS);

  let acl = await readWindowsAcl(path, execute);
  if (!isRestrictedSddlAcl(acl, sid)) {
    const removed = new Set<string>();
    const removals = acl.entries.map(entry => {
      const entrySid = resolveSddlSid(entry, sid);
      if (!entrySid) throw new Error(`ACE SDDL sem SID não pode ser restringida: ${acl.sddl}`);
      const operation = entry.type === "A" ? "/remove:g" : "/remove:d";
      return { operation, identity: `*${entrySid}` };
    });
    for (const { operation, identity } of removals) {
      const key = `${operation}\0${identity}`;
      if (removed.has(key)) continue;
      removed.add(key);
      await execute("icacls.exe", [path, operation, identity], WINDOWS_COMMAND_OPTIONS);
    }
    await execute("icacls.exe", grant, WINDOWS_COMMAND_OPTIONS);
    acl = await readWindowsAcl(path, execute);
  }
  if (!isRestrictedSddlAcl(acl, sid)) throw new Error(`ACL restrita não confirmada: ${acl.sddl}`);
}


export function credentialsPath(dir: string): string {
  if (!isAbsolute(dir)) {
    throw new Error("diretório do projeto precisa ser absoluto");
  }
  return join(resolve(dir), ".decupa", FILE);
}

export async function readCredentials(dir: string): Promise<Credentials | null> {
  const path = credentialsPath(dir);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("credentials do Decupa ilegíveis");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("credentials do Decupa ilegíveis");
  }
  const rec = parsed as Record<string, unknown>;
  const out: Credentials = {};
  if (["preset", "apiKey", "baseUrl", "model", "visualProvider"].some((field) => field in rec)) out.legacyProvider = true;
  if (typeof rec.typesafeApiKey === "string" && rec.typesafeApiKey.length > 0) {
    out.typesafeApiKey = rec.typesafeApiKey;
  }
  if (typeof rec.typesafe === "boolean") out.typesafe = rec.typesafe;
  if (typeof rec.openaiApiKey === "string" && rec.openaiApiKey.trim()) out.openaiApiKey = rec.openaiApiKey.trim();
  if (rec.assemblyTextProvider === "openai" || rec.assemblyTextProvider === "text") out.assemblyTextProvider = rec.assemblyTextProvider;
  if (typeof rec.elevenlabsApiKey === "string" && rec.elevenlabsApiKey.trim()) out.elevenlabsApiKey = rec.elevenlabsApiKey.trim();
  if (typeof rec.voiceIsolation === "boolean") out.voiceIsolation = rec.voiceIsolation;
  return out;
}

export async function writeCredentials(dir: string, creds: Credentials,
  opts: { removeKeys?: ("openaiApiKey" | "typesafeApiKey" | "elevenlabsApiKey")[] } = {}): Promise<string> {
  const path = credentialsPath(dir);
  await mkdir(join(resolve(dir), ".decupa"), { recursive: true });
  const previous = await readCredentials(dir).catch(() => null);
  const body: Credentials = {};
  const typesafeApiKey = opts.removeKeys?.includes("typesafeApiKey") ? undefined : creds.typesafeApiKey ?? previous?.typesafeApiKey;
  if (typesafeApiKey) body.typesafeApiKey = typesafeApiKey;
  const typesafe = creds.typesafe ?? previous?.typesafe;
  if (typesafe !== undefined) body.typesafe = typesafe;
  const openaiApiKey = opts.removeKeys?.includes("openaiApiKey") ? undefined : creds.openaiApiKey ?? previous?.openaiApiKey;
  if (openaiApiKey) body.openaiApiKey = openaiApiKey;
  const assemblyTextProvider = creds.assemblyTextProvider ?? previous?.assemblyTextProvider;
  if (assemblyTextProvider) body.assemblyTextProvider = assemblyTextProvider;
  const elevenlabsApiKey = opts.removeKeys?.includes("elevenlabsApiKey") ? undefined : creds.elevenlabsApiKey ?? previous?.elevenlabsApiKey;
  if (elevenlabsApiKey) body.elevenlabsApiKey = elevenlabsApiKey;
  const voiceIsolation = creds.voiceIsolation ?? previous?.voiceIsolation;
  if (voiceIsolation !== undefined) body.voiceIsolation = voiceIsolation;
  const text = `${JSON.stringify(body, null, 2)}\n`;
  if (process.platform !== "win32") {
    await publishAtomic(path, text, { durable: true, mode: 0o600 });
    return path;
  }
  const empty = await open(path, "a");
  await empty.close();
  try {
    await restrictWindowsCredentials(path);
  } catch (cause) {
    throw new Error("não foi possível restringir a ACL das credenciais; chave não gravada", { cause });
  }
  const fh = await open(path, "w", 0o600);
  try {
    await fh.writeFile(text, "utf8");
  } finally {
    await fh.close();
  }
  return path;
}
