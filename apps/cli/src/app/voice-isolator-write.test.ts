import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CancelledError } from "@decupa/queue";
import { FIXTURES } from "../../../../tests/fixtures/global-setup.ts";
import { isolateVoice } from "./voice-isolator.ts";
import { prepareVoiceReference, readVoiceReference, voiceReferenceAudio } from "./voice-reference.ts";

const disk = vi.hoisted(() => ({ writes: 0, fail: undefined as (() => number) | undefined }));
vi.mock("node:fs/promises", async load => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    const file = await fs.open(...args);
    if (!String(args[0]).endsWith("isolated.mp3")) return file;
    return {
      close: () => file.close(),
      write: async (buffer: Uint8Array, offset = 0, length = buffer.byteLength, position?: number) => {
        const limit = disk.writes++ > 0 && disk.fail ? disk.fail() : 3;
        return file.write(buffer, offset, Math.min(limit, length), position);
      },
    };
  } };
});

let dir: string;
const input = join(FIXTURES, "noisy-speech.wav");
const key = randomUUID();
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "decupa-short-write-"));
  disk.writes = 0;
  disk.fail = undefined;
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function failAfterPrefix(mode: string): AbortSignal {
  const controller = new AbortController();
  disk.fail = () => {
    if (mode === "sem progresso") return 0;
    if (mode === "falha após prefixo") throw new Error("disco cheio");
    controller.abort();
    return 1;
  };
  return controller.signal;
}

it("persiste todos os bytes de vários blocos apesar de escritas curtas", async () => {
  const chunks = [Uint8Array.of(0, 255, 2, 3, 4, 5, 6), Uint8Array.of(7, 8, 9, 10, 11)];
  const fetchImpl = vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    controller.close();
  } }), { headers: { "content-type": "audio/mpeg" } }));
  const outputPath = join(dir, "isolated.mp3");
  await isolateVoice({ audioPath: input, apiKey: key, outputPath, timeoutMs: 5_000, fetchImpl });
  expect(await readFile(outputPath)).toEqual(Buffer.concat(chunks));
  expect(disk.writes).toBe(5);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each(["sem progresso", "falha após prefixo", "cancelamento"])("%s: descarta a resposta incompleta sem outro POST", async mode => {
  const signal = failAfterPrefix(mode);
  const fetchImpl = vi.fn(async () => new Response("um bloco maior que o prefixo", { headers: { "content-type": "audio/mpeg" } }));
  const outputPath = join(dir, "isolated.mp3");
  const download = isolateVoice({ audioPath: input, apiKey: key, outputPath, timeoutMs: 5_000, fetchImpl, signal });
  if (mode === "cancelamento") await expect(download).rejects.toMatchObject({ name: "AbortError" });
  else await expect(download).rejects.toMatchObject({ reason: "local-failure" });
  await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(disk.writes).toBe(2);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

it.each(["sem progresso", "falha após prefixo", "cancelamento"])("%s não publica voz no cache nem repete o isolamento", async mode => {
  const signal = failAfterPrefix(mode);
  const storeDir = join(dir, "cache");
  const fetchImpl = vi.fn(async () => new Response(await readFile(join(FIXTURES, "noisy-speech-voice.mp3")), { headers: { "content-type": "audio/mpeg" } }));
  const prepared = prepareVoiceReference({ input, workDir: dir, signal }, { access: async () => ({ apiKey: key }), fetchImpl, storeDir });
  if (mode === "cancelamento") {
    await expect(prepared).rejects.toBeInstanceOf(CancelledError);
    expect(await readVoiceReference(dir)).toBeNull();
  } else {
    expect(await prepared).toEqual({ status: "unused", reason: "local-failure" });
    expect(await readVoiceReference(dir)).toEqual({ status: "unused", reason: "local-failure" });
  }
  expect(await voiceReferenceAudio(dir)).toBeUndefined();
  expect(await readdir(storeDir)).toEqual([]);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
