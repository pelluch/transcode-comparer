import type { VmafModel } from './metrics.js';

export interface ColorInfo {
  /** 'tv' (limited/mpeg) or 'pc' (full/jpeg) */
  range: 'tv' | 'pc';
  /** e.g. bt709, smpte170m, bt2020nc */
  matrix: string;
  primaries: string;
  transfer: string;
  /** true when any field was guessed rather than tagged in the stream */
  guessed: boolean;
}

export type FieldOrder = 'progressive' | 'tt' | 'bb' | 'tb' | 'bt' | 'unknown';

export interface SourceInfo {
  id: string;
  path: string;
  filename: string;
  durationSec: number;
  width: number;
  height: number;
  pixFmt: string;
  bitDepth: number;
  /** frames per second used for all downstream frame math (CFR after mezzanine) */
  fps: number;
  /** exact rational form, e.g. "24000/1001" — used in ffmpeg filters */
  fpsRational: string;
  isVfr: boolean;
  fieldOrder: FieldOrder;
  codec: string;
  sizeBytes: number;
  bitrateKbps: number | null;
  color: ColorInfo;
  rotation: number;
}

export interface Segment {
  startSec: number;
  durationSec: number;
  deinterlace: boolean;
}

export interface VariantParams {
  /** key into ENCODERS table, or 'custom' */
  encoder: string;
  /** CRF-like quality knob, mapped per encoder; omit to rely on extraArgs */
  quality?: number;
  /** preset/speed knob, mapped per encoder */
  preset?: string;
  /** output pixel format, e.g. yuv420p10le; omit for encoder default */
  pixFmt?: string;
  /** free-text extra ffmpeg output args, tokenized server-side */
  extraArgs: string;
  /**
   * ffmpeg build used for the ENCODE step only (decode/proxy/metrics always
   * use the system ffmpeg). Omit or 'default' for the system binary.
   */
  ffmpegId?: string;
}

/** a registered ffmpeg binary usable for variant encodes */
export interface FfmpegBuild {
  id: string;
  label: string;
  path: string;
  /** first line of -version, null when the binary can't be executed */
  version: string | null;
  /** names of video encoders this build offers (empty if probe failed) */
  videoEncoders: string[];
  missing: boolean;
  isDefault: boolean;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled';

export interface JobProgress {
  frame: number;
  totalFrames: number;
  fps: number;
  etaSec: number | null;
  /** seconds the job has been running */
  elapsedSec: number;
}

export type JobKind =
  | 'analyze'
  | 'mezzanine'
  | 'source-proxy'
  | 'encode'
  | 'proxy'
  | 'metrics';

export interface Job {
  id: string;
  createdAt: number;
  kind: JobKind;
  class: 'heavy' | 'light';
  sessionId?: string;
  segmentId?: string;
  sourceId?: string;
  variantId?: string;
  dependsOn: string[];
  status: JobStatus;
  progress?: JobProgress;
  error?: string;
  errorTail?: string[];
}

export interface PooledMetric {
  mean: number;
  min: number;
  max: number;
  /** harmonic mean where meaningful (vmaf), else same as mean */
  harmonicMean?: number;
}

export interface MetricsSummary {
  vmaf?: PooledMetric;
  ssim?: PooledMetric;
  psnrY?: PooledMetric;
  xpsnrY?: PooledMetric;
  xpsnrU?: PooledMetric;
  xpsnrV?: PooledMetric;
}

export interface MetricsResult {
  summary: MetricsSummary;
  /** arrays indexed by frame number; NaN for missing, Infinity clamped client-side */
  perFrame: {
    vmaf?: number[];
    ssim?: number[];
    psnrY?: number[];
    xpsnrY?: number[];
  };
  worstFrames: Array<{ metric: string; frames: number[] }>;
}

export interface Variant {
  id: string;
  label: string;
  params: VariantParams;
  status: {
    encode: JobStatus;
    proxy: JobStatus;
    metrics: JobStatus;
  };
  fileSizeBytes?: number;
  bitrateKbps?: number;
  frameCount?: number;
  encodeWallSec?: number;
  /** the exact shell-replicable encode command (for debugging in a terminal) */
  encodeCommand?: string;
  /** set when a correctness check failed (e.g. frame count mismatch) */
  degraded?: string;
  metrics?: MetricsResult;
}

export interface MezzanineInfo {
  status: JobStatus;
  sizeBytes?: number;
  frameCount?: number;
}

/**
 * One clip of the source. Each segment owns its own mezzanine and its own set
 * of variant encodes/metrics, so variants can be compared across segments.
 * A given variant shares the same `id` across every segment (same id = same
 * column everywhere); each segment holds that variant's own results.
 */
export interface SegmentEntry {
  id: string;
  segment: Segment;
  fps: number;
  frameCount: number;
  mezzanine: MezzanineInfo;
  sourceProxy: JobStatus;
  variants: Variant[];
}

export interface Session {
  id: string;
  source: SourceInfo;
  /** VMAF model used for every variant's metrics in this session */
  vmafModel: VmafModel;
  segments: SegmentEntry[];
  createdAt: number;
}

export interface Preset {
  id: string;
  name: string;
  params: VariantParams;
  updatedAt: number;
}

export interface SuggestedSegment extends Segment {
  reason: 'motion' | 'complexity' | 'dark';
  score: number;
}
