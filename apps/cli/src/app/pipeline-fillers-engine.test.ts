import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { engineSupportsFillerSpans, FakeExecutor, runPlan } from "./pipeline.ts";

// Motor real: bundle pinado + scripts/engine/local-engine.patch, instalados
// pelo mesmo setup do Dockerfile. Não é fixture: se o patch perder
// drop_filler_spans, a detecção cai para false e este teste falha.
it("o motor montado pelo setup suporta spans e o plano usa --drop-filler-spans, não hard", async () => {
  const root = await mkdtemp(join(tmpdir(), "decupa-engine-spans-"));
  await cp(resolve("scripts/engine"), join(root, "scripts/engine"), { recursive: true });
  const { installEngine } = await import("../../../../scripts/setup.mjs");
  await installEngine(root);
  const engine = join(root, "work/video-agent-kit-plugin");

  expect(await engineSupportsFillerSpans(engine)).toBe(true);
  const schemas = await readFile(join(engine, "mcp/ve_tools/schemas.py"), "utf8");
  expect(schemas).toMatch(/["']drop_filler_spans["']/);

  const workDir = await mkdtemp(join(tmpdir(), "decupa-plan-spans-"));
  const exec = new FakeExecutor();
  const spans = [{ start: 1.2, end: 1.5, unit: "u001", phrase: "né", rule: "tag_final", category: "hesitation", candidate_id: "c1", word_ids: ["w1"] }];
  const supported = await engineSupportsFillerSpans(engine);
  await runPlan({ id: "j", videoPath: "/fake.mp4", workDir }, "u001", exec, undefined, { supported, generation: 1, spans, engine });
  const args = exec.calls[0]!.args;
  expect(args).not.toContain("--drop-fillers");
  expect(args).not.toContain("hard");
  const file = args[args.indexOf("--drop-filler-spans") + 1]!;
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(spans);
  expect(exec.calls[0]!.env?.VE_PLUGIN_ROOT).toBe(engine);

  // Sem o trecho no motor (instalação antiga), o plano volta ao léxico.
  const condense = join(engine, "mcp/ve_tools/condense.py");
  await writeFile(condense, (await readFile(condense, "utf8")).replaceAll("drop_filler_spans", "drop_filler_gone"));
  expect(await engineSupportsFillerSpans(engine)).toBe(false);
}, 60_000);
