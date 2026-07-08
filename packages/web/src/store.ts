import { create } from 'zustand';
import type { Job, Preset, SegmentEntry, Session, SourceInfo, SseEvent } from '@tc/shared';

export type View = 'pick' | 'clip' | 'compare';

/** resolve the active segment, falling back to the first one */
export function resolveSegment(
  session: Session | null,
  activeSegmentId: string | null,
): SegmentEntry | null {
  if (!session || session.segments.length === 0) return null;
  return session.segments.find((s) => s.id === activeSegmentId) ?? session.segments[0]!;
}

interface TCState {
  source: SourceInfo | null;
  session: Session | null;
  /** which segment the compare view is showing (null = first) */
  activeSegmentId: string | null;
  jobs: Record<string, Job>;
  presets: Preset[];
  /** encoder ids the user has hidden from the Add-variant picker */
  disabledEncoders: string[];
  view: View;
  /** true once the first SSE snapshot arrived — gates hash-route resolution */
  hydrated: boolean;
  /** active tab inside the compare view */
  compareTab: 'play' | 'inspect' | 'metrics';
  /** variant id soloed in the inspect view (null = all variants) */
  inspectSolo: string | null;

  /** playback position shared by players, charts, and the stepper */
  frame: number;
  playing: boolean;
  /** bumped whenever something other than the player itself seeks */
  seekNonce: number;

  setSource: (s: SourceInfo | null) => void;
  setSession: (s: Session | null) => void;
  setActiveSegment: (id: string) => void;
  setView: (v: View) => void;
  setCompareTab: (t: 'play' | 'inspect' | 'metrics') => void;
  setInspectSolo: (id: string | null) => void;
  setPresets: (p: Preset[]) => void;
  setDisabledEncoders: (ids: string[]) => void;
  setPlaying: (p: boolean) => void;
  /** from the player's own clock — no nonce bump */
  reportFrame: (f: number) => void;
  /** external seek (charts, stepper, slider) — players follow */
  seek: (f: number) => void;
  applyEvent: (evt: SseEvent) => void;
}

export const useStore = create<TCState>((set, get) => ({
  source: null,
  session: null,
  activeSegmentId: null,
  jobs: {},
  presets: [],
  disabledEncoders: [],
  view: 'pick',
  hydrated: false,
  compareTab: 'play',
  inspectSolo: null,
  frame: 0,
  playing: false,
  seekNonce: 0,

  setSource: (source) => set({ source }),
  setSession: (session) =>
    set({ session, activeSegmentId: session?.segments[0]?.id ?? null }),
  setActiveSegment: (activeSegmentId) => set({ activeSegmentId, frame: 0, seekNonce: get().seekNonce + 1 }),
  setCompareTab: (compareTab) => set({ compareTab }),
  setInspectSolo: (inspectSolo) => set({ inspectSolo }),
  // the hash is the single source of truth for navigation history;
  // App's hashchange listener validates and applies it
  setView: (view) => {
    set({ view });
    if (window.location.hash !== `#${view}`) window.location.hash = view;
  },
  setPresets: (presets) => set({ presets }),
  setDisabledEncoders: (disabledEncoders) => set({ disabledEncoders }),
  setPlaying: (playing) => set({ playing }),
  reportFrame: (frame) => set({ frame }),
  seek: (f) =>
    set((st) => {
      const seg = resolveSegment(st.session, st.activeSegmentId);
      const max = seg ? seg.frameCount - 1 : Infinity;
      return { frame: Math.max(0, Math.min(max, Math.round(f))), seekNonce: st.seekNonce + 1 };
    }),

  applyEvent: (evt) => {
    const st = get();
    switch (evt.type) {
      case 'snapshot': {
        const jobs: Record<string, Job> = {};
        for (const j of evt.jobs) jobs[j.id] = j;
        set({ jobs, hydrated: true });
        // page reload while a session is live: adopt the latest one
        // (App's route resolution decides what view to show)
        if (!st.session && evt.sessions.length > 0) {
          const latest = [...evt.sessions].sort((a, b) => b.createdAt - a.createdAt)[0]!;
          set({ session: latest, source: latest.source, activeSegmentId: latest.segments[0]?.id ?? null });
        } else if (st.session && !evt.sessions.some((s) => s.id === st.session!.id)) {
          // server restarted and lost our session
          set({ session: null, activeSegmentId: null });
        }
        break;
      }
      case 'job.update':
        set({ jobs: { ...st.jobs, [evt.job.id]: evt.job } });
        break;
      case 'session.update':
        if (st.session?.id === evt.session.id) {
          // keep the active segment if it still exists, else fall back to first
          const stillThere = evt.session.segments.some((s) => s.id === st.activeSegmentId);
          set({
            session: evt.session,
            activeSegmentId: stillThere ? st.activeSegmentId : evt.session.segments[0]?.id ?? null,
          });
        }
        break;
      case 'variant.update':
        if (st.session?.id === evt.sessionId) {
          const segments = st.session.segments.map((seg) => {
            if (seg.id !== evt.segmentId) return seg;
            const variants = seg.variants.map((v) =>
              v.id === evt.variant.id ? evt.variant : v,
            );
            if (!variants.some((v) => v.id === evt.variant.id)) variants.push(evt.variant);
            return { ...seg, variants };
          });
          set({ session: { ...st.session, segments } });
        }
        break;
      case 'source.update':
        if (st.source?.id === evt.source.id) set({ source: { ...evt.source } });
        if (st.session?.source.id === evt.source.id) {
          set({ session: { ...st.session!, source: { ...evt.source } } });
        }
        break;
    }
  },
}));
