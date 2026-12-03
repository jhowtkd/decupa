import { describe, expect, it } from "vitest";
import type { EnergyEnvelope } from "./envelope.ts";
import { envelopeOffset } from "./offset.ts";

function bursts(frames: number, shift = 0): EnergyEnvelope {
  const rms = new Float32Array(frames);
  let seed = 7;
  let frame = 20;
  while (frame < frames) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const length = 15 + (seed % 60);
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const level = 0.1 + (seed % 50) / 100;
    for (let i = frame; i < frame + length; i++) {
      if (i + shift >= 0 && i + shift < frames) rms[i + shift] = level;
    }
    seed = (seed * 1103515245 + 12345) % 2147483648;
    frame += length + 10 + (seed % 40);
  }
  return { hopMs: 10, rms };
}

describe("envelopeOffset", () => {
  it("mede deslocamento zero numa cópia alinhada", () => {
    const offset = envelopeOffset({ original: bursts(1200), candidate: bursts(1200) });
    expect(offset?.lagMs).toBe(0);
    expect(offset?.correlation).toBeGreaterThan(0.99);
  });

  it.each([[20, 200], [-25, -250], [3, 30]])("acha o atraso de %i quadros como %i ms", (shift, lagMs) => {
    const offset = envelopeOffset({ original: bursts(1200), candidate: bursts(1200, shift) });
    expect(offset?.lagMs).toBe(lagMs);
    expect(offset?.correlation).toBeGreaterThan(0.95);
  });

  it("mede só a janela pedida", () => {
    const original = bursts(1200);
    const candidate = bursts(1200);
    candidate.rms.copyWithin(610, 600, 1190);
    expect(envelopeOffset({ original, candidate, startFrame: 0, endFrame: 500 })?.lagMs).toBe(0);
    expect(envelopeOffset({ original, candidate, startFrame: 650, endFrame: 1150 })?.lagMs).toBe(100);
  });

  it("devolve null sem variação de energia ou com trecho curto demais", () => {
    const flat: EnergyEnvelope = { hopMs: 10, rms: new Float32Array(1200) };
    expect(envelopeOffset({ original: bursts(1200), candidate: flat })).toBeNull();
    expect(envelopeOffset({ original: flat, candidate: bursts(1200) })).toBeNull();
    expect(envelopeOffset({ original: bursts(150), candidate: bursts(150) })).toBeNull();
  });

  it("recusa envelopes com passos diferentes", () => {
    expect(() => envelopeOffset({ original: bursts(1200), candidate: { hopMs: 5, rms: new Float32Array(1200) } }))
      .toThrow(/passos diferentes/);
  });
});
