import { useState } from 'react';
import { useStore } from '../store';
import { fmtBytes, fmtTime } from '../util/format';
import { GridPlayer } from './Compare/GridPlayer';
import { FrameCharts } from './Metrics/FrameCharts';
import { SummaryTable } from './Metrics/SummaryTable';
import { VariantForm } from './VariantForm';
import { VariantList } from './VariantList';

export function CompareView() {
  const session = useStore((s) => s.session)!;
  const setView = useStore((s) => s.setView);
  const [tab, setTab] = useState<'play' | 'metrics'>('play');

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
          <button className={tab === 'metrics' ? 'tab active' : 'tab'} onClick={() => setTab('metrics')}>
            Metrics
          </button>
        </div>
        {tab === 'play' ? (
          <>
            <GridPlayer />
            <SummaryTable />
          </>
        ) : (
          <>
            <SummaryTable />
            <FrameCharts />
          </>
        )}
      </main>
    </div>
  );
}
