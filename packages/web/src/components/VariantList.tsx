import { useState } from 'react';
import type { JobStatus, Variant } from '@tc/shared';
import { api } from '../api/client';
import { resolveSegment, useStore } from '../store';
import { fmtBytes, fmtMetric } from '../util/format';

function chip(label: string, status: JobStatus) {
  return <span className={`chip chip-${status}`} title={`${label}: ${status}`}>{label}</span>;
}

function VariantRow({ v }: { v: Variant }) {
  const session = useStore((s) => s.session)!;
  const [showCmd, setShowCmd] = useState(false);
  const [copied, setCopied] = useState(false);
  const vmaf = v.metrics?.summary.vmaf?.mean;

  const copyCmd = () => {
    if (!v.encodeCommand) return;
    navigator.clipboard.writeText(v.encodeCommand).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };

  return (
    <div className="variant-row">
      <div className="variant-row-head">
        <span className="variant-label" title={v.params.extraArgs || undefined}>{v.label}</span>
        <button
          className="ghost tiny"
          title="delete variant"
          onClick={() => api.deleteVariant(session.id, v.id).catch(() => {})}
        >
          ✕
        </button>
      </div>
      <div className="variant-row-body">
        {chip('enc', v.status.encode)}
        {chip('proxy', v.status.proxy)}
        {chip('metrics', v.status.metrics)}
        {v.fileSizeBytes !== undefined && (
          <span className="muted">{fmtBytes(v.fileSizeBytes)} · {v.bitrateKbps} kbps</span>
        )}
        {vmaf !== undefined && <span className="vmaf-chip">VMAF {fmtMetric(vmaf, 1)}</span>}
        {v.encodeCommand && (
          <button
            className="ghost tiny"
            title="show the exact encode command (replicable in a terminal)"
            onClick={() => setShowCmd(!showCmd)}
          >
            cmd
          </button>
        )}
      </div>
      {showCmd && v.encodeCommand && (
        <div className="cmd-box">
          <pre className="mono">{v.encodeCommand}</pre>
          <button className="ghost tiny" onClick={copyCmd}>{copied ? 'copied ✓' : 'copy'}</button>
        </div>
      )}
      {v.degraded && <div className="warn-box tiny">{v.degraded}</div>}
    </div>
  );
}

export function VariantList() {
  const session = useStore((s) => s.session)!;
  const activeSegmentId = useStore((s) => s.activeSegmentId);
  const seg = resolveSegment(session, activeSegmentId)!;
  if (seg.variants.length === 0) {
    return <p className="muted">No variants yet — add one above.</p>;
  }
  return (
    <div className="variant-list">
      {seg.variants.map((v) => <VariantRow key={v.id} v={v} />)}
    </div>
  );
}
