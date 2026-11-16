import { createHash } from "node:crypto";
import { access, copyFile, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { FakeExecutor, type Executor } from "../pipeline.ts";
import { hashFile } from "@decupa/media";
import { FIXTURES } from "../../../../../tests/fixtures/global-setup.ts";
import { writeTimelineReference } from "../../../../../tests/fixtures/timeline-reference.ts";
import { fixtureAssembly } from "./fixture.ts";
import { ensurePlayback, proxyPath } from "./media.ts";
import { mediaWork } from "./media-work.ts";
import { renderAssembly, previewIdentity, toEngineTimeline } from "./render.ts";
import { validateAssembly } from "./validate.ts";

// Mesmo critério do tests/engine-gold.test.ts: o motor não é clonado no CI,
// então os renders reais só rodam onde work/video-agent-kit-plugin existe.
const ENGINE = process.env.VE_PLUGIN_ROOT
  ?? join(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.."), "work", "video-agent-kit-plugin");
const temMotor = await access(join(ENGINE, "mcp", "ve_tools", "render.py"))
  .then(() => true, () => false);

it("preserva as três pistas e não duplica áudio", () => {
  const result = toEngineTimeline(fixtureAssembly()) as {
    project: { assets: unknown[]; name: string };
    assets: { id: string; path: string }[];
    tracks: any[];
  };
  expect(result.project.name).toBe("fixture");
  expect(result.project.assets).toHaveLength(2);
  expect(result.assets).toHaveLength(2);
  expect(result.tracks.map(t => t.type)).toEqual(["video", "video", "audio"]);
  expect(result.tracks[0].clips[0].volume).toBe(0);
  expect(result.tracks[0].clips[0].muted).toBe(true);
  expect(result.tracks[1].clips[0].muted).toBe(true);
  expect(result.tracks[0].clips[0].reason).toBe("speech");
  expect(result.tracks[1].clips[0].reason).toBe("support");
  expect(result.tracks[2].clips[0].volume).toBe(1);
  expect(result.tracks[2].clips[0].muted).toBe(false);
  expect(result.tracks[2].clips[0].reason).toBe("speech");
  expect(result.tracks[1].clips[0].timeline_start).toBe(1);
  expect(result.tracks.every((t) => t.clips.every((c: { reason: string }) => c.reason))).toBe(true);
});

it("recusa path relativo no contrato do motor", () => {
  const a = fixtureAssembly();
  a.sources[0]!.path = "fala.mp4";
  expect(() => toEngineTimeline(a)).toThrow(/absoluto/);
});

async function assemblyWithMedia(dir: string) {
  const media = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), media);
  const assembly = fixtureAssembly();
  for (const source of assembly.sources) {
    source.path = media;
    source.sha256 = await hashFile(media);
  }
  return assembly;
}

it("não trata falha do Executor como sucesso", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const exec = new FakeExecutor({ code: 1, stderr: "[ERROR] motor ausente" });
  await expect(renderAssembly(await assemblyWithMedia(dir), dir, exec)).rejects.toThrow(/render|falhou|código 1/i);
});

it("falha do render mostra o fim da saída, onde o FFmpeg diz o erro", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  // Cabeçalho de versão/config longo na frente; o motivo real vem por último.
  const header = "ffmpeg version 9.0.1 configuration: --enable-gpl ".repeat(80);
  const exec = new FakeExecutor({
    code: 2,
    stdout: '{"validate_timeline_data": {"issues": []}} [ERROR] ffmpeg project render command failed: ' + header,
    stderr: "Error muxing a packet: No space left on device\nConversion failed!",
  });
  const error = await renderAssembly(await assemblyWithMedia(dir), dir, exec).catch((err: Error) => err);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toMatch(/^render falhou \(código 2\)/);
  expect((error as Error).message).toContain("No space left on device");
  expect((error as Error).message).toContain("Conversion failed!");
  expect((error as Error).message.length).toBeLessThan(1700);
});

it("não declara sucesso se o mp4 não existe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const exec = new FakeExecutor({ code: 0, stdout: "ok" });
  await expect(renderAssembly(await assemblyWithMedia(dir), dir, exec)).rejects.toThrow(/saída|mp4|não/i);
});

it("devolve o mp4 quando o Executor conclui e o arquivo existe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const media = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), media);
  const assembly = fixtureAssembly();
  for (const source of assembly.sources) {
    source.path = media;
    source.sha256 = await hashFile(media);
  }
  const exec: Executor = {
    async run(call) {
      await writeTimelineReference(call);
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  await expect(renderAssembly(assembly, dir, exec)).resolves.toBe(
    join(dir, "rev-1", "reference.mp4"),
  );
});

it("recusa fonte substituída antes de renderizar", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const media = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), media);
  const assembly = fixtureAssembly();
  assembly.sources[0]!.path = media;
  assembly.sources[0]!.sha256 = "0".repeat(64);
  const exec: Executor = {
    async run() {
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  await expect(renderAssembly(assembly, dir, exec)).rejects.toThrow(/substituída/);
});

it("render inválido não substitui a prévia válida anterior (V1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const media = join(dir, "fala.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), media);
  const assembly = await assemblyWithMedia(dir);
  const good: Executor = {
    async run(call) {
      await writeTimelineReference(call);
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  const dest = await renderAssembly(assembly, dir, good);
  const before = await hashFile(dest);
  const bad: Executor = {
    async run(call) {
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      await writeFile(join(work, "reference.mp4"), "bytes-inválidos");
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  await expect(renderAssembly(assembly, dir, bad)).resolves.toBe(dest);
  await expect(hashFile(dest)).resolves.toBe(before);
});

it("concorrentes válido + inválido preservam referência válida (V1)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-"));
  const assembly = await assemblyWithMedia(dir);
  let entered!: () => void;
  const goodEntered = new Promise<void>((r) => { entered = r; });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const good: Executor = {
    async run(call) {
      entered();
      await gate;
      await writeTimelineReference(call);
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  // Atribuído antes de o inválido ser disparado; o executor inválido depende disso.
  let goodRun!: Promise<string>;
  let badRun: Promise<string> | undefined;
  const bad: Executor = {
    async run(call) {
      // A fila de mídia cobre só o executor: o válido ainda valida e publica
      // fora dela. O inválido escreve depois que o válido publicou; se vazasse
      // para dest, seria o último escritor e o probe final o acusaria.
      await goodRun.catch(() => {});
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      await writeFile(join(work, "reference.mp4"), "lixo");
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  // O válido entra primeiro e segura a fila de mídia; o inválido passa do
  // cache (nada publicado ainda) e espera atrás dele na fila.
  try {
    goodRun = renderAssembly(assembly, dir, good);
    await Promise.race([
      goodEntered,
      goodRun.then(() => { throw new Error("render válido terminou sem chegar ao executor"); }),
    ]);
    const waitingBefore = mediaWork.waiting;
    badRun = renderAssembly(assembly, dir, bad);
    // A espera corre contra o próprio render: se ele falhar antes da fila, o
    // teste mostra o erro real na hora e a rejeição já tem quem a trate.
    await Promise.race([
      vi.waitFor(() => expect(mediaWork.waiting).toBeGreaterThan(waitingBefore), { timeout: 10_000 }),
      badRun.then(() => { throw new Error("render inválido terminou sem entrar na fila"); }),
    ]);
    release();
    const [goodResult, badResult] = await Promise.allSettled([goodRun, badRun]);
    expect(goodResult.status).toBe("fulfilled");
    expect(badResult.status).toBe("rejected");
    // Rejeitado pela validação do artefato, não por outro motivo (ex.: o lixo
    // gravado fora do diretório de trabalho do render).
    expect(String((badResult as PromiseRejectedResult).reason)).toMatch(/prévia sem integridade/);
  } finally {
    release();
    // Não deixa render pendente ocupando a fila global para o próximo teste.
    await Promise.allSettled([goodRun, badRun]);
  }
  const dest = join(dir, "rev-1", "reference.mp4");
  const { probe } = await import("@decupa/media");
  const info = await probe(dest);
  expect(info.durationMs).toBeGreaterThan(0);
});

it("proxy e render simultâneos executam um pesado por vez", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-shared-budget-"));
  const assembly = await assemblyWithMedia(dir);
  const source = assembly.sources[0]!;
  let active = 0, peak = 0, gated = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const exec: Executor = {
    async run(call) {
      const heavy = call.command === "ffmpeg" || call.command === "python3";
      if (!heavy) return { code: 0, stdout: "", stderr: "" };
      active++;
      peak = Math.max(peak, active);
      try {
        if (!gated) {
          gated = true;
          await gate;
        }
        const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
        if (call.command === "python3" && work) {
          await writeTimelineReference(call);
        } else {
          const out = call.args.at(-1)!;
          if (out.endsWith(".tmp.mp4")) await copyFile(join(FIXTURES, "clip.mp4"), out);
          else if (out.endsWith(".tmp.jpg")) await writeFile(out, "miniatura");
        }
        return { code: 0, stdout: "", stderr: "" };
      } finally {
        active--;
      }
    },
  };
  try {
    const both = Promise.all([
      ensurePlayback(source, dir, exec),
      renderAssembly(assembly, dir, exec),
    ]);
    await vi.waitFor(() => {
      expect(gated).toBe(true);
      expect(mediaWork.waiting).toBeGreaterThanOrEqual(1);
    });
    release();
    const [playback, dest] = await both;
    expect(peak).toBe(1);
    expect(playback.videoPath).toBe(proxyPath(dir, source.sha256));
    expect(dest).toBe(join(dir, "rev-1", "reference.mp4"));
  } finally {
    release();
  }
});

it("render cancelado na fila não lança ffmpeg e preserva a referência", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-render-cancel-"));
  const assembly = await assemblyWithMedia(dir);
  const dest = await renderAssembly(assembly, dir, copyingRenderExec());
  const before = await hashFile(dest);
  const calls: { command: string; args: string[] }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const blocker = mediaWork.run(() => gate);
  const exec: Executor = {
    async run(call) {
      calls.push({ command: call.command, args: call.args });
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const controller = new AbortController();
  let pending: Promise<PromiseSettledResult<string>[]> | undefined;
  try {
    await vi.waitFor(() => expect(mediaWork.inFlight).toBe(1));
    const renderPending = Promise.allSettled([
      renderAssembly(assembly, dir, exec, { profile: "nvenc", signal: controller.signal }),
    ]);
    pending = renderPending;
    await vi.waitFor(() => {
      expect(mediaWork.waiting).toBe(1);
    });
    controller.abort();
    await vi.waitFor(async () => {
      const [render] = await renderPending;
      expect(render.status).toBe("rejected");
    });
    expect(mediaWork.inFlight).toBe(1);
    expect(calls).toHaveLength(0);
    release();
    const [render] = await renderPending;
    expect(render.status).toBe("rejected");
    expect(calls.filter((c) => c.command === "python3")).toHaveLength(0);
    expect(await hashFile(dest)).toBe(before);
  } finally {
    release();
    await Promise.allSettled([blocker, ...(pending ? [pending] : [])]);
  }
});

it("mapeia startFrame 25 no mesmo fps float do canvas em 25 e 30000/1001", () => {
  for (const fps of [{ num: 25, den: 1 }, { num: 30000, den: 1001 }]) {
    const assembly = fixtureAssembly();
    assembly.fps = fps;
    const result = toEngineTimeline(assembly) as {
      output_canvas: { fps: number };
      tracks: { clips: { timeline_start: number; startFrame?: number }[] }[];
    };
    const canvasFps = result.output_canvas.fps;
    expect(canvasFps).toBe(fps.num / fps.den);
    const start = result.tracks[1]!.clips[0]!.timeline_start;
    expect(start).toBe(25 / canvasFps);
    expect(Math.round(start * canvasFps)).toBe(25);
  }
});

it.skipIf(!temMotor)("render segmentado de 12s preserva bordas, voz contínua e portrait VFR em 30000/1001", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { readFile } = await import("node:fs/promises");
  const { SpawnExecutor } = await import("../pipeline.ts");
  const run = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), "decupa-seg-"));
  const fps = { num: 30000, den: 1001 };
  const frame = fps.den / fps.num;
  const srcA = join(dir, "a.mp4");
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=25:d=13",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=13",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", srcA]);
  const srcB = join(dir, "b.mp4");
  await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=25:d=13",
    "-f", "lavfi", "-i", "sine=frequency=880:duration=13",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", srcB]);
  const srcC = join(dir, "c.mp4");
  await run("ffmpeg", ["-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=green:s=240x160:r=25:d=8",
    "-f", "lavfi", "-i", "color=c=magenta:s=240x160:r=25:d=8",
    "-f", "lavfi", "-i", "sine=frequency=660:duration=8",
    "-filter_complex", "[0][1]vstack,select='lt(mod(n,9),7)'[v]",
    "-map", "[v]", "-map", "2:a", "-fps_mode", "vfr",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-bsf:v", "h264_metadata=display_orientation=insert:rotate=180",
    "-c:a", "aac", "-shortest", srcC]);
  const assembly = fixtureAssembly();
  assembly.fps = fps;
  assembly.width = 320;
  assembly.height = 240;
  assembly.sources = [
    { id: "a", path: srcA, sha256: await hashFile(srcA), durationSeconds: 13, hasVideo: true, hasAudio: true, fps: { num: 25, den: 1 }, width: 320, height: 240, role: "speech", included: true, name: "a.mp4" },
    { id: "b", path: srcB, sha256: await hashFile(srcB), durationSeconds: 13, hasVideo: true, hasAudio: true, fps: { num: 25, den: 1 }, width: 320, height: 240, role: "support", included: true, name: "b.mp4" },
    { id: "c", path: srcC, sha256: await hashFile(srcC), durationSeconds: 7.9, hasVideo: true, hasAudio: true, fps: { num: 25, den: 1 }, width: 240, height: 320, role: "speech", included: true, name: "c.mp4" },
  ];
  assembly.tracks = [
    { kind: "Video", name: "V1", clips: [
      { id: "v1a", sceneId: "s", sourceId: "a", sourceStartSeconds: 0, startFrame: 0, durationFrames: 90 },
      { id: "v1b", sceneId: "s", sourceId: "c", sourceStartSeconds: 0, startFrame: 90, durationFrames: 180 },
      { id: "v1c", sceneId: "s", sourceId: "a", sourceStartSeconds: 0, startFrame: 270, durationFrames: 90 },
    ] },
    { kind: "Video", name: "V2", clips: [
      { id: "v2b", sceneId: "s", sourceId: "b", sourceStartSeconds: 0, startFrame: 120, durationFrames: 165 },
    ] },
    { kind: "Audio", name: "A1", clips: [
      { id: "a1a", sceneId: "s", sourceId: "a", sourceStartSeconds: 0, startFrame: 0, durationFrames: 360 },
    ] },
  ];
  const out = await renderAssembly(assembly, dir, new SpawnExecutor());
  const probeJson = async (args: string[]) => {
    const { stdout } = await run("ffprobe", ["-v", "error", ...args, out]);
    return stdout.trim();
  };
  // Canvas preservado apesar da entrada portrait.
  expect(await probeJson(["-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name", "-of", "csv=p=0"]))
    .toBe("h264,320,240");
  // Duração dentro de um frame e contagem exata: sem erro acumulado no concat.
  const vDur = Number(await probeJson(["-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0"]));
  expect(Math.abs(vDur - 360 * frame)).toBeLessThan(frame);
  expect(await probeJson(["-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0"]))
    .toBe("360");
  // Frames imediatamente antes/depois das bordas (média 1x1).
  const avgAt = async (frameNo: number) => {
    const path = join(dir, `seg-${frameNo}.rgb`);
    await run("ffmpeg", ["-v", "error", "-y", "-ss", String(frameNo * frame), "-i", out,
      "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", path]);
    return readFile(path);
  };
  const red89 = await avgAt(89);
  expect(red89[0]).toBeGreaterThan(150);
  expect(red89[2]).toBeLessThan(80);
  for (const blue of [150, 268, 270, 284]) {
    const pixel = await avgAt(blue);
    expect(pixel[2]).toBeGreaterThan(150);
    expect(pixel[0]).toBeLessThan(80);
  }
  const red286 = await avgAt(286);
  expect(red286[0]).toBeGreaterThan(150);
  expect(red286[2]).toBeLessThan(80);
  // Portrait VFR com rotação: bandas no lugar, pillarbox escuro.
  const full91 = join(dir, "seg-91-full.rgb");
  await run("ffmpeg", ["-v", "error", "-y", "-ss", String(91 * frame), "-i", out,
    "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", full91]);
  const full = await readFile(full91);
  expect(full.length).toBe(320 * 240 * 3);
  const at = (x: number, y: number) => full.subarray((y * 320 + x) * 3, (y * 320 + x) * 3 + 3);
  const top = at(160, 30);
  expect(top[0]).toBeGreaterThan(150);
  expect(top[2]).toBeGreaterThan(150);
  expect(top[1]).toBeLessThan(110);
  const bottom = at(160, 210);
  expect(bottom[1]).toBeGreaterThan(70);
  expect(bottom[0]).toBeLessThan(110);
  expect(bottom[2]).toBeLessThan(110);
  const bar = at(10, 120);
  expect(bar[0]).toBeLessThan(40);
  expect(bar[1]).toBeLessThan(40);
  expect(bar[2]).toBeLessThan(40);
  // Fala contínua cruzando cortes e intervalos, sem tom do apoio nem do portrait.
  const pcm = join(dir, "voice.pcm");
  await run("ffmpeg", ["-v", "error", "-y", "-ss", "1.2", "-i", out, "-t", "3.0",
    "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", pcm]);
  const bytes = await readFile(pcm);
  const energy = (hz: number, from: number, to: number) => {
    let re = 0, im = 0;
    for (let i = from; i < to; i++) {
      const sample = bytes.readInt16LE(i * 2);
      const phase = 2 * Math.PI * hz * i / 16000;
      re += sample * Math.cos(phase);
      im += sample * Math.sin(phase);
    }
    return re * re + im * im;
  };
  const total = bytes.length / 2;
  const half = Math.floor(total / 2);
  expect(energy(440, 0, total)).toBeGreaterThan(50 * energy(880, 0, total));
  expect(energy(440, 0, total)).toBeGreaterThan(50 * energy(660, 0, total));
  const firstHalf = energy(440, 0, half);
  const secondHalf = energy(440, half, total);
  expect(firstHalf / secondHalf).toBeGreaterThan(0.25);
  expect(firstHalf / secondHalf).toBeLessThan(4);
  for (const source of assembly.sources) expect(await hashFile(source.path)).toBe(source.sha256);
}, 180_000);

it("renderAssembly aceita fontes com identidade verificada sem exigir recalculo de hash completo", async () => {
  const dir = await mkdtemp(join(tmpdir(), "decupa-render-io-"));
  const clip = join(dir, "clip.mp4");
  await copyFile(join(FIXTURES, "clip.mp4"), clip);
  const st = await stat(clip);
  const a = fixtureAssembly();
  a.sources[0]!.path = clip;
  a.sources[0]!.size = st.size;
  a.sources[0]!.mtimeMs = st.mtimeMs;
  a.sources[1]!.path = clip;
  a.sources[1]!.size = st.size;
  a.sources[1]!.mtimeMs = st.mtimeMs;
  const rendered = await renderAssembly(a, dir, {
    async run(call) {
      await writeTimelineReference(call);
      return { code: 0, stdout: "ok", stderr: "" };
    },
  });
  expect(rendered).toBeDefined();
});

function copyingRenderExec(): Executor & { python: number } {
  const exec: Executor & { python: number } = {
    python: 0,
    async run(call) {
      if (call.command === "python3") exec.python += 1;
      if (!(await writeTimelineReference(call))) {
        const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
        if (work) await copyFile(join(FIXTURES, "clip.mp4"), join(work, "reference.mp4"));
      }
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  return exec;
}

it("mesma montagem reusa prévia validada; só metadado não renderiza", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-reuse-"));
  const assembly = await assemblyWithMedia(dir);
  const exec = copyingRenderExec();
  const first = await renderAssembly(assembly, dir, exec);
  expect(exec.python).toBe(1);
  const renamed = { ...assembly, name: "outro nome", revision: 8 };
  expect(previewIdentity(renamed)).toBe(previewIdentity(assembly));
  const second = await renderAssembly(renamed, dir, exec);
  expect(exec.python).toBe(1);
  expect(await hashFile(second)).toBe(await hashFile(first));
});

it("corte efetivo invalida a prévia cacheada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-cut-"));
  const assembly = await assemblyWithMedia(dir);
  const exec = copyingRenderExec();
  await renderAssembly(assembly, dir, exec);
  const cut = structuredClone(assembly);
  cut.tracks[0]!.clips[0]!.durationFrames = 10;
  expect(previewIdentity(cut)).not.toBe(previewIdentity(assembly));
  await renderAssembly(cut, dir, exec);
  expect(exec.python).toBe(2);
});

it("perfil de hardware entra na identidade e no encode da prévia", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-hw-"));
  const assembly = await assemblyWithMedia(dir);
  expect(previewIdentity(assembly, "nvenc")).not.toBe(previewIdentity(assembly, "software"));
  const calls: { command: string; args: string[] }[] = [];
  const exec: Executor = {
    async run(call) {
      calls.push({ command: call.command, args: call.args });
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      if (call.command === "python3" && work) {
        await writeTimelineReference(call);
      }
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  await renderAssembly(assembly, dir, exec, { profile: "nvenc" });
  const python = calls.find((c) => c.command === "python3");
  expect(python?.args).toContain("--encoder");
  expect(python?.args[python.args.indexOf("--encoder") + 1]).toBe("h264_nvenc");
});

it("detecta hardware e encaminha o encoder comprovado para a prévia", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-detect-"));
  const assembly = await assemblyWithMedia(dir);
  const calls: { command: string; args: string[] }[] = [];
  const exec: Executor = {
    async run(call) {
      calls.push({ command: call.command, args: call.args });
      if (call.args.includes("-encoders")) {
        return {
          code: 0,
          stdout: [
            " V..... h264_nvenc          NVIDIA NVENC H.264 encoder",
            " V..... libx264             libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 Part 10",
          ].join("\n"),
          stderr: "",
        };
      }
      const out = call.args.at(-1);
      if (call.command === "ffmpeg" && out && out.endsWith(".mp4")) {
        await copyFile(join(FIXTURES, "clip.mp4"), out);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (call.command === "ffprobe" && call.args.includes("pix_fmt")) {
        return { code: 0, stdout: "yuv420p", stderr: "" };
      }
      if (call.command === "ffprobe") {
        return { code: 0, stdout: "2.000000", stderr: "" };
      }
      const work = call.env?.CLAUDE_PROJECT_DIR ?? call.cwd ?? "";
      if (call.command === "python3" && work) {
        await writeTimelineReference(call);
      }
      return { code: 0, stdout: "ok", stderr: "" };
    },
  };
  await renderAssembly(assembly, dir, exec, { detectHardware: true });
  const python = calls.find((c) => c.command === "python3");
  expect(python?.args).toContain("--encoder");
  expect(python?.args[python.args.indexOf("--encoder") + 1]).toBe("h264_nvenc");
});

it("perfil de hardware diferente não reusa a prévia cacheada", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-profile-"));
  const assembly = await assemblyWithMedia(dir);
  const exec = copyingRenderExec();
  await renderAssembly(assembly, dir, exec, { profile: "software" });
  await renderAssembly(assembly, dir, exec, { profile: "nvenc" });
  expect(exec.python).toBe(2);
});

it("identidade da prévia invalida cache de renderer antigo (rendererVersion 2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-version-"));
  const assembly = await assemblyWithMedia(dir);
  const valid = validateAssembly(assembly);
  const base = {
    fps: valid.fps,
    width: valid.width,
    height: valid.height,
    sources: valid.sources.map((source) => ({
      id: source.id,
      sha256: source.sha256,
      included: source.included,
    })),
    tracks: valid.tracks,
    profile: "software",
  };
  const oldKey = createHash("sha256").update(JSON.stringify(base)).digest("hex");
  const newKey = createHash("sha256")
    .update(JSON.stringify({ ...base, rendererVersion: 2 }))
    .digest("hex");
  expect(previewIdentity(assembly)).toBe(newKey);
  expect(previewIdentity(assembly)).not.toBe(oldKey);
});

it("fallback do motor publica cache identificado como software", async () => {
  const dir = await mkdtemp(join(tmpdir(), "assembly-preview-fallback-"));
  const assembly = await assemblyWithMedia(dir);
  const exec: Executor = {
    async run(call) {
      await writeTimelineReference(call);
      return {
        code: 0,
        stdout: `ok\n${JSON.stringify({ data: {
          fallback: true,
          requested_encoder: "h264_videotoolbox",
          effective_encoder: "libx264",
        } })}`,
        stderr: "",
      };
    },
  };
  const dest = await renderAssembly(assembly, dir, exec, { profile: "videotoolbox" });
  expect(dest).toBe(join(dir, "rev-1", "reference.mp4"));
  const sidecar = JSON.parse(await readFile(
    join(dir, "preview-cache", previewIdentity(assembly, "software"), "preview.json"),
    "utf8",
  )) as { profile: string };
  expect(sidecar.profile).toBe("software");
  await expect(access(join(
    dir, "preview-cache", previewIdentity(assembly, "videotoolbox"), "preview.json",
  ))).rejects.toThrow();
});


it.skipIf(!temMotor)("render real alterna V1/V2/V1 e mantém voz de 440Hz sem áudio de apoio",async()=>{
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  const {readFile}=await import("node:fs/promises");
  const {SpawnExecutor}=await import("../pipeline.ts");
  const {blankProject}=await import("./routes.ts");
  const {compileScenes,validateProposal}=await import("./scenes.ts");
  const {brollCandidates,candidateSupport}=await import("./broll.ts");
  const run=promisify(execFile),dir=await mkdtemp(join(tmpdir(),"decupa-av-"));
  const p=blankProject("av");p.assembly=fixtureAssembly();p.assembly.width=320;p.assembly.height=240;
  for(const [index,color,hz,seconds] of [[0,"red",440,6],[1,"blue",880,3]] as const) {
    const source=p.assembly.sources[index]!;source.path=join(dir,`${source.id}.mp4`);source.durationSeconds=seconds;source.hasAudio=true;
    await run("ffmpeg",["-v","error","-y","-f","lavfi","-i",`color=c=${color}:s=320x240:r=25:d=${seconds}`,"-f","lavfi","-i",`sine=frequency=${hz}:duration=${seconds}`,"-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-shortest",source.path]);
    source.sha256=await hashFile(source.path);
  }
  p.analyses=[{sourceId:"a",key:"a",status:"ready",words:[],wordsStatus:"missing",speech:[{id:"a:s",sourceId:"a",start:0,end:6,text:"voz"}],visual:[],visualCoverage:{requested:[],returned:[],missing:[]}},
    {sourceId:"b",key:"b",status:"ready",words:[],wordsStatus:"missing",speech:[],visual:[0,1,2].map(start=>({id:`b:v${start}`,sourceId:"b",start,end:start+1,text:"apoio",confidence:"observed",tags:[]})),visualCoverage:{requested:[],returned:[],missing:[]}}];
  p.scenes=validateProposal({id:"p",baseRevision:p.revision,changedSceneIds:["s"],scenes:[{id:"s",speechIds:["a:s"],support:candidateSupport(p,brollCandidates(p)[0]!,25,75)}]},p).scenes;
  p.assembly=compileScenes(p,p.scenes);
  const payload=toEngineTimeline(p.assembly) as {tracks:{name:string;clips:{muted:boolean;volume:number}[]}[]};
  expect(payload.tracks.find(t=>t.name==="V2")!.clips.every(c=>c.muted&&c.volume===0)).toBe(true);
  const out=await renderAssembly(p.assembly,dir,new SpawnExecutor());
  for(const [time,channel] of [[0.5,0],[2,2],[4.5,0]] as const) {
    const path=join(dir,`frame-${time}.rgb`);
    await run("ffmpeg",["-v","error","-y","-ss",String(time),"-i",out,"-frames:v","1","-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo",path]);
    const pixel=await readFile(path);expect(pixel[channel]).toBeGreaterThan(150);expect(pixel[channel===0?2:0]).toBeLessThan(80);
  }
  const pcm=join(dir,"voice.pcm");
  await run("ffmpeg",["-v","error","-y","-ss","1.2","-i",out,"-t","2.6","-vn","-ac","1","-ar","16000","-f","s16le",pcm]);
  const bytes=await readFile(pcm);
  const energy=(hz:number)=>{let re=0,im=0;for(let i=0;i<bytes.length/2;i++){const sample=bytes.readInt16LE(i*2),phase=2*Math.PI*hz*i/16000;re+=sample*Math.cos(phase);im+=sample*Math.sin(phase);}return re*re+im*im;};
  expect(energy(440)).toBeGreaterThan(50*energy(880));
  for(const source of p.assembly.sources) expect(await hashFile(source.path)).toBe(source.sha256);
  expect(p.finalApprovedRevision).toBeNull();
});
