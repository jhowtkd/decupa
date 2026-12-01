import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashFile } from "@decupa/media";
import { expect, it, vi } from "vitest";
import { exactReferenceMp4, writeTimelineReference } from "../../../../../tests/fixtures/timeline-reference.ts";
import type { ExecCall } from "../pipeline.ts";
import { startApp } from "../server.ts";
import { fixtureAssembly } from "./fixture.ts";
import { blankProject } from "./routes.ts";
import { compileScenes } from "./scenes.ts";
import { createProject, loadProject } from "./store.ts";
import type { Project } from "./types.ts";

async function boot() {
  const dir = await mkdtemp(join(tmpdir(), "assembly-timeline-sources-"));
  const project = blankProject("apoio-sintetico");
  project.revision = 1;
  project.assembly = fixtureAssembly();
  for (const source of project.assembly.sources) {
    source.path = join(dir, source.name);
    await copyFile(await exactReferenceMp4(75, 25), source.path);
    source.sha256 = await hashFile(source.path);
  }
  project.analyses = [{
    sourceId: "b", key: "sintético", status: "ready", speech: [], words: [], wordsStatus: "missing",
    visual: [{ id: "b:v0", sourceId: "b", start: 0, end: 1, text: "apoio", confidence: "observed", tags: [] }],
    visualCoverage: { requested: [], returned: [], missing: [] },
  }];
  project.scenes = [{
    id: "s1", objective: "Abertura", rationale: "", speechIds: [], visualEvidenceIds: [], gaps: [],
    takes: [{ id: "t1", sourceId: "a", speechId: null, start: 0, end: 2, removed: [], protected: [] }],
    support: [{ visualId: "b:v0", offsetFrames: 25, durationFrames: 25 }],
  }];
  project.assembly = compileScenes(project, project.scenes);
  await createProject(dir, project);
  const run = vi.fn(async (call: ExecCall) => {
    if (await writeTimelineReference(call) || call.args.includes("-encoders")) {
      return { code: 0, stdout: "", stderr: "" };
    }
    throw new Error(`comando inesperado: ${call.command}`);
  });
  const app = await startApp({
    projectDir: dir, port: 0, executor: { run }, env: { DECUPA_RESOLVE: "1" }, providerConfigDir: join(dir, "fake-config"),
  });
  const base = `http://127.0.0.1:${app.port}/project`;
  const get = (route = "") => fetch(route ? `${base}/${route}` : base);
  const post = (route: string, baseRevision: number, body = {}) => fetch(`${base}/${route}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseRevision, ...body }),
  });
  const close = async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { dir, get, post, run, close };
}

async function approveAndExport(post: Awaited<ReturnType<typeof boot>>["post"], revision: number) {
  for (const [route, body] of [["preview", {}], ["approve-final", { watchedRevision: revision }], ["export", {}]] as const) {
    const res = await post(route, revision, body);
    expect(res.status, await res.text()).toBe(200);
  }
}

it("recusa excluir apoio em V2 sem alterar a revisão e permite a exclusão após retirar o clipe", async () => {
  const { dir, get, post, close } = await boot();
  try {
    const before = await readFile(join(dir, "project.json"), "utf8");
    const denied = await post("source-selection", 1, { sourceIds: ["b"], included: false });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ error: expect.stringMatching(/apoio\.mp4.*pista V2.*Retire seus clipes da timeline/) });
    expect(await readFile(join(dir, "project.json"), "utf8")).toBe(before);

    await approveAndExport(post, 1);
    const removed = await post("edit", 1, { action: { type: "set-support", sceneId: "s1", support: [] } });
    expect(removed.status, await removed.text()).toBe(200);
    const excluded = await post("source-selection", 2, { sourceIds: ["b"], included: false });
    expect(excluded.status, await excluded.text()).toBe(200);
    const saved = await loadProject(dir);
    expect(saved.assembly.sources[1]!.included).toBe(false);
    expect(saved.assembly.tracks.find(track => track.name === "V2")?.clips).toEqual([]);
    expect(await hashFile(saved.assembly.sources[1]!.path)).toBe(saved.assembly.sources[1]!.sha256);
    const earlier = await get("output/1/package");
    expect(earlier.status).toBe(200);
    await earlier.arrayBuffer();
  } finally {
    await close();
  }
});

it("bloqueia prévia, aprovação e artefatos de uma revisão já inconsistente, sem apagar a mídia", async () => {
  const { dir, get, post, run, close } = await boot();
  try {
    await approveAndExport(post, 1);
    const verified = await post("verify-import", 1);
    expect(verified.status, await verified.text()).toBe(200);
    const projectPath = join(dir, "project.json");
    const old = JSON.parse(await readFile(projectPath, "utf8")) as Project;
    old.assembly.sources[1]!.included = false;
    const assemblySha256 = createHash("sha256").update(JSON.stringify(old.assembly)).digest("hex");
    old.previewArtifact!.assemblySha256 = assemblySha256;
    await writeFile(projectPath, JSON.stringify(old));
    const deliveries = join(dir, "deliveries", "1");
    const drpPath = join(deliveries, "project.drp");
    await mkdir(deliveries, { recursive: true });
    await writeFile(drpPath, "DRP sintético");
    await writeFile(join(deliveries, "resolve-delivery.json"), JSON.stringify({
      revision: 1, assemblySha256, status: "ready", drpPath,
    }));
    run.mockClear();

    const snapshot = await (await get()).json() as { project: Project; verificacao: unknown };
    expect(snapshot.project).toMatchObject({
      previewRevision: null, previewArtifact: null, finalApprovedRevision: null, lifecycle: { state: "ativo" },
    });
    expect(snapshot.project.assembly.tracks[1]!.clips).toEqual(old.assembly.tracks[1]!.clips);
    expect(snapshot.verificacao).toBeNull();
    expect(await (await get("resolve-status")).json()).toMatchObject({ delivery: null });
    for (const route of ["preview", "approve-final", "export", "deliver-resolve", "export-drp", "verify-import"]) {
      const res = await post(route, 1, { watchedRevision: 1 });
      expect(res.status, route).toBe(409);
      expect(await res.json()).toMatchObject({ error: expect.stringMatching(/excluído.*apoio\.mp4.*V2.*Retire seus clipes da timeline/) });
    }
    for (const route of ["preview/1", "output/1/mp4", "output/1/otio", "output/1/package", "resolve-drp/1"]) {
      const res = await get(route);
      expect(res.status, route).toBe(409);
      expect(await res.json()).toMatchObject({ error: expect.stringContaining("pista V2") });
    }
    expect(run).not.toHaveBeenCalled();

    const removed = await post("edit", 1, { action: { type: "set-support", sceneId: "s1", support: [] } });
    expect(removed.status, await removed.text()).toBe(200);
    await approveAndExport(post, 2);
    const manifest = JSON.parse(await readFile(join(dir, "exports", "2", "package-manifest.json"), "utf8"));
    expect(Object.keys(manifest.sources)).toEqual(["a"]);
    for (const route of ["output/1/package", "resolve-drp/1", "subtitles/1/vtt"]) {
      const earlier = await get(route);
      expect(earlier.status, route).toBe(409);
      expect(await earlier.json()).toMatchObject({ error: expect.stringContaining("A saída da v1 foi bloqueada") });
    }
    expect(await readFile(drpPath, "utf8")).toBe("DRP sintético");
    expect(await hashFile(old.assembly.sources[1]!.path)).toBe(old.assembly.sources[1]!.sha256);
  } finally {
    await close();
  }
});
