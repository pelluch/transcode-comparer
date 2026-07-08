import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Segment, SegmentEntry, Session, SourceInfo, Variant, VmafModel } from '@tc/shared';
import { sessionsDir } from '../config.js';

/** per-segment runtime state not carried on the wire Session */
export interface SegmentRuntime {
  /** job id of the mezzanine extraction — dependency of every variant chain */
  mezzJobId: string | null;
}

export interface SessionState {
  session: Session;
  dir: string;
  /** keyed by segment id */
  seg: Map<string, SegmentRuntime>;
}

const sessions = new Map<string, SessionState>();

function makeSegmentEntry(source: SourceInfo, segment: Segment): SegmentEntry {
  const fps = source.fps;
  return {
    id: crypto.randomUUID().slice(0, 8),
    segment,
    fps,
    frameCount: Math.round(segment.durationSec * fps),
    mezzanine: { status: 'queued' },
    sourceProxy: 'queued',
    variants: [],
  };
}

function makeSegmentDirs(dir: string, segId: string) {
  const base = path.join(dir, 'seg', segId);
  fs.mkdirSync(path.join(base, 'variants'), { recursive: true });
  fs.mkdirSync(path.join(base, 'proxy'), { recursive: true });
  fs.mkdirSync(path.join(base, 'metrics'), { recursive: true });
}

export function createSessionState(
  source: SourceInfo,
  segment: Segment,
  vmafModel: VmafModel,
): SessionState {
  const id = crypto.randomUUID().slice(0, 8);
  const dir = path.join(sessionsDir(), id);
  const first = makeSegmentEntry(source, segment);
  makeSegmentDirs(dir, first.id);

  const session: Session = {
    id,
    source,
    vmafModel,
    segments: [first],
    createdAt: Date.now(),
  };
  const state: SessionState = {
    session,
    dir,
    seg: new Map([[first.id, { mezzJobId: null }]]),
  };
  sessions.set(id, state);
  return state;
}

/** Append a new segment to an existing session and prepare its dirs. */
export function addSegmentState(st: SessionState, segment: Segment): SegmentEntry {
  const entry = makeSegmentEntry(st.session.source, segment);
  makeSegmentDirs(st.dir, entry.id);
  st.session.segments.push(entry);
  st.seg.set(entry.id, { mezzJobId: null });
  return entry;
}

export function removeSegmentState(st: SessionState, segId: string): boolean {
  const idx = st.session.segments.findIndex((s) => s.id === segId);
  if (idx === -1) return false;
  st.session.segments.splice(idx, 1);
  st.seg.delete(segId);
  fs.rmSync(path.join(st.dir, 'seg', segId), { recursive: true, force: true });
  return true;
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

export function getSegment(st: SessionState, segId: string): SegmentEntry | undefined {
  return st.session.segments.find((s) => s.id === segId);
}

export function getVariant(
  st: SessionState,
  segId: string,
  variantId: string,
): Variant | undefined {
  return getSegment(st, segId)?.variants.find((v) => v.id === variantId);
}

// --- path helpers (also define the /media URL layout) ---

export const segDir = (st: SessionState, segId: string) =>
  path.join(st.dir, 'seg', segId);
export const mezzPath = (st: SessionState, segId: string) =>
  path.join(segDir(st, segId), 'mezz.mkv');
export const variantPath = (st: SessionState, segId: string, vid: string) =>
  path.join(segDir(st, segId), 'variants', `${vid}.mkv`);
/** streamId is 'source' or a variant id */
export const proxyPath = (st: SessionState, segId: string, streamId: string) =>
  path.join(segDir(st, segId), 'proxy', `${streamId}.mp4`);
export const metricsDir = (st: SessionState, segId: string, vid: string) => {
  const d = path.join(segDir(st, segId), 'metrics', vid);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
