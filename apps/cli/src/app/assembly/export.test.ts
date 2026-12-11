import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { FIXTURES } from "../../../../../tests/fixtures/global-setup.ts";
import { referenceForAssembly } from "../../../../../tests/fixtures/timeline-reference.ts";
import { hashFile } from "@decupa/media";
import { exportApproved, exportApprovedWithOtioPaths } from "./export.ts";
import { fixtureAssembly } from "./fixture.ts";
import { packageValid } from "./package.ts";
import { createProject, loadProject } from "./store.ts";
import { subtitleRecord } from "./subtitles.ts";
import type { Project } from "./types.ts";

let failNextCopy = false;
let injectManifestLink = false;
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    copyFile: (async (...args: Parameters<typeof actual.copyFile>) => {
      if (failNextCopy) {
        failNextCopy = false;
        throw new Error("EACCES simulado na substituta");
      }
      return actual.copyFile(...args);
    }) as typeof actual.copyFile,
    link: (async (source, target) => {
      await actual.link(source, target);
      if (injectManifestLink) {
        injectManifestLink = false;
        const manifest = join(dirname(String(target)), "package-manifest.json");
        if (target !== manifest) await actual.link(source, manifest);
      }
    }) as typeof actual.link,
  };
});

async function projectWithMedia(dir: string, revision = 1): Promise<Project> {
  const speech = join(dir, "fala.mp4");
  const support = join(dir, "apoio.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), speech);
  await copyFile(join(FIXTURES, "clip.mp4"), support);
  const assembly = fixtureAssembly();
  assembly.revision = revision;
  assembly.sources[0]!.path = speech;
  assembly.sources[1]!.path = support;
  assembly.sources[0]!.sha256 = await hashFile(speech);
  assembly.sources[1]!.sha256 = await hashFile(support);
  const project: Project = {
    version: 2,
    id: "p1",
    revision,
    input: { kind: "brief", text: "tema", targetSeconds: 2 },
    assembly,
    scenes: [],
    analyses: [],
    proposal: null,
    previewRevision: revision,
    finalApprovedRevision: revision,
    corrections: [],
    preparation: null,
    permissions: { model: false, visual: false },
    previewArtifact: null,
  };
  await mkdir(join(dir, `rev-${revision}`), { recursive: true });
  const reference = join(dir, `rev-${revision}`, "reference.mp4");
  await copyFile(await referenceForAssembly(assembly), reference);
  const { createHash } = await import("node:crypto");
  const { relative } = await import("node:path");
  project.previewArtifact = {
    revision,
    assemblySha256: createHash("sha256").update(JSON.stringify(project.assembly)).digest("hex"),
    relativePath: relative(dir, reference),
    sha256: await hashFile(reference),
  };
  return project;
}

it("recusa export com aprovação final desatualizada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir);
  project.finalApprovedRevision = 0;
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/aprovação final desatualizada/);
});

it("nomeia fonte ausente e não anuncia saída parcial", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir);
  const { unlink } = await import("node:fs/promises");
  await unlink(project.assembly.sources[0]!.path);
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/mídia ausente.*a /);
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/fala\.mp4/);
});

it("recusa path relativo na exportação final", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir);
  project.assembly.sources[0]!.path = "fala.mp4";
  const { createHash } = await import("node:crypto");
  project.previewArtifact = {
    ...project.previewArtifact!,
    assemblySha256: createHash("sha256").update(JSON.stringify(project.assembly)).digest("hex"),
  };
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/absoluto/);
});

it("recusa export concorrente da mesma revisão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 3);
  await createProject(dir, project);
  await mkdir(join(dir, "exports"), { recursive: true });
  await writeFile(join(dir, "exports", ".rev-3.lock"), `${process.ppid}:outra-sessao\n`, "utf8");
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/andamento/);
});

it("libera lock de export do nosso pid deixado por outra sessão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 3);
  await createProject(dir, project);
  await mkdir(join(dir, "exports"), { recursive: true });
  await writeFile(join(dir, "exports", ".rev-3.lock"), `${process.pid}:sessao-anterior\n`, "utf8");
  await expect(exportApproved(project, dir)).resolves.toBe(join(dir, "exports", "3"));
});

it("grava timeline, referência e manifest na pasta da revisão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 4);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  expect(dest).toBe(join(dir, "exports", "4"));
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8")) as {
    reference: string;
  };
  expect(manifest.reference).toBe(project.previewArtifact!.sha256);
  const again = await exportApproved(project, dir);
  expect(again).toBe(dest);
});

it("exporta a mídia importada com nome original e timecode real", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 12);
  const stored = join(dir, "d3a82b67.MP4");
  await promisify(execFile)("ffmpeg", [
    "-v", "error", "-y", "-i", project.assembly.sources[0]!.path,
    "-c", "copy", "-timecode", "01:00:00:00", stored,
  ]);
  const source = project.assembly.sources[0]!;
  source.path = stored;
  source.name = "DJI_original.MP4";
  source.sha256 = await hashFile(stored);
  const { parseSourceTimecode } = await import("./timecode.ts");
  source.timecode = parseSourceTimecode("01:00:00:00", source.fps);
  project.assembly.tracks[0]!.clips[0]!.sourceStartSeconds = 0.5;
  project.previewArtifact!.assemblySha256 = createHash("sha256")
    .update(JSON.stringify(project.assembly)).digest("hex");
  await createProject(dir, project);

  const dest = await exportApproved(project, dir);
  const { readFile, unlink } = await import("node:fs/promises");
  const doc = JSON.parse(await readFile(join(dest, "timeline.otio"), "utf8"));
  const clip = doc.tracks.children[0].children[0];
  const alias = join(dest, source.name);
  expect(clip.media_reference.name).toBe(source.name);
  expect(clip.media_reference.target_url).toBe(alias);
  expect(clip.media_reference.available_range.start_time.value).toBe(90000);
  expect(clip.source_range.start_time.value).toBe(90013);
  expect(await hashFile(alias)).toBe(source.sha256);
  expect(project.assembly.sources[0]!.path).toBe(stored);

  await unlink(alias);
  await expect(exportApproved(project, dir)).resolves.toBe(dest);
  expect(await hashFile(alias)).toBe(source.sha256);
});

it("desambigua duas mídias homônimas no diretório do OTIO", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 13);
  project.assembly.sources[0]!.name = "take.mp4";
  project.assembly.sources[1]!.name = "TAKE.mp4";
  project.previewArtifact!.assemblySha256 = createHash("sha256")
    .update(JSON.stringify(project.assembly)).digest("hex");
  await createProject(dir, project);

  const dest = await exportApproved(project, dir);
  const { readFile } = await import("node:fs/promises");
  const doc = JSON.parse(await readFile(join(dest, "timeline.otio"), "utf8"));
  const urls = new Set<string>();
  for (const track of doc.tracks.children) {
    for (const child of track.children) {
      if (child.media_reference?.target_url) urls.add(child.media_reference.target_url);
    }
  }
  expect(urls).toEqual(new Set([
    join(dest, "take.mp4"),
    join(dest, "1-1-TAKE.mp4"),
  ]));
  expect(await hashFile(join(dest, "take.mp4"))).toBe(project.assembly.sources[0]!.sha256);
  expect(await hashFile(join(dest, "1-1-TAKE.mp4"))).toBe(project.assembly.sources[1]!.sha256);
});

it.each([
  { name: "package-manifest.json", injectCollision: false },
  { name: "portable", injectCollision: false },
  { name: "package-manifest.json", injectCollision: true },
])("preserva o original do acervo com nome $name (colisão em staging: $injectCollision)", async ({ name, injectCollision }) => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  try {
    const project = await projectWithMedia(dir, 14);
    const source = project.assembly.sources[0]!;
    const originalHash = source.sha256;
    await mkdir(join(dir, "pool"));
    const original = join(dir, "pool", originalHash);
    await rename(source.path, original);
    source.path = original;
    source.name = name;
    project.previewArtifact!.assemblySha256 = createHash("sha256")
      .update(JSON.stringify(project.assembly)).digest("hex");
    await createProject(dir, project);

    injectManifestLink = injectCollision;
    const exporting = exportApprovedWithOtioPaths(project, dir);
    try {
      if (injectCollision) {
        await expect(exporting).rejects.toMatchObject({ code: "EEXIST" });
        await expect(stat(join(dir, "exports", "14"))).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        const { dest, sourcePaths } = await exporting;
        const alias = join(dest, `0-1-${name}`);
        expect(sourcePaths[source.id]).toBe(alias);
        const doc = JSON.parse(await readFile(join(dest, "timeline.otio"), "utf8"));
        expect(doc.tracks.children[0].children[0].media_reference.target_url).toBe(alias);
        expect(await hashFile(alias)).toBe(originalHash);
        const { dev, ino } = await stat(original);
        expect(await stat(alias)).toMatchObject({ dev, ino });
        expect(await packageValid(dest, { verifyHashes: true })).toBe(true);
      }
    } finally {
      expect.soft(await hashFile(original)).toBe(originalHash);
    }
  } finally {
    injectManifestLink = false;
    await rm(dir, { recursive: true, force: true });
  }
});

it("copia exatamente o mp4 assistido sem renderizar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 6);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  const { readFile } = await import("node:fs/promises");
  const exported = await readFile(join(dest, "reference.mp4"));
  const watched = await readFile(join(dir, "rev-6", "reference.mp4"));
  expect(exported.equals(watched)).toBe(true);
});

it("recusa prévia de outra montagem ou revisão", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 7);
  project.previewArtifact = { ...project.previewArtifact!, assemblySha256: "0".repeat(64) };
  await expect(exportApproved(project, dir)).rejects.toThrow(/outra montagem/);
  const fresh = await projectWithMedia(dir, 7);
  fresh.previewArtifact = { ...fresh.previewArtifact!, revision: 6 };
  await expect(exportApproved(fresh, dir)).rejects.toThrow(/desatualizada/);
});

it("recusa prévia truncada ou ausente", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 8);
  await createProject(dir, project);
  await writeFile(join(dir, "rev-8", "reference.mp4"), "curta");
  await expect(exportApproved(project, dir)).rejects.toThrow(/alterada ou truncada/);
  const { unlink } = await import("node:fs/promises");
  await unlink(join(dir, "rev-8", "reference.mp4"));
  await expect(exportApproved(project, dir)).rejects.toThrow(/ausente ou ilegível/);
});

it("recusa fonte cujo hash atual diverge do sha256 aprovado", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 5);
  await writeFile(project.assembly.sources[0]!.path, "conteudo-diferente");
  await expect(exportApproved(project, dir))
    .rejects.toThrow(/substitu|reanalise|relink/);
});

it("export corrompido não é reutilizado como sucesso: republica íntegro (V2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 9);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  expect(dest).toBe(join(dir, "exports", "9"));
  await writeFile(join(dest, "reference.mp4"), "conteúdo-inválido");
  const again = await exportApproved(project, dir);
  expect(again).toBe(dest);
  const { readFile } = await import("node:fs/promises");
  const delivered = await readFile(join(dest, "reference.mp4"));
  const watched = await readFile(join(dir, "rev-9", "reference.mp4"));
  expect(delivered.equals(watched)).toBe(true);
});

it("falha na substituta preserva a entrega anterior (R4)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const project = await projectWithMedia(dir, 11);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  await writeFile(join(dest, "reference.mp4"), "conteúdo-inválido");
  failNextCopy = true;
  await expect(exportApproved(project, dir)).rejects.toThrow(/EACCES simulado/);
  expect((await stat(join(dest, "timeline.otio"))).size).toBeGreaterThan(0);
  expect(JSON.parse(await readFile(join(dest, "manifest.json"), "utf8")).revision).toBe(11);
  expect(await readFile(join(dest, "reference.mp4"), "utf8")).toBe("conteúdo-inválido");
  expect((await readdir(join(dir, "exports"))).filter((f) => f.startsWith(".tmp-"))).toEqual([]);
  await expect(exportApproved(project, dir)).resolves.toBe(dest);
  const delivered = await readFile(join(dest, "reference.mp4"));
  const watched = await readFile(join(dir, "rev-11", "reference.mp4"));
  expect(delivered.equals(watched)).toBe(true);
});

it("otio ausente ou corrompido republica em vez de reutilizar (V2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const { unlink } = await import("node:fs/promises");
  const project = await projectWithMedia(dir, 10);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  await unlink(join(dest, "timeline.otio"));
  await expect(exportApproved(project, dir)).resolves.toBe(dest);
  const { readFile, stat } = await import("node:fs/promises");
  expect((await stat(join(dest, "timeline.otio"))).size).toBeGreaterThan(0);
  await writeFile(join(dest, "timeline.otio"), "lixo");
  await expect(exportApproved(project, dir)).resolves.toBe(dest);
  const otio = await readFile(join(dest, "timeline.otio"), "utf8");
  expect(otio).toContain("Timeline");
});

it("recusa export se o projeto em disco estiver ausente ou ilegível", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 10);
  await expect(exportApproved(project, dir)).rejects.toThrow();
});

it("exporta quando o project.json da mesma revisão está íntegro", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 10);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  expect(dest).toContain("exports");
});

it("recusa fonte com timecode ilegível e nomeia a fonte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 9);
  project.assembly.sources[0]!.timecode = {
    raw: "cozinha da tarde", frames: null, dropFrame: false,
  };
  await expect(exportApproved(project, dir)).rejects.toThrow(/timecode ilegível/);
  await expect(exportApproved(project, dir)).rejects.toThrow(/fala\.mp4/);
});

it("manifest declara formato, mídia por fonte e verificação pendente", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 10);
  project.assembly.sources[0]!.timecode = {
    raw: "01:00:00:00", frames: 90000, dropFrame: false,
  };
  project.assembly.sources[1]!.rotation = 90;
  const { createHash } = await import("node:crypto");
  project.previewArtifact = {
    ...project.previewArtifact!,
    assemblySha256: createHash("sha256").update(JSON.stringify(project.assembly)).digest("hex"),
  };
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  const { readFile } = await import("node:fs/promises");
  const manifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8")) as {
    formato: { width: number; height: number; orientation: string; fps: { num: number; den: number } };
    midia: { id: string; name: string; timecode: unknown; rotation: number | null }[];
    verificacao: string;
    instrucoes: string;
  };
  expect(manifest.formato).toEqual({
    width: 320, height: 240, orientation: "horizontal", fps: { num: 25, den: 1 },
  });
  expect(manifest.midia).toHaveLength(2);
  expect(manifest.midia[0]).toMatchObject({
    id: "a", name: "fala.mp4",
    timecode: { raw: "01:00:00:00", frames: 90000, dropFrame: false },
  });
  expect(manifest.midia[1]).toMatchObject({ id: "b", rotation: 90 });
  expect(manifest.verificacao).toBe("pendente");
  expect(manifest.instrucoes).toMatch(/^[0-9a-f]{64}$/);

  const instrucoes = await readFile(join(dest, "importar-no-resolve.txt"), "utf8");
  expect(instrucoes).toContain("DaVinci Resolve");
  expect(instrucoes).toContain("320×240");
  expect(instrucoes).toContain("01:00:00:00");
  expect(instrucoes).toContain("rotação 90°");
  const verificacao = JSON.parse(await readFile(join(dest, "verificacao.json"), "utf8")) as {
    status: string; revision: number; origem: string | null;
    artefato: { timeline: string; reference: string };
  };
  expect(verificacao.status).toBe("pendente");
  expect(verificacao.revision).toBe(10);
  expect(verificacao.origem).toBeNull();
  expect(verificacao.artefato.reference).toMatch(/^[0-9a-f]{64}$/);
});

it("reexport da mesma revisão não apaga verificacao.json registrada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 11);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  const { writeFile: wf, readFile } = await import("node:fs/promises");
  await wf(join(dest, "verificacao.json"),
    JSON.stringify({ status: "manual", revision: 11, confirmedBy: "editor" }), "utf8");
  const again = await exportApproved(project, dir);
  expect(again).toBe(dest);
  const verificacao = JSON.parse(await readFile(join(dest, "verificacao.json"), "utf8")) as {
    status: string;
  };
  expect(verificacao.status).toBe("manual");
});

it("sem falas, exporta MP4/OTIO e registra legendas indisponíveis sem falhar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 12);
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  const { readFile, stat } = await import("node:fs/promises");
  expect((await stat(join(dest, "timeline.otio"))).size).toBeGreaterThan(0);
  expect((await stat(join(dest, "reference.mp4"))).size).toBeGreaterThan(0);
  const manifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8")) as {
    legendas: { status: string; motivo?: string };
  };
  expect(manifest.legendas.status).toBe("indisponivel");
  expect(manifest.legendas.motivo).toMatch(/falas/);
  await expect(stat(join(dest, "legendas.vtt"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(join(dest, "legendas.srt"))).rejects.toMatchObject({ code: "ENOENT" });
  const verificacao = JSON.parse(await readFile(join(dest, "verificacao.json"), "utf8")) as {
    legendas: { status: string };
  };
  expect(verificacao.legendas).toEqual({ status: "indisponivel" });
});

it("com falas, grava legendas.vtt/srt e declara os hashes no manifest", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-export-"));
  const project = await projectWithMedia(dir, 13);
  project.scenes = [{ id: "s1", objective: "abrir", rationale: "", speechIds: [],
    takes: [{ id: "t1", sourceId: "a", speechId: null, start: 0, end: 2, removed: [], protected: [] }],
    visualEvidenceIds: [], support: [], gaps: [] }];
  project.analyses = [{ sourceId: "a", key: "k", status: "ready", wordsStatus: "ready", visual: [],
    speech: [{ id: "a:u1", sourceId: "a", start: 0, end: 2, text: "ola mundo" }],
    words: [
      { id: "a:w1", sourceId: "a", start: 0.2, end: 0.6, text: "ola", confidence: 0.9 },
      { id: "a:w2", sourceId: "a", start: 0.8, end: 1.2, text: "mundo", confidence: 0.9 },
    ],
    visualCoverage: { requested: [], returned: [], missing: [] } }];
  await createProject(dir, project);
  const dest = await exportApproved(project, dir);
  const { createHash: sha } = await import("node:crypto");
  const { readFile } = await import("node:fs/promises");
  const vtt = await readFile(join(dest, "legendas.vtt"), "utf8");
  const srt = await readFile(join(dest, "legendas.srt"), "utf8");
  expect(vtt).toMatch(/^WEBVTT\n\n00:00:00\.200 --> 00:00:01\.200\nola mundo\n/);
  expect(srt).toContain("1\n00:00:00,200 --> 00:00:01,200\nola mundo\n");
  const { subtitles } = subtitleRecord(await loadProject(dir));
  expect(Buffer.from(vtt)).toEqual(Buffer.from(subtitles!.vtt));
  expect(Buffer.from(srt)).toEqual(Buffer.from(subtitles!.srt));
  const manifest = JSON.parse(await readFile(join(dest, "manifest.json"), "utf8")) as {
    legendas: { status: string; vttSha: string; srtSha: string };
  };
  expect(manifest.legendas.status).toBe("pronto");
  expect(manifest.legendas.vttSha).toBe(sha("sha256").update(vtt, "utf8").digest("hex"));
  expect(manifest.legendas.srtSha).toBe(sha("sha256").update(srt, "utf8").digest("hex"));
  expect(await exportApproved(project, dir)).toBe(dest);
  const verificacao = JSON.parse(await readFile(join(dest, "verificacao.json"), "utf8")) as {
    legendas: { status: string };
  };
  expect(verificacao.legendas).toEqual({ status: "pronto" });
});
