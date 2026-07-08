import { useState } from 'react';
import type { Job } from '@tc/shared';
import { useStore } from '../store';
import { fmtTime } from '../util/format';

const KIND_LABEL: Record<Job['kind'], string> = {
  analyze: 'analyze',
  mezzanine: 'extract clip',
  'source-proxy': 'source proxy',
  encode: 'encode',
  proxy: 'proxy',
  metrics: 'metrics',
};

function JobRow({ job }: { job: Job }) {
  const session = useStore((s) => s.session);
  const [showTail, setShowTail] = useState(false);
  // variants share the same id (and label) across segments, so the first match wins
  const variant = session?.segments
    .flatMap((s) => s.variants)
    .find((v) => v.id === job.variantId);
  // disambiguate the segment when there is more than one
  const segIdx = job.segmentId && session && session.segments.length > 1
    ? session.segments.findIndex((s) => s.id === job.segmentId)
    : -1;
  const segTag = segIdx >= 0 ? ` · seg ${segIdx + 1}` : '';
  const name = `${KIND_LABEL[job.kind]}${variant ? ` · ${variant.label}` : ''}${segTag}`;
  const p = job.progress;
  const pct = p && p.totalFrames > 0 ? Math.min(100, (p.frame / p.totalFrames) * 100) : null;

  return (
    <div className={`job-row job-${job.status}`}>
      <span className="job-name">{name}</span>
      <span className={`chip chip-${job.status}`}>{job.status}</span>
      {job.status === 'running' && p && (
        <>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${pct ?? 5}%` }} />
          </div>
          <span className="muted">
            {p.frame}{p.totalFrames ? `/${p.totalFrames}` : ''} · {p.fps.toFixed(0)} fps
            {p.etaSec !== null && ` · eta ${fmtTime(p.etaSec)}`}
          </span>
        </>
      )}
      {job.status === 'failed' && (
        <button className="ghost tiny" onClick={() => setShowTail(!showTail)}>
          {showTail ? 'hide' : 'show'} error
        </button>
      )}
      {showTail && job.status === 'failed' && (
        <pre className="error-tail">{(job.errorTail ?? [job.error]).slice(-12).join('\n')}</pre>
      )}
    </div>
  );
}

export function JobsDrawer() {
  const jobs = useStore((s) => s.jobs);
  const session = useStore((s) => s.session);
  const [open, setOpen] = useState(false);

  // strictly chronological, newest first
  const relevant = Object.values(jobs)
    .filter((j) => !session || !j.sessionId || j.sessionId === session.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  const active = relevant.filter((j) => j.status === 'running' || j.status === 'queued');
  const failed = relevant.filter((j) => j.status === 'failed');
  const shown = open ? relevant.slice(0, 30) : [...active, ...failed];

  if (relevant.length === 0) return null;

  return (
    <div className="jobs-drawer">
      <div className="jobs-header" onClick={() => setOpen(!open)}>
        <strong>jobs</strong>
        <span className="muted">
          {active.length} active{failed.length > 0 ? ` · ${failed.length} failed` : ''}
        </span>
        <span className="muted">{open ? '▾ hide finished' : '▸ show all'}</span>
      </div>
      <div className="jobs-body">
        {shown.map((j) => <JobRow key={j.id} job={j} />)}
        {shown.length === 0 && <span className="muted">idle</span>}
      </div>
    </div>
  );
}
