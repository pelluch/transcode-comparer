import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Segment, Session, SourceInfo, Variant, VmafModel } from '@tc/shared';
import { sessionsDir } from '../config.js';

export interface SessionState {
  session: Session;
  dir: string;
  /** job id of the mezzanine extraction — dependency of every variant chain */
  mezzJobId: string | null;
}

const sessions = new Map<string, SessionState>();

export function createSessionState(
  source: SourceInfo,
  segment: Segment,
  vmafModel: VmafModel,
): SessionState {
  const id = crypto.randomUUID().slice(0, 8);
  const dir = path.join(sessionsDir(), id);
  fs.mkdirSync(path.join(dir, 'variants'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'proxy'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'metrics'), { recursive: true });

  const fps = source.fps;
  const session: Session = {
    id,
    source,
    segment,
    fps,
    frameCount: Math.round(segment.durationSec * fps),
    vmafModel,
    mezzanine: { status: 'queued' },
    sourceProxy: 'queued',
    variants: [],
    createdAt: Date.now(),
  };
  const state: SessionState = { session, dir, mezzJobId: null };
  sessions.set(id, state);
  return state;
}

export function getSessionState(id: string): SessionState | undefined {
  return sessions.get(id);
}

export function listSessionStates(): SessionState[] {
  return [...sessions.values()];
}

export function removeSessionState(id: string) {
  const st = sessions.get(id);
  if (!st) return;
  sessions.delete(id);
  fs.rmSync(st.dir, { recursive: true, force: true });
}

export function getVariant(st: SessionState, variantId: string): Variant | undefined {
  return st.session.variants.find((v) => v.id === variantId);
}

// --- path helpers (also define the /media URL layout) ---

export const mezzPath = (st: SessionState) => path.join(st.dir, 'mezz.mkv');
export const variantPath = (st: SessionState, vid: string) =>
  path.join(st.dir, 'variants', `${vid}.mkv`);
/** streamId is 'source' or a variant id */
export const proxyPath = (st: SessionState, streamId: string) =>
  path.join(st.dir, 'proxy', `${streamId}.mp4`);
export const metricsDir = (st: SessionState, vid: string) => {
  const d = path.join(st.dir, 'metrics', vid);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
