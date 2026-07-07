import type { FastifyInstance } from 'fastify';
import type { SseEvent } from '@tc/shared';
import { bus } from '../store/bus.js';
import { queue } from '../jobs/queue.js';
import { listSessionStates } from '../store/sessions.js';
import { getSource } from '../store/sources.js';

export async function eventsRoutes(app: FastifyInstance) {
  app.get('/api/events', (req, reply) => {
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.write(':ok\n\n');

    const send = (evt: SseEvent) => {
      reply.raw.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    // full state first so a (re)connecting client can rebuild
    const sessions = listSessionStates().map((s) => s.session);
    const sourceIds = new Set(sessions.map((s) => s.source.id));
    const sources = [...sourceIds].map((id) => getSource(id)).filter((s) => s !== undefined);
    send({ type: 'snapshot', sessions, sources, jobs: queue.list() });

    const onEvent = (evt: SseEvent) => send(evt);
    const onJob = (job: import('@tc/shared').Job) => send({ type: 'job.update', job });
    bus.on('event', onEvent);
    queue.on('job', onJob);

    const keepalive = setInterval(() => reply.raw.write(':ka\n\n'), 15000);

    req.raw.on('close', () => {
      clearInterval(keepalive);
      bus.off('event', onEvent);
      queue.off('job', onJob);
    });
  });
}
