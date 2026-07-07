import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { SourceInfo } from '@tc/shared';
import { config } from '../config.js';
import { singleThumbArgs } from '../ffmpeg/commands.js';
import { sourceDir } from '../store/sources.js';

const execFileP = promisify(execFile);

/** on-demand thumbs — sized so the zoomed detail strip stays sharp */
export const DYN_WIDTH = 480;

export function thumbGeometry(source: SourceInfo, width: number) {
  const rotated = Math.abs(source.rotation % 180) === 90;
  const dispW = rotated ? source.height : source.width;
  const dispH = rotated ? source.width : source.height;
  const height = Math.max(2, Math.round((width * dispH) / dispW / 2) * 2);
  return { width, height };
}

async function extractOne(
  source: SourceInfo,
  atSec: number,
  outPath: string,
  width: number,
  keyframeOnly: boolean,
) {
  const geo = thumbGeometry(source, width);
  await execFileP(config.ffmpeg, singleThumbArgs(
    { srcPath: source.path, atSec, width: geo.width, height: geo.height, outPath, keyframeOnly },
    source.color,
  ), { timeout: 60_000 });
  // -frames:v 1 can succeed without output at EOF edge cases
  if (!fs.existsSync(outPath)) throw new Error(`no frame extracted at ${atSec}s`);
}

const inFlight = new Map<string, Promise<string>>();
let dynActive = 0;
const dynQueue: Array<() => void> = [];
const DYN_PARALLEL = 6;

function acquire(): Promise<void> {
  if (dynActive < DYN_PARALLEL) {
    dynActive++;
    return Promise.resolve();
  }
  return new Promise((resolve) => dynQueue.push(() => { dynActive++; resolve(); }));
}

function release() {
  dynActive--;
  dynQueue.shift()?.();
}

/**
 * Extract (or return cached) a thumbnail at an arbitrary timestamp. All
 * filmstrip imagery is served this way — nothing is pre-generated; the
 * client snaps timestamps to a zoom-level grid so the cache hits often.
 *
 * `precise` decodes from the previous keyframe up to the exact frame —
 * slower, but required at deep zoom: a keyframe-only decode can show
 * content a whole GOP (seconds) earlier than the requested timestamp.
 * The two modes cache separately.
 */
export async function dynamicThumb(source: SourceInfo, atSec: number, precise: boolean): Promise<string> {
  const t = Math.max(0, Math.min(source.durationSec - 0.05, atSec));
  const name = `${Math.round(t * 1000)}${precise ? 'p' : 'k'}.jpg`;
  const key = `${source.id}:${name}`;
  const outPath = path.join(sourceDir(source.id), 'dyn', name);
  if (fs.existsSync(outPath)) return outPath;

  const existing = inFlight.get(key);
  if (existing) return existing;

  const p = (async () => {
    await acquire();
    try {
      if (!fs.existsSync(outPath)) {
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        try {
          await extractOne(source, t, outPath, DYN_WIDTH, !precise);
        } catch (err) {
          if (precise) throw err;
          // keyframe-only decode fails on some containers — retry precise
          await extractOne(source, t, outPath, DYN_WIDTH, false);
        }
      }
      return outPath;
    } finally {
      release();
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
}
