import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { SourceInfo, SuggestedSegment } from '@tc/shared';
import { config } from '../config.js';
import { analyzeArgs } from '../ffmpeg/commands.js';
import type { JobContext } from '../jobs/queue.js';

/** per-second measurement curves for one source */
export interface Curves {
  /** encoded bytes per second (complexity proxy) */
  bytes: Float64Array;
  /** sum of scene-change scores per second (motion / cut density) */
  scene: Float64Array;
  /** mean luma per second (bit-depth dependent scale; used via percentile) */
  luma: Float64Array;
}

const curvesBySource = new Map<string, Curves>();

export function hasCurves(sourceId: string): boolean {
  return curvesBySource.has(sourceId);
}

/**
 * Pass 1: packet sizes per second from the demuxer (no decode — this reads
 * headers only, so even a remux-sized file takes seconds).
 */
async function packetPass(source: SourceInfo, seconds: number, signal: AbortSignal): Promise<Float64Array> {
  const bytes = new Float64Array(seconds);
  const child = spawn(config.ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'packet=pts_time,dts_time,size',
    '-of', 'csv=p=0',
    source.path,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const onAbort = () => child.kill('SIGKILL');
  signal.addEventListener('abort', onAbort, { once: true });

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    // pts_time,dts_time,size — pts can be 'N/A' on some streams, fall back to dts
    const [pts, dts, size] = line.split(',');
    const t = Number(pts) || Number(dts);
    const s = Number(size);
    if (!Number.isFinite(t) || !Number.isFinite(s)) return;
    const idx = Math.floor(t);
    if (idx >= 0 && idx < seconds) bytes[idx]! += s;
  });

  await new Promise<void>((resolve, reject) => {
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) reject(new Error('canceled'));
      else if (code === 0) resolve();
      else reject(new Error(`ffprobe packet pass exited with ${code}`));
    });
    child.on('error', reject);
  });
  return bytes;
}

/**
 * Pass 2: downscaled decode; per-frame metadata (all keys) arrives over
 * fd 3 as `frame:N pts:P pts_time:T` headers followed by `key=value`
 * lines. Progress derives from the streamed timestamps.
 */
async function lavfiPass(source: SourceInfo, seconds: number, ctx: JobContext): Promise<{ scene: Float64Array; luma: Float64Array }> {
  const scene = new Float64Array(seconds);
  const lumaSum = new Float64Array(seconds);
  const lumaCount = new Float64Array(seconds);

  const started = Date.now();
  const child = spawn(config.ffmpeg, analyzeArgs(source.path), {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
  });
  const onAbort = () => child.kill('SIGKILL');
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  let stderrTail = '';
  child.stderr!.on('data', (c: Buffer) => {
    stderrTail = (stderrTail + c.toString('utf8')).slice(-2000);
  });

  let t = 0;
  let lastProgress = 0;
  const metaStream = child.stdio[3] as NodeJS.ReadableStream;
  const rl = readline.createInterface({ input: metaStream });
  rl.on('line', (line) => {
    const header = /pts_time:([\d.]+)/.exec(line);
    if (header) {
      t = Number(header[1]);
      const now = Date.now();
      if (now - lastProgress > 500) {
        lastProgress = now;
        const elapsedSec = (now - started) / 1000;
        const rate = t / Math.max(0.001, elapsedSec);
        ctx.onProgress({
          frame: Math.round(t),
          totalFrames: seconds,
          fps: Math.round(rate * 4),
          etaSec: rate > 0 ? (source.durationSec - t) / rate : null,
          elapsedSec,
        });
      }
      return;
    }
    const idx = Math.floor(t);
    if (idx < 0 || idx >= seconds) return;
    if (line.startsWith('lavfi.scene_score=')) {
      const sc = Number(line.slice('lavfi.scene_score='.length));
      if (Number.isFinite(sc)) scene[idx]! += sc;
    } else if (line.startsWith('lavfi.signalstats.YAVG=')) {
      const y = Number(line.slice('lavfi.signalstats.YAVG='.length));
      if (Number.isFinite(y)) {
        lumaSum[idx]! += y;
        lumaCount[idx]! += 1;
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    child.on('close', (code) => {
      ctx.signal.removeEventListener('abort', onAbort);
      if (ctx.signal.aborted) reject(new Error('canceled'));
      else if (code === 0) resolve();
      else reject(new Error(`analysis pass exited with ${code}: ${stderrTail.slice(-400)}`));
    });
    child.on('error', reject);
  });

  const luma = new Float64Array(seconds);
  for (let i = 0; i < seconds; i++) {
    luma[i] = lumaCount[i]! > 0 ? lumaSum[i]! / lumaCount[i]! : NaN;
  }
  return { scene, luma };
}

export async function runAnalysis(source: SourceInfo, ctx: JobContext): Promise<void> {
  const seconds = Math.max(1, Math.ceil(source.durationSec));
  const bytes = await packetPass(source, seconds, ctx.signal);
  const { scene, luma } = await lavfiPass(source, seconds, ctx);
  curvesBySource.set(source.id, { bytes, scene, luma });
}

// ---- suggestion ranking ----

function percentileRanks(values: number[]): number[] {
  const order = values
    .map((v, i) => [v, i] as const)
    .filter(([v]) => Number.isFinite(v))
    .sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(values.length).fill(NaN);
  order.forEach(([, idx], pos) => {
    ranks[idx] = order.length > 1 ? pos / (order.length - 1) : 0.5;
  });
  return ranks;
}

function windowMeans(curve: Float64Array, lenSec: number): number[] {
  const n = Math.max(1, curve.length - lenSec + 1);
  const means = new Array<number>(n);
  let sum = 0;
  for (let i = 0; i < Math.min(lenSec, curve.length); i++) sum += curve[i]! || 0;
  means[0] = sum / lenSec;
  for (let i = 1; i < n; i++) {
    sum += (curve[i + lenSec - 1]! || 0) - (curve[i - 1]! || 0);
    means[i] = sum / lenSec;
  }
  return means;
}

/**
 * Rank fixed-length windows by each criterion and pick the best
 * non-overlapping ones, round-robin across reasons so every flavor of
 * "interesting" is represented.
 */
export function suggest(source: SourceInfo, lenSec: number): SuggestedSegment[] | null {
  const curves = curvesBySource.get(source.id);
  if (!curves) return null;
  const len = Math.max(1, Math.min(Math.round(lenSec), Math.floor(source.durationSec)));

  const complexity = percentileRanks(windowMeans(curves.bytes, len));
  const motion = percentileRanks(windowMeans(curves.scene, len));
  const darkness = percentileRanks(windowMeans(curves.luma, len)).map((r) => 1 - r);

  const byReason: Record<SuggestedSegment['reason'], number[]> = {
    complexity, motion, dark: darkness,
  };
  const ranked: Record<string, number[]> = {};
  for (const [reason, scores] of Object.entries(byReason)) {
    ranked[reason] = scores
      .map((s, i) => i)
      .filter((i) => Number.isFinite(byReason[reason as SuggestedSegment['reason']][i]!))
      .sort((a, b) => byReason[reason as SuggestedSegment['reason']][b]! - byReason[reason as SuggestedSegment['reason']][a]!);
  }

  const picks: SuggestedSegment[] = [];
  const overlaps = (start: number) =>
    picks.some((p) => start < p.startSec + p.durationSec && p.startSec < start + len);

  const order: SuggestedSegment['reason'][] = [
    'complexity', 'motion', 'dark',
    'complexity', 'motion', 'dark',
    'complexity', 'motion', 'dark',
  ];
  for (const reason of order) {
    const list = ranked[reason]!;
    while (list.length > 0) {
      const idx = list.shift()!;
      if (overlaps(idx)) continue;
      picks.push({
        startSec: idx,
        durationSec: len,
        deinterlace: false,
        reason,
        score: byReason[reason][idx]!,
      });
      break;
    }
  }
  picks.sort((a, b) => a.startSec - b.startSec);
  return picks;
}
