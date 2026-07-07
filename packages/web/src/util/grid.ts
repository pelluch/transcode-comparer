import { useEffect, useRef, useState } from 'react';
import type { SourceInfo } from '@tc/shared';

/** display aspect of the clip frames (rotation is baked into the mezzanine) */
export function displayAspect(source: SourceInfo): number {
  const rotated = Math.abs(source.rotation % 180) === 90;
  return rotated ? source.height / source.width : source.width / source.height;
}

export const GRID_GAP = 8;

/**
 * Measure a wrapper box and pick the column count that maximizes tile size
 * for `count` tiles of the given aspect — so tiles use the box's height
 * instead of shrinking into one long row.
 */
export function useFittedGrid(count: number, aspect: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const n = Math.max(1, count);
  let cols = 1;
  let tileW = 0;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const w = Math.min(
      (box.w - GRID_GAP * (c - 1)) / c,
      ((box.h - GRID_GAP * (rows - 1)) / rows) * aspect,
    );
    if (w > tileW) { tileW = w; cols = c; }
  }
  tileW = Math.max(120, Math.floor(tileW));

  return {
    ref,
    gridStyle: {
      display: 'grid',
      gridTemplateColumns: `repeat(${cols}, ${tileW}px)`,
      gap: GRID_GAP,
      justifyContent: 'center',
      alignContent: 'center',
      height: '100%',
    } as React.CSSProperties,
  };
}
