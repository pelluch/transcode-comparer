import { useState } from 'react';
import type { PooledMetric, VmafModel } from '@tc/shared';
import { VMAF_MODELS } from '@tc/shared';
import { api } from '../../api/client';
import { resolveSegment, useStore } from '../../store';
import { fmtBytes, fmtMetric } from '../../util/format';

function cell(m: PooledMetric | undefined, digits = 2) {
  if (!m) return <td className="muted">—</td>;
  return (
    <td title={`min ${fmtMetric(m.min, digits)} · max ${fmtMetric(m.max, digits)}`}>
      {fmtMetric(m.mean, digits)}
      <span className="sub"> min {fmtMetric(m.min, digits)}</span>
    </td>
  );
}

export function SummaryTable() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const [busy, setBusy] = useState(false);
  const seg = resolveSegment(session, activeSegmentId)!;
  const vs = seg.variants;

  const changeModel = async (model: VmafModel) => {
    if (model === session.vmafModel) return;
    setBusy(true);
    try {
      await api.setVmafModel(session.id, model);
    } catch { /* SSE keeps the select in sync with server state */ } finally {
      setBusy(false);
    }
  };

  if (vs.length === 0) return null;

  const bestVmaf = Math.max(...vs.map((v) => v.metrics?.summary.vmaf?.mean ?? -1));
  const smallest = Math.min(...vs.map((v) => v.fileSizeBytes ?? Infinity));
  const srcKbps = session.source.bitrateKbps;

  return (
    <div className="summary-wrap">
      <div className="summary-toolbar">
        <label title="Switch the VMAF model and recompute metrics for every variant. Fixed per session so all variants stay comparable.">
          VMAF model
          <select
            value={session.vmafModel}
            disabled={busy}
            onChange={(e) => changeModel(e.target.value as VmafModel)}
          >
            {VMAF_MODELS.map((m) => (
              <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>
            ))}
          </select>
        </label>
        {busy && <span className="muted">recomputing…</span>}
      </div>
      <table className="summary-table">
        <thead>
          <tr>
            <th>variant</th>
            <th>size</th>
            <th>bitrate</th>
            <th title={`VMAF model: ${session.vmafModel}`}>VMAF</th>
            <th>SSIM</th>
            <th>PSNR-Y</th>
            <th>XPSNR-Y</th>
            <th>encode</th>
          </tr>
        </thead>
        <tbody>
          <tr className="source-row">
            <td>source{srcKbps ? ` (whole file avg)` : ''}</td>
            <td className="muted">—</td>
            <td>{srcKbps ? `${srcKbps} kbps` : '—'}</td>
            <td className="muted" colSpan={4}>reference</td>
            <td className="muted">—</td>
          </tr>
          {vs.map((v) => {
            const m = v.metrics?.summary;
            const isBest = m?.vmaf?.mean === bestVmaf && bestVmaf > 0;
            const isSmallest = v.fileSizeBytes === smallest && vs.length > 1;
            return (
              <tr key={v.id}>
                <td>
                  {v.label}
                  {v.degraded && <span title={v.degraded}> ⚠</span>}
                </td>
                <td className={isSmallest ? 'best' : ''}>{fmtBytes(v.fileSizeBytes)}</td>
                <td>
                  {v.bitrateKbps ? `${v.bitrateKbps} kbps` : '—'}
                  {v.bitrateKbps && srcKbps ? (
                    <span className="sub"> {Math.round((v.bitrateKbps / srcKbps) * 100)}%</span>
                  ) : null}
                </td>
                {m ? (
                  <>
                    <td className={isBest ? 'best' : ''} title={`min ${fmtMetric(m.vmaf?.min)} · harmonic ${fmtMetric(m.vmaf?.harmonicMean)}`}>
                      {fmtMetric(m.vmaf?.mean)}
                      <span className="sub"> min {fmtMetric(m.vmaf?.min, 1)}</span>
                    </td>
                    {cell(m.ssim, 4)}
                    {cell(m.psnrY)}
                    {cell(m.xpsnrY)}
                  </>
                ) : (
                  <td className="muted" colSpan={4}>
                    {v.status.metrics === 'running' ? 'computing…' : v.status.metrics}
                  </td>
                )}
                <td className="muted">
                  {v.encodeWallSec !== undefined
                    ? `${v.encodeWallSec.toFixed(1)}s (${(seg.frameCount / v.encodeWallSec).toFixed(0)} fps)`
                    : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
