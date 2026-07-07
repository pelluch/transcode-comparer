import { spawn } from 'node:child_process';
import type { JobProgress } from '@tc/shared';
import { config } from '../config.js';

export interface RunOptions {
  args: string[];
  binary?: string;
  /** enables percentage/ETA computation */
  totalFrames?: number;
  onProgress?: (p: JobProgress) => void;
  signal?: AbortSignal;
}

export interface RunResult {
  stderrTail: string[];
  wallSec: number;
}

const RING_SIZE = 200;

/**
 * Spawn ffmpeg with `-progress pipe:1 -nostats`, parse the key=value
 * progress blocks from stdout, and keep a ring buffer of stderr lines
 * for error reporting and post-run parsing (xpsnr summary).
 * Rejects on non-zero exit with the stderr tail in the message.
 */
export function runFfmpeg(opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const args = ['-nostdin', '-progress', 'pipe:1', '-nostats', ...opts.args];
    const child = spawn(opts.binary ?? config.ffmpeg, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stderrLines: string[] = [];
    let stderrBuf = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim() === '') continue;
        stderrLines.push(line);
        if (stderrLines.length > RING_SIZE) stderrLines.shift();
      }
    });

    let stdoutBuf = '';
    let lastFrame = 0;
    let lastFps = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      // progress blocks end with a line `progress=continue|end`
      let idx: number;
      while ((idx = stdoutBuf.indexOf('progress=')) !== -1) {
        const end = stdoutBuf.indexOf('\n', idx);
        if (end === -1) return;
        const block = stdoutBuf.slice(0, end);
        stdoutBuf = stdoutBuf.slice(end + 1);
        for (const line of block.split('\n')) {
          const eq = line.indexOf('=');
          if (eq === -1) continue;
          const key = line.slice(0, eq).trim();
          const val = line.slice(eq + 1).trim();
          if (key === 'frame') lastFrame = Number(val) || lastFrame;
          else if (key === 'fps') lastFps = Number(val) || lastFps;
        }
        if (opts.onProgress) {
          const total = opts.totalFrames ?? 0;
          const frame = total > 0 ? Math.min(lastFrame, total) : lastFrame;
          const elapsedSec = (Date.now() - started) / 1000;
          const etaSec =
            total > 0 && lastFps > 0 ? Math.max(0, (total - frame) / lastFps) : null;
          opts.onProgress({ frame, totalFrames: total, fps: lastFps, etaSec, elapsedSec });
        }
      }
    });

    let killTimer: NodeJS.Timeout | null = null;
    const onAbort = () => {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 3000);
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('error', (err) => {
      reject(new Error(`failed to spawn ffmpeg: ${err.message}`));
    });

    child.on('close', (code, sig) => {
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      const wallSec = (Date.now() - started) / 1000;
      if (opts.signal?.aborted) {
        reject(new CanceledError());
      } else if (code === 0) {
        resolve({ stderrTail: stderrLines, wallSec });
      } else {
        const tail = stderrLines.slice(-15).join('\n');
        const err = new Error(`ffmpeg exited with ${code ?? sig}:\n${tail}`) as Error & {
          stderrTail: string[];
        };
        err.stderrTail = stderrLines;
        reject(err);
      }
    });
  });
}

export class CanceledError extends Error {
  constructor() {
    super('canceled');
    this.name = 'CanceledError';
  }
}
