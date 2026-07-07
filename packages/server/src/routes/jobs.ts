import type { FastifyInstance } from 'fastify';
import { queue } from '../jobs/queue.js';

export async function jobsRoutes(app: FastifyInstance) {
  app.get('/api/jobs', async () => queue.list());

  // also hit via navigator.sendBeacon on page unload — no body expected
  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (req, reply) => {
    const job = queue.get(req.params.id);
    if (!job) return reply.code(404).send({ error: 'job not found' });
    queue.cancel(req.params.id);
    return { ok: true };
  });
}
