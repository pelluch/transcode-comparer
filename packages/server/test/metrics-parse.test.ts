import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assembleMetricsResult,
  parsePsnrLog,
  parseSsimLog,
  parseVmafJson,
  parseXpsnrLog,
  parseXpsnrSummary,
} from '../src/ffmpeg/metrics-parse.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');

// fixtures captured from a real ffmpeg 8.1 combined metrics run
// (50-frame testsrc2 clip, x264 crf30 variant vs ffv1 mezzanine)

describe('parseVmafJson', () => {
  it('parses per-frame scores and pooled metrics', () => {
    const r = parseVmafJson(fixture('vmaf.json'));
    expect(r.perFrame).toHaveLength(50);
    expect(r.perFrame[0]).toBeCloseTo(89.17308, 3);
    expect(r.pooled?.mean).toBeCloseTo(89.798427, 3);
    expect(r.pooled?.min).toBeCloseTo(87.420901, 3);
    expect(r.pooled?.harmonicMean).toBeCloseTo(89.783475, 3);
  });
});

describe('parseSsimLog', () => {
  it('parses All per frame', () => {
    const r = parseSsimLog(fixture('ssim.log'));
    expect(r.perFrame).toHaveLength(50);
    expect(r.perFrame[0]).toBeCloseTo(0.987534, 5);
    expect(r.pooled?.min).toBeGreaterThan(0.9);
  });
});

describe('parsePsnrLog', () => {
  it('parses psnr_y per frame', () => {
    const r = parsePsnrLog(fixture('psnr.log'));
    expect(r.perFrame).toHaveLength(50);
    expect(r.perFrame[0]).toBeCloseTo(39.58, 2);
  });

  it('handles inf values', () => {
    const r = parsePsnrLog('n:1 mse_avg:0.00 psnr_avg:inf psnr_y:inf psnr_u:inf psnr_v:inf\n');
    expect(r.perFrame[0]).toBe(Infinity);
    expect(r.pooled?.mean).toBe(Infinity);
  });
});

describe('parseXpsnrLog', () => {
  it('parses y/u/v per frame', () => {
    const r = parseXpsnrLog(fixture('xpsnr.log'));
    expect(r.y).toHaveLength(50);
    expect(r.y[0]).toBeCloseTo(43.879, 2);
    expect(r.u[1]).toBeCloseTo(32.6941, 3);
    expect(r.v[2]).toBeCloseTo(33.7228, 3);
  });

  it('handles inf', () => {
    const r = parseXpsnrLog('n:    1  XPSNR y: inf  XPSNR u: inf  XPSNR v: inf\n');
    expect(r.y[0]).toBe(Infinity);
  });
});

describe('parseXpsnrSummary', () => {
  it('parses the stderr pooled line', () => {
    const s = parseXpsnrSummary(fixture('stderr.txt'));
    expect(s?.y).toBeCloseTo(34.4205, 3);
    expect(s?.u).toBeCloseTo(32.1265, 3);
    expect(s?.v).toBeCloseTo(32.723, 3);
  });

  it('returns null when absent', () => {
    expect(parseXpsnrSummary('no metrics here')).toBeNull();
  });
});

describe('assembleMetricsResult', () => {
  it('combines all metrics with worst frames', () => {
    const r = assembleMetricsResult({
      vmafJson: fixture('vmaf.json'),
      ssimLog: fixture('ssim.log'),
      psnrLog: fixture('psnr.log'),
      xpsnrLog: fixture('xpsnr.log'),
      stderr: fixture('stderr.txt'),
    });
    expect(r.summary.vmaf?.mean).toBeCloseTo(89.798, 2);
    // xpsnr mean overridden by the official stderr pooled value
    expect(r.summary.xpsnrY?.mean).toBeCloseTo(34.4205, 3);
    expect(r.perFrame.vmaf).toHaveLength(50);
    const worstVmaf = r.worstFrames.find((w) => w.metric === 'vmaf');
    expect(worstVmaf?.frames).toHaveLength(5);
    // worst frame must hold the minimum score
    const pf = r.perFrame.vmaf!;
    expect(pf[worstVmaf!.frames[0]!]).toBe(Math.min(...pf));
  });
});
