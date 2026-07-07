import type { MetricsResult, MetricsSummary, PooledMetric } from '@tc/shared';

/**
 * Parsers for the per-frame stats files each metric filter writes.
 * Values can be "inf" (identical frames) — kept as Infinity here; JSON
 * serialization turns them into null, which the client renders as ∞.
 */

function num(s: string): number {
  if (s === 'inf') return Infinity;
  if (s === '-inf') return -Infinity;
  if (s === 'nan') return NaN;
  return Number(s);
}

function pool(values: number[], harmonic = false): PooledMetric | undefined {
  const finite = values.filter((v) => Number.isFinite(v));
  if (values.length === 0) return undefined;
  if (finite.length === 0) {
    // every frame identical -> infinite PSNR-like metric
    return { mean: Infinity, min: Infinity, max: Infinity };
  }
  const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
  const p: PooledMetric = {
    mean,
    min: Math.min(...finite),
    max: values.some((v) => v === Infinity) ? Infinity : Math.max(...finite),
  };
  if (harmonic) {
    p.harmonicMean = finite.length / finite.reduce((a, b) => a + 1 / (b + 1e-9), 0);
  }
  return p;
}

export interface VmafParsed {
  perFrame: number[];
  pooled: PooledMetric | undefined;
}

export function parseVmafJson(text: string): VmafParsed {
  const data = JSON.parse(text);
  const frames: any[] = data.frames ?? [];
  const perFrame: number[] = [];
  for (const f of frames) {
    const idx = Number(f.frameNum ?? perFrame.length);
    perFrame[idx] = Number(f.metrics?.vmaf ?? NaN);
  }
  const pm = data.pooled_metrics?.vmaf;
  const pooled: PooledMetric | undefined = pm
    ? { mean: Number(pm.mean), min: Number(pm.min), max: Number(pm.max), harmonicMean: Number(pm.harmonic_mean) }
    : pool(perFrame, true);
  return { perFrame, pooled };
}

/** ssim log lines: `n:1 Y:0.982461 U:0.983271 V:0.980348 All:0.982168 (17.492415)` */
export function parseSsimLog(text: string): { perFrame: number[]; pooled: PooledMetric | undefined } {
  const perFrame: number[] = [];
  const re = /^n:(\d+)\s.*\bAll:([\d.]+|inf|nan)/;
  for (const line of text.split('\n')) {
    const m = re.exec(line.trim());
    if (m) perFrame[Number(m[1]) - 1] = num(m[2]!);
  }
  return { perFrame, pooled: pool(perFrame) };
}

/** psnr log lines: `n:1 mse_avg:2.23 ... psnr_avg:44.65 psnr_y:44.01 ...` */
export function parsePsnrLog(text: string): { perFrame: number[]; pooled: PooledMetric | undefined } {
  const perFrame: number[] = [];
  const re = /^n:(\d+)\s.*\bpsnr_y:([\d.]+|inf|nan)/;
  for (const line of text.split('\n')) {
    const m = re.exec(line.trim());
    if (m) perFrame[Number(m[1]) - 1] = num(m[2]!);
  }
  return { perFrame, pooled: pool(perFrame) };
}

/** xpsnr log lines: `n:   1  XPSNR y: 43.2914  XPSNR u: 49.0130  XPSNR v: 48.5238` */
export function parseXpsnrLog(text: string): {
  y: number[]; u: number[]; v: number[];
  pooled: { y?: PooledMetric; u?: PooledMetric; v?: PooledMetric };
} {
  const y: number[] = [];
  const u: number[] = [];
  const v: number[] = [];
  const re = /n:\s*(\d+)\s+XPSNR\s+y:\s*([\d.]+|inf|nan)(?:\s+XPSNR\s+u:\s*([\d.]+|inf|nan))?(?:\s+XPSNR\s+v:\s*([\d.]+|inf|nan))?/;
  for (const line of text.split('\n')) {
    const m = re.exec(line);
    if (!m) continue;
    const i = Number(m[1]) - 1;
    y[i] = num(m[2]!);
    if (m[3] !== undefined) u[i] = num(m[3]);
    if (m[4] !== undefined) v[i] = num(m[4]);
  }
  return { y, u, v, pooled: { y: pool(y), u: pool(u), v: pool(v) } };
}

/**
 * The xpsnr filter prints its official pooled value (not an arithmetic
 * mean of frame values) to stderr (format verified against ffmpeg 8.1):
 * `[Parsed_xpsnr_9 @ 0x...] XPSNR  y: 34.4205  u: 32.1265  v: 32.7230  (minimum: 32.1265)`
 */
export function parseXpsnrSummary(stderr: string): { y?: number; u?: number; v?: number } | null {
  const m = /XPSNR\s+y:\s*([\d.]+|inf)(?:\s+u:\s*([\d.]+|inf))?(?:\s+v:\s*([\d.]+|inf))?/.exec(stderr);
  if (!m) return null;
  const out: { y?: number; u?: number; v?: number } = { y: num(m[1]!) };
  if (m[2] !== undefined) out.u = num(m[2]);
  if (m[3] !== undefined) out.v = num(m[3]);
  return out;
}

function worstN(values: number[], n: number): number[] {
  return values
    .map((v, i) => [v ?? Infinity, i] as const)
    .filter(([v]) => !Number.isNaN(v))
    .sort((a, b) => a[0] - b[0])
    .slice(0, n)
    .map(([, i]) => i);
}

export interface MetricsInputs {
  vmafJson?: string;
  ssimLog?: string;
  psnrLog?: string;
  xpsnrLog?: string;
  stderr?: string;
}

export function assembleMetricsResult(inputs: MetricsInputs): MetricsResult {
  const summary: MetricsSummary = {};
  const perFrame: MetricsResult['perFrame'] = {};
  const worstFrames: MetricsResult['worstFrames'] = [];

  if (inputs.vmafJson) {
    const v = parseVmafJson(inputs.vmafJson);
    summary.vmaf = v.pooled;
    perFrame.vmaf = v.perFrame;
    worstFrames.push({ metric: 'vmaf', frames: worstN(v.perFrame, 5) });
  }
  if (inputs.ssimLog) {
    const s = parseSsimLog(inputs.ssimLog);
    summary.ssim = s.pooled;
    perFrame.ssim = s.perFrame;
    worstFrames.push({ metric: 'ssim', frames: worstN(s.perFrame, 5) });
  }
  if (inputs.psnrLog) {
    const p = parsePsnrLog(inputs.psnrLog);
    summary.psnrY = p.pooled;
    perFrame.psnrY = p.perFrame;
    worstFrames.push({ metric: 'psnrY', frames: worstN(p.perFrame, 5) });
  }
  if (inputs.xpsnrLog) {
    const x = parseXpsnrLog(inputs.xpsnrLog);
    summary.xpsnrY = x.pooled.y;
    summary.xpsnrU = x.pooled.u;
    summary.xpsnrV = x.pooled.v;
    perFrame.xpsnrY = x.y;
    worstFrames.push({ metric: 'xpsnrY', frames: worstN(x.y, 5) });
    if (inputs.stderr) {
      const s = parseXpsnrSummary(inputs.stderr);
      if (s?.y !== undefined && summary.xpsnrY) summary.xpsnrY.mean = s.y;
      if (s?.u !== undefined && summary.xpsnrU) summary.xpsnrU.mean = s.u;
      if (s?.v !== undefined && summary.xpsnrV) summary.xpsnrV.mean = s.v;
    }
  }
  return { summary, perFrame, worstFrames };
}
