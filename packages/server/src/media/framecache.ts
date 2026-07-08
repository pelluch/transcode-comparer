import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { frameWindowArgs } from '../ffmpeg/commands.js';
import { getSegment, mezzPath, segDir, variantPath, type SessionState } from '../store/sessions.js';

const execFileP = promisify(execFile);

/** frames extracted per ffmpeg invocation — amortizes the seek+decode */
const WINDOW = 12;
/** per-session frame cache budget */
const BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
/** concurrent extractions (each can be a slow AV1 decode) */
const PARALLEL = 3;

let active = 0;
const waiters: Array<() => void> = [];
const inFlight = new Map<string, Promise<void>>();

function acquire(): Promise<void> {
  if (active < PARALLEL) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiters.push(() => { active++; resolve(); }));
}

function release() {
  active--;
  waiters.shift()?.();
}

function framesDir(st: SessionState, segId: string, streamId: string): string {
  return path.join(segDir(st, segId), 'frames', streamId);
}

export function framePath(st: SessionState, segId: string, streamId: string, n: number): string {
  return path.join(framesDir(st, segId, streamId), `${String(n).padStart(6, '0')}.png`);
}

function inputFor(st: SessionState, segId: string, streamId: string): string {
  return streamId === 'source' ? mezzPath(st, segId) : variantPath(st, segId, streamId);
}

/**
 * Ensure frame n of a stream exists as PNG; extracts the surrounding
 * aligned window on miss. Windows dedupe in-flight so a burst of
 * requests for neighboring frames costs one decode.
 */
export async function getFrame(
  st: SessionState, segId: string, streamId: string, n: number,
): Promise<string> {
  const seg = getSegment(st, segId);
  if (!seg) throw new Error(`unknown segment ${segId}`);
  const file = framePath(st, segId, streamId, n);
  if (fs.existsSync(file)) return file;

  const winStart = Math.floor(n / WINDOW) * WINDOW;
  const key = `${st.session.id}:${segId}:${streamId}:${winStart}`;
  let p = inFlight.get(key);
  if (!p) {
    p = (async () => {
      await acquire();
      try {
        if (fs.existsSync(file)) return;
        const dir = framesDir(st, segId, streamId);
        fs.mkdirSync(dir, { recursive: true });
        const count = Math.min(WINDOW, seg.frameCount - winStart);
        await execFileP(config.ffmpeg, frameWindowArgs({
          inPath: inputFor(st, segId, streamId),
          startFrame: winStart,
          frameCount: count,
          fps: seg.fps,
          color: st.session.source.color,
          outPattern: path.join(dir, '%06d.png'),
        }), { timeout: 120_000 });
        evictIfNeeded(st);
      } finally {
        release();
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, p);
  }
  await p;
  if (!fs.existsSync(file)) {
    throw new Error(`frame ${n} not produced (stream ${streamId})`);
  }
  return file;
}

/** oldest-first eviction over all of the session's per-segment frame dirs */
function evictIfNeeded(st: SessionState) {
  let entries: Array<{ file: string; size: number; mtime: number }> = [];
  let total = 0;
  for (const seg of st.session.segments) {
    const root = path.join(segDir(st, seg.id), 'frames');
    let streams: string[];
    try {
      streams = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const stream of streams) {
      const dir = path.join(root, stream);
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        try {
          const stat = fs.statSync(path.join(dir, name));
          entries.push({ file: path.join(dir, name), size: stat.size, mtime: stat.mtimeMs });
          total += stat.size;
        } catch { /* raced with another eviction */ }
      }
    }
  }
  if (total <= BUDGET_BYTES) return;
  entries.sort((a, b) => a.mtime - b.mtime);
  for (const e of entries) {
    if (total <= BUDGET_BYTES * 0.8) break;
    try {
      fs.rmSync(e.file, { force: true });
      total -= e.size;
    } catch { /* ignore */ }
  }
}
