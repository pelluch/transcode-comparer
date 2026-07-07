import { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceInfo, SuggestedSegment } from '@tc/shared';
import { dynThumbUrl } from '../api/client';
import { fmtTime } from '../util/format';

export interface Sel {
  startSec: number;
  durationSec: number;
}

const MARKER_COLORS: Record<SuggestedSegment['reason'], string> = {
  complexity: '#ff9f43',
  motion: '#4da3ff',
  dark: '#b07cf0',
};

interface Props {
  source: SourceInfo;
  sel: Sel;
  onChange: (sel: Sel) => void;
  suggestions?: SuggestedSegment[];
  onPickSuggestion?: (s: SuggestedSegment) => void;
  /** bump the nonce to zoom the detail view to the given range */
  focusRequest?: { startSec: number; endSec: number; nonce: number };
}

const OVERVIEW_H = 84;
const DETAIL_H = 200;
const MIN_VIEW_SEC = 2;
/** initial detail window: comfortable zoom around the default selection */
const INITIAL_VIEW_SEC = 60;

/** snap on-demand thumb timestamps to a nice grid so the server cache hits */
const STEPS = [0.5, 1, 2, 3, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
function niceStep(x: number): number {
  for (const s of STEPS) if (s >= x * 0.75) return s;
  return STEPS[STEPS.length - 1]!;
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/**
 * Two-strip clip selector. The overview always shows the whole file and
 * hosts the zoom window; the detail strip shows the zoomed range with
 * on-demand thumbnails, so multi-hour sources can be scrubbed down to
 * sub-second precision. Drag on the detail strip marks the segment;
 * wheel zooms; dragging on the overview moves the zoom window.
 */
export function Timeline({ source, sel, onChange, suggestions, onPickSuggestion, focusRequest }: Props) {
  const dur = source.durationSec;
  const [view, setView] = useState(() => {
    // start zoomed to a window around the default selection so the detail
    // strip and the overview pan-box are immediately useful on long files
    const len = Math.min(dur, Math.max(INITIAL_VIEW_SEC, sel.durationSec * 3));
    const center = sel.startSec + sel.durationSec / 2;
    let start = center - len / 2;
    start = Math.max(0, Math.min(dur - len, start));
    return { start, end: start + len };
  });
  const [hover, setHover] = useState<{ strip: 'ov' | 'dt'; sec: number } | null>(null);

  const ovRef = useRef<HTMLDivElement>(null);
  const dtRef = useRef<HTMLDivElement>(null);
  const ovW = useWidth(ovRef);
  const dtW = useWidth(dtRef);
  const dragRef = useRef<
    | { kind: 'window'; grabOffset: number }
    | { kind: 'win-l' }
    | { kind: 'win-r' }
    | { kind: 'select'; anchor: number; moved: boolean }
    | null
  >(null);
  const [ovCursor, setOvCursor] = useState('grab');

  const rotated = Math.abs(source.rotation % 180) === 90;
  const aspect = rotated
    ? source.height / source.width
    : source.width / source.height;

  const clampView = useCallback((start: number, end: number) => {
    const len = Math.max(MIN_VIEW_SEC, Math.min(dur, end - start));
    let s = start;
    if (s < 0) s = 0;
    if (s + len > dur) s = dur - len;
    return { start: s, end: s + len };
  }, [dur]);

  // ---- overview helpers ----
  const ovSec = useCallback((clientX: number) => {
    const rect = ovRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - rect.left) / rect.width) * dur));
  }, [dur]);

  // ---- detail helpers ----
  const viewLen = view.end - view.start;
  const dtSec = (clientX: number) => {
    const rect = dtRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur,
      view.start + ((clientX - rect.left) / rect.width) * viewLen));
  };
  const dtPx = (sec: number) => ((sec - view.start) / viewLen) * dtW;

  // ---- overview interactions: move or resize the zoom window ----
  const EDGE_PX = 7;
  /** below this true width the window is move-only (resize via wheel) */
  const WIN_MIN_PX = 16;
  /** rendered rect stays honest: true width, floored only for visibility */
  const ovWinRect = useCallback(() => {
    let x0 = (view.start / dur) * ovW;
    let x1 = (view.end / dur) * ovW;
    if (x1 - x0 < 3) {
      const c = (x0 + x1) / 2;
      x0 = c - 1.5;
      x1 = c + 1.5;
    }
    return { x0, x1 };
  }, [view, dur, ovW]);

  const ovHit = (clientX: number): 'win-l' | 'win-r' | 'window' | 'outside' => {
    if (viewLen >= dur - 0.01) return 'outside';
    const rect = ovRef.current!.getBoundingClientRect();
    const x = clientX - rect.left;
    const { x0, x1 } = ovWinRect();
    // when the true window is very narrow, 1px of mouse travel is many
    // seconds — edge-resizing is meaningless. The box only moves (with a
    // generous grab zone around it); width changes via wheel.
    const trueW = (viewLen / dur) * ovW;
    if (trueW < WIN_MIN_PX + 4) {
      const mid = (x0 + x1) / 2;
      return Math.abs(x - mid) <= Math.max(trueW / 2 + EDGE_PX, 12) ? 'window' : 'outside';
    }
    if (Math.abs(x - x0) <= EDGE_PX) return 'win-l';
    if (Math.abs(x - x1) <= EDGE_PX) return 'win-r';
    if (x > x0 && x < x1) return 'window';
    return 'outside';
  };

  const onOvDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const sec = ovSec(e.clientX);
    const hit = ovHit(e.clientX);
    if (hit === 'win-l' || hit === 'win-r') {
      dragRef.current = { kind: hit };
    } else if (hit === 'window') {
      // cursor can sit outside the true (sub-pixel) window when grabbing the
      // min-width rendered box — clamp so the window tracks the cursor sanely
      dragRef.current = { kind: 'window', grabOffset: Math.max(0, Math.min(viewLen, sec - view.start)) };
    } else {
      dragRef.current = { kind: 'window', grabOffset: viewLen / 2 };
      setView(clampView(sec - viewLen / 2, sec + viewLen / 2));
    }
  };

  // one drag-processing path, driven from a window-level listener so drags
  // keep working when the cursor leaves the strip (the old per-element
  // handler silently froze the drag outside the element)
  const handleDragMove = (clientX: number) => {
    const d = dragRef.current;
    if (!d) return false;
    if (d.kind === 'window') {
      const sec = ovSec(clientX);
      setView(clampView(sec - d.grabOffset, sec - d.grabOffset + viewLen));
    } else if (d.kind === 'win-l') {
      const sec = ovSec(clientX);
      const start = Math.max(0, Math.min(sec, view.end - MIN_VIEW_SEC));
      setView({ start, end: view.end });
    } else if (d.kind === 'win-r') {
      const sec = ovSec(clientX);
      const end = Math.min(dur, Math.max(sec, view.start + MIN_VIEW_SEC));
      setView({ start: view.start, end });
    } else if (d.kind === 'select') {
      const sec = dtSec(clientX);
      if (Math.abs(dtPx(sec) - dtPx(d.anchor)) > 3) d.moved = true;
      if (d.moved) {
        const start = Math.min(d.anchor, sec);
        const end = Math.max(d.anchor, sec);
        onChange({ startSec: start, durationSec: Math.max(0.2, end - start) });
      }
    }
    return true;
  };
  const dragMoveRef = useRef(handleDragMove);
  dragMoveRef.current = handleDragMove;

  useEffect(() => {
    const onMove = (e: MouseEvent) => dragMoveRef.current(e.clientX);
    window.addEventListener('mousemove', onMove);
    return () => window.removeEventListener('mousemove', onMove);
  }, []);

  const onOvMove = (e: React.MouseEvent) => {
    setHover({ strip: 'ov', sec: ovSec(e.clientX) });
    if (!dragRef.current) {
      const hit = ovHit(e.clientX);
      setOvCursor(hit === 'win-l' || hit === 'win-r' ? 'ew-resize' : hit === 'window' ? 'grab' : 'crosshair');
    }
  };

  // ---- detail interactions: select segment, wheel zoom ----
  const onDtDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = { kind: 'select', anchor: dtSec(e.clientX), moved: false };
  };

  const onDtMove = (e: React.MouseEvent) => {
    setHover({ strip: 'dt', sec: dtSec(e.clientX) });
  };

  const onDtWheel = (e: React.WheelEvent) => {
    const sec = dtSec(e.clientX);
    const factor = e.deltaY > 0 ? 1.3 : 1 / 1.3;
    const newLen = Math.max(MIN_VIEW_SEC, Math.min(dur, viewLen * factor));
    // keep the time under the cursor stationary
    const frac = (sec - view.start) / viewLen;
    setView(clampView(sec - frac * newLen, sec - frac * newLen + newLen));
  };

  // wheel on the overview resizes the window about its center
  const onOvWheel = (e: React.WheelEvent) => {
    const factor = e.deltaY > 0 ? 1.3 : 1 / 1.3;
    const newLen = Math.max(MIN_VIEW_SEC, Math.min(dur, viewLen * factor));
    const center = (view.start + view.end) / 2;
    setView(clampView(center - newLen / 2, center + newLen / 2));
  };

  const stopDrag = () => { dragRef.current = null; };
  useEffect(() => {
    window.addEventListener('mouseup', stopDrag);
    return () => window.removeEventListener('mouseup', stopDrag);
  }, []);

  const zoomToSelection = () => {
    const pad = Math.max(1, sel.durationSec * 0.5);
    setView(clampView(sel.startSec - pad, sel.startSec + sel.durationSec + pad));
  };

  // external focus (e.g. clicking a suggested segment) zooms the view there
  useEffect(() => {
    if (!focusRequest) return;
    const pad = Math.max(1, (focusRequest.endSec - focusRequest.startSec) * 0.5);
    setView(clampView(focusRequest.startSec - pad, focusRequest.endSec + pad));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce]);

  // ---- thumbnail slots (all on-demand, snapped to a grid for cache hits) ----
  const slotsFor = (stripW: number, stripH: number, rangeStart: number, rangeLen: number) => {
    // cap slot width so wide-aspect content still gets a dense strip;
    // object-fit: cover crops the sides, which is fine for scrubbing
    const slotW = Math.min(220, Math.max(90, stripH * aspect));
    const n = Math.max(1, Math.ceil(stripW / slotW));
    const step = niceStep(rangeLen / n);
    // at deep zoom a keyframe-only decode can be a whole GOP off the
    // requested time — pay for an exact decode so the strip doesn't lie
    const precise = step < 5;
    return Array.from({ length: n }, (_, i) => {
      const t = rangeStart + ((i + 0.5) / n) * rangeLen;
      const snapped = Math.max(0, Math.round(t / step) * step);
      return {
        x: (i / n) * stripW,
        w: stripW / n + 1,
        url: dynThumbUrl(source.id, snapped, precise),
      };
    });
  };

  const ovSlots = slotsFor(ovW, OVERVIEW_H, 0, dur);
  const dtSlots = slotsFor(dtW, DETAIL_H, view.start, viewLen);

  const selOvX0 = (sel.startSec / dur) * ovW;
  const selOvX1 = ((sel.startSec + sel.durationSec) / dur) * ovW;
  const { x0: winX0, x1: winX1 } = ovWinRect();
  const selDtX0 = dtPx(sel.startSec);
  const selDtX1 = dtPx(sel.startSec + sel.durationSec);

  return (
    <div className="timeline">
      {/* overview: whole file */}
      <div
        ref={ovRef}
        className="strip overview"
        style={{ height: OVERVIEW_H, cursor: ovCursor }}
        onMouseDown={onOvDown}
        onMouseMove={onOvMove}
        onMouseLeave={() => setHover(null)}
        onWheel={onOvWheel}
      >
        {ovSlots.map((s, i) => (
          <img key={i} src={s.url} style={{ left: s.x, width: s.w, height: OVERVIEW_H }} draggable={false} alt="" />
        ))}
        <div className="shade" style={{ left: 0, width: Math.max(0, selOvX0) }} />
        <div className="shade" style={{ left: selOvX1, width: Math.max(0, ovW - selOvX1) }} />
        <div className="sel-rect" style={{ left: selOvX0, width: Math.max(2, selOvX1 - selOvX0) }} />
        {viewLen < dur - 0.01 && (
          <div
            className={`win-rect${(viewLen / dur) * ovW < WIN_MIN_PX + 4 ? ' narrow' : ''}`}
            style={{ left: winX0, width: winX1 - winX0 }}
          />
        )}
        {(suggestions ?? []).map((s, i) => (
          <div
            key={i}
            className="suggest-marker"
            style={{
              left: (s.startSec / dur) * ovW,
              width: Math.max(4, (s.durationSec / dur) * ovW),
              background: MARKER_COLORS[s.reason],
            }}
            title={`${s.reason} · ${fmtTime(s.startSec)} — click to select`}
            onMouseDown={(e) => {
              e.stopPropagation();
              onPickSuggestion?.(s);
            }}
          />
        ))}
        {hover?.strip === 'ov' && (
          <div className="hover-line" style={{ left: (hover.sec / dur) * ovW }}>
            <span className="hover-tip">{fmtTime(hover.sec)}</span>
          </div>
        )}
      </div>

      {/* detail: zoomed range */}
      <div
        ref={dtRef}
        className="strip detail"
        style={{ height: DETAIL_H }}
        onMouseDown={onDtDown}
        onMouseMove={onDtMove}
        onMouseLeave={() => setHover(null)}
        onWheel={onDtWheel}
      >
        {dtSlots.map((s, i) => (
          <img key={`${s.url}-${i}`} src={s.url} style={{ left: s.x, width: s.w, height: DETAIL_H }} draggable={false} alt="" loading="lazy" />
        ))}
        <div className="shade" style={{ left: 0, width: Math.max(0, Math.min(dtW, selDtX0)) }} />
        <div className="shade" style={{ left: Math.max(0, selDtX1), width: Math.max(0, dtW - selDtX1) }} />
        {selDtX1 > 0 && selDtX0 < dtW && (
          <div className="sel-rect" style={{ left: Math.max(0, selDtX0), width: Math.max(2, Math.min(dtW, selDtX1) - Math.max(0, selDtX0)) }} />
        )}
        {hover?.strip === 'dt' && (
          <div className="hover-line" style={{ left: dtPx(hover.sec) }}>
            <span className="hover-tip">{fmtTime(hover.sec)}</span>
          </div>
        )}
      </div>

      <div className="timeline-scale">
        <span>{fmtTime(view.start)}</span>
        <span className="muted">
          view {fmtTime(viewLen)} — scroll either strip to zoom, drag the box above to pan ·{' '}
          <a onClick={zoomToSelection}>zoom to selection</a> ·{' '}
          <a onClick={() => setView({ start: 0, end: dur })}>whole file</a>
        </span>
        <span>{fmtTime(view.end)}</span>
      </div>
    </div>
  );
}
