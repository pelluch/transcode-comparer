import { useEffect } from 'react';
import { useStore } from '../store';
import { fmtBytes, fmtTime } from '../util/format';
import { GridPlayer } from './Compare/GridPlayer';
import { InspectView } from './Inspect/InspectView';
import { FrameCharts } from './Metrics/FrameCharts';
import { SummaryTable } from './Metrics/SummaryTable';
import { VariantForm } from './VariantForm';
import { VariantList } from './VariantList';

export function CompareView() {
  const session = useStore((s) => s.session)!;
  const setView = useStore((s) => s.setView);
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

  const seg = session.segment;

  return (
    <div className="compare-view">
      <aside className="sidebar">
        <div className="session-card">
          <strong>{session.source.filename}</strong>
          <div className="muted">
            clip {fmtTime(seg.startSec)} → {fmtTime(seg.startSec + seg.durationSec)} ·{' '}
            {session.frameCount} frames
          </div>
          <div className="muted">
            mezzanine: {session.mezzanine.status}
            {session.mezzanine.sizeBytes ? ` · ${fmtBytes(session.mezzanine.sizeBytes)}` : ''}
          </div>
          <button className="ghost" onClick={() => setView('clip')}>new clip…</button>
        </div>
        <VariantForm />
        <VariantList />
      </aside>

      <main className="compare-main">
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
