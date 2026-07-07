import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FfmpegBuild } from '@tc/shared';
import { config } from '../config.js';

const execFileP = promisify(execFile);

interface StoredBuild {
  id: string;
  label: string;
  path: string;
}

const ffmpegsFile = () => path.join(config.configDir, 'ffmpegs.json');

function load(): StoredBuild[] {
  try {
    const data = JSON.parse(fs.readFileSync(ffmpegsFile(), 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save(builds: StoredBuild[]) {
  fs.mkdirSync(config.configDir, { recursive: true });
  const tmp = ffmpegsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(builds, null, 2));
  fs.renameSync(tmp, ffmpegsFile());
}

interface ProbeResult {
  version: string | null;
  videoEncoders: string[];
}

/** probe cache keyed by path+mtime so binary swaps are picked up */
const probeCache = new Map<string, ProbeResult>();

export async function probeBinary(binPath: string): Promise<ProbeResult> {
  // stat is only for cache-busting when the binary is replaced on disk;
  // a bare command like "ffmpeg" resolves via PATH at spawn time and has
  // nothing to stat — execution below decides whether it exists
  let mtime = 0;
  try {
    mtime = fs.statSync(binPath).mtimeMs;
  } catch { /* PATH-resolved command or missing file */ }
  const key = `${binPath}:${mtime}`;
  const hit = probeCache.get(key);
  if (hit) return hit;

  let result: ProbeResult;
  try {
    const [ver, enc] = await Promise.all([
      execFileP(binPath, ['-version'], { timeout: 10_000 }),
      execFileP(binPath, ['-hide_banner', '-encoders'], { timeout: 10_000 }),
    ]);
    const version = ver.stdout.split('\n')[0]?.trim() || null;
    const videoEncoders: string[] = [];
    for (const line of enc.stdout.split('\n')) {
      // encoder lines look like ` V....D libx264   H.264 / ...`;
      // the name pattern excludes the legend line ` V..... = Video`
      const m = /^\s*(V\S*)\s+([A-Za-z0-9_.-]+)\s/.exec(line);
      if (m) videoEncoders.push(m[2]!);
    }
    result = { version, videoEncoders };
  } catch {
    // don't cache failures — the binary may appear/get fixed later
    return { version: null, videoEncoders: [] };
  }
  probeCache.set(key, result);
  return result;
}

export async function listBuilds(): Promise<FfmpegBuild[]> {
  const def = await probeBinary(config.ffmpeg);
  const builds: FfmpegBuild[] = [{
    id: 'default',
    label: 'System ffmpeg',
    path: config.ffmpeg,
    version: def.version,
    videoEncoders: def.videoEncoders,
    missing: def.version === null,
    isDefault: true,
  }];
  for (const b of load()) {
    const p = await probeBinary(b.path);
    builds.push({
      id: b.id,
      label: b.label,
      path: b.path,
      version: p.version,
      videoEncoders: p.videoEncoders,
      missing: p.version === null,
      isDefault: false,
    });
  }
  return builds;
}

export async function addBuild(binPath: string, label?: string): Promise<FfmpegBuild> {
  const resolved = path.resolve(binPath);
  if (!fs.existsSync(resolved)) throw new Error('file does not exist');
  const probe = await probeBinary(resolved);
  if (!probe.version) throw new Error('not an executable ffmpeg (could not run -version)');
  if (!/^ffmpeg version/i.test(probe.version)) {
    throw new Error(`does not look like ffmpeg: "${probe.version.slice(0, 60)}"`);
  }
  const builds = load();
  const existing = builds.find((b) => b.path === resolved);
  if (existing) {
    if (label?.trim()) {
      existing.label = label.trim();
      save(builds);
    }
    return (await listBuilds()).find((b) => b.id === existing.id)!;
  }
  const build: StoredBuild = {
    id: crypto.randomUUID().slice(0, 8),
    label: label?.trim() || path.basename(resolved),
    path: resolved,
  };
  builds.push(build);
  save(builds);
  return (await listBuilds()).find((b) => b.id === build.id)!;
}

export function deleteBuild(id: string): boolean {
  const builds = load();
  const next = builds.filter((b) => b.id !== id);
  if (next.length === builds.length) return false;
  save(next);
  return true;
}

/** path of the binary to use for an encode; throws on unknown/missing */
export function resolveFfmpeg(ffmpegId: string | undefined): string {
  if (!ffmpegId || ffmpegId === 'default') return config.ffmpeg;
  const b = load().find((x) => x.id === ffmpegId);
  if (!b) throw new Error(`unknown ffmpeg build: ${ffmpegId}`);
  if (!fs.existsSync(b.path)) throw new Error(`ffmpeg build missing on disk: ${b.path}`);
  return b.path;
}

export function buildLabel(ffmpegId: string | undefined): string | null {
  if (!ffmpegId || ffmpegId === 'default') return null;
  return load().find((x) => x.id === ffmpegId)?.label ?? null;
}
