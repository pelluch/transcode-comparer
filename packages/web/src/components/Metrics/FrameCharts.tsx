import { useEffect, useRef, useState } from 'react';
import uPlot from 'uplot';
import { resolveSegment, useStore } from '../../store';
import { fmtMetric } from '../../util/format';

const METRICS = [
  { key: 'vmaf', label: 'VMAF' },
  { key: 'ssim', label: 'SSIM' },
  { key: 'psnrY', label: 'PSNR-Y' },
  { key: 'xpsnrY', label: 'XPSNR-Y' },
] as const;
type MetricKey = (typeof METRICS)[number]['key'];

export const SERIES_COLORS = [
  '#4da3ff', '#ff9f43', '#2ecc71', '#e74c3c', '#9b59b6', '#1abc9c', '#f1c40f', '#fd79a8',
];

export function FrameCharts() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const seek = useStore((s) => s.seek);
  const setPlaying = useStore((s) => s.setPlaying);
  const setCompareTab = useStore((s) => s.setCompareTab);
  const setInspectSolo = useStore((s) => s.setInspectSolo);
  const frame = useStore((s) => s.frame);

  const [metric, setMetric] = useState<MetricKey>('vmaf');
  const wrapRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const frameRef = useRef(frame);
  frameRef.current = frame;

  const seg = resolveSegment(session, activeSegmentId)!;
  const withMetrics = seg.variants.filter((v) => v.metrics?.perFrame[metric]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || withMetrics.length === 0) return;

    const x = Array.from({ length: seg.frameCount }, (_, i) => i);
    const data: uPlot.AlignedData = [
      x,
      ...withMetrics.map((v) => {
        const arr = v.metrics!.perFrame[metric]!;
        // JSON nulls (∞) stay null -> uPlot gap; that reads correctly as "off the chart"
        return x.map((i) => (arr[i] === undefined ? null : arr[i])) as (number | null)[];
      }),
    ];

    const playheadPlugin: uPlot.Plugin = {
      hooks: {
        draw: (u) => {
          const cx = u.valToPos(frameRef.current, 'x', true);
          const ctx = u.ctx;
          ctx.save();
          ctx.strokeStyle = 'rgba(255,255,255,0.65)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx, u.bbox.top);
          ctx.lineTo(cx, u.bbox.top + u.bbox.height);
          ctx.stroke();
          ctx.restore();
        },
      },
    };

    const opts: uPlot.Options = {
      width: el.clientWidth,
      height: 280,
      plugins: [playheadPlugin],
      cursor: { drag: { x: false, y: false } },
      legend: { live: true },
      scales: { x: { time: false } },
      axes: [
        { stroke: '#8b93a3', grid: { stroke: 'rgba(255,255,255,0.06)' }, label: 'frame' },
        { stroke: '#8b93a3', grid: { stroke: 'rgba(255,255,255,0.06)' } },
      ],
      series: [
        { label: 'frame' },
        ...withMetrics.map((v, i) => ({
          label: v.label,
          stroke: SERIES_COLORS[i % SERIES_COLORS.length],
          width: 1.5,
          points: { show: false },
          value: (_u: uPlot, raw: number | null) => fmtMetric(raw, metric === 'ssim' ? 4 : 2),
        })),
      ],
    };

    const u = new uPlot(opts, data, el);
    plotRef.current = u;

    const onClick = () => {
      const idx = u.cursor.idx;
      if (idx !== null && idx !== undefined) {
        setPlaying(false);
        seek(idx);
      }
    };
    u.over.addEventListener('click', onClick);

    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: 280 }));
    ro.observe(el);

    return () => {
      ro.disconnect();
      u.over.removeEventListener('click', onClick);
      u.destroy();
      plotRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metric, seg.id, seg.frameCount, withMetrics.map((v) => `${v.id}:${v.metrics ? 1 : 0}`).join(',')]);

  // move playhead without rebuilding the chart
  useEffect(() => {
    plotRef.current?.redraw(false, false);
  }, [frame]);

  const worst = (variantIdx: number) =>
    withMetrics[variantIdx]?.metrics?.worstFrames.find((w) => w.metric === metric)?.frames ?? [];

  return (
    <div className="frame-charts">
      <div className="metric-tabs">
        {METRICS.map((m) => (
          <button
            key={m.key}
            className={metric === m.key ? 'tab active' : 'tab'}
            onClick={() => setMetric(m.key)}
          >
            {m.label}
          </button>
        ))}
        <span className="hint">click a point to jump the players to that frame</span>
      </div>
      {withMetrics.length === 0 ? (
        <p className="muted">No metrics yet — they compute after each encode finishes.</p>
      ) : (
        <>
          <div ref={wrapRef} />
          <div className="worst-frames">
            {withMetrics.map((v, i) => (
              <div key={v.id} className="worst-row">
                <span className="dot" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                <span className="muted">worst {v.label}:</span>
                {worst(i).map((f) => (
                  <button
                    key={f}
                    className="ghost tiny mono"
                    title={`${metric} ${fmtMetric(v.metrics!.perFrame[metric]![f] ?? null)} — open in Inspect (soloed vs source)`}
                    onClick={() => {
                      setPlaying(false);
                      seek(f);
                      setInspectSolo(v.id);
                      setCompareTab('inspect');
                    }}
                  >
                    f{f}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
