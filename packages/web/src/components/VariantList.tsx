import type { JobStatus, Variant } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';
import { fmtBytes, fmtMetric } from '../util/format';

function chip(label: string, status: JobStatus) {
  return <span className={`chip chip-${status}`} title={`${label}: ${status}`}>{label}</span>;
}

function VariantRow({ v }: { v: Variant }) {
  const session = useStore((s) => s.session)!;
  const vmaf = v.metrics?.summary.vmaf?.mean;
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
      </div>
      {v.degraded && <div className="warn-box tiny">{v.degraded}</div>}
    </div>
  );
}

export function VariantList() {
  const session = useStore((s) => s.session)!;
  if (session.variants.length === 0) {
    return <p className="muted">No variants yet — add one above.</p>;
  }
  return (
    <div className="variant-list">
      {session.variants.map((v) => <VariantRow key={v.id} v={v} />)}
    </div>
  );
}
