/**
 * Pixel-difference heatmap: per-pixel max channel delta × amplification,
 * mapped through a turbo-like color ramp. Runs off the main thread so
 * 4K diffs don't stall the UI.
 */

// compact turbo-ish ramp: black -> blue -> cyan -> green -> yellow -> red -> white
const STOPS: Array<[number, number, number, number]> = [
  [0, 0, 0, 0],
  [0.15, 32, 48, 160],
  [0.35, 0, 160, 200],
  [0.5, 40, 200, 80],
  [0.7, 240, 220, 40],
  [0.88, 240, 60, 30],
  [1, 255, 255, 255],
];

const LUT = new Uint8ClampedArray(256 * 3);
for (let i = 0; i < 256; i++) {
  const x = i / 255;
  let j = 0;
  while (j < STOPS.length - 2 && x > STOPS[j + 1]![0]) j++;
  const [x0, r0, g0, b0] = STOPS[j]!;
  const [x1, r1, g1, b1] = STOPS[j + 1]!;
  const f = Math.max(0, Math.min(1, (x - x0) / (x1 - x0 || 1)));
  LUT[i * 3] = r0 + (r1 - r0) * f;
  LUT[i * 3 + 1] = g0 + (g1 - g0) * f;
  LUT[i * 3 + 2] = b0 + (b1 - b0) * f;
}

interface DiffRequest {
  id: number;
  a: ArrayBuffer;
  b: ArrayBuffer;
  width: number;
  height: number;
  amp: number;
}

self.onmessage = (e: MessageEvent<DiffRequest>) => {
  const { id, a, b, width, height, amp } = e.data;
  const pa = new Uint8ClampedArray(a);
  const pb = new Uint8ClampedArray(b);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < pa.length; i += 4) {
    const dr = Math.abs(pa[i]! - pb[i]!);
    const dg = Math.abs(pa[i + 1]! - pb[i + 1]!);
    const db = Math.abs(pa[i + 2]! - pb[i + 2]!);
    let d = Math.max(dr, dg, db) * amp;
    if (d > 255) d = 255;
    const l = (d | 0) * 3;
    out[i] = LUT[l]!;
    out[i + 1] = LUT[l + 1]!;
    out[i + 2] = LUT[l + 2]!;
    out[i + 3] = 255;
  }
  (self as unknown as Worker).postMessage({ id, out: out.buffer, width, height }, [out.buffer]);
};
