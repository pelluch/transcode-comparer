import { useCallback, useEffect, useRef, useState } from 'react';
import { frameUrl } from '../../api/client';
import { useStore } from '../../store';
import { fmtTimecode } from '../../util/format';
import { diffHeatmap } from './diffManager';

type Mode = 'pixels' | 'diff' | 'wipe';

/** image coords -> canvas css coords; null means "fit to tile" */
interface Transform { scale: number; ox: number; oy: number }

interface LoadedFrame { img: HTMLImageElement; frame: number }

const imgCache = new Map<string, Promise<HTMLImageElement>>();
const IMG_CACHE_MAX = 300;

function loadImage(url: string): Promise<HTMLImageElement> {
  const hit = imgCache.get(url);
  if (hit) return hit;
  const p = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => { imgCache.delete(url); reject(new Error(`failed: ${url}`)); };
    img.src = url;
  });
  if (imgCache.size >= IMG_CACHE_MAX) {
    const first = imgCache.keys().next().value;
    if (first) imgCache.delete(first);
  }
  imgCache.set(url, p);
  return p;
}

interface TileProps {
  label: string;
  aspect: number;
  loaded: LoadedFrame | undefined;
  currentFrame: number;
  mode: Mode;
  isReference: boolean;
  diffCanvas: HTMLCanvasElement | null;
  overlay: LoadedFrame | undefined;
  wipe: number;
  transform: Transform | null;
  onTransform: (t: Transform | null) => void;
  onWipe: (w: number) => void;
}

function fitTransform(cssW: number, cssH: number, imgW: number, imgH: number): Transform {
  const scale = Math.min(cssW / imgW, cssH / imgH);
  return { scale, ox: (cssW - imgW * scale) / 2, oy: (cssH - imgH * scale) / 2 };
}

function InspectTile(p: TileProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const dragRef = useRef<{ kind: 'pan' | 'wipe'; lastX: number; lastY: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setSize({ w: el.clientWidth, h: el.clientHeight }),
    );
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const effective = useCallback((): Transform | null => {
    if (!p.loaded || size.w === 0) return null;
    return p.transform ?? fitTransform(size.w, size.h, p.loaded.img.naturalWidth, p.loaded.img.naturalHeight);
  }, [p.transform, p.loaded, size]);

  // draw
  useEffect(() => {
    const canvas = canvasRef.current;
    const t = effective();
    if (!canvas || size.w === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!p.loaded || !t) return;
    const img = p.loaded.img;
    ctx.setTransform(dpr * t.scale, 0, 0, dpr * t.scale, dpr * t.ox, dpr * t.oy);
    ctx.imageSmoothingEnabled = t.scale < 1;

    const showDiff = p.mode === 'diff' && !p.isReference;
    if (showDiff && p.diffCanvas) {
      ctx.drawImage(p.diffCanvas, 0, 0);
    } else {
      ctx.drawImage(img, 0, 0);
      if (p.mode === 'wipe' && !p.isReference && p.overlay) {
        const wipeX = p.wipe * img.naturalWidth;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, wipeX, img.naturalHeight);
        ctx.clip();
        ctx.drawImage(p.overlay.img, 0, 0);
        ctx.restore();
        // divider
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const dx = wipeX * t.scale + t.ox;
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fillRect(dx - 1, 0, 2, size.h);
      }
    }
  }, [p.loaded, p.diffCanvas, p.mode, p.overlay, p.wipe, p.transform, p.isReference, size, effective]);

  const onWheel = (e: React.WheelEvent) => {
    const t = effective();
    if (!t) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const factor = e.deltaY > 0 ? 1 / 1.3 : 1.3;
    const scale = Math.max(0.05, Math.min(40, t.scale * factor));
    p.onTransform({
      scale,
      ox: cx - (cx - t.ox) * (scale / t.scale),
      oy: cy - (cy - t.oy) * (scale / t.scale),
    });
  };

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const t = effective();
    if (!t || !p.loaded) return;
    const rect = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (p.mode === 'wipe' && !p.isReference) {
      const dividerX = p.wipe * p.loaded.img.naturalWidth * t.scale + t.ox;
      if (Math.abs(x - dividerX) < 10) {
        dragRef.current = { kind: 'wipe', lastX: e.clientX, lastY: e.clientY };
        return;
      }
    }
    dragRef.current = { kind: 'pan', lastX: e.clientX, lastY: e.clientY };
  };

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      const t = effective();
      if (!d || !t || !p.loaded) return;
      if (d.kind === 'pan') {
        p.onTransform({ ...t, ox: t.ox + (e.clientX - d.lastX), oy: t.oy + (e.clientY - d.lastY) });
        d.lastX = e.clientX;
        d.lastY = e.clientY;
      } else {
        const rect = canvasRef.current!.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const imgX = (x - t.ox) / t.scale;
        p.onWipe(Math.max(0, Math.min(1, imgX / p.loaded.img.naturalWidth)));
      }
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [effective, p]);

  const stale = p.loaded?.frame !== p.currentFrame;
  const waitingDiff = p.mode === 'diff' && !p.isReference && !p.diffCanvas;

  return (
    <div
      ref={wrapRef}
      className="inspect-tile"
      style={{ aspectRatio: `${p.aspect}` }}
      onWheel={onWheel}
      onMouseDown={onMouseDown}
    >
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%' }} />
      <span className="cell-label">
        {p.label}
        {p.mode === 'diff' && !p.isReference ? ' · Δ vs source' : ''}
        {p.mode === 'wipe' && !p.isReference ? ' · wipe (left = source)' : ''}
      </span>
      {(stale || waitingDiff || !p.loaded) && (
        <span className="tile-loading">{!p.loaded ? 'decoding…' : waitingDiff ? 'computing Δ…' : '…'}</span>
      )}
    </div>
  );
}

export function InspectView() {
  const session = useStore((s) => s.session)!;
  const frame = useStore((s) => s.frame);
  const seek = useStore((s) => s.seek);
  const solo = useStore((s) => s.inspectSolo);
  const setSolo = useStore((s) => s.setInspectSolo);

  const [mode, setMode] = useState<Mode>('pixels');
  const [amp, setAmp] = useState(8);
  const [wipe, setWipe] = useState(0.5);
  const [transform, setTransform] = useState<Transform | null>(null);
  const [loaded, setLoaded] = useState<Record<string, LoadedFrame>>({});
  const [diffs, setDiffs] = useState<Record<string, { canvas: HTMLCanvasElement; frame: number; amp: number }>>({});

  const readyVariants = session.variants.filter((v) => v.status.encode === 'done');
  const soloVariant = solo ? readyVariants.find((v) => v.id === solo) ?? null : null;
  const shownVariants = soloVariant ? [soloVariant] : readyVariants;
  // wipe reveals the source inside each variant tile — a separate source
  // tile is redundant there; solo pixel/diff shows source + the one variant
  const streams = [
    ...(mode === 'wipe' ? [] : [{ id: 'source', label: 'Source (mezzanine)' }]),
    ...shownVariants.map((v) => ({ id: v.id, label: v.label })),
  ];
  const streamIds = streams.map((s) => s.id).join(',');
  const aspect = session.source.width / session.source.height;

  // grid geometry: pick the column count that maximizes tile size within
  // the measured box, so tiles use vertical space instead of one long row
  const gridWrapRef = useRef<HTMLDivElement>(null);
  const [gridBox, setGridBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = gridWrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setGridBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setGridBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const GAP = 8;
  const n = Math.max(1, streams.length);
  let cols = 1;
  let tileW = 0;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const w = Math.min(
      (gridBox.w - GAP * (c - 1)) / c,
      ((gridBox.h - GAP * (rows - 1)) / rows) * aspect,
    );
    if (w > tileW) { tileW = w; cols = c; }
  }
  tileW = Math.max(120, Math.floor(tileW));

  // load current frame for every stream (keeping the previous image visible);
  // wipe needs the source image even without a source tile
  const loadIds = mode === 'wipe' ? ['source', ...streams.map((s) => s.id)] : streams.map((s) => s.id);
  useEffect(() => {
    let alive = true;
    for (const id of loadIds) {
      loadImage(frameUrl(session.id, id, frame))
        .then((img) => {
          if (alive) setLoaded((prev) => ({ ...prev, [id]: { img, frame } }));
        })
        .catch(() => { /* encode may still be settling; tile shows decoding… */ });
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, loadIds.join(','), session.id]);

  // once the current frame is fully in, prefetch neighbors so stepping is instant
  const allCurrent = loadIds.every((id) => loaded[id]?.frame === frame);
  useEffect(() => {
    if (!allCurrent) return;
    for (const d of [1, -1, 2, 3, 4, 5]) {
      const f = frame + d;
      if (f < 0 || f >= session.frameCount) continue;
      for (const id of loadIds) void loadImage(frameUrl(session.id, id, f)).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allCurrent, frame, loadIds.join(','), session.id]);

  // compute heatmaps when in diff mode
  useEffect(() => {
    if (mode !== 'diff') return;
    const src = loaded['source'];
    if (!src || src.frame !== frame) return;
    let alive = true;
    for (const s of streams) {
      if (s.id === 'source') continue;
      const lf = loaded[s.id];
      if (!lf || lf.frame !== frame) continue;
      const existing = diffs[s.id];
      if (existing && existing.frame === frame && existing.amp === amp) continue;
      diffHeatmap(`${session.id}:${s.id}:${frame}`, lf.img, src.img, amp)
        .then((canvas) => {
          if (alive) setDiffs((prev) => ({ ...prev, [s.id]: { canvas, frame, amp } }));
        })
        .catch(() => {});
    }
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, amp, loaded, frame, streamIds]);

  const step = (d: number) => seek(frame + d);

  return (
    <div className="inspect-view">
      <div className="inspect-controls">
        <div className="mode-group">
          {(['pixels', 'diff', 'wipe'] as Mode[]).map((m) => (
            <button key={m} className={mode === m ? 'tab active' : 'tab'} onClick={() => setMode(m)}>
              {m === 'pixels' ? 'Pixels' : m === 'diff' ? 'Δ heatmap' : 'Wipe'}
            </button>
          ))}
        </div>
        {readyVariants.length > 1 && (
          <div className="mode-group solo-group">
            <button className={!solo ? 'tab active' : 'tab'} onClick={() => setSolo(null)}>all</button>
            {readyVariants.map((v) => (
              <button
                key={v.id}
                className={solo === v.id ? 'tab active' : 'tab'}
                title={v.label}
                onClick={() => setSolo(solo === v.id ? null : v.id)}
              >
                {v.label.length > 22 ? `${v.label.slice(0, 20)}…` : v.label}
              </button>
            ))}
          </div>
        )}
        {mode === 'diff' && (
          <label className="amp-control">
            amplify ×{amp}
            <input type="range" min={1} max={32} value={amp} onChange={(e) => setAmp(Number(e.target.value))} />
          </label>
        )}
        <button className="ghost" onClick={() => setTransform(null)}>fit</button>
        <button className="ghost" onClick={() => setTransform({ scale: 1, ox: 0, oy: 0 })}>1:1</button>
        <span className="muted">{transform ? `${(transform.scale * 100).toFixed(0)}%` : 'fit'}</span>
        <span className="spacer" />
        <button className="ghost" onClick={() => step(-1)}>⋘</button>
        <button className="ghost" onClick={() => step(1)}>⋙</button>
        <input
          className="seek-bar"
          type="range"
          min={0}
          max={Math.max(0, session.frameCount - 1)}
          value={Math.min(frame, session.frameCount - 1)}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <span className="timecode mono">{fmtTimecode(frame, session.fps)}</span>
      </div>

      <div ref={gridWrapRef} className="inspect-grid-wrap">
        <div
          className="inspect-grid"
          style={{ gridTemplateColumns: `repeat(${cols}, ${tileW}px)`, gap: GAP }}
        >
        {streams.map((s) => (
          <InspectTile
            key={s.id}
            label={s.label}
            aspect={aspect}
            loaded={loaded[s.id]}
            currentFrame={frame}
            mode={mode}
            isReference={s.id === 'source'}
            diffCanvas={
              diffs[s.id] && diffs[s.id]!.frame === frame && diffs[s.id]!.amp === amp
                ? diffs[s.id]!.canvas
                : null
            }
            overlay={loaded['source']}
            wipe={wipe}
            transform={transform}
            onTransform={setTransform}
            onWipe={setWipe}
          />
        ))}
        </div>
      </div>
      <p className="hint">
        Ground truth: frames are decoded from the actual encoded files (not playback proxies).
        Scroll to zoom (synced across tiles), drag to pan, ←/→ to step frames.
        {mode === 'wipe' && ' Drag the white divider — left of it is the source.'}
      </p>
    </div>
  );
}
