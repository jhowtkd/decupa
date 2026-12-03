import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashFile } from "@decupa/media";
import { expect, it } from "vitest";
import { FIXTURES } from "../../../../../tests/fixtures/global-setup.ts";
import { FakeExecutor, type ExecCall, type Executor, type IngestSpeech } from "../pipeline.ts";
import { VOICE_REFERENCE_MECHANISM, voiceReferencePath, type VoiceReferenceDeps } from "../voice-reference.ts";
import { analysisCacheDir, analyzeSource } from "./analysis.ts";
import { fixtureAssembly } from "./fixture.ts";
import type { Analysis, Source } from "./types.ts";

const WORDS = [
  ["Bom", 400, 1200, 0], ["dia.", 1220, 2550, 0], ["Vamos", 2600, 3400, 1], ["começar.", 3420, 4950, 1],
  ["Isso", 5000, 5800, 2], ["é", 5950, 7550, 2], ["tudo.", 7600, 8900, 2],
] as const;
const RAW_ENDS = [1.2, 2.55, 3.4, 4.95, 5.8, 7.55, 8.9];
const ISOLATED_ENDS = [1.2, 1.96, 3.4, 4.26, 5.8, 6.76, 8.46];
const INDEX = { units: [{
  id: "u001", index: 1, start: 0.4, end: 8.4, duration: 8, text: "Bom dia.", has_terminal_punct: true, is_question: false,
  word_count: 7, cps: 1, lead_gap: 0, disfluency: { hard: [], soft: [], stutter: [] },
}] };

async function setup(status = 200) {
  const dir = await mkdtemp(join(tmpdir(), "assembly-voz-isolada-"));
  const path = join(dir, "fala.wav");
  await copyFile(join(FIXTURES, "noisy-speech.wav"), path);
  const source: Source = {
    ...fixtureAssembly().sources[0]!, id: "fala", path, sha256: await hashFile(path), role: "speech",
    hasVideo: false, hasAudio: true, durationSeconds: 9,
  };
  const seen = { requests: 0, transcriptions: 0, references: [] as (string | undefined)[] };
  const exec: Executor = {
    async run(call: ExecCall) {
      const work = call.env?.CLAUDE_PROJECT_DIR;
      if (work && call.args.includes("index")) {
        seen.references.push(call.env?.DECUPA_CONDENSE_VOICE_REFERENCE);
        await mkdir(join(work, "out"), { recursive: true });
        await writeFile(join(work, "out", "speech_index.json"), `${JSON.stringify(INDEX)}\n`);
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const speech = (access?: Awaited<ReturnType<VoiceReferenceDeps["access"]>>): IngestSpeech => ({
    worker: async () => {
      seen.transcriptions += 1;
      return {
        language: "pt", unaligned: [],
        words: WORDS.map(([text, startMs, endMs, sentenceIndex]) => ({ text, startMs, endMs, confidence: 1, sentenceIndex })),
      };
    },
    ...(access ? { voice: {
      access: async () => access,
      storeDir: join(dir, "voz"),
      fetchImpl: async () => {
        seen.requests += 1;
        if (status !== 200) return new Response("{}", { status });
        return new Response(await readFile(join(FIXTURES, "noisy-speech-voice.mp3")), { headers: { "content-type": "audio/mpeg" } });
      },
    } } : {}),
  });
  return { dir, source, seen, exec, speech };
}

const ends = (analysis: Analysis): number[] => analysis.words.map((word) => word.end);
const ON = { apiKey: "chave-ficticia" };

it("a análise da Montagem registra a voz isolada, entrega a referência ao motor e não paga a mesma mídia duas vezes", async () => {
  const { dir, source, seen, exec, speech } = await setup();
  const first = await analyzeSource(source, dir, exec, { speech: speech(ON) });
  const reference = voiceReferencePath(join(analysisCacheDir(dir, source.sha256), "work"));
  expect(first).toMatchObject({ status: "ready", voiceReference: { status: "used", mechanism: VOICE_REFERENCE_MECHANISM } });
  expect(seen).toEqual({ requests: 1, transcriptions: 1, references: [reference] });
  expect(ends(first)).toEqual(ISOLATED_ENDS);

  const spy = new FakeExecutor({ code: 1, stderr: "não deveria rodar" });
  const again = await analyzeSource(source, dir, spy, { speech: speech(ON) });
  expect(spy.calls).toHaveLength(0);
  expect(again.voiceReference).toEqual(first.voiceReference);

  const other = await mkdtemp(join(tmpdir(), "assembly-voz-isolada-outro-"));
  const reused = await analyzeSource(source, other, exec, { speech: speech(ON) });
  expect(seen.requests).toBe(1);
  expect(seen.transcriptions).toBe(2);
  expect(reused.voiceReference).toEqual(first.voiceReference);
  expect(ends(reused)).toEqual(ISOLATED_ENDS);
});

it("análise guardada antes da voz isolada fica como está com o recurso desligado e é refeita com ele ligado", async () => {
  const { dir, source, seen, exec, speech } = await setup();
  const old = await analyzeSource(source, dir, exec, { speech: speech() });
  expect(old.voiceReference).toBeUndefined();
  expect(ends(old)).toEqual(RAW_ENDS);
  expect(seen.references).toEqual([undefined]);

  const spy = new FakeExecutor({ code: 1, stderr: "não deveria rodar" });
  for (const reason of ["no-key", "not-authorized"] as const) {
    const kept = await analyzeSource(source, dir, spy, { speech: speech({ reason }) });
    expect(ends(kept)).toEqual(RAW_ENDS);
  }
  expect(spy.calls).toHaveLength(0);
  expect(seen).toMatchObject({ requests: 0, transcriptions: 1 });

  const redone = await analyzeSource(source, dir, exec, { speech: speech(ON) });
  expect(seen).toMatchObject({ requests: 1, transcriptions: 2 });
  expect(redone.voiceReference).toMatchObject({ status: "used" });
  expect(ends(redone)).toEqual(ISOLATED_ENDS);
});

it("falha do provedor termina a análise pelo áudio original, registra o motivo e não insiste a cada abertura", async () => {
  const { dir, source, seen, exec, speech } = await setup(503);
  const analysis = await analyzeSource(source, dir, exec, { speech: speech(ON) });
  expect(analysis).toMatchObject({ status: "ready", voiceReference: { status: "unused", reason: "provider-failure" } });
  expect(ends(analysis)).toEqual(RAW_ENDS);
  expect(seen).toEqual({ requests: 1, transcriptions: 1, references: [undefined] });

  const spy = new FakeExecutor({ code: 1, stderr: "não deveria rodar" });
  expect((await analyzeSource(source, dir, spy, { speech: speech(ON) })).voiceReference).toEqual(analysis.voiceReference);
  expect(spy.calls).toHaveLength(0);
  expect(seen.requests).toBe(1);
});
