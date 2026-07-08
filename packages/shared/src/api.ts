import type { Job, Session, SourceInfo, SuggestedSegment, Variant } from './types.js';
import type { VmafModel } from './metrics.js';

export interface SuggestionsResponse {
  status: 'none' | 'running' | 'ready';
  suggestions: SuggestedSegment[];
}

/** Server-side directory listing for the source picker */
export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  sizeBytes: number | null;
  isVideo: boolean;
}

export interface FilesResponse {
  dir: string;
  parent: string | null;
  entries: FileEntry[];
}

export interface CreateSourceRequest {
  path: string;
}

export interface CreateSessionRequest {
  sourceId: string;
  segment: {
    startSec: number;
    durationSec: number;
    deinterlace: boolean;
  };
  /** omit to auto-pick from source resolution (see defaultVmafModel) */
  vmafModel?: VmafModel;
}

export interface AddSegmentRequest {
  segment: {
    startSec: number;
    durationSec: number;
    deinterlace: boolean;
  };
}

export interface CreateVariantRequest {
  label?: string;
  params: {
    encoder: string;
    quality?: number;
    preset?: string;
    pixFmt?: string;
    extraArgs: string;
    ffmpegId?: string;
  };
}

export interface AddFfmpegRequest {
  path: string;
  label?: string;
}

export interface SavePresetRequest {
  name: string;
  params: CreateVariantRequest['params'];
}

/** Encoder ids the user has hidden from the Add-variant picker */
export interface EncoderPrefs {
  disabled: string[];
}

/** Events streamed over the per-session SSE channel */
export type SseEvent =
  | { type: 'snapshot'; sessions: Session[]; sources: SourceInfo[]; jobs: Job[] }
  | { type: 'job.update'; job: Job }
  | { type: 'session.update'; session: Session }
  | { type: 'variant.update'; sessionId: string; segmentId: string; variant: Variant }
  | { type: 'source.update'; source: SourceInfo };

export interface ApiError {
  error: string;
}
