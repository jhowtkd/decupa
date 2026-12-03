import { openAsBlob } from "node:fs";
import { open } from "node:fs/promises";

export const VOICE_ISOLATOR_URL = "https://api.elevenlabs.io/v1/audio-isolation";
export const VOICE_ISOLATOR_MAX_SECONDS = 3600;
export const VOICE_ISOLATOR_MAX_BYTES = 500_000_000;

const MAX_RESPONSE_BYTES = 1024 * 1024 * 1024;

export type VoiceIsolatorFailure = "key-rejected" | "quota" | "file-rejected" | "timeout" | "provider-failure" | "local-failure";

export class VoiceIsolatorError extends Error {
  readonly name = "VoiceIsolatorError";
  readonly reason: VoiceIsolatorFailure;
  constructor(reason: VoiceIsolatorFailure) {
    super(`isolamento de voz indisponível: ${reason}`);
    this.reason = reason;
  }
}

function failureFor(status: number): VoiceIsolatorFailure {
  if (status === 401 || status === 403) return "key-rejected";
  if (status === 402 || status === 429) return "quota";
  if (status === 400 || status === 413 || status === 422) return "file-rejected";
  return "provider-failure";
}

async function localFile<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch {
    throw new VoiceIsolatorError("local-failure");
  }
}

export async function isolateVoice(opts: {
  audioPath: string;
  outputPath: string;
  apiKey: string;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const body = new FormData();
  body.append("audio", await localFile(() => openAsBlob(opts.audioPath, { type: "audio/wav" })), "audio.wav");
  try {
    const response = await (opts.fetchImpl ?? fetch)(VOICE_ISOLATOR_URL, {
      method: "POST", headers: { "xi-api-key": opts.apiKey }, body, signal, redirect: "error",
    });
    if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("audio/")) {
      await response.body?.cancel().catch(() => undefined);
      throw new VoiceIsolatorError(response.ok ? "provider-failure" : failureFor(response.status));
    }
    const file = await localFile(() => open(opts.outputPath, "w")).catch(async error => {
      await response.body?.cancel().catch(() => undefined);
      throw error;
    });
    try {
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new VoiceIsolatorError("provider-failure");
        await localFile(() => file.write(chunk));
      }
      if (bytes === 0) throw new VoiceIsolatorError("provider-failure");
    } finally {
      await localFile(() => file.close());
    }
  } catch (error) {
    if (error instanceof VoiceIsolatorError || opts.signal?.aborted) throw error;
    throw new VoiceIsolatorError(timeout.aborted ? "timeout" : "provider-failure");
  }
}
