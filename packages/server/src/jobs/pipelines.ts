import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Job, Segment, SourceInfo, Variant, VariantParams, VmafModel } from '@tc/shared';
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
  createSessionState, getSessionState, getVariant, metricsDir, mezzPath,
  proxyPath, removeSessionState, variantPath, type SessionState,
} from '../store/sessions.js';

function is10bitPlus(pixFmt: string): boolean {
  return /(10|12|14|16)(le|be)/.test(pixFmt);
}

// Mirror job status changes into session/variant objects and rebroadcast
// as domain events so the UI state stays consistent from either stream.
queue.on('job', (job: Job) => {
  if (!job.sessionId) return;
  const st = getSessionState(job.sessionId);
  if (!st) return;
  if (job.kind === 'mezzanine') {
    st.session.mezzanine.status = job.status;
    bus.publish({ type: 'session.update', session: st.session });
  } else if (job.kind === 'source-proxy') {
    st.session.sourceProxy = job.status;
    bus.publish({ type: 'session.update', session: st.session });
  } else if (job.variantId) {
    const v = getVariant(st, job.variantId);
    if (!v) return;
    if (job.kind === 'encode') v.status.encode = job.status;
    else if (job.kind === 'proxy') v.status.proxy = job.status;
    else if (job.kind === 'metrics') v.status.metrics = job.status;
    bus.publish({ type: 'variant.update', sessionId: st.session.id, variant: v });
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

export function startSession(source: SourceInfo, segment: Segment, vmafModel: VmafModel): SessionState {
  const st = createSessionState(source, segment, vmafModel);
  const totalFrames = st.session.frameCount;

  const mezzJob = queue.add({
    kind: 'mezzanine',
    class: 'heavy',
    sessionId: st.session.id,
    run: async (ctx) => {
      await runFfmpeg({
        args: mezzanineArgs({
          srcPath: source.path,
          startSec: segment.startSec,
          durationSec: segment.durationSec,
          fpsRational: source.fpsRational,
          deinterlace: segment.deinterlace,
          color: source.color,
          outPath: mezzPath(st),
        }),
        totalFrames,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
      st.session.mezzanine.sizeBytes = fs.statSync(mezzPath(st)).size;
      st.session.mezzanine.frameCount = await countFrames(mezzPath(st));
      st.session.frameCount = st.session.mezzanine.frameCount;
      bus.publish({ type: 'session.update', session: st.session });
    },
  });
  st.mezzJobId = mezzJob.id;

  queue.add({
    kind: 'source-proxy',
    class: 'light',
    sessionId: st.session.id,
    dependsOn: [mezzJob.id],
    run: async (ctx) => {
      await runFfmpeg({
        args: proxyArgs({
          inPath: mezzPath(st),
          color: source.color,
          outPath: proxyPath(st, 'source'),
        }),
        totalFrames: st.session.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
    },
  });

  return st;
}

export function addVariant(st: SessionState, label: string | undefined, params: VariantParams): Variant {
  const enc = getEncoder(params.encoder); // validates encoder id
  const encodeBinary = resolveFfmpeg(params.ffmpegId); // validates build id + presence
  const id = crypto.randomUUID().slice(0, 8);
  const autoLabel = [
    enc.id === 'custom' ? 'custom' : enc.label,
    params.quality !== undefined && enc.qualityArgs ? `${enc.qualityLabel} ${params.quality}` : null,
    params.preset && enc.presetArgs ? params.preset : null,
    params.pixFmt ?? null,
    buildLabel(params.ffmpegId),
  ].filter(Boolean).join(' · ');

  const sessionId = st.session.id;
  const outPath = variantPath(st, id);
  const encArgv = encodeArgs({
    mezzPath: mezzPath(st),
    params,
    color: st.session.source.color,
    outPath,
  });

  const variant: Variant = {
    id,
    label: label?.trim() || autoLabel || `variant ${st.session.variants.length + 1}`,
    params,
    status: { encode: 'queued', proxy: 'queued', metrics: 'queued' },
    encodeCommand: shellQuote([encodeBinary, ...encArgv]),
  };
  st.session.variants.push(variant);
  bus.publish({ type: 'session.update', session: st.session });

  const encodeJob = queue.add({
    kind: 'encode',
    class: 'heavy',
    sessionId,
    variantId: id,
    dependsOn: st.mezzJobId ? [st.mezzJobId] : [],
    run: async (ctx) => {
      const res = await runFfmpeg({
        binary: encodeBinary,
        args: encArgv,
        totalFrames: st.session.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
      variant.encodeWallSec = res.wallSec;
      variant.fileSizeBytes = fs.statSync(outPath).size;
      variant.bitrateKbps = Math.round(
        (variant.fileSizeBytes * 8) / st.session.segment.durationSec / 1000,
      );
      variant.frameCount = await countFrames(outPath);
      if (variant.frameCount !== st.session.frameCount) {
        variant.degraded =
          `frame count mismatch: variant has ${variant.frameCount}, ` +
          `clip has ${st.session.frameCount} — charts may be misaligned`;
      }
      bus.publish({ type: 'variant.update', sessionId, variant });
    },
  });

  queue.add({
    kind: 'proxy',
    class: 'light',
    sessionId,
    variantId: id,
    dependsOn: [encodeJob.id],
    run: async (ctx) => {
      await runFfmpeg({
        args: proxyArgs({
          inPath: outPath,
          color: st.session.source.color,
          outPath: proxyPath(st, id),
        }),
        totalFrames: st.session.frameCount,
        onProgress: ctx.onProgress,
        signal: ctx.signal,
      });
    },
  });

  queueMetricsJob(st, variant, [encodeJob.id]);

  return variant;
}

/**
 * Queue the metrics pass for one variant. The VMAF model and working depth
 * are resolved lazily inside run() (reading `st.session.vmafModel`), so a
 * model change followed by a re-queue picks up the new value without any
 * captured state. `dependsOn` is [encodeJob] on first run, [] on re-run
 * (the encode output already exists).
 */
function queueMetricsJob(st: SessionState, variant: Variant, dependsOn: string[]) {
  const sessionId = st.session.id;
  const id = variant.id;
  const outPath = variantPath(st, id);
  queue.add({
    kind: 'metrics',
    class: 'heavy',
    sessionId,
    variantId: id,
    dependsOn,
    run: async (ctx) => {
      // argv is built lazily: the variant's actual pix_fmt decides the
      // working depth (upconvert the 8-bit side when comparing to 10-bit)
      const variantPixFmt = await probePixFmt(outPath);
      const use10 = is10bitPlus(variantPixFmt) || is10bitPlus(st.session.source.pixFmt);
      const dir = metricsDir(st, id);
      const logs = {
        vmafLogPath: path.join(dir, 'vmaf.json'),
        ssimLogPath: path.join(dir, 'ssim.log'),
        psnrLogPath: path.join(dir, 'psnr.log'),
        xpsnrLogPath: path.join(dir, 'xpsnr.log'),
      };
      const res = await runFfmpeg({
        args: metricsArgs({
          distortedPath: outPath,
          referencePath: mezzPath(st),
          metricPixFmt: use10 ? 'yuv420p10le' : 'yuv420p',
          vmafModel: st.session.vmafModel,
          ...logs,
        }),
        totalFrames: st.session.frameCount,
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
      bus.publish({ type: 'variant.update', sessionId, variant });
    },
  });
}

/**
 * Switch the session's VMAF model and recompute metrics for every variant
 * whose encode already finished (their output exists). Variants still
 * encoding are left alone — their pending metrics job reads the new model
 * when it runs. Any in-flight/queued metrics job for a recomputed variant
 * is canceled first so we never double-run or keep an old-model result.
 */
export function rerunAllMetrics(st: SessionState, vmafModel: VmafModel): void {
  if (st.session.vmafModel === vmafModel) return;
  st.session.vmafModel = vmafModel;
  bus.publish({ type: 'session.update', session: st.session });

  const sessionId = st.session.id;
  for (const variant of st.session.variants) {
    if (variant.status.encode !== 'done') continue;
    queue.cancelWhere((j) => j.kind === 'metrics' && j.variantId === variant.id);
    variant.metrics = undefined;
    variant.status.metrics = 'queued';
    queueMetricsJob(st, variant, []);
    bus.publish({ type: 'variant.update', sessionId, variant });
  }
}

export function deleteVariant(st: SessionState, variantId: string): boolean {
  const idx = st.session.variants.findIndex((v) => v.id === variantId);
  if (idx === -1) return false;
  queue.cancelWhere((j) => j.sessionId === st.session.id && j.variantId === variantId);
  st.session.variants.splice(idx, 1);
  for (const p of [variantPath(st, variantId), proxyPath(st, variantId)]) {
    fs.rmSync(p, { force: true });
  }
  fs.rmSync(path.join(st.dir, 'metrics', variantId), { recursive: true, force: true });
  bus.publish({ type: 'session.update', session: st.session });
  return true;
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
