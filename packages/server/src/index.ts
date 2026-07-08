import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { config, sessionsDir, sourcesDir } from './config.js';
import { filesRoutes } from './routes/files.js';
import { sourcesRoutes } from './routes/sources.js';
import { sessionsRoutes } from './routes/sessions.js';
import { eventsRoutes } from './routes/events.js';
import { presetsRoutes } from './routes/presets.js';
import { jobsRoutes } from './routes/jobs.js';
import { framesRoutes } from './routes/frames.js';
import { ffmpegsRoutes } from './routes/ffmpegs.js';
import { encoderPrefsRoutes } from './routes/encoderPrefs.js';

const execFileP = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));

async function detectCapabilities() {
  try {
    await execFileP(config.ffprobe, ['-version']);
  } catch {
    throw new Error(`ffprobe not found (${config.ffprobe}) — install ffmpeg`);
  }
  let filters = '';
  try {
    const { stdout } = await execFileP(config.ffmpeg, ['-hide_banner', '-filters']);
    filters = stdout;
  } catch {
    throw new Error(`ffmpeg not found (${config.ffmpeg}) — install ffmpeg`);
  }
  config.caps.zscale = /\bzscale\b/.test(filters);
  config.caps.libvmaf = /\blibvmaf\b/.test(filters);
  config.caps.xpsnr = /\bxpsnr\b/.test(filters);
}

function sweepCache() {
  // runs are ephemeral: clear leftovers from previous processes
  for (const dir of [sessionsDir(), sourcesDir()]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function main() {
  await detectCapabilities();
  if (!config.caps.libvmaf) {
    console.warn('WARNING: ffmpeg lacks libvmaf — VMAF scores will be unavailable');
  }
  if (!config.caps.zscale) {
    console.warn('WARNING: ffmpeg lacks zscale — 10-bit proxies fall back to undithered conversion');
  }
  sweepCache();

  const app = Fastify({ logger: { level: 'warn' } });

  // encoded proxies, thumbnail sprites — served straight from the cache dir
  await app.register(fastifyStatic, {
    root: config.cacheDir,
    prefix: '/media/',
    decorateReply: true,
    acceptRanges: true,
    cacheControl: false,
  });

  await app.register(filesRoutes);
  await app.register(sourcesRoutes);
  await app.register(sessionsRoutes);
  await app.register(eventsRoutes);
  await app.register(presetsRoutes);
  await app.register(jobsRoutes);
  await app.register(framesRoutes);
  await app.register(ffmpegsRoutes);
  await app.register(encoderPrefsRoutes);

  app.get('/api/caps', async () => config.caps);

  // production: serve the built web app if present
  const webDist = path.resolve(here, '../../web/dist');
  if (fs.existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: '/',
      decorateReply: false,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/media/')) {
        return reply.code(404).send({ error: 'not found' });
      }
      return reply.type('text/html').send(fs.readFileSync(path.join(webDist, 'index.html')));
    });
  }

  await app.listen({ host: config.host, port: config.port });
  console.log(`transcode-comparer server on http://${config.host}:${config.port}`);
  console.log(`caps: ${JSON.stringify(config.caps)} | cache: ${config.cacheDir}`);
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
