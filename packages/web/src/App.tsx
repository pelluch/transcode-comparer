import { useEffect } from 'react';
import type { SseEvent } from '@tc/shared';
import { api } from './api/client';
import { useStore, type View } from './store';
import { ClipView } from './components/ClipView';
import { CompareView } from './components/CompareView';
import { JobsDrawer } from './components/JobsDrawer';
import { SourcePicker } from './components/SourcePicker';

export default function App() {
  const view = useStore((s) => s.view);
  const source = useStore((s) => s.source);
  const session = useStore((s) => s.session);
  const applyEvent = useStore((s) => s.applyEvent);

  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onmessage = (e) => {
      try {
        applyEvent(JSON.parse(e.data) as SseEvent);
      } catch { /* malformed frame */ }
    };
    return () => es.close();
  }, [applyEvent]);

  // hash routing: #pick / #clip / #compare. The hash drives the view;
  // invalid targets (e.g. #compare with no session) degrade gracefully.
  const hydrated = useStore((s) => s.hydrated);
  useEffect(() => {
    if (!hydrated) return;

    const resolve = () => {
      const st = useStore.getState();
      const h = window.location.hash.slice(1);
      const wanted: View =
        h === 'pick' || h === 'clip' || h === 'compare'
          ? h
          : st.session ? 'compare' : st.source ? 'clip' : 'pick';
      const valid: View =
        wanted === 'compare' && !st.session ? (st.source ? 'clip' : 'pick')
        : wanted === 'clip' && !st.source ? 'pick'
        : wanted;
      if (window.location.hash !== `#${valid}`) {
        window.location.replace(`#${valid}`);
      }
      if (st.view !== valid) useStore.setState({ view: valid });
    };

    resolve();
    window.addEventListener('hashchange', resolve);
    return () => window.removeEventListener('hashchange', resolve);
  }, [hydrated, session, source]);

  const startOver = async () => {
    const st = useStore.getState();
    if (st.session && !window.confirm('Discard the current clip session and all its encodes?')) {
      return;
    }
    if (st.session) {
      try { await api.deleteSession(st.session.id); } catch { /* already gone */ }
    }
    useStore.setState({ session: null, source: null });
    st.setView('pick');
  };

  return (
    <div className="app">
      <header className="topbar">
        <h1>transcode‑comparer</h1>
        {source && <span className="muted">{source.filename}</span>}
        <span className="topbar-spacer" />
        {(source || session) && (
          <button className="ghost tiny" onClick={startOver} title="Discard everything and go back to the picker">
            start over
          </button>
        )}
      </header>
      <div className="app-body">
        {view === 'pick' || !source ? (
          <SourcePicker />
        ) : view === 'clip' || !session ? (
          <ClipView />
        ) : (
          <CompareView />
        )}
      </div>
      <JobsDrawer />
    </div>
  );
}
