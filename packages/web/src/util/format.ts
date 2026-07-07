export function fmtBytes(n: number | undefined | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
  return `${n} B`;
}

export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = (s % 60).toFixed(1).padStart(4, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export function fmtTimecode(frame: number, fps: number): string {
  return `${fmtTime(frame / fps)} · f${frame}`;
}

/** metric values arrive as null for Infinity (JSON) */
export function fmtMetric(v: number | null | undefined, digits = 2): string {
  if (v === undefined) return '—';
  if (v === null || v === Infinity) return '∞';
  if (Number.isNaN(v)) return '—';
  return v.toFixed(digits);
}
