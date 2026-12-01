import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SpawnExecutor, type Executor } from "../pipeline.ts";
import { startApp } from "../server.ts";
import { claimWorkDir } from "../session.ts";

const first = { id: "u001", text: "Primeiro", start: 0, end: 2, wordStart: 0.1, wordEnd: 0.7 };
const next = { id: "u002", text: "Segundo", start: 2, end: 4, wordStart: 2.5, wordEnd: 3.2 };

function pair(unit: typeof first) {
  return {
    plan: { source_duration: 4, output_duration: 2, clips: [{ unit_ids: [unit.id], start: unit.start, end: unit.end }], joins: [] },
    transcript: { segments: [{ source_unit: unit.id, text: unit.text,
      words: [{ text: unit.text, start: unit.wordStart - unit.start, end: Number((unit.wordEnd - unit.start).toFixed(3)) }] }] },
  };
}

it.each(["falha", "cancelamento", "sucesso", "saída incompleta"])("preserva ou publica o par no download: %s", async (outcome) => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-artifacts-"));
  const input = join(dir, "video.mp4");
  const workDir = join(dir, "limpeza");
  const engine = join(dir, "engine");
  const out = join(workDir, "out");
  const planFile = "condense_plan.json";
  const transcriptFile = "condensed_transcript.json";
  let stop: (() => Promise<void>) | undefined;
  let pending: Promise<Response> | undefined;
  let markWritten!: () => void;
  const written = new Promise<void>(resolve => { markWritten = resolve; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writePair = async (target: string, artifacts: ReturnType<typeof pair>) => {
    await writeFile(join(target, planFile), JSON.stringify(artifacts.plan));
    await writeFile(join(target, transcriptFile), JSON.stringify(artifacts.transcript));
  };
  try {
    await writeFile(input, "mídia fictícia");
    await claimWorkDir(workDir, input);
    await mkdir(out);
    await writeFile(join(out, "speech_index.json"), JSON.stringify({ units: [first, next] }));
    await writePair(out, pair(first));
    if (outcome === "saída incompleta") {
      const stub = join(engine, "mcp", "ve_tools");
      await mkdir(stub, { recursive: true });
      await writeFile(join(stub, "run_context.py"), `import os
from pathlib import Path

class RunContext:
    def __init__(self, session_kind):
        self.project_dir = Path(os.environ["CLAUDE_PROJECT_DIR"])
        self.output_dir = self.project_dir / "out"
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def resolve(self, path):
        return (self.project_dir / path).resolve()
`);
      await writeFile(join(stub, "condense.py"), `from types import SimpleNamespace

condense_index = condense_render = condense_qc = None

def condense_plan(args, ctx):
    assert ctx.resolve("out/speech_index.json").is_file()
    (ctx.output_dir / "${planFile}").write_text(${JSON.stringify(JSON.stringify(pair(next).plan))})
    (ctx.output_dir / "${transcriptFile}").write_text(${JSON.stringify(JSON.stringify(pair(next).transcript))})
    return SimpleNamespace(text="ok")
`);
    }
    const subprocess = new SpawnExecutor();
    const exec: Executor = { run: async (call) => {
      if (call.args[1] !== "plan") return { code: 0, stdout: "", stderr: "" };
      const second = call.args.includes(next.id);
      let result = { code: second && outcome === "falha" ? 2 : 0, stdout: "", stderr: "" };
      if (second && outcome === "saída incompleta") result = await subprocess.run(call);
      else await writePair(call.env?.DECUPA_CONDENSE_PLAN_OUT ?? out, pair(second ? next : first));
      if (second) {
        markWritten();
        await gate;
      }
      return result;
    } };
    const app = await startApp({ input, workDir, executor: exec, autoStart: false, port: 0, env: { VE_PLUGIN_ROOT: engine }, providerConfigDir: join(dir, "config") });
    stop = app.close;
    const origin = `http://127.0.0.1:${app.port}`;
    const job = `/jobs/${app.jobId}`;
    const download = `${job}/download/transcript`;
    const post = (route: string, body: object = {}) => fetch(origin + job + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const expectPair = async (expected: ReturnType<typeof pair>) => {
      const res = await fetch(origin + download);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toBe(`attachment; filename="${transcriptFile}"`);
      expect(await res.json()).toEqual(expected.transcript);
      expect(JSON.parse(await readFile(join(out, planFile), "utf8"))).toEqual(expected.plan);
    };

    await expectPair(pair(first));
    if (outcome !== "sucesso") expect((await post("/keep", { keepList: first.id })).status).toBe(200);
    pending = post("/keep", { keepList: next.id });
    await Promise.race([written, pending.then(res => { throw Error(`plano terminou antes da pausa: ${res.status}`); })]);
    await expectPair(pair(first));
    if (outcome === "cancelamento") {
      expect((await post("/cancel")).status).toBe(200);
      await expectPair(pair(first));
    }
    release();
    const committed = outcome === "sucesso";
    const response = await pending;
    expect(response.status).toBe(committed ? 200 : 500);
    if (outcome === "saída incompleta") expect(await response.text()).toContain("o motor não gerou condense_timeline.json");
    await expectPair(pair(committed ? next : first));
    const exported = await post("/export", { kind: "transcript" });
    expect(exported.status, await exported.clone().text()).toBe(200);
    expect(await exported.json()).toEqual({ path: join(out, transcriptFile), downloadUrl: download });
  } finally {
    release();
    await pending?.catch(() => {});
    await stop?.();
    await rm(dir, { recursive: true, force: true });
  }
});
