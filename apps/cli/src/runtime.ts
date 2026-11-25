import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopbackBind } from "./http/origin.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function enginePython(env = process.env, platform = process.platform, root = REPO_ROOT): string {
  if (env.DECUPA_ENGINE_PYTHON) return env.DECUPA_ENGINE_PYTHON;
  const venv = join(root, "work", "engine-venv", platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (existsSync(venv)) return venv;
  return platform === "win32" ? "python" : "python3";
}

export function browserCommand(
  url: string,
  platform = process.platform,
): { command: string; args: string[] } | null {
  if (!/^http:\/\/(?:\[[^\]]+\]|[^/:]+):\d{1,5}(?:\/?|\/projects\/[A-Za-z0-9][A-Za-z0-9._-]*\/?)$/.test(url)) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (!isLoopbackBind(parsed.hostname.replace(/^\[|\]$/g, ""))) return null;
  if (platform === "win32") return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] };
  if (platform === "darwin") return { command: "open", args: [url] };
  return { command: "xdg-open", args: [url] };
}

export function openBrowser(url: string): void {
  const call = browserCommand(url);
  if (!call) return;
  const child = spawn(call.command, call.args, { stdio: "ignore", detached: true });
  child.on("error", () => console.error(`Abra manualmente: ${url}`));
  child.unref();
}

export function terminateTree(pid: number, platform = process.platform): void {
  if (platform === "win32") {
    const child = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    child.on("error", () => { try { process.kill(pid); } catch {} });
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch {} }
  const escalate = setTimeout(() => {
    try {
      process.kill(-pid, 0);
    } catch {
      return;
    }
    try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} }
  }, 2000);
  escalate.unref?.();
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function killTreeNow(pid: number, platform = process.platform): void {
  if (platform === "win32") {
    terminateTree(pid, platform);
    return;
  }
  try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} }
}

export async function terminateTreeAndWait(
  pid: number,
  graceMs = 2000,
  platform = process.platform,
): Promise<void> {
  if (platform === "win32") {
    await new Promise<void>((done) => {
      const child = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      child.on("error", () => { try { process.kill(pid); } catch {} done(); });
      child.on("exit", () => done());
    });
    return;
  }
  try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch {} }
  const wait = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms;
    while (groupAlive(pid)) {
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return true;
  };
  if (await wait(graceMs)) return;
  killTreeNow(pid, platform);
  await wait(1000);
}
