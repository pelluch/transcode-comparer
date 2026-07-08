import type {
  ColorInfo, CreateVariantRequest, EncoderPrefs, FfmpegBuild, FilesResponse, Preset, Session,
  SourceInfo, SuggestionsResponse, Variant, VmafModel,
} from '@tc/shared';

type SegmentBody = { startSec: number; durationSec: number; deinterlace: boolean };

async function j<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) msg = body.error;
    } catch { /* not json */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  files: (dir?: string) =>
    j<FilesResponse>(`/api/files${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`),

  createSource: (path: string) =>
    j<SourceInfo>('/api/sources', { method: 'POST', body: JSON.stringify({ path }) }),

  createSession: (
    sourceId: string,
    segment: SegmentBody,
    vmafModel?: VmafModel,
  ) =>
    j<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({ sourceId, segment, vmafModel }) }),

  deleteSession: (id: string) =>
    j<{ ok: true }>(`/api/sessions/${id}`, { method: 'DELETE' }),

  addSegment: (sessionId: string, segment: SegmentBody) =>
    j<Session>(`/api/sessions/${sessionId}/segments`, {
      method: 'POST', body: JSON.stringify({ segment }),
    }),

  deleteSegment: (sessionId: string, segId: string) =>
    j<{ ok: true }>(`/api/sessions/${sessionId}/segments/${segId}`, { method: 'DELETE' }),

  setVmafModel: (id: string, vmafModel: VmafModel) =>
    j<Session>(`/api/sessions/${id}/vmaf-model`, {
      method: 'PATCH', body: JSON.stringify({ vmafModel }),
    }),

  addVariant: (sessionId: string, body: CreateVariantRequest) =>
    j<Variant>(`/api/sessions/${sessionId}/variants`, { method: 'POST', body: JSON.stringify(body) }),

  deleteVariant: (sessionId: string, variantId: string) =>
    j<{ ok: true }>(`/api/sessions/${sessionId}/variants/${variantId}`, { method: 'DELETE' }),

  listPresets: () => j<Preset[]>('/api/presets'),

  savePreset: (name: string, params: CreateVariantRequest['params']) =>
    j<Preset>('/api/presets', { method: 'POST', body: JSON.stringify({ name, params }) }),

  deletePreset: (id: string) =>
    j<{ ok: true }>(`/api/presets/${id}`, { method: 'DELETE' }),

  patchColor: (sourceId: string, color: Partial<ColorInfo>) =>
    j<SourceInfo>(`/api/sources/${sourceId}/color`, { method: 'PATCH', body: JSON.stringify(color) }),

  analyze: (sourceId: string) =>
    j<{ status: string }>(`/api/sources/${sourceId}/analyze`, { method: 'POST' }),

  suggestions: (sourceId: string, lenSec: number) =>
    j<SuggestionsResponse>(`/api/sources/${sourceId}/suggestions?len=${Math.round(lenSec)}`),

  listFfmpegs: () => j<FfmpegBuild[]>('/api/ffmpegs'),

  addFfmpeg: (path: string, label?: string) =>
    j<FfmpegBuild>('/api/ffmpegs', { method: 'POST', body: JSON.stringify({ path, label }) }),

  deleteFfmpeg: (id: string) =>
    j<{ ok: true }>(`/api/ffmpegs/${id}`, { method: 'DELETE' }),

  getEncoderPrefs: () => j<EncoderPrefs>('/api/encoder-prefs'),

  setEncoderPrefs: (disabled: string[]) =>
    j<EncoderPrefs>('/api/encoder-prefs', { method: 'PUT', body: JSON.stringify({ disabled }) }),
};

export const proxyUrl = (sessionId: string, segId: string, streamId: string) =>
  `/media/sessions/${sessionId}/seg/${segId}/proxy/${streamId}.mp4`;

/** ground-truth PNG of frame n decoded from the real encoded file */
export const frameUrl = (sessionId: string, segId: string, streamId: string, n: number) =>
  `/api/sessions/${sessionId}/segments/${segId}/frames/${streamId}/${n}.png`;

export const dynThumbUrl = (sourceId: string, t: number, precise: boolean) =>
  `/api/sources/${sourceId}/thumb?t=${t.toFixed(3)}${precise ? '&precise=1' : ''}`;

export const cancelJob = (jobId: string) =>
  j<{ ok: true }>(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
