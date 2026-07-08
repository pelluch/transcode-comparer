import type { FastifyInstance } from 'fastify';
import type { AddSegmentRequest, CreateSessionRequest, CreateVariantRequest, Segment, SourceInfo } from '@tc/shared';
import { defaultVmafModel, getEncoder, isVmafModel } from '@tc/shared';
import { tokenizeArgs } from '../ffmpeg/args.js';
import {
  addSegment, addVariant, deleteSegment, deleteSession, deleteVariant, rerunAllMetrics, startSession,
} from '../jobs/pipelines.js';
import { getSource } from '../store/sources.js';
import { getSessionState, listSessionStates } from '../store/sessions.js';

/** hard guard; the UI warns at config.maxClipSec already */
const MAX_CLIP_SEC = 600;

/** Returns an error string if the segment is invalid for the source, else null. */
function validateSegment(
  segment: CreateSessionRequest['segment'] | undefined,
  source: SourceInfo,
): string | null {
  if (
    !segment ||
    !Number.isFinite(segment.startSec) || segment.startSec < 0 ||
    !Number.isFinite(segment.durationSec) || segment.durationSec <= 0
  ) {
    return 'invalid segment';
  }
  if (segment.durationSec > MAX_CLIP_SEC) return `clip too long (max ${MAX_CLIP_SEC}s)`;
  if (segment.startSec + segment.durationSec > source.durationSec + 0.5) {
    return 'segment extends past end of source';
  }
  return null;
}

const toSegment = (s: CreateSessionRequest['segment']): Segment => ({
  startSec: s.startSec,
  durationSec: s.durationSec,
  deinterlace: Boolean(s.deinterlace),
});

export async function sessionsRoutes(app: FastifyInstance) {
  app.post<{ Body: CreateSessionRequest }>('/api/sessions', async (req, reply) => {
    const { sourceId, segment, vmafModel } = req.body ?? {};
    const source = sourceId ? getSource(sourceId) : undefined;
    if (!source) return reply.code(404).send({ error: 'source not found' });
    if (vmafModel !== undefined && !isVmafModel(vmafModel)) {
      return reply.code(400).send({ error: 'invalid vmafModel' });
    }
    const segErr = validateSegment(segment, source);
    if (segErr) return reply.code(400).send({ error: segErr });
    const st = startSession(
      source,
      toSegment(segment!),
      vmafModel ?? defaultVmafModel(source.width, source.height),
    );
    return st.session;
  });

  app.post<{ Params: { id: string }; Body: AddSegmentRequest }>(
    '/api/sessions/:id/segments',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      const { segment } = req.body ?? {};
      const segErr = validateSegment(segment, st.session.source);
      if (segErr) return reply.code(400).send({ error: segErr });
      addSegment(st, toSegment(segment!));
      return st.session;
    },
  );

  app.delete<{ Params: { id: string; segId: string } }>(
    '/api/sessions/:id/segments/:segId',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      if (!deleteSegment(st, req.params.segId)) {
        return reply.code(400).send({ error: 'cannot delete (unknown segment or last remaining)' });
      }
      return { ok: true };
    },
  );

  app.get('/api/sessions', async () => listSessionStates().map((s) => s.session));

  app.get<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    const st = getSessionState(req.params.id);
    if (!st) return reply.code(404).send({ error: 'session not found' });
    return st.session;
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    if (!getSessionState(req.params.id)) {
      return reply.code(404).send({ error: 'session not found' });
    }
    deleteSession(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: CreateVariantRequest }>(
    '/api/sessions/:id/variants',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      const { label, params } = req.body ?? {};
      if (!params?.encoder) return reply.code(400).send({ error: 'params.encoder is required' });
      try {
        getEncoder(params.encoder);
      } catch (err: any) {
        return reply.code(400).send({ error: err.message });
      }
      try {
        tokenizeArgs(params.extraArgs ?? '');
      } catch (err: any) {
        return reply.code(400).send({ error: `extra args: ${err.message}` });
      }
      let variant;
      try {
        variant = addVariant(st, label, {
          encoder: params.encoder,
          quality: params.quality,
          preset: params.preset,
          pixFmt: params.pixFmt || undefined,
          extraArgs: params.extraArgs ?? '',
          ffmpegId: params.ffmpegId || undefined,
        });
      } catch (err: any) {
        return reply.code(400).send({ error: err.message });
      }
      return variant;
    },
  );

  app.patch<{ Params: { id: string }; Body: { vmafModel?: unknown } }>(
    '/api/sessions/:id/vmaf-model',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      const { vmafModel } = req.body ?? {};
      if (!isVmafModel(vmafModel)) {
        return reply.code(400).send({ error: 'invalid vmafModel' });
      }
      rerunAllMetrics(st, vmafModel);
      return st.session;
    },
  );

  app.delete<{ Params: { id: string; vid: string } }>(
    '/api/sessions/:id/variants/:vid',
    async (req, reply) => {
      const st = getSessionState(req.params.id);
      if (!st) return reply.code(404).send({ error: 'session not found' });
      if (!deleteVariant(st, req.params.vid)) {
        return reply.code(404).send({ error: 'variant not found' });
      }
      return { ok: true };
    },
  );
}
