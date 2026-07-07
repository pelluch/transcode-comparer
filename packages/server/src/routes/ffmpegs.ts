import type { FastifyInstance } from 'fastify';
import type { AddFfmpegRequest } from '@tc/shared';
import { addBuild, deleteBuild, listBuilds } from '../store/ffmpegs.js';

export async function ffmpegsRoutes(app: FastifyInstance) {
  app.get('/api/ffmpegs', async () => listBuilds());

  app.post<{ Body: AddFfmpegRequest }>('/api/ffmpegs', async (req, reply) => {
    const { path: binPath, label } = req.body ?? {};
    if (!binPath?.trim()) return reply.code(400).send({ error: 'path is required' });
    try {
      return await addBuild(binPath.trim(), label);
    } catch (err: any) {
      return reply.code(400).send({ error: err.message });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/ffmpegs/:id', async (req, reply) => {
    if (req.params.id === 'default') {
      return reply.code(400).send({ error: 'cannot remove the system ffmpeg' });
    }
    if (!deleteBuild(req.params.id)) {
      return reply.code(404).send({ error: 'build not found' });
    }
    return { ok: true };
  });
}
