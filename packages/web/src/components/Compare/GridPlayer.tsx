import { useCallback, useEffect, useRef, useState } from 'react';
import { proxyUrl } from '../../api/client';
import { resolveSegment, useStore } from '../../store';
import { fmtTimecode } from '../../util/format';
import { displayAspect, useFittedGrid } from '../../util/grid';

interface Stream {
  id: string;
  label: string;
  ready: boolean;
  degraded?: string;
}

/**
 * N proxy videos playing in lockstep. One ready element acts as the clock;
 * a rAF loop nudges any follower whose currentTime drifts more than ~half a
 * frame. While paused, every element is set to the exact same quantized
 * frame midpoint, which is deterministic — that's the state used for
 * careful visual comparison.
 */
export function GridPlayer() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const playing = useStore((s) => s.playing);
  const setPlaying = useStore((s) => s.setPlaying);
  const frame = useStore((s) => s.frame);
  const seekNonce = useStore((s) => s.seekNonce);
  const reportFrame = useStore((s) => s.reportFrame);
  const seek = useStore((s) => s.seek);

  const seg = resolveSegment(session, activeSegmentId)!;
  const fps = seg.fps;
  const frameCount = seg.frameCount;
  const videosRef = useRef(new Map<string, HTMLVideoElement>());
  const rafRef = useRef(0);
  /** frame most recently *presented* by the master (rVFC) — what the user actually sees */
  const presentedRef = useRef<number | null>(null);

  const streams: Stream[] = [
    { id: 'source', label: 'Source (clip)', ready: seg.sourceProxy === 'done' },
    ...seg.variants.map((v) => ({
      id: v.id,
      label: v.label,
      ready: v.status.proxy === 'done',
      degraded: v.degraded,
    })),
  ];
  const readyIds = streams.filter((s) => s.ready).map((s) => s.id);

  const master = (): HTMLVideoElement | null => {
    for (const id of readyIds) {
      const el = videosRef.current.get(id);
      if (el && el.readyState >= 2) return el;
    }
    return null;
  };

  const timeForFrame = useCallback(
    (f: number) => (Math.max(0, Math.min(frameCount - 1, f)) + 0.5) / fps,
    [fps, frameCount],
  );

  const setAll = useCallback((t: number) => {
    for (const el of videosRef.current.values()) {
      try { el.currentTime = t; } catch { /* not loaded yet */ }
    }
  }, []);

  // external seeks (charts, slider, stepper, worst-frame chips)
  useEffect(() => {
    setAll(timeForFrame(useStore.getState().frame));
  }, [seekNonce, setAll, timeForFrame]);

  // the frame the user is looking at is the one rVFC reports as composited,
  // which can differ from currentTime by a frame — pause/stepping use this
  useEffect(() => {
    const m = master() as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
      cancelVideoFrameCallback?: (h: number) => void;
    }) | null;
    presentedRef.current = null;
    if (!m?.requestVideoFrameCallback) return;
    let handle = 0;
    let disposed = false;
    const cb = (_now: number, meta: { mediaTime: number }) => {
      if (disposed) return;
      presentedRef.current = Math.min(frameCount - 1, Math.floor(meta.mediaTime * fps + 1e-4));
      handle = m.requestVideoFrameCallback!(cb);
    };
    handle = m.requestVideoFrameCallback(cb);
    return () => {
      disposed = true;
      m.cancelVideoFrameCallback?.(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyIds.join(','), fps, frameCount]);

  // play/pause propagation
  useEffect(() => {
    const els = [...videosRef.current.values()];
    if (playing) {
      els.forEach((el) => { el.playbackRate = 1; void el.play().catch(() => {}); });
    } else {
      els.forEach((el) => { el.pause(); el.playbackRate = 1; });
      // snap to the frame that was actually on screen, at its midpoint, so
      // every tile shows the identical picture. A frame already queued in
      // the compositor can still present *after* pause(), so wait one rVFC
      // for the element to settle; fall back to the last tracked frame.
      const m = master() as (HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
        cancelVideoFrameCallback?: (h: number) => void;
      }) | null;
      if (m) {
        const snap = (f: number) => {
          const clamped = Math.max(0, Math.min(frameCount - 1, f));
          reportFrame(clamped);
          setAll(timeForFrame(clamped));
        };
        if (m.requestVideoFrameCallback) {
          let settled = false;
          const h = m.requestVideoFrameCallback((_now, meta) => {
            settled = true;
            if (!useStore.getState().playing) snap(Math.floor(meta.mediaTime * fps + 1e-4));
          });
          setTimeout(() => {
            if (!settled) {
              m.cancelVideoFrameCallback?.(h);
              if (!useStore.getState().playing) {
                snap(presentedRef.current ?? Math.floor(m.currentTime * fps));
              }
            }
          }, 120);
        } else {
          snap(presentedRef.current ?? Math.floor(m.currentTime * fps));
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // sync loop — vernier sync: followers are steered by nudging playbackRate
  // (invisible), never by seeking (visible stutter). Hard seeks only for
  // gross desync (buffering hiccup, loop wrap).
  useEffect(() => {
    const tick = () => {
      rafRef.current = requestAnimationFrame(tick);
      const m = master();
      if (!m) return;
      if (playing) {
        for (const el of videosRef.current.values()) {
          if (el === m) continue;
          const drift = el.currentTime - m.currentTime; // >0 = follower ahead
          if (Math.abs(drift) > 0.25) {
            el.currentTime = m.currentTime;
            el.playbackRate = m.playbackRate;
          } else if (Math.abs(drift) < 0.005) {
            if (el.playbackRate !== m.playbackRate) el.playbackRate = m.playbackRate;
          } else {
            el.playbackRate = m.playbackRate * Math.min(1.1, Math.max(0.9, 1 - drift * 0.5));
          }
        }
        reportFrame(presentedRef.current ?? Math.min(frameCount - 1, Math.floor(m.currentTime * fps)));
        if (m.ended) setPlaying(false);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, fps, frameCount, readyIds.join(',')]);

  // keyboard shortcuts live in CompareView (shared across tabs)

  const registerVideo = (id: string) => (el: HTMLVideoElement | null) => {
    if (el) videosRef.current.set(id, el);
    else videosRef.current.delete(id);
  };

  const aspect = displayAspect(session.source);
  const { ref: gridWrapRef, gridStyle } = useFittedGrid(streams.length, aspect);

  // user-resizable grid height (drag the handle under the grid); persisted
  const [gridH, setGridH] = useState<number | null>(() => {
    const v = Number(localStorage.getItem('tc.playerGridH'));
    return Number.isFinite(v) && v >= 160 ? v : null;
  });
  const resizeRef = useRef<{ startY: number; startH: number } | null>(null);
  const onHandleDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const h = gridWrapRef.current?.clientHeight ?? 400;
    resizeRef.current = { startY: e.clientY, startH: h };
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      const h = Math.max(160, Math.min(window.innerHeight - 160, r.startH + e.clientY - r.startY));
      setGridH(h);
    };
    const onUp = () => {
      if (resizeRef.current) {
        const h = gridWrapRef.current?.clientHeight;
        if (h) localStorage.setItem('tc.playerGridH', String(h));
      }
      resizeRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid-player">
      <div
        ref={gridWrapRef}
        className="player-grid-wrap"
        style={gridH !== null ? { height: gridH } : undefined}
      >
        <div style={gridStyle}>
          {streams.map((s) => (
            <div key={s.id} className="player-cell" style={{ aspectRatio: `${aspect}` }}>
              <span className="cell-label">
                {s.label}
                {s.degraded && <span title={s.degraded}> ⚠</span>}
              </span>
              {s.ready ? (
                <video
                  ref={registerVideo(s.id)}
                  src={proxyUrl(session.id, seg.id, s.id)}
                  muted
                  playsInline
                  preload="auto"
                  onClick={() => setPlaying(!playing)}
                  onLoadedData={(e) => {
                    // a proxy that finished mid-session joins at the current position
                    e.currentTarget.currentTime = timeForFrame(useStore.getState().frame);
                  }}
                />
              ) : (
                <div className="cell-pending">proxy encoding…</div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div
        className="grid-resize-handle"
        title="drag to resize the player area"
        onMouseDown={onHandleDown}
      />

      <div className="player-controls">
        <button className="primary" onClick={() => setPlaying(!playing)} disabled={readyIds.length === 0}>
          {playing ? '⏸' : '▶'}
        </button>
        <button className="ghost" title="step back (←)" onClick={() => { setPlaying(false); seek(frame - 1); }}>⋘</button>
        <button className="ghost" title="step forward (→)" onClick={() => { setPlaying(false); seek(frame + 1); }}>⋙</button>
        <input
          className="seek-bar"
          type="range"
          min={0}
          max={Math.max(0, frameCount - 1)}
          value={Math.min(frame, frameCount - 1)}
          onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }}
        />
        <span className="timecode mono">{fmtTimecode(frame, fps)}</span>
      </div>
      <p className="hint">
        Playback shows near-lossless H.264 proxies of each output. space = play/pause,
        ←/→ = frame step, shift = ×10.
      </p>
    </div>
  );
}
