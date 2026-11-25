import { spawn, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = join(REPO, "apps/cli/src/index.ts");
const PRONTO = /servidor na Raiz de Projetos em (http:\/\/[^/\s]+)\//;

export type OpcoesServidor = {
  raiz: string;
  base: string;
  variante: "studio" | "legacy" | null;
  senha?: string;
  semMotor?: boolean;
};

const GRUPO = process.platform !== "win32";
const vivos = new Set<number>();
let saidaArmada = false;
function matarGrupo(pid: number, sinal: NodeJS.Signals): void {
  try { process.kill(GRUPO ? -pid : pid, sinal); } catch {}
}

export class Servidor {
  url = "";
  private porta = 0;
  private filho: ChildProcess | null = null;
  private saida: string[] = [];
  private opcoes: OpcoesServidor;

  constructor(opcoes: OpcoesServidor) {
    this.opcoes = opcoes;
  }

  log(): string {
    return this.saida.join("");
  }

  async subir(mudanca: Partial<OpcoesServidor> = {}): Promise<void> {
    if (this.filho) throw new Error("servidor já está no ar");
    this.opcoes = { ...this.opcoes, ...mudanca };
    const { raiz, base, variante, senha, semMotor } = this.opcoes;
    const home = join(base, "home");
    const tmp = join(base, "tmp");
    await mkdir(home, { recursive: true });
    await mkdir(tmp, { recursive: true });
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home, TMPDIR: tmp, LANG: "C.UTF-8", TZ: "UTC",
      PYTHONDONTWRITEBYTECODE: "1" };
    if (variante) env.DECUPA_EDITOR_UI = variante;
    if (senha) env.DECUPA_AUTH_PASSWORD = senha;
    if (semMotor) env.VE_PLUGIN_ROOT = join(base, "sem-motor");
    else if (process.env.DECUPA_E2E_MOTOR === "sintetico") env.VE_PLUGIN_ROOT = join(REPO, "e2e/apoio/motor-sintetico");
    const filho = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", CLI, "serve",
      "--projects-root", raiz, "--port", String(this.porta)], { cwd: base, env, stdio: ["ignore", "pipe", "pipe"], detached: GRUPO });
    this.filho = filho;
    const pid = filho.pid;
    if (pid) {
      vivos.add(pid);
      filho.once("exit", () => vivos.delete(pid));
    }
    if (!saidaArmada) {
      saidaArmada = true;
      process.once("exit", () => { for (const pid of vivos) matarGrupo(pid, "SIGKILL"); });
    }
    const guardar = (parte: Buffer) => {
      this.saida.push(parte.toString("utf8"));
      if (this.saida.length > 400) this.saida.splice(0, this.saida.length - 400);
    };
    filho.stderr!.on("data", guardar);
    this.url = await new Promise<string>((ok, falha) => {
      const prazo = setTimeout(() => falha(new Error(`servidor não subiu em 30 s:\n${this.log()}`)), 30_000);
      let deste = "";
      filho.stdout!.on("data", (parte: Buffer) => {
        guardar(parte);
        deste += parte.toString("utf8");
        const achado = PRONTO.exec(deste);
        if (achado) { clearTimeout(prazo); ok(achado[1]!); }
      });
      filho.once("exit", (code) => { clearTimeout(prazo); falha(new Error(`servidor saiu (código ${code}):\n${this.log()}`)); });
    });
    this.porta = Number(new URL(this.url).port);
  }

  get pid(): number | undefined {
    return this.filho?.pid;
  }

  async parar(prazoMs = 15_000): Promise<void> {
    const filho = this.filho;
    if (!filho) return;
    this.filho = null;
    const pid = filho.pid;
    if (filho.exitCode === null && filho.signalCode === null) {
      const saiu = new Promise<void>((ok) => filho.once("exit", () => ok()));
      filho.kill("SIGTERM");
      const prazo = setTimeout(() => { if (pid) matarGrupo(pid, "SIGKILL"); }, prazoMs);
      await saiu;
      clearTimeout(prazo);
    }
    if (pid) {
      matarGrupo(pid, "SIGKILL");
      vivos.delete(pid);
    }
  }

  async reiniciar(mudanca: Partial<OpcoesServidor> = {}): Promise<void> {
    await this.parar();
    await this.subir(mudanca);
  }
}
