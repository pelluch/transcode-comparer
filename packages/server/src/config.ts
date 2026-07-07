import os from 'node:os';
import path from 'node:path';

const xdgCache = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
const xdgConfig = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config');

export const config = {
  host: '127.0.0.1',
  port: Number(process.env.TC_PORT ?? 5175),
  ffmpeg: process.env.TC_FFMPEG ?? 'ffmpeg',
  ffprobe: process.env.TC_FFPROBE ?? 'ffprobe',
  cacheDir: process.env.TC_CACHE_DIR ?? path.join(xdgCache, 'transcode-comparer'),
  configDir: process.env.TC_CONFIG_DIR ?? path.join(xdgConfig, 'transcode-comparer'),
  concurrency: {
    heavy: Number(process.env.TC_HEAVY_JOBS ?? 1),
    light: Number(process.env.TC_LIGHT_JOBS ?? 2),
  },
  /** default clip length cap in seconds (UI warns above this) */
  maxClipSec: 60,
  /** filled in at boot by capability detection */
  caps: {
    zscale: false,
    libvmaf: false,
    xpsnr: false,
  },
};

export const sessionsDir = () => path.join(config.cacheDir, 'sessions');
export const sourcesDir = () => path.join(config.cacheDir, 'sources');
