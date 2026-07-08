import fs from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { getFrame } from '../media/framecache.js';
import { getSegment, getSessionState, getVariant } from '../store/sessions.js';

export async function framesRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string; segId: string; streamId: string; n: string } }>(
    '/api/sessions/:id/segments/:segId/frames/:streamId/:n.png',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      const seg = getSegment(st, req.params.segId);
      if (!seg) return reply.code(404).send({ error: 'segment not found' });

      const { streamId } = req.params;
      if (streamId === 'source') {
        if (seg.mezzanine.status !== 'done') {
          return reply.code(409).send({ error: 'mezzanine not ready' });
        }
      } else {
        const v = getVariant(st, seg.id, streamId);
        if (!v) return reply.code(404).send({ error: 'variant not found' });
        if (v.status.encode !== 'done') {
          return reply.code(409).send({ error: 'encode not finished' });
        }
      }

      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 0 || n >= seg.frameCount) {
        return reply.code(400).send({ error: 'frame out of range' });
      }

      try {
        const file = await getFrame(st, seg.id, streamId, n);
        const buf = await fs.promises.readFile(file);
        return reply
          .type('image/png')
          // frames are immutable within a session
          .header('cache-control', 'max-age=86400, immutable')
          .send(buf);
      } catch (err: any) {
        return reply.code(500).send({ error: `frame extraction failed: ${err.message}` });
      }
    },
  );
}
