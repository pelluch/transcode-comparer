import { useEffect, useRef, useState } from 'react';
import type { SourceInfo, SuggestedSegment, VmafModel } from '@tc/shared';
import { VMAF_MODELS, defaultVmafModel } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';
import { fmtBytes, fmtTime } from '../util/format';
import { Timeline, type Sel } from './Timeline';

export const REASON_COLORS: Record<SuggestedSegment['reason'], string> = {
  complexity: '#ff9f43',
  motion: '#4da3ff',
  dark: '#b07cf0',
};
const REASON_LABELS: Record<SuggestedSegment['reason'], string> = {
  complexity: 'high bitrate',
  motion: 'motion/cuts',
  dark: 'dark scene',
};

const SOFT_MAX_SEC = 60;

const MATRICES = ['bt709', 'smpte170m', 'bt470bg', 'bt2020nc'];
const TRANSFERS = ['bt709', 'smpte170m', 'smpte2084', 'arib-std-b67', 'bt2020-10'];
const PRIMARIES = ['bt709', 'smpte170m', 'bt470bg', 'bt2020'];

function ColorBadge({ source }: { source: SourceInfo }) {
  const setSource = useStore((s) => s.setSource);
  const [editing, setEditing] = useState(false);
  const [c, setC] = useState(source.color);

  const apply = async () => {
    try {
      const updated = await api.patchColor(source.id, c);
      setSource(updated);
      setEditing(false);
    } catch { /* leave editor open */ }
  };

  if (!editing) {
    return (
      <span
        className={`badge ${source.color.guessed ? 'info' : ''} clickable`}
        title={source.color.guessed
          ? 'The stream has no colorimetry tags; values guessed from resolution. Click to override.'
          : 'Colorimetry from stream tags. Click to override.'}
        onClick={() => { setC(source.color); setEditing(true); }}
      >
        {source.color.guessed ? 'color guessed: ' : ''}{source.color.matrix} · {source.color.range} ✎
      </span>
    );
  }
  return (
    <span className="color-editor">
      <select value={c.matrix} onChange={(e) => setC({ ...c, matrix: e.target.value })}>
        {MATRICES.map((m) => <option key={m}>{m}</option>)}
      </select>
      <select value={c.range} onChange={(e) => setC({ ...c, range: e.target.value as 'tv' | 'pc' })}>
        <option value="tv">tv (limited)</option>
        <option value="pc">pc (full)</option>
      </select>
      <select value={c.transfer} onChange={(e) => setC({ ...c, transfer: e.target.value })}>
        {TRANSFERS.map((t) => <option key={t}>{t}</option>)}
      </select>
      <select value={c.primaries} onChange={(e) => setC({ ...c, primaries: e.target.value })}>
        {PRIMARIES.map((p) => <option key={p}>{p}</option>)}
      </select>
      <button className="tiny" onClick={apply}>apply</button>
      <button className="ghost tiny" onClick={() => setEditing(false)}>cancel</button>
    </span>
  );
}

/** rough FFV1 mezzanine size: ~55% of raw yuv420 at the source bit depth */
function estimateMezzBytes(w: number, h: number, fps: number, dur: number, bitDepth: number) {
  const bytesPerPx = 1.5 * (bitDepth > 8 ? 2 : 1);
  return w * h * bytesPerPx * fps * dur * 0.55;
}

export function ClipView() {
  const source = useStore((s) => s.source)!;
  const session = useStore((s) => s.session);
  const setSession = useStore((s) => s.setSession);
  const setActiveSegment = useStore((s) => s.setActiveSegment);
  const setView = useStore((s) => s.setView);

  const [sel, setSel] = useState<Sel>({
    startSec: Math.min(10, source.durationSec / 4),
    durationSec: Math.min(10, source.durationSec / 2),
  });
  // free-typing mirrors of the selection; synced back unless being edited
  const [startStr, setStartStr] = useState(sel.startSec.toFixed(1));
  const [durStr, setDurStr] = useState(sel.durationSec.toFixed(1));
  const startFocused = useRef(false);
  const durFocused = useRef(false);
  useEffect(() => {
    if (!startFocused.current) setStartStr(sel.startSec.toFixed(1));
    if (!durFocused.current) setDurStr(sel.durationSec.toFixed(1));
  }, [sel]);
  const interlaced = source.fieldOrder !== 'progressive' && source.fieldOrder !== 'unknown';
  const isHdr = source.color.transfer === 'smpte2084' || source.color.transfer === 'arib-std-b67';
  const [deinterlace, setDeinterlace] = useState(interlaced);
  const [vmafModel, setVmafModel] = useState<VmafModel>(
    defaultVmafModel(source.width, source.height),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // assisted segment suggestions — user-triggered, analysis cached per source
  const [suggestions, setSuggestions] = useState<SuggestedSegment[]>([]);
  const [suggestState, setSuggestState] = useState<'idle' | 'analyzing' | 'ready'>('idle');
  // which suggestions are checked for bulk-add (by index); default all
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const jobs = useStore((s) => s.jobs);
  const analyzeJob = Object.values(jobs).find(
    (j) => j.kind === 'analyze' && j.sourceId === source.id,
  );

  const fetchSuggestions = async () => {
    try {
      const res = await api.suggestions(source.id, sel.durationSec);
      if (res.status === 'ready') {
        setSuggestions(res.suggestions);
        setPicked(new Set(res.suggestions.map((_, i) => i)));
        setSuggestState('ready');
      }
    } catch { /* ignore */ }
  };

  const togglePicked = (i: number) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });

  const requestSuggestions = async () => {
    setError(null);
    try {
      const res = await api.analyze(source.id);
      if (res.status === 'ready') await fetchSuggestions();
      else setSuggestState('analyzing');
    } catch (e: any) {
      setError(e.message);
    }
  };

  // analysis finished -> pull suggestions for the current clip length
  useEffect(() => {
    if (suggestState === 'analyzing' && analyzeJob?.status === 'done') void fetchSuggestions();
    if (suggestState === 'analyzing' && (analyzeJob?.status === 'failed' || analyzeJob?.status === 'canceled')) {
      setSuggestState('idle');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analyzeJob?.status, suggestState]);

  const [focusRequest, setFocusRequest] = useState<{ startSec: number; endSec: number; nonce: number }>();
  const pickSuggestion = (s: SuggestedSegment) => {
    setSel({ startSec: s.startSec, durationSec: s.durationSec });
    setFocusRequest({
      startSec: s.startSec,
      endSec: s.startSec + s.durationSec,
      nonce: (focusRequest?.nonce ?? 0) + 1,
    });
  };

  const mezzEst = estimateMezzBytes(
    source.width, source.height, source.fps, sel.durationSec, source.bitDepth,
  );


  // adding a segment to an existing session for THIS source is non-destructive;
  // otherwise (fresh source, or no session) start a new session
  const addToSession = session && session.source.id === source.id ? session : null;

  // a suggestion whose range already exists as a segment — skip it on bulk-add
  const alreadyAdded = (s: SuggestedSegment) =>
    !!addToSession?.segments.some(
      (seg) => Math.abs(seg.segment.startSec - s.startSec) < 0.05 &&
        Math.abs(seg.segment.durationSec - s.durationSec) < 0.05,
    );

  // suggestions checked for bulk-add, excluding ones already present as segments
  const pickCount = suggestions.filter((s, i) => picked.has(i) && !alreadyAdded(s)).length;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      if (addToSession) {
        const updated = await api.addSegment(addToSession.id, { ...sel, deinterlace });
        setSession(updated);
        setActiveSegment(updated.segments[updated.segments.length - 1]!.id);
      } else {
        const newSession = await api.createSession(source.id, { ...sel, deinterlace }, vmafModel);
        setSession(newSession);
      }
      setView('compare');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  // add every checked suggestion as its own segment in one go; when there is
  // no session yet the first checked one seeds a new session
  const addSelected = async () => {
    const chosen = suggestions.filter((s, i) => picked.has(i) && !alreadyAdded(s));
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      let sess = addToSession;
      let start = 0;
      if (!sess) {
        sess = await api.createSession(
          source.id,
          { startSec: chosen[0]!.startSec, durationSec: chosen[0]!.durationSec, deinterlace },
          vmafModel,
        );
        start = 1;
      }
      for (let i = start; i < chosen.length; i++) {
        sess = await api.addSegment(sess.id, {
          startSec: chosen[i]!.startSec, durationSec: chosen[i]!.durationSec, deinterlace,
        });
      }
      setSession(sess);
      setActiveSegment(sess.segments[0]!.id);
      setView('compare');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="clip-view">
      <div className="source-header">
        <div>
          <h2>{source.filename}</h2>
          <div className="source-meta">
            {source.codec} · {source.width}×{source.height} · {source.bitDepth}-bit ({source.pixFmt}) ·{' '}
            {source.fps.toFixed(3)} fps · {fmtTime(source.durationSec)} · {fmtBytes(source.sizeBytes)}
            {source.bitrateKbps ? ` · ${source.bitrateKbps} kbps` : ''}
          </div>
          <div className="badges">
            {source.isVfr && <span className="badge warn" title="Variable frame rate: the clip is normalized to constant frame rate for comparison">VFR → CFR</span>}
            {interlaced && <span className="badge warn">interlaced ({source.fieldOrder})</span>}
            {isHdr && (
              <span className="badge warn" title="HDR source: playback previews are tone-mapped to SDR; encodes and metrics use the original values">
                HDR ({source.color.transfer}) → SDR preview
              </span>
            )}
            <ColorBadge source={source} />
          </div>
        </div>
        <div className="inline">
          {session && (
            <button className="ghost" onClick={() => setView('compare')}>← back to comparison</button>
          )}
          <button className="ghost" onClick={() => setView('pick')}>change source</button>
        </div>
      </div>

      <div className="suggest-bar">
        <p className="hint">
          Top strip = whole file: drag the white box to move around. Bottom strip = zoomed view:
          drag to mark the clip, scroll to zoom.
        </p>
        <button
          className="ghost"
          disabled={suggestState === 'analyzing'}
          title="Analyze the file (bitrate, motion, dark scenes) and suggest hard-to-encode segments of the current clip length"
          onClick={requestSuggestions}
        >
          {suggestState === 'analyzing'
            ? 'analyzing… (see jobs)'
            : suggestState === 'ready'
              ? `↻ re-suggest (${Math.round(sel.durationSec)}s windows)`
              : '✨ suggest segments'}
        </button>
      </div>
      <Timeline
        key={source.id}
        source={source}
        sel={sel}
        onChange={setSel}
        suggestions={suggestions}
        onPickSuggestion={pickSuggestion}
        focusRequest={focusRequest}
      />
      {suggestions.length > 0 && (
        <div className="suggestion-panel">
          <div className="suggestion-chips">
            {suggestions.map((s, i) => {
              const dupe = alreadyAdded(s);
              const on = picked.has(i) && !dupe;
              return (
                <div
                  key={i}
                  className={dupe ? 'suggestion-chip dupe' : on ? 'suggestion-chip picked' : 'suggestion-chip'}
                  style={{ borderColor: REASON_COLORS[s.reason] }}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={dupe}
                    onChange={() => togglePicked(i)}
                    title={dupe ? 'already added as a segment' : 'include this segment when adding selected'}
                  />
                  <button
                    className="suggestion-chip-label"
                    title={`score ${(s.score * 100).toFixed(0)}% — click to preview on the timeline`}
                    onClick={() => pickSuggestion(s)}
                  >
                    <span className="dot" style={{ background: REASON_COLORS[s.reason] }} />
                    {REASON_LABELS[s.reason]} · {fmtTime(s.startSec)}
                    {dupe && <span className="muted"> · added</span>}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="suggestion-actions">
            <button
              className="ghost tiny"
              onClick={() => setPicked(new Set(suggestions.map((_, i) => i).filter((i) => !alreadyAdded(suggestions[i]!))))}
            >
              all
            </button>
            <button className="ghost tiny" onClick={() => setPicked(new Set())}>none</button>
            <button className="primary" disabled={busy || pickCount === 0} onClick={addSelected}>
              {busy
                ? 'adding…'
                : `${addToSession ? 'Add' : 'Start with'} ${pickCount} segment${pickCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      )}

      <div className="clip-controls">
        <label>
          start (s)
          <input
            type="text" inputMode="decimal"
            value={startStr}
            onFocus={() => { startFocused.current = true; }}
            onBlur={() => { startFocused.current = false; setStartStr(sel.startSec.toFixed(1)); }}
            onChange={(e) => {
              setStartStr(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && e.target.value.trim() !== '') {
                setSel({ ...sel, startSec: Math.max(0, n) });
              }
            }}
          />
        </label>
        <label>
          duration (s)
          <input
            type="text" inputMode="decimal"
            value={durStr}
            onFocus={() => { durFocused.current = true; }}
            onBlur={() => { durFocused.current = false; setDurStr(sel.durationSec.toFixed(1)); }}
            onChange={(e) => {
              setDurStr(e.target.value);
              const n = Number(e.target.value);
              if (Number.isFinite(n) && e.target.value.trim() !== '') {
                setSel({ ...sel, durationSec: Math.max(0.5, n) });
              }
            }}
          />
        </label>
        {interlaced && (
          <label className="check">
            <input
              type="checkbox"
              checked={deinterlace}
              onChange={(e) => setDeinterlace(e.target.checked)}
            />
            deinterlace (bwdif)
          </label>
        )}
        {!addToSession && (
          <label title="VMAF is trained per viewing setup; pick the model matching how this content is watched. Applies to every variant in the comparison.">
            VMAF model
            <select value={vmafModel} onChange={(e) => setVmafModel(e.target.value as VmafModel)}>
              {VMAF_MODELS.map((m) => (
                <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>
              ))}
            </select>
          </label>
        )}
        <span className="mono sel-times">
          {fmtTime(sel.startSec)} → {fmtTime(sel.startSec + sel.durationSec)}
        </span>
        <span className="muted">
          ≈ {Math.round(sel.durationSec * source.fps)} frames ·
          lossless intermediate ≈ {fmtBytes(mezzEst)}
        </span>
      </div>

      {sel.durationSec > SOFT_MAX_SEC && (
        <div className="warn-box">
          Clips over {SOFT_MAX_SEC}s make every encode and metrics pass slower — shorter clips
          keep iteration fast.
        </div>
      )}
      {error && <div className="error-box">{error}</div>}

      <button className="primary big" disabled={busy} onClick={create}>
        {addToSession
          ? (busy ? 'adding…' : `Add segment (encodes all ${session!.segments[0]?.variants.length ?? 0} variants)`)
          : (busy ? 'creating…' : 'Extract clip & start comparing')}
      </button>
    </div>
  );
}
