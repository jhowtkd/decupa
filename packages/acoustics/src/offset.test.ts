import { describe, expect, it } from "vitest";
import type { EnergyEnvelope } from "./envelope.ts";
import { envelopeOffset, smoothEnvelope } from "./offset.ts";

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

  it.each([0.4, 19.6, -20.4])("mede %s ms entre quadros de 1 ms", (shiftMs) => {
    const swells = (shift: number): EnergyEnvelope => {
      const rms = new Float32Array(3200);
      for (let frame = 0; frame < rms.length; frame++) {
        for (const [centre, width] of [[150, 30], [420, 55], [980, 25], [1310, 70], [1900, 40], [2333, 35], [2890, 60]] as const) {
          rms[frame]! += Math.exp(-(((frame - shift - centre) / width) ** 2));
        }
      }
      return { hopMs: 1, rms };
    };
    const offset = envelopeOffset({ original: swells(0), candidate: swells(shiftMs), maxLagMs: 40, interpolate: true });
    expect(offset?.lagMs).toBeCloseTo(shiftMs, 1);
  });

  it("devolve a borda da busca quando o pico fica fora dela", () => {
    const offset = envelopeOffset({ original: bursts(1200), candidate: bursts(1200, 20), maxLagMs: 100 });
    expect(Math.abs(offset?.lagMs ?? 0)).toBe(100);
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

describe("smoothEnvelope", () => {
  it("apaga a ondulação rápida e conserva o nível e o passo", () => {
    const rms = Float32Array.from({ length: 400 }, (_, frame) => (frame % 2 === 0 ? 0.2 : 0.4));
    const smooth = smoothEnvelope({ hopMs: 1, rms }, 10);
    expect(smooth.hopMs).toBe(1);
    expect(smooth.rms).toHaveLength(400);
    for (const frame of [0, 57, 200, 389]) expect(smooth.rms[frame]).toBeCloseTo(Math.sqrt(0.1), 5);
  });

  it("conserva uma subida lenta de energia", () => {
    const rms = Float32Array.from({ length: 400 }, (_, frame) => (frame < 200 ? 0.1 : 0.5));
    const smooth = smoothEnvelope({ hopMs: 1, rms }, 10);
    expect(smooth.rms[150]).toBeCloseTo(0.1, 5);
    expect(smooth.rms[250]).toBeCloseTo(0.5, 5);
    expect(smooth.rms[195]).toBeGreaterThan(0.1);
    expect(smooth.rms[195]).toBeLessThan(0.5);
  });
});
