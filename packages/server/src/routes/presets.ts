import type { FastifyInstance } from 'fastify';
import type { SavePresetRequest } from '@tc/shared';
import { getEncoder } from '@tc/shared';
import { deletePreset, listPresets, upsertPreset } from '../store/presets.js';

export async function presetsRoutes(app: FastifyInstance) {
  app.get('/api/presets', async () => listPresets());

  app.post<{ Body: SavePresetRequest }>('/api/presets', async (req, reply) => {
    const { name, params } = req.body ?? {};
    if (!name?.trim()) return reply.code(400).send({ error: 'name is required' });
    if (!params?.encoder) return reply.code(400).send({ error: 'params.encoder is required' });
    try {
      getEncoder(params.encoder);
    } catch (err: any) {
      return reply.code(400).send({ error: err.message });
    }
    return upsertPreset(name.trim(), {
      encoder: params.encoder,
      quality: params.quality,
      preset: params.preset,
      pixFmt: params.pixFmt || undefined,
      extraArgs: params.extraArgs ?? '',
      ffmpegId: params.ffmpegId || undefined,
    });
  });

  app.delete<{ Params: { id: string } }>('/api/presets/:id', async (req, reply) => {
    if (!deletePreset(req.params.id)) {
      return reply.code(404).send({ error: 'preset not found' });
    }
    return { ok: true };
  });
}
