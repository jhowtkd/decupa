function safe(seconds) {
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export function clock(seconds) {
  const whole = Math.floor(safe(seconds));
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

export function clockPrecise(seconds) {
  const tenths = Math.round(safe(seconds) * 10);
  const whole = Math.floor(tenths / 10);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0") + "," + (tenths % 10);
}

export function seconds1(seconds) {
  const tenths = Math.round(safe(seconds) * 10);
  return Math.floor(tenths / 10) + "," + (tenths % 10) + " s";
}

export const ZOOMS = [1, 2, 4, 8];

export const PROPORCOES = [
  { id: "16:9", w: 16, h: 9, uso: "horizontal" },
  { id: "9:16", w: 9, h: 16, uso: "vertical" },
  { id: "1:1", w: 1, h: 1, uso: "quadrado" },
  { id: "4:5", w: 4, h: 5, uso: "vertical para feed" },
];

export function fpsLabel(fps) {
  const value = fps && fps.den > 0 ? fps.num / fps.den : 0;
  return String(Number(value.toFixed(2))).replace(".", ",") + " fps";
}

export function formatRatio(width, height) {
  if (!(width > 0) || !(height > 0)) return "";
  const known = PROPORCOES.find((item) => Math.abs((width / height) / (item.w / item.h) - 1) < 0.01);
  if (known) return known.id;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const d = gcd(width, height);
  return width / d + ":" + height / d;
}

export function formatChip(assembly) {
  if (!assembly) return "";
  return formatRatio(assembly.width, assembly.height) + " · " + assembly.width + "×" + assembly.height + " · " + fpsLabel(assembly.fps);
}
