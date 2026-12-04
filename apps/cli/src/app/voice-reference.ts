import { randomUUID } from "node:crypto";
import { access, chmod, constants, copyFile, link, mkdir, mkdtemp, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectSilence, energyEnvelope, envelopeOffset, smoothEnvelope } from "@decupa/acoustics";
import { inspectArtifact, publishAtomic } from "@decupa/cache";
import type { FileCoordinator } from "@decupa/coordinator";
import type { Interval } from "@decupa/core";
import { canDecodeAudio, extractAudio, hashFile, readPcm } from "@decupa/media";
import { CancelledError, isCancelledError } from "@decupa/queue";
import type { Transcript } from "@decupa/transcript";
import { voiceIsolationAccess, type Credentials } from "@decupa/triage";
import { VOICE_REFERENCE_REASONS } from "./assembly/editor/voz-isolada.js";
import { runHeavy } from "./heavy-work.ts";
import {
  isolateVoice, VOICE_ISOLATOR_MAX_BYTES, VOICE_ISOLATOR_MAX_SECONDS, VoiceIsolatorError, type VoiceIsolatorFailure,
} from "./voice-isolator.ts";

export const VOICE_REFERENCE_MECHANISM = "elevenlabs-voice-isolator.r1";
export const VOICE_REFERENCE_STORE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const UPLOAD_BYTES_PER_SECOND = 16_000 * 2;
const UPLOAD_HEADER_BYTES = 1024;
const CHECK_SAMPLE_RATE = 8_000;
const CHECK_WINDOW_FRAMES = 6_000;
const MAX_DURATION_DELTA_MS = 100;
const MAX_LAG_MS = 20;
const MIN_CORRELATION = 0.5;
const FINE_HOP_MS = 1;
const FINE_SMOOTHING_MS = 10;
const FINE_SEARCH_MS = 2 * MAX_LAG_MS;
const LAG_UNCERTAINTY_MS = 0.25;
const SILENT_FLOOR_DB = -50;
const SILENT_FRAME_RMS = 10 ** (SILENT_FLOOR_DB / 20);

export type VoiceReferenceReason =
  | "no-key" | "not-authorized" | "too-long" | "too-large" | "timeline" | "missing-speech" | VoiceIsolatorFailure;

export type VoiceReference =
  | { status: "used"; mechanism: string; sha256: string }
  | { status: "unused"; reason: VoiceReferenceReason };

export type VoiceReferenceDeps = {
  access: () => Promise<ReturnType<typeof voiceIsolationAccess>>;
  storeDir: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

const REASONS: Record<VoiceReferenceReason, string> = VOICE_REFERENCE_REASONS;

export function voiceReferenceDeps(opts: {
  env: Record<string, string | undefined>;
  loadStored: () => Promise<Credentials | null>;
  configDir: string;
  fetchImpl?: typeof fetch;
}): VoiceReferenceDeps {
  return {
    access: async () => voiceIsolationAccess(opts.env, await opts.loadStored()),
    storeDir: join(opts.configDir, ".decupa", "voice-reference"),
    fetchImpl: opts.fetchImpl,
  };
}

export const voiceReferencePath = (workDir: string) => join(workDir, "voice-reference.flac");
const markerPath = (workDir: string) => join(workDir, "voice-reference.json");

export function parseVoiceReference(raw: unknown): VoiceReference | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.status === "used" && typeof rec.mechanism === "string" && typeof rec.sha256 === "string") {
    return { status: "used", mechanism: rec.mechanism, sha256: rec.sha256 };
  }
  if (rec.status === "unused" && typeof rec.reason === "string" && Object.hasOwn(REASONS, rec.reason)) {
    return { status: "unused", reason: rec.reason as VoiceReferenceReason };
  }
  return null;
}

export async function readVoiceReference(workDir: string): Promise<VoiceReference | null> {
  return parseVoiceReference((await inspectArtifact(markerPath(workDir))).value);
}

export async function voiceReferenceAudio(workDir: string): Promise<string | undefined> {
  return (await readVoiceReference(workDir))?.status === "used" ? voiceReferencePath(workDir) : undefined;
}

export async function silencesForCuts(
  workDir: string, opts: Parameters<typeof detectSilence>[0], transcript: Transcript, detect = detectSilence,
  signal?: AbortSignal,
) {
  const reference = await voiceReferenceAudio(workDir);
  if (!reference) return detect(opts);
  const useOriginal = async (reason: "local-failure" | "missing-speech") => {
    if (signal?.aborted) throw new CancelledError();
    const pauses = await detect(opts);
    if (signal?.aborted) throw new CancelledError();
    await recordVoiceReference(workDir, { status: "unused", reason });
    return pauses;
  };
  let silences: Interval[];
  try {
    silences = await detect({ ...opts, input: reference, audioTrack: undefined });
  } catch (error) {
    if (isCancelledError(error)) throw error;
    return useOriginal("local-failure");
  }
  let index = 0;
  let originalQuiet: Interval[] | undefined;
  let originalIndex = 0;
  for (const word of transcript.tokens.toSorted((a, b) => a.startMs - b.startMs)) {
    while (index < silences.length && silences[index]!.endMs <= word.startMs) index++;
    const pause = silences[index];
    if (!pause) break;
    if (word.endMs <= word.startMs || word.startMs < pause.startMs || pause.endMs < word.endMs) continue;
    if (word.confidence === null) {
      try {
        originalQuiet ??= await detect({ ...opts, thresholdDb: SILENT_FLOOR_DB, minDurationMs: 10 });
      } catch (error) {
        if (isCancelledError(error)) throw error;
        return useOriginal("local-failure");
      }
      while (originalIndex < originalQuiet.length && originalQuiet[originalIndex]!.endMs <= word.startMs) originalIndex++;
      const common = originalQuiet[originalIndex];
      if (common && common.startMs <= word.startMs && word.endMs <= common.endMs) continue;
    }
    return useOriginal("missing-speech");
  }
  return silences;
}

export async function voiceReferenceOutdated(
  reference: VoiceReference | null | undefined,
  deps: VoiceReferenceDeps | undefined,
): Promise<boolean> {
  if (!deps || "reason" in await deps.access()) return false;
  if (!reference) return true;
  return reference.status === "used"
    ? reference.mechanism !== VOICE_REFERENCE_MECHANISM
    : reference.reason === "no-key" || reference.reason === "not-authorized";
}

function silent(rms: Float32Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (rms[i]! > SILENT_FRAME_RMS) return false;
  return true;
}

export function sharesTimeline(original: Int16Array, isolated: Int16Array, sampleRate: number): boolean {
  if (Math.abs(original.length - isolated.length) * 1000 / sampleRate > MAX_DURATION_DELTA_MS) return false;
  const reference = energyEnvelope(original, { sampleRate });
  const candidate = energyEnvelope(isolated, { sampleRate });
  const whole = envelopeOffset({ original: reference, candidate });
  if (!whole || whole.correlation < MIN_CORRELATION || Math.abs(whole.lagMs) >= FINE_SEARCH_MS) return false;

  const fineReference = smoothEnvelope(energyEnvelope(original, { sampleRate, hopMs: FINE_HOP_MS }), FINE_SMOOTHING_MS);
  const fineCandidate = smoothEnvelope(energyEnvelope(isolated, { sampleRate, hopMs: FINE_HOP_MS }), FINE_SMOOTHING_MS);
  const scale = reference.hopMs / FINE_HOP_MS;
  const frames = Math.min(reference.rms.length, candidate.rms.length);
  const fineMatch = (start: number, end: number): boolean => {
    const exact = envelopeOffset({
      original: fineReference, candidate: fineCandidate, interpolate: true,
      startFrame: start * scale, endFrame: end * scale, maxLagMs: FINE_SEARCH_MS,
    });
    return exact !== null && exact.correlation >= MIN_CORRELATION && Math.abs(exact.lagMs) + LAG_UNCERTAINTY_MS <= MAX_LAG_MS;
  };
  if (!fineMatch(0, frames)) return false;
  for (let start = 0; start < frames; start += CHECK_WINDOW_FRAMES) {
    const end = frames - start < CHECK_WINDOW_FRAMES * 1.5 ? frames : start + CHECK_WINDOW_FRAMES;
    if (start === 0 && end === frames) break;
    const rough = envelopeOffset({ original: reference, candidate, startFrame: start, endFrame: end });
    if (!rough || rough.correlation < MIN_CORRELATION) {
      if (!silent(candidate.rms, start, end) || !silent(reference.rms, start, end)) return false;
    } else if (Math.abs(rough.lagMs) >= FINE_SEARCH_MS || !fineMatch(start, end)) return false;
    if (end === frames) break;
  }
  return true;
}

type StoreEntry = { status: "ready" } | { status: "unused"; reason: VoiceReferenceReason };

const flights = new Map<string, Promise<StoreEntry>>();

async function pruneStore(storeDir: string, now: number): Promise<void> {
  for (const name of await readdir(storeDir).catch(() => [])) {
    const path = join(storeDir, name);
    const info = await stat(path).catch(() => null);
    if (info && now - info.mtimeMs > VOICE_REFERENCE_STORE_TTL_MS) await rm(path, { force: true });
  }
}

type PrepareOptions = {
  input: string;
  workDir: string;
  audioTrack?: "first";
  signal?: AbortSignal;
  coordinator?: FileCoordinator;
  onQueued?: () => void;
  onStarted?: () => void;
};

async function storeEntry(
  base: string, wav: string, seconds: number, apiKey: string, dir: string,
  opts: PrepareOptions, deps: VoiceReferenceDeps,
): Promise<StoreEntry> {
  const now = (deps.now ?? Date.now)();
  const meta = (await inspectArtifact(`${base}.json`)).value as { status?: unknown } | undefined;
  const cached = await stat(`${base}.flac`).then(() => true, () => false);
  if (meta?.status === "rejected" || (meta?.status === "ready" && cached)) {
    const stamp = new Date(now);
    await utimes(`${base}.json`, stamp, stamp).catch(() => undefined);
    if (cached) await utimes(`${base}.flac`, stamp, stamp).catch(() => undefined);
    return meta.status === "ready" ? { status: "ready" } : { status: "unused", reason: "timeline" };
  }

  await mkdir(deps.storeDir, { recursive: true, mode: 0o700 });
  await access(deps.storeDir, constants.W_OK);
  const mp3 = join(dir, "isolated.mp3");
  try {
    await isolateVoice({
      audioPath: wav, outputPath: mp3, apiKey, signal: opts.signal, fetchImpl: deps.fetchImpl,
      timeoutMs: Math.max(120_000, Math.round(seconds * 250)),
    });
  } catch (error) {
    if (opts.signal?.aborted) throw new CancelledError();
    return { status: "unused", reason: error instanceof VoiceIsolatorError ? error.reason : "provider-failure" };
  }

  const flac = join(dir, "reference.flac");
  let aligned: boolean;
  try {
    aligned = await runHeavy(opts.coordinator, {
      stage: "voice-reference", signal: opts.signal, onQueued: opts.onQueued, onStarted: opts.onStarted,
      build: async () => {
        try {
          await extractAudio({ input: mp3, output: flac, codec: "flac" });
        } catch (error) {
          if (opts.signal?.aborted || isCancelledError(error)) throw error;
          if (await canDecodeAudio(mp3, opts.signal)) throw error;
          throw new VoiceIsolatorError("provider-failure");
        }
        return sharesTimeline(
          await readPcm({ input: wav, sampleRate: CHECK_SAMPLE_RATE }),
          await readPcm({ input: flac, sampleRate: CHECK_SAMPLE_RATE }),
          CHECK_SAMPLE_RATE,
        );
      },
    });
  } catch (error) {
    if (opts.signal?.aborted || isCancelledError(error)) throw new CancelledError();
    return { status: "unused", reason: error instanceof VoiceIsolatorError ? error.reason : "local-failure" };
  }

  const createdAt = (deps.now ?? Date.now)();
  if (aligned) {
    const partial = `${base}.${process.pid}.${randomUUID()}.partial`;
    try {
      await chmod(flac, 0o600);
      await copyFile(flac, partial);
      await rename(partial, `${base}.flac`);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }
  await publishAtomic(`${base}.json`, `${JSON.stringify({ status: aligned ? "ready" : "rejected", createdAt })}\n`, { mode: 0o600 });
  await pruneStore(deps.storeDir, createdAt);
  return aligned ? { status: "ready" } : { status: "unused", reason: "timeline" };
}

async function buildVoiceReference(opts: PrepareOptions, deps: VoiceReferenceDeps): Promise<VoiceReference> {
  const access = await deps.access();
  if ("reason" in access) return { status: "unused", reason: access.reason };
  let dir: string | undefined;
  try {
    const scratch = dir = await mkdtemp(join(tmpdir(), "decupa-voice-"));
    const wav = join(scratch, "audio.wav");
    const { sha256, bytes } = await runHeavy(opts.coordinator, {
      stage: "voice-reference", signal: opts.signal, onQueued: opts.onQueued, onStarted: opts.onStarted,
      build: async () => {
        await extractAudio({ input: opts.input, output: wav, ...(opts.audioTrack ? { audioTrack: opts.audioTrack } : {}) });
        return { sha256: await hashFile(wav), bytes: (await stat(wav)).size };
      },
    });
    const seconds = Math.max(0, bytes - UPLOAD_HEADER_BYTES) / UPLOAD_BYTES_PER_SECOND;
    if (seconds > VOICE_ISOLATOR_MAX_SECONDS) return { status: "unused", reason: "too-long" };
    if (bytes > VOICE_ISOLATOR_MAX_BYTES) return { status: "unused", reason: "too-large" };

    const base = join(deps.storeDir, `${sha256}.${VOICE_REFERENCE_MECHANISM}`);
    let entry = await flights.get(base)?.catch(() => undefined);
    if (!entry) {
      const flight = storeEntry(base, wav, seconds, access.apiKey, scratch, opts, deps);
      flights.set(base, flight);
      entry = await flight.finally(() => { if (flights.get(base) === flight) flights.delete(base); });
    }
    if (entry.status === "unused") return entry;

    const target = voiceReferencePath(opts.workDir);
    await rm(target, { force: true });
    await link(`${base}.flac`, target).catch(() => copyFile(`${base}.flac`, target));
    return { status: "used", mechanism: VOICE_REFERENCE_MECHANISM, sha256 };
  } catch (error) {
    if (opts.signal?.aborted || isCancelledError(error)) throw new CancelledError();
    return { status: "unused", reason: "local-failure" };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

async function recordVoiceReference(workDir: string, reference: VoiceReference): Promise<VoiceReference> {
  await publishAtomic(markerPath(workDir), `${JSON.stringify(reference)}\n`, { mode: 0o600 });
  if (reference.status === "unused") {
    await rm(voiceReferencePath(workDir), { force: true }).catch(error => {
      if (reference.reason !== "local-failure") throw error;
    });
  }
  return reference;
}

export async function prepareVoiceReference(opts: PrepareOptions, deps: VoiceReferenceDeps): Promise<VoiceReference> {
  const reference = await buildVoiceReference(opts, deps);
  if (opts.signal?.aborted) throw new CancelledError();
  return recordVoiceReference(opts.workDir, reference);
}
