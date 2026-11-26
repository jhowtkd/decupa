import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { expect, it, vi } from "vitest";
import { FIXTURES } from "../../../../../tests/fixtures/global-setup.ts";
import type { ExecCall, Executor } from "../pipeline.ts";
import { startApp } from "../server.ts";

const gate = vi.hoisted(() => ({ armed: false, reached: false, release: () => {} }));

vi.mock("./store.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./store.ts")>();
  return {
    ...actual,
    saveProject: (async (...args: Parameters<typeof actual.saveProject>) => {
      const saved = await actual.saveProject(...args);
      if (gate.armed) {
        gate.armed = false;
        gate.reached = true;
        await new Promise<void>((resolve) => { gate.release = resolve; });
      }
      return saved;
    }) as typeof actual.saveProject,
  };
});

const INDEX = {
  units: [{
    id: "u001", index: 1, start: 0, end: 2, duration: 2,
    text: "olá tema", has_terminal_punct: true, is_question: false,
    word_count: 2, cps: 1, lead_gap: 0,
    disfluency: { hard: [], soft: [], stutter: [] },
  }],
};

type Snapshot = { project: { revision: number; assembly: { sources: { id: string; name: string; role: string }[] } } };

it("source-role grava o papel e responde 200 quando uma preparação começa no meio da rota", async () => {
  const dir = await mkdtemp(join(tmpdir(), "source-role-race-"));
  const speech = join(dir, "fala.mp4");
  const support = join(dir, "apoio.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), speech);
  await copyFile(join(FIXTURES, "clip.mp4"), support);
  let modelCalls = 0;
  const executor: Executor = {
    async run(call: ExecCall) {
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      if (work && call.args.includes("index")) {
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "speech_index.json"), `${JSON.stringify(INDEX)}\n`);
      }
      if (call.command === "ffmpeg") {
        const dest = call.args[call.args.length - 1]!;
        if (dest.includes("%03d")) {
          const seconds = Number(call.args[call.args.indexOf("-t") + 1]!);
          for (let i = 0; i < seconds; i += 1) await writeFile(dest.replace("%03d", String(i).padStart(3, "0")), `frame-${i}`);
        } else if (isAbsolute(dest)) {
          await writeFile(dest, "clip");
        }
      }
      if (call.command === "python3" && call.args.includes("--out")) {
        await copyFile(join(FIXTURES, "clip.mp4"), call.args[call.args.indexOf("--out") + 1]!);
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const app = await startApp({
    projectDir: dir, inputs: [speech, support], port: 0, executor, env: {},
    proposeSend: (_content, signal) => {
      modelCalls += 1;
      return new Promise<string>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("abortado pelo teste")), { once: true });
      });
    },
    describeClient: {
      async send(content: unknown[]) {
        const match = /na fonte: \[([\d.]+), ([\d.]+)\)/.exec(JSON.stringify(content));
        const start = match ? Number(match[1]) : 0;
        const end = match ? Number(match[2]) : 3;
        const fetchStart = start === 0 ? 0 : start - 1;
        return JSON.stringify({
          spans: [{ start: 0, end: end - fetchStart, text: "pessoa falando", confidence: "observed", tags: [] }],
        });
      },
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const post = (route: string, body: unknown) => fetch(`${base}/project/${route}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const read = async () => await (await fetch(`${base}/project`)).json() as Snapshot;
  try {
    const opened = await read();
    const supportId = opened.project.assembly.sources.find((source) => source.name === "apoio.mp4")!.id;
    const excluded = await post("source-selection", { baseRevision: opened.project.revision, sourceIds: [supportId], included: false });
    expect(excluded.status).toBe(200);

    gate.armed = true;
    const role = post("source-role", { baseRevision: (await read()).project.revision, sourceIds: [supportId], role: "speech" });
    await vi.waitFor(() => { expect(gate.reached).toBe(true); }, { timeout: 5_000, interval: 10 });

    const prepare = await post("prepare", { baseRevision: (await read()).project.revision, request: "montar", modelOptIn: true, visualOptIn: true });
    expect(prepare.status).toBe(202);
    await vi.waitFor(() => { expect(modelCalls).toBe(1); }, { timeout: 15_000, interval: 50 });

    gate.release();
    const res = await role;
    expect(res.status).toBe(200);
    const body = await res.json() as Snapshot;
    expect(body.project.assembly.sources.find((source) => source.id === supportId)?.role).toBe("speech");
  } finally {
    gate.release();
    await post("cancel", {}).catch(() => {});
    await vi.waitFor(async () => {
      const body = await (await fetch(`${base}/project`)).json() as { project: { preparation: { status: string } | null } };
      expect(body.project.preparation?.status ?? "idle").not.toBe("running");
    }, { timeout: 10_000, interval: 50 }).catch(() => {});
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
