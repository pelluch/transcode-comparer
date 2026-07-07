import { useEffect, useRef, useState } from 'react';
import type { SourceInfo } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';
import { fmtBytes, fmtTime } from '../util/format';
import { Timeline, type Sel } from './Timeline';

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mezzEst = estimateMezzBytes(
    source.width, source.height, source.fps, sel.durationSec, source.bitDepth,
  );


  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const newSession = await api.createSession(source.id, { ...sel, deinterlace });
      if (session) api.deleteSession(session.id).catch(() => {});
      setSession(newSession);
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

      <p className="hint">
        Top strip = whole file: drag the white box to move around. Bottom strip = zoomed view:
        drag to mark the clip, scroll to zoom.
      </p>
      <Timeline key={source.id} source={source} sel={sel} onChange={setSel} />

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
        {busy ? 'creating…' : 'Extract clip & start comparing'}
      </button>
    </div>
  );
}
