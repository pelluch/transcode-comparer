import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FieldOrder, SourceInfo } from '@tc/shared';
import { config } from '../config.js';
import { colorInfoFromProbe } from './colorinfo.js';

const execFileP = promisify(execFile);

function parseFraction(s: string | undefined): number | null {
  if (!s) return null;
  const [num, den] = s.split('/').map(Number);
  if (num === undefined || !Number.isFinite(num)) return null;
  if (den === undefined) return num;
  if (!Number.isFinite(den) || den === 0) return null;
  return num / den;
}

function parseFieldOrder(s: string | undefined): FieldOrder {
  switch (s) {
    case 'progressive': return 'progressive';
    case 'tt': return 'tt';
    case 'bb': return 'bb';
    case 'tb': return 'tb';
    case 'bt': return 'bt';
    default: return 'unknown';
  }
}

export async function probeSource(filePath: string): Promise<SourceInfo> {
  const { stdout } = await execFileP(config.ffprobe, [
    '-v', 'error',
    '-show_streams', '-show_format',
    '-of', 'json',
    filePath,
  ], { maxBuffer: 32 * 1024 * 1024 });

  const data = JSON.parse(stdout);
  const streams: any[] = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!v) throw new Error('no video stream found');

  const fmt = data.format ?? {};
  const durationSec = Number(v.duration ?? fmt.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('could not determine duration');
  }

  const avgFps = parseFraction(v.avg_frame_rate);
  const rFps = parseFraction(v.r_frame_rate);
  const fps = avgFps ?? rFps;
  if (!fps || fps <= 0) throw new Error('could not determine frame rate');
  const fpsRational = (avgFps ? v.avg_frame_rate : v.r_frame_rate) as string;
  // Heuristic VFR detection; the mezzanine forces CFR either way, this only
  // drives a UI warning. Interlaced sources report r=2*avg legitimately.
  const fieldOrder = parseFieldOrder(v.field_order);
  const interlaced = fieldOrder !== 'progressive' && fieldOrder !== 'unknown';
  const isVfr = !interlaced && avgFps !== null && rFps !== null && Math.abs(avgFps - rFps) > 0.01;

  const bitDepth = v.bits_per_raw_sample
    ? Number(v.bits_per_raw_sample)
    : /10le|10be/.test(v.pix_fmt ?? '') ? 10
      : /12le|12be/.test(v.pix_fmt ?? '') ? 12
        : 8;

  let rotation = 0;
  for (const sd of v.side_data_list ?? []) {
    if (sd.rotation !== undefined) rotation = Number(sd.rotation) || 0;
  }

  const bitrate = Number(v.bit_rate ?? fmt.bit_rate ?? NaN);

  return {
    id: crypto.randomUUID().slice(0, 8),
    path: filePath,
    filename: path.basename(filePath),
    durationSec,
    width: Number(v.width),
    height: Number(v.height),
    pixFmt: v.pix_fmt ?? 'unknown',
    bitDepth,
    fps,
    fpsRational,
    isVfr,
    fieldOrder,
    codec: v.codec_name ?? 'unknown',
    sizeBytes: Number(fmt.size ?? 0),
    bitrateKbps: Number.isFinite(bitrate) ? Math.round(bitrate / 1000) : null,
    color: colorInfoFromProbe(v, Number(v.height)),
    rotation,
  };
}

/** Fast frame count via packet counting (no decode). */
export async function countFrames(filePath: string): Promise<number> {
  const { stdout } = await execFileP(config.ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-count_packets',
    '-show_entries', 'stream=nb_read_packets',
    '-of', 'json',
    filePath,
  ], { maxBuffer: 4 * 1024 * 1024 });
  const data = JSON.parse(stdout);
  const n = Number(data.streams?.[0]?.nb_read_packets);
  if (!Number.isFinite(n)) throw new Error('could not count frames');
  return n;
}

/** Pixel format of the first video stream (used to pick metrics working depth). */
export async function probePixFmt(filePath: string): Promise<string> {
  const { stdout } = await execFileP(config.ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=pix_fmt',
    '-of', 'json',
    filePath,
  ]);
  const data = JSON.parse(stdout);
  return data.streams?.[0]?.pix_fmt ?? 'yuv420p';
}
