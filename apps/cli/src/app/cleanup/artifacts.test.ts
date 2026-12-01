import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Executor } from "../pipeline.ts";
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

it.each(["falha", "cancelamento", "sucesso"])("preserva ou publica o par no download: %s", async (outcome) => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-artifacts-"));
  const input = join(dir, "video.mp4");
  const workDir = join(dir, "limpeza");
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
    const exec: Executor = { run: async (call) => {
      if (call.args[1] !== "plan") return { code: 0, stdout: "", stderr: "" };
      const second = call.args.includes(next.id);
      await writePair(call.env?.DECUPA_CONDENSE_PLAN_OUT ?? out, pair(second ? next : first));
      if (second) {
        markWritten();
        await gate;
      }
      return { code: second && outcome === "falha" ? 2 : 0, stdout: "", stderr: "" };
    } };
    const app = await startApp({ input, workDir, executor: exec, autoStart: false, port: 0, env: {}, providerConfigDir: join(dir, "config") });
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
    expect((await pending).status).toBe(committed ? 200 : 500);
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
