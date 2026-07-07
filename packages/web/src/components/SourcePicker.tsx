import { useEffect, useState } from 'react';
import type { FilesResponse } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';
import { fmtBytes } from '../util/format';

export function SourcePicker() {
  const [listing, setListing] = useState<FilesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState('');
  const setSource = useStore((s) => s.setSource);
  const setView = useStore((s) => s.setView);

  const browse = (dir?: string) => {
    api.files(dir).then(setListing).catch((e) => setError(e.message));
  };

  useEffect(() => {
    const last = localStorage.getItem('tc.lastDir') ?? undefined;
    browse(last);
  }, []);

  const openFile = async (path: string) => {
    setLoading(path);
    setError(null);
    try {
      const source = await api.createSource(path);
      if (listing) localStorage.setItem('tc.lastDir', listing.dir);
      setSource(source);
      setView('clip');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(null);
    }
  };

  const existingSource = useStore((s) => s.source);
  const session = useStore((s) => s.session);

  return (
    <div className="picker">
      <div className="picker-head">
        <h2>Pick a source video</h2>
        {existingSource && (
          <button
            className="ghost"
            onClick={() => setView(session ? 'compare' : 'clip')}
          >
            ← back to {session ? 'comparison' : existingSource.filename}
          </button>
        )}
      </div>
      <form
        className="picker-path"
        onSubmit={(e) => {
          e.preventDefault();
          if (pathInput.trim()) openFile(pathInput.trim());
        }}
      >
        <input
          placeholder="…or paste an absolute file path"
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
        />
        <button type="submit" disabled={!pathInput.trim()}>Open</button>
      </form>
      {error && <div className="error-box">{error}</div>}
      {listing && (
        <div className="file-list">
          <div className="file-list-header">
            <button
              disabled={!listing.parent}
              onClick={() => listing.parent && browse(listing.parent)}
            >
              ↑ up
            </button>
            <span className="dir-path">{listing.dir}</span>
          </div>
          {listing.entries.map((e) => (
            <div
              key={e.path}
              className={`file-row ${e.isDir ? 'is-dir' : 'is-video'}`}
              onClick={() => (e.isDir ? browse(e.path) : openFile(e.path))}
            >
              <span>{e.isDir ? '📁' : '🎞'} {e.name}</span>
              <span className="file-size">
                {loading === e.path ? 'probing…' : e.isDir ? '' : fmtBytes(e.sizeBytes)}
              </span>
            </div>
          ))}
          {listing.entries.length === 0 && <div className="file-row muted">no videos here</div>}
        </div>
      )}
    </div>
  );
}
