/**
 * Bridges images to the diff worker and caches resulting heatmap canvases
 * keyed by (streams, frame, amp) so stepping back and forth is instant.
 */

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (data: { out: ArrayBuffer; width: number; height: number }) => void>();

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../../workers/diff.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const cb = pending.get(e.data.id);
      pending.delete(e.data.id);
      cb?.(e.data);
    };
  }
  return worker;
}

const cache = new Map<string, HTMLCanvasElement>();
const MAX_CACHE = 60;

function imageData(img: HTMLImageElement): ImageData {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, c.width, c.height);
}

export async function diffHeatmap(
  key: string,
  a: HTMLImageElement,
  b: HTMLImageElement,
  amp: number,
): Promise<HTMLCanvasElement> {
  const cacheKey = `${key}:${amp}`;
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  const da = imageData(a);
  const db = imageData(b);
  const id = nextId++;
  const result = await new Promise<{ out: ArrayBuffer; width: number; height: number }>((resolve) => {
    pending.set(id, resolve);
    getWorker().postMessage(
      { id, a: da.data.buffer, b: db.data.buffer, width: da.width, height: da.height, amp },
      [da.data.buffer, db.data.buffer],
    );
  });

  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  canvas.getContext('2d')!.putImageData(
    new ImageData(new Uint8ClampedArray(result.out), result.width, result.height), 0, 0,
  );

  if (cache.size >= MAX_CACHE) {
    const first = cache.keys().next().value;
    if (first) cache.delete(first);
  }
  cache.set(cacheKey, canvas);
  return canvas;
}
