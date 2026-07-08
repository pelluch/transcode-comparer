import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Job, Segment, SegmentEntry, SourceInfo, Variant, VariantParams, VmafModel } from '@tc/shared';
import { getEncoder } from '@tc/shared';
import { queue } from './queue.js';
import { runFfmpeg } from './runner.js';
import {
  encodeArgs, metricsArgs, mezzanineArgs, proxyArgs,
} from '../ffmpeg/commands.js';
import { countFrames, probePixFmt } from '../ffmpeg/probe.js';
import { assembleMetricsResult } from '../ffmpeg/metrics-parse.js';
import { shellQuote } from '../ffmpeg/args.js';
import { hasCurves, runAnalysis } from '../analysis/analyze.js';
import { bus } from '../store/bus.js';
import { buildLabel, resolveFfmpeg } from '../store/ffmpegs.js';
import { getSource } from '../store/sources.js';
import {
  addSegmentState, createSessionState, getSegment, getSessionState, getVariant, metricsDir,
  mezzPath, proxyPath, removeSegmentState, removeSessionState, variantPath, type SessionState,
} from '../store/sessions.js';

function is10bitPlus(pixFmt: string): boolean {
  return /(10|12|14|16)(le|be)/.test(pixFmt);
}

// Mirror job status changes into session/segment/variant objects and
// rebroadcast as domain events so the UI state stays consistent from either
// stream.
queue.on('job', (job: Job) => {
  if (!job.sessionId) return;
  const st = getSessionState(job.sessionId);
  if (!st || !job.segmentId) return;
  const seg = getSegment(st, job.segmentId);
  if (!seg) return;
  if (job.kind === 'mezzanine') {
    seg.mezzanine.status = job.status;
    bus.publish({ type: 'session.update', session: st.session });
  } else if (job.kind === 'source-proxy') {
    seg.sourceProxy = job.status;
    bus.publish({ type: 'session.update', session: st.session });
  } else if (job.variantId) {
    const v = getVariant(st, seg.id, job.variantId);
    if (!v) return;
    if (job.kind === 'encode') v.status.encode = job.status;
    else if (job.kind === 'proxy') v.status.proxy = job.status;
    else if (job.kind === 'metrics') v.status.metrics = job.status;
    bus.publish({ type: 'variant.update', sessionId: st.session.id, segmentId: seg.id, variant: v });
  }
});

export function startAnalyze(source: SourceInfo): void {
  const active = queue.list().some(
    (j) => j.kind === 'analyze' && j.sourceId === source.id &&
      (j.status === 'queued' || j.status === 'running'),
  );
  if (active || hasCurves(source.id)) return;
  queue.add({
    kind: 'analyze',
    class: 'light',
    sourceId: source.id,
    run: (ctx) => runAnalysis(source, ctx),
  });
}

/**
 * Cut one segment's mezzanine (the dependency root of its variant chains) and
 * build its source proxy. Records the mezzanine job id in `st.seg`.
 */
function queueSegmentJobs(st: SessionState, seg: SegmentEntry): void {
  const source = st.session.source;
  const segId = seg.id;

  const mezzJob = queue.add({
    kind: 'mezzanine',
    class: 'heavy',
    sessionId: st.session.id,
    segmentId: segId,
    run: async (ctx) => {
      await runFfmpeg({
        args: mezzanineArgs({
          srcPath: source.path,
          startSec: seg.segment.startSec,
          durationSec: seg.segment.durationSec,
          fpsRational: source.fpsRational,
          deinterlace: seg.segment.deinterlace,
          color: source.color,
          outPath: mezzPath(st, segId),
        }),
        totalFrames: seg.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
      seg.mezzanine.sizeBytes = fs.statSync(mezzPath(st, segId)).size;
      seg.mezzanine.frameCount = await countFrames(mezzPath(st, segId));
      seg.frameCount = seg.mezzanine.frameCount;
      bus.publish({ type: 'session.update', session: st.session });
    },
  });
  st.seg.get(segId)!.mezzJobId = mezzJob.id;

  queue.add({
    kind: 'source-proxy',
    class: 'light',
    sessionId: st.session.id,
    segmentId: segId,
    dependsOn: [mezzJob.id],
    run: async (ctx) => {
      await runFfmpeg({
        args: proxyArgs({
          inPath: mezzPath(st, segId),
          color: source.color,
          outPath: proxyPath(st, segId, 'source'),
        }),
        totalFrames: seg.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
    },
  });
}

export function startSession(source: SourceInfo, segment: Segment, vmafModel: VmafModel): SessionState {
  const st = createSessionState(source, segment, vmafModel);
  queueSegmentJobs(st, st.session.segments[0]!);
  return st;
}

/**
 * Add a new segment to a session and fan every existing variant out onto it,
 * so the segment set stays comparable on the same variants. Variant ids are
 * shared across segments (same id = same column everywhere).
 */
export function addSegment(st: SessionState, segment: Segment): SegmentEntry {
  const seg = addSegmentState(st, segment);
  queueSegmentJobs(st, seg);
  // clone the session-wide variant set (params + id) from the first segment
  const specs = st.session.segments[0]?.variants ?? [];
  for (const spec of specs) {
    const variant = makeVariant(spec.id, spec.label, spec.params, st, seg);
    seg.variants.push(variant);
    queueVariantJobs(st, seg, variant);
  }
  bus.publish({ type: 'session.update', session: st.session });
  return seg;
}

export function deleteSegment(st: SessionState, segId: string): boolean {
  if (st.session.segments.length <= 1) return false;
  if (!getSegment(st, segId)) return false;
  queue.cancelWhere((j) => j.sessionId === st.session.id && j.segmentId === segId);
  removeSegmentState(st, segId);
  bus.publish({ type: 'session.update', session: st.session });
  return true;
}

/** Build a Variant object (no jobs) for one segment. */
function makeVariant(
  id: string,
  label: string,
  params: VariantParams,
  st: SessionState,
  seg: SegmentEntry,
): Variant {
  const encodeBinary = resolveFfmpeg(params.ffmpegId);
  const encArgv = encodeArgs({
    mezzPath: mezzPath(st, seg.id),
    params,
    color: st.session.source.color,
    outPath: variantPath(st, seg.id, id),
  });
  return {
    id,
    label,
    params,
    status: { encode: 'queued', proxy: 'queued', metrics: 'queued' },
    encodeCommand: shellQuote([encodeBinary, ...encArgv]),
  };
}

/** Queue encode → proxy → metrics for one variant within one segment. */
function queueVariantJobs(st: SessionState, seg: SegmentEntry, variant: Variant): void {
  const sessionId = st.session.id;
  const segId = seg.id;
  const id = variant.id;
  const encodeBinary = resolveFfmpeg(variant.params.ffmpegId);
  const outPath = variantPath(st, segId, id);
  const encArgv = encodeArgs({
    mezzPath: mezzPath(st, segId),
    params: variant.params,
    color: st.session.source.color,
    outPath,
  });
  const mezzJobId = st.seg.get(segId)?.mezzJobId ?? null;

  const encodeJob = queue.add({
    kind: 'encode',
    class: 'heavy',
    sessionId,
    segmentId: segId,
    variantId: id,
    dependsOn: mezzJobId ? [mezzJobId] : [],
    run: async (ctx) => {
      const res = await runFfmpeg({
        binary: encodeBinary,
        args: encArgv,
        totalFrames: seg.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
      variant.encodeWallSec = res.wallSec;
      variant.fileSizeBytes = fs.statSync(outPath).size;
      variant.bitrateKbps = Math.round(
        (variant.fileSizeBytes * 8) / seg.segment.durationSec / 1000,
      );
      variant.frameCount = await countFrames(outPath);
      if (variant.frameCount !== seg.frameCount) {
        variant.degraded =
          `frame count mismatch: variant has ${variant.frameCount}, ` +
          `clip has ${seg.frameCount} — charts may be misaligned`;
      }
      bus.publish({ type: 'variant.update', sessionId, segmentId: segId, variant });
    },
  });

  queue.add({
    kind: 'proxy',
    class: 'light',
    sessionId,
    segmentId: segId,
    variantId: id,
    dependsOn: [encodeJob.id],
    run: async (ctx) => {
      await runFfmpeg({
        args: proxyArgs({
          inPath: outPath,
          color: st.session.source.color,
          outPath: proxyPath(st, segId, id),
        }),
        totalFrames: seg.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
    },
  });

  queueMetricsJob(st, seg, variant, [encodeJob.id]);
}

/**
 * Add a variant to every segment of the session (variants are session-wide).
 * One id is generated and shared across all segments so it forms one column.
 * Returns the variant object from the first segment.
 */
export function addVariant(st: SessionState, label: string | undefined, params: VariantParams): Variant {
  const enc = getEncoder(params.encoder); // validates encoder id
  resolveFfmpeg(params.ffmpegId); // validates build id + presence
  const id = crypto.randomUUID().slice(0, 8);
  const autoLabel = [
    enc.id === 'custom' ? 'custom' : enc.label,
    params.quality !== undefined && enc.qualityArgs ? `${enc.qualityLabel} ${params.quality}` : null,
    params.preset && enc.presetArgs ? params.preset : null,
    params.pixFmt ?? null,
    buildLabel(params.ffmpegId),
  ].filter(Boolean).join(' · ');

  const nth = (st.session.segments[0]?.variants.length ?? 0) + 1;
  const finalLabel = label?.trim() || autoLabel || `variant ${nth}`;

  let first: Variant | undefined;
  for (const seg of st.session.segments) {
    const variant = makeVariant(id, finalLabel, params, st, seg);
    seg.variants.push(variant);
    queueVariantJobs(st, seg, variant);
    if (!first) first = variant;
  }
  bus.publish({ type: 'session.update', session: st.session });
  return first!;
}

/**
 * Queue the metrics pass for one variant within one segment. The VMAF model
 * and working depth are resolved lazily inside run() (reading
 * `st.session.vmafModel`), so a model change followed by a re-queue picks up
 * the new value. `dependsOn` is [encodeJob] on first run, [] on re-run.
 */
function queueMetricsJob(st: SessionState, seg: SegmentEntry, variant: Variant, dependsOn: string[]) {
  const sessionId = st.session.id;
  const segId = seg.id;
  const id = variant.id;
  const outPath = variantPath(st, segId, id);
  queue.add({
    kind: 'metrics',
    class: 'heavy',
    sessionId,
    segmentId: segId,
    variantId: id,
    dependsOn,
    run: async (ctx) => {
      // argv is built lazily: the variant's actual pix_fmt decides the
      // working depth (upconvert the 8-bit side when comparing to 10-bit)
      const variantPixFmt = await probePixFmt(outPath);
      const use10 = is10bitPlus(variantPixFmt) || is10bitPlus(st.session.source.pixFmt);
      const dir = metricsDir(st, segId, id);
      const logs = {
        vmafLogPath: path.join(dir, 'vmaf.json'),
        ssimLogPath: path.join(dir, 'ssim.log'),
        psnrLogPath: path.join(dir, 'psnr.log'),
        xpsnrLogPath: path.join(dir, 'xpsnr.log'),
      };
      const res = await runFfmpeg({
        args: metricsArgs({
          distortedPath: outPath,
          referencePath: mezzPath(st, segId),
          metricPixFmt: use10 ? 'yuv420p10le' : 'yuv420p',
          vmafModel: st.session.vmafModel,
          ...logs,
        }),
        totalFrames: seg.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
      const read = (p: string) => {
        try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; }
      };
      variant.metrics = assembleMetricsResult({
        vmafJson: read(logs.vmafLogPath),
        ssimLog: read(logs.ssimLogPath),
        psnrLog: read(logs.psnrLogPath),
        xpsnrLog: read(logs.xpsnrLogPath),
        stderr: res.stderrTail.join('\n'),
      });
      bus.publish({ type: 'variant.update', sessionId, segmentId: segId, variant });
    },
  });
}

/**
 * Switch the session's VMAF model and recompute metrics for every variant of
 * every segment whose encode already finished. Variants still encoding are
 * left alone — their pending metrics job reads the new model when it runs.
 */
export function rerunAllMetrics(st: SessionState, vmafModel: VmafModel): void {
  if (st.session.vmafModel === vmafModel) return;
  st.session.vmafModel = vmafModel;
  bus.publish({ type: 'session.update', session: st.session });

  const sessionId = st.session.id;
  for (const seg of st.session.segments) {
    for (const variant of seg.variants) {
      if (variant.status.encode !== 'done') continue;
      queue.cancelWhere(
        (j) => j.kind === 'metrics' && j.segmentId === seg.id && j.variantId === variant.id,
      );
      variant.metrics = undefined;
      variant.status.metrics = 'queued';
      queueMetricsJob(st, seg, variant, []);
      bus.publish({ type: 'variant.update', sessionId, segmentId: seg.id, variant });
    }
  }
}

/** Delete a variant from every segment (variants are session-wide). */
export function deleteVariant(st: SessionState, variantId: string): boolean {
  let found = false;
  for (const seg of st.session.segments) {
    const idx = seg.variants.findIndex((v) => v.id === variantId);
    if (idx === -1) continue;
    found = true;
    queue.cancelWhere(
      (j) => j.sessionId === st.session.id && j.segmentId === seg.id && j.variantId === variantId,
    );
    seg.variants.splice(idx, 1);
    for (const p of [variantPath(st, seg.id, variantId), proxyPath(st, seg.id, variantId)]) {
      fs.rmSync(p, { force: true });
    }
    fs.rmSync(path.join(st.dir, 'seg', seg.id, 'metrics', variantId), { recursive: true, force: true });
  }
  if (found) bus.publish({ type: 'session.update', session: st.session });
  return found;
}

export function deleteSession(sessionId: string): void {
  queue.cancelWhere((j) => j.sessionId === sessionId);
  queue.prune((j) => j.sessionId === sessionId);
  removeSessionState(sessionId);
}

/** re-fetch helper for routes */
export function requireSource(id: string): SourceInfo {
  const s = getSource(id);
  if (!s) throw Object.assign(new Error('source not found'), { statusCode: 404 });
  return s;
}
