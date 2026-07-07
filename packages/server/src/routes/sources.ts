import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { ColorInfo, CreateSourceRequest } from '@tc/shared';
import { probeSource } from '../ffmpeg/probe.js';
import { hasCurves, suggest } from '../analysis/analyze.js';
import { startAnalyze } from '../jobs/pipelines.js';
import { queue } from '../jobs/queue.js';
import { dynamicThumb } from '../media/thumbnails.js';
import { bus } from '../store/bus.js';
import { findSourceByPath, getSource, putSource } from '../store/sources.js';

const MATRICES = ['bt709', 'smpte170m', 'bt470bg', 'bt2020nc'];
const TRANSFERS = ['bt709', 'smpte170m', 'smpte2084', 'arib-std-b67', 'bt2020-10'];
const PRIMARIES = ['bt709', 'smpte170m', 'bt470bg', 'bt2020'];

export async function sourcesRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateSourceRequest }>('/api/sources', async (req, reply) => {
    const { path: filePath } = req.body ?? {};
    if (!filePath || typeof filePath !== 'string') {
      return reply.code(400).send({ error: 'path is required' });
    }
    if (!fs.existsSync(filePath)) {
      return reply.code(400).send({ error: 'file does not exist' });
    }

    let source = findSourceByPath(filePath);
    if (!source) {
      try {
        source = await probeSource(filePath);
      } catch (err: any) {
        return reply.code(400).send({ error: `probe failed: ${err.message}` });
      }
      putSource(source);
    }
    return source;
  });

  app.get<{ Params: { id: string } }>('/api/sources/:id', async (req, reply) => {
    const source = getSource(req.params.id);
    if (!source) return reply.code(404).send({ error: 'source not found' });
    return source;
  });

  /** override colorimetry when the stream is untagged/mis-tagged */
  app.patch<{ Params: { id: string }; Body: Partial<ColorInfo> }>(
    '/api/sources/:id/color',
    async (req, reply) => {
      const source = getSource(req.params.id);
      if (!source) return reply.code(404).send({ error: 'source not found' });
      const b = req.body ?? {};
      if (b.range !== undefined && b.range !== 'tv' && b.range !== 'pc') {
        return reply.code(400).send({ error: 'range must be tv or pc' });
      }
      if (b.matrix !== undefined && !MATRICES.includes(b.matrix)) {
        return reply.code(400).send({ error: `matrix must be one of ${MATRICES.join(', ')}` });
      }
      if (b.transfer !== undefined && !TRANSFERS.includes(b.transfer)) {
        return reply.code(400).send({ error: `transfer must be one of ${TRANSFERS.join(', ')}` });
      }
      if (b.primaries !== undefined && !PRIMARIES.includes(b.primaries)) {
        return reply.code(400).send({ error: `primaries must be one of ${PRIMARIES.join(', ')}` });
      }
      source.color = {
        range: b.range ?? source.color.range,
        matrix: b.matrix ?? source.color.matrix,
        primaries: b.primaries ?? source.color.primaries,
        transfer: b.transfer ?? source.color.transfer,
        guessed: false,
      };
      bus.publish({ type: 'source.update', source });
      return source;
    },
  );

  /** start (or reuse) the interesting-segments analysis — user-triggered */
  app.post<{ Params: { id: string } }>('/api/sources/:id/analyze', async (req, reply) => {
    const source = getSource(req.params.id);
    if (!source) return reply.code(404).send({ error: 'source not found' });
    startAnalyze(source);
    return { status: hasCurves(source.id) ? 'ready' : 'running' };
  });

  /** ranked segment suggestions for a given clip length */
  app.get<{ Params: { id: string }; Querystring: { len?: string } }>(
    '/api/sources/:id/suggestions',
    async (req, reply) => {
      const source = getSource(req.params.id);
      if (!source) return reply.code(404).send({ error: 'source not found' });
      const len = Math.max(1, Number(req.query.len) || 10);
      const suggestions = suggest(source, len);
      if (suggestions) return { status: 'ready', suggestions };
      const running = queue.list().some(
        (j) => j.kind === 'analyze' && j.sourceId === source.id &&
          (j.status === 'queued' || j.status === 'running'),
      );
      return { status: running ? 'running' : 'none', suggestions: [] };
    },
  );

  /** on-demand thumbnail for the zoomable detail strip */
  app.get<{ Params: { id: string }; Querystring: { t?: string; precise?: string } }>(
    '/api/sources/:id/thumb',
    async (req, reply) => {
      const source = getSource(req.params.id);
      if (!source) return reply.code(404).send({ error: 'source not found' });
      const t = Number(req.query.t);
      if (!Number.isFinite(t) || t < 0) return reply.code(400).send({ error: 'bad t' });
      try {
        const file = await dynamicThumb(source, t, req.query.precise === '1');
        const buf = await fs.promises.readFile(file);
        return reply
          .type('image/jpeg')
          .header('cache-control', 'max-age=3600')
          .send(buf);
      } catch (err: any) {
        return reply.code(500).send({ error: `thumb failed: ${err.message}` });
      }
    },
  );
}
