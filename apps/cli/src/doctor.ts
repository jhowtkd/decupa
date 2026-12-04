import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { analysisClientOptions, OPENAI_ASSEMBLY_TEXT_EFFORT, OPENAI_ASSEMBLY_TEXT_MODEL, payloadProfileKey, readAnalysisCredentials, resolveAssemblyTextProvider, resolveOpenAi, resolveTypeSafe, resolveVoiceIsolation } from "@decupa/triage";
import { DEFAULT_ENGINE, enginePatchError, SPEECH_SCRIPT, SpawnExecutor } from "./app/pipeline.ts";
import { enginePython } from "./runtime.ts";

export interface DoctorLine {
  ok: boolean;
  name: string;
  detail: string;
  fix?: string;
}

export interface DoctorDeps {
  run?: (command: string, args: string[]) => Promise<{ code: number }>;
  env?: Record<string, string | undefined>;
  engine?: string;
  localOnly?: boolean;
  home?: string;
  projectDir?: string;
}

const NODE_MIN = [22, 12] as const;

export async function runDoctor(deps: DoctorDeps = {}): Promise<DoctorLine[]> {
  const run = deps.run
    ?? (async (command: string, args: string[]) => {
      const { code } = await new SpawnExecutor().run({ command, args });
      return { code };
    });
  const env = deps.env ?? process.env;
  const engine = deps.engine ?? env.VE_PLUGIN_ROOT ?? DEFAULT_ENGINE;
  const lines: DoctorLine[] = [];

  const [major, minor] = process.versions.node.split(".").map(Number);
  lines.push(major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1])
    ? { ok: true, name: "node", detail: process.versions.node }
    : {
        ok: false, name: "node", detail: process.versions.node,
        fix: `o decupa precisa de Node >= ${NODE_MIN.join(".")} — veja o guia em docs/setup/GUIA.md`,
      });

  for (const bin of ["ffmpeg", "ffprobe"]) {
    const { code } = await run(bin, ["-version"]);
    lines.push(code === 0
      ? { ok: true, name: bin, detail: "no PATH" }
      : { ok: false, name: bin, detail: "fora do PATH", fix: "veja o guia em docs/setup/GUIA.md" });
  }

  const uv = await run("uv", ["--version"]);
  const hasSpeech = await access(SPEECH_SCRIPT).then(() => true, () => false);
  lines.push(uv.code === 0 && hasSpeech
    ? { ok: true, name: "sidecar de fala", detail: "uv + services/speech" }
    : {
        ok: false, name: "sidecar de fala",
        detail: uv.code === 0 ? "transcribe.py não encontrado" : "uv fora do PATH",
        fix: "veja services/speech/README.md",
      });

  const hasEngine = await access(join(engine, "mcp", "ve_tools", "condense.py"))
    .then(() => true, () => false);
  lines.push(hasEngine
    ? { ok: true, name: "motor de condense", detail: engine }
    : {
        ok: false, name: "motor de condense", detail: `não achei em ${engine}`,
        fix: "bash scripts/setup-engine.sh (ou aponte VE_PLUGIN_ROOT)",
      });

  if (hasEngine) {
    const patchError = await enginePatchError(engine);
    lines.push(patchError === null
      ? { ok: true, name: "patch PT-BR do motor", detail: "aplicado" }
      : { ok: false, name: "patch PT-BR do motor", detail: patchError, fix: "bash scripts/setup-engine.sh" });
  }

  const speechDir = dirname(SPEECH_SCRIPT);
  const venvBin = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  for (const [name, dir, code] of [
    ["pacote de fala", speechDir, "import whisperx"],
    ["pacote de visão", resolve(speechDir, "..", "vision"), "import mediapipe"],
  ]) {
    const result = await run(join(dir, ".venv", venvBin), ["-c", code]);
    lines.push({
      name,
      ok: result.code === 0,
      detail: result.code === 0 ? "import OK" : "ambiente incompleto",
      ...(result.code === 0 ? {} : { fix: "execute node scripts/setup.mjs" }),
    });
  }

  const enginePy = enginePython(env);
  const version = await run(enginePy, ["-c", "import sys; assert sys.version_info >= (3, 11)"]);
  const imports = version.code === 0 ? await run(enginePy, ["-c", "import cv2, numpy, scenedetect"]) : version;
  lines.push(imports.code === 0
    ? { ok: true, name: "Python do motor", detail: `${enginePy} com cv2, numpy e scenedetect` }
    : {
        ok: false, name: "Python do motor",
        detail: version.code === 0 ? `${enginePy} sem cv2, numpy ou scenedetect` : `${enginePy} indisponível ou abaixo de 3.11`,
        fix: "execute node scripts/setup.mjs (cria work/engine-venv com as dependências do motor)",
      });

  if (!deps.localOnly) {
    const home = deps.home ?? homedir(), projectDir = deps.projectDir ?? process.cwd();
    const stored = await readAnalysisCredentials(projectDir, home);
    const origins = { environment: "ambiente", user: "usuário (tela)", project: "projeto", credentials: "credenciais", default: "padrão" };
    const jev = resolveTypeSafe(env, stored);
    lines.push({ ok: true, name: "Jev", detail: `${jev.enabled ? "configurado" : "desligado"} · origem: ${origins[jev.source]}${jev.notice ? " · " + jev.notice : ""}` });
    const openai = resolveOpenAi(env, stored);
    if (openai.configured) {
      const cfg = analysisClientOptions({ stored, env });
      lines.push({ ok: true, name: "OpenAI", detail:
        `${cfg.model} · origem: ${origins[openai.source]} · perfil: ${cfg.profile} (${payloadProfileKey(cfg).slice(0, 12)}) · chave presente` });
    } else {
      lines.push({ ok: false, name: "OpenAI", detail: openai.notice ?? "chave ausente",
        fix: "exporte OPENAI_API_KEY no ambiente, informe a chave em /settings#openai "
          + "(ou configure_provider para gravar a credencial em .decupa/) — sem ela a triagem não roda; "
          + "ou monte o keep-list na mão (SKILL)" });
    }
    try {
      const text = resolveAssemblyTextProvider(env, stored);
      const detail = text.provider === "openai" ? `${OPENAI_ASSEMBLY_TEXT_MODEL} · ${OPENAI_ASSEMBLY_TEXT_EFFORT}` : "GPT-6 Luna (padrão)";
      lines.push({ ok: text.configured, name: "texto da Montagem",
        detail: `${detail} · origem: ${origins[text.source]}${text.configured ? "" : " · chave OpenAI ausente"}` });
    } catch (error) {
      lines.push({ ok: false, name: "texto da Montagem", detail: error instanceof Error ? error.message : String(error) });
    }
    const voice = resolveVoiceIsolation(env, stored);
    lines.push({ ok: true, name: "voz isolada (ElevenLabs)", detail:
      `${voice.enabled ? "envio autorizado" : voice.configured ? "chave presente, envio não autorizado" : "sem chave"} · origem: ${origins[voice.source]}` });
  }

  return lines;
}

export function renderDoctor(lines: DoctorLine[]): string {
  return lines
    .map((l) => `${l.ok ? "OK" : "ERR"} ${l.name} — ${l.detail}${l.ok || !l.fix ? "" : ` (${l.fix})`}`)
    .join("\n");
}
