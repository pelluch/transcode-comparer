import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { resolveSegment, useStore } from '../store';
import { fmtBytes, fmtTime } from '../util/format';
import { GridPlayer } from './Compare/GridPlayer';
import { InspectView } from './Inspect/InspectView';
import { FrameCharts } from './Metrics/FrameCharts';
import { SummaryTable } from './Metrics/SummaryTable';
import { VariantForm } from './VariantForm';
import { VariantList } from './VariantList';

/** Switch between the session's segments; add or remove them non-destructively. */
function SegmentBar() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const setActiveSegment = useStore((s) => s.setActiveSegment);
  const setView = useStore((s) => s.setView);
  const active = resolveSegment(session, activeSegmentId);
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (segId: string) => {
    if (session.segments.length <= 1) return;
    setBusy(segId);
    try {
      await api.deleteSegment(session.id, segId);
    } catch { /* SSE resyncs state */ } finally {
      setBusy(null);
    }
  };

  return (
    <div className="segment-bar" title="Press 1–9 to jump to a segment, or [ and ] to cycle">
      {session.segments.map((seg, i) => {
        const s = seg.segment;
        const isActive = seg.id === active?.id;
        return (
          <div
            key={seg.id}
            className={isActive ? 'segment-chip active' : 'segment-chip'}
            onClick={() => setActiveSegment(seg.id)}
            title={`${fmtTime(s.startSec)} → ${fmtTime(s.startSec + s.durationSec)}`}
          >
            <span className="segment-chip-label">
              Seg {i + 1}
              <span className="muted"> · {fmtTime(s.startSec)}–{fmtTime(s.startSec + s.durationSec)}</span>
            </span>
            {session.segments.length > 1 && (
              <button
                className="segment-chip-x"
                disabled={busy === seg.id}
                onClick={(e) => { e.stopPropagation(); void remove(seg.id); }}
                title="Remove this segment"
              >
                ✕
              </button>
            )}
          </div>
        );
      })}
      <button className="segment-chip add" onClick={() => setView('clip')}>+ add segment</button>
    </div>
  );
}

export function CompareView() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const tab = useStore((s) => s.compareTab);
  const setTab = useStore((s) => s.setCompareTab);

  // frame stepping works on every tab; space only where playback exists
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const type = (t as HTMLInputElement).type;
      const textEntry =
        t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable ||
        (t.tagName === 'INPUT' && type !== 'range' && type !== 'checkbox' && type !== 'button');
      if (textEntry) return;
      const st = useStore.getState();
      const segs = st.session?.segments ?? [];
      // number keys jump straight to a segment (1-based, matching the chips)
      if (/^[1-9]$/.test(e.key)) {
        const target = segs[Number(e.key) - 1];
        if (target && target.id !== st.activeSegmentId) {
          e.preventDefault();
          st.setActiveSegment(target.id);
        }
        return;
      }
      // [ and ] cycle segments — reaches the 10th and beyond, wraps around
      if ((e.key === '[' || e.key === ']') && segs.length > 1) {
        e.preventDefault();
        const cur = Math.max(0, segs.findIndex((sg) => sg.id === st.activeSegmentId));
        const n = segs.length;
        const nextIdx = e.key === ']' ? (cur + 1) % n : (cur - 1 + n) % n;
        st.setActiveSegment(segs[nextIdx]!.id);
        return;
      }
      if (e.code === 'Space' && st.compareTab === 'play') {
        e.preventDefault();
        st.setPlaying(!st.playing);
      } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        e.preventDefault();
        st.setPlaying(false);
        const d = (e.code === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1);
        st.seek(st.frame + d);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const seg = resolveSegment(session, activeSegmentId)!;
  const s = seg.segment;

  return (
    <div className="compare-view">
      <aside className="sidebar">
        <div className="session-card">
          <strong>{session.source.filename}</strong>
          <div className="muted">
            clip {fmtTime(s.startSec)} → {fmtTime(s.startSec + s.durationSec)} ·{' '}
            {seg.frameCount} frames
          </div>
          <div className="muted">
            mezzanine: {seg.mezzanine.status}
            {seg.mezzanine.sizeBytes ? ` · ${fmtBytes(seg.mezzanine.sizeBytes)}` : ''}
          </div>
        </div>
        <VariantForm />
        <VariantList />
      </aside>

      <main className="compare-main">
        <SegmentBar />
        <div className="main-tabs">
          <button className={tab === 'play' ? 'tab active' : 'tab'} onClick={() => setTab('play')}>
            Playback
          </button>
          <button className={tab === 'inspect' ? 'tab active' : 'tab'} onClick={() => setTab('inspect')}>
            Inspect
          </button>
          <button className={tab === 'metrics' ? 'tab active' : 'tab'} onClick={() => setTab('metrics')}>
            Metrics
          </button>
        </div>
        {tab === 'play' && (
          <>
            <GridPlayer />
            <SummaryTable />
          </>
        )}
        {tab === 'inspect' && <InspectView />}
        {tab === 'metrics' && (
          <>
            <SummaryTable />
            <FrameCharts />
          </>
        )}
      </main>
    </div>
  );
}
