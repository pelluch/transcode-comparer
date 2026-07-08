import { useEffect, useState } from 'react';
import type { FfmpegBuild } from '@tc/shared';
import { ENCODERS, getEncoder } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';

export function VariantForm() {
  const session = useStore((s) => s.session)!;
  const presets = useStore((s) => s.presets);
  const setPresets = useStore((s) => s.setPresets);
  const disabledEncoders = useStore((s) => s.disabledEncoders);
  const setDisabledEncoders = useStore((s) => s.setDisabledEncoders);
  const [manageEncoders, setManageEncoders] = useState(false);

  const [builds, setBuilds] = useState<FfmpegBuild[]>([]);
  const [ffmpegId, setFfmpegId] = useState('default');
  const [addingBuild, setAddingBuild] = useState(false);
  const [buildPath, setBuildPath] = useState('');
  const [buildLabelInput, setBuildLabelInput] = useState('');

  const [encoder, setEncoder] = useState('libx265');
  const enc = getEncoder(encoder);
  // string state so the field can be emptied/retyped without React
  // fighting the cursor; clamped to a number on blur/use
  const [qualityStr, setQualityStr] = useState<string>(String(enc.qualityDefault));
  const [preset, setPreset] = useState<string>(enc.presetDefault);

  const clampQuality = (n: number) =>
    Math.max(enc.qualityRange[0], Math.min(enc.qualityRange[1], Math.round(n)));
  const quality = Number.isFinite(Number(qualityStr)) && qualityStr.trim() !== ''
    ? clampQuality(Number(qualityStr))
    : undefined;
  // default to 10-bit whenever the encoder supports it (NVENC uses p010le)
  const defaultPixFmt = (e: ReturnType<typeof getEncoder>) =>
    e.pixFmts.includes('yuv420p10le') ? 'yuv420p10le'
      : e.pixFmts.includes('p010le') ? 'p010le'
      : '';
  const [pixFmt, setPixFmt] = useState(defaultPixFmt(enc));
  const [extraArgs, setExtraArgs] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listPresets().then(setPresets).catch(() => {});
    api.listFfmpegs().then(setBuilds).catch(() => {});
    api.getEncoderPrefs().then((p) => setDisabledEncoders(p.disabled)).catch(() => {});
  }, [setPresets, setDisabledEncoders]);

  // keep the selected encoder in the list even when hidden, so the <select>
  // never shows a value that isn't among its options
  const visibleEncoders = ENCODERS.filter(
    (e) => !disabledEncoders.includes(e.id) || e.id === encoder,
  );

  const toggleEncoder = (id: string) => {
    const next = disabledEncoders.includes(id)
      ? disabledEncoders.filter((x) => x !== id)
      : [...disabledEncoders, id];
    setDisabledEncoders(next);
    api.setEncoderPrefs(next).then((p) => setDisabledEncoders(p.disabled)).catch(() => {});
    // if we just hid the encoder currently selected in the form, move the
    // selection to the first still-visible one
    if (id === encoder && next.includes(id)) {
      const firstVisible = ENCODERS.find((e) => !next.includes(e.id));
      if (firstVisible) pickEncoder(firstVisible.id);
    }
  };

  const selectedBuild = builds.find((b) => b.id === ffmpegId);
  const buildLacksEncoder =
    selectedBuild !== undefined &&
    !selectedBuild.missing &&
    selectedBuild.videoEncoders.length > 0 &&
    enc.codecArg !== null &&
    !selectedBuild.videoEncoders.includes(enc.codecArg);

  const submitBuild = async () => {
    if (!buildPath.trim()) return;
    setError(null);
    try {
      const b = await api.addFfmpeg(buildPath.trim(), buildLabelInput.trim() || undefined);
      setBuilds(await api.listFfmpegs());
      setFfmpegId(b.id);
      setAddingBuild(false);
      setBuildPath('');
      setBuildLabelInput('');
    } catch (e: any) {
      setError(`ffmpeg build: ${e.message}`);
    }
  };

  const removeBuild = async () => {
    if (!selectedBuild || selectedBuild.isDefault) return;
    try {
      await api.deleteFfmpeg(selectedBuild.id);
      setBuilds(await api.listFfmpegs());
      setFfmpegId('default');
    } catch (e: any) {
      setError(e.message);
    }
  };

  const pickEncoder = (id: string) => {
    const e = getEncoder(id);
    setEncoder(id);
    setQualityStr(String(e.qualityDefault));
    setPreset(e.presetDefault);
    setPixFmt(defaultPixFmt(e));
  };

  const currentParams = () => ({
    encoder,
    quality: enc.qualityArgs ? quality : undefined,
    preset: enc.presetArgs ? preset : undefined,
    pixFmt: pixFmt || undefined,
    extraArgs,
    ffmpegId: ffmpegId !== 'default' ? ffmpegId : undefined,
  });

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.addVariant(session.id, { label: label || undefined, params: currentParams() });
      setLabel('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const loadPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    const e = getEncoder(p.params.encoder);
    setEncoder(p.params.encoder);
    setQualityStr(String(p.params.quality ?? e.qualityDefault));
    setPreset(p.params.preset ?? e.presetDefault);
    setPixFmt(p.params.pixFmt ?? '');
    setExtraArgs(p.params.extraArgs);
    setFfmpegId(
      p.params.ffmpegId && builds.some((b) => b.id === p.params.ffmpegId)
        ? p.params.ffmpegId
        : 'default',
    );
  };

  const savePreset = async () => {
    const name = window.prompt('Preset name:');
    if (!name?.trim()) return;
    try {
      await api.savePreset(name.trim(), currentParams());
      setPresets(await api.listPresets());
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div className="variant-form">
      <h3>Add variant</h3>

      <div className="form-row">
        <label>preset store</label>
        <div className="inline">
          <select defaultValue="" onChange={(e) => { loadPreset(e.target.value); e.target.value = ''; }}>
            <option value="" disabled>load…</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <button className="ghost" onClick={savePreset} title="Save current form as a named preset">save</button>
        </div>
      </div>

      <div className="form-row">
        <label>ffmpeg build (encode only)</label>
        <div className="inline">
          <select
            value={ffmpegId}
            onChange={(e) => {
              if (e.target.value === '__add') setAddingBuild(true);
              else setFfmpegId(e.target.value);
            }}
            title={selectedBuild?.version ?? undefined}
          >
            {builds.map((b) => (
              <option key={b.id} value={b.id} disabled={b.missing}>
                {b.label}{b.missing ? ' (missing)' : ''}
              </option>
            ))}
            <option value="__add">+ add build…</option>
          </select>
          {selectedBuild && !selectedBuild.isDefault && (
            <button className="ghost tiny" title="remove this build from the list" onClick={removeBuild}>✕</button>
          )}
        </div>
        {selectedBuild?.version && (
          <span className="sub build-version">{selectedBuild.version}</span>
        )}
        {addingBuild && (
          <div className="add-build">
            <input
              className="mono"
              placeholder="/path/to/static/ffmpeg"
              value={buildPath}
              onChange={(e) => setBuildPath(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitBuild(); }}
            />
            <input
              placeholder="label (optional)"
              value={buildLabelInput}
              onChange={(e) => setBuildLabelInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitBuild(); }}
            />
            <div className="inline">
              <button className="tiny" onClick={submitBuild}>add</button>
              <button className="ghost tiny" onClick={() => setAddingBuild(false)}>cancel</button>
            </div>
          </div>
        )}
      </div>

      <div className="form-row">
        <label>
          encoder
          <button
            className="link tiny"
            title="Show or hide encoders in this list"
            onClick={() => setManageEncoders((v) => !v)}
          >
            {manageEncoders ? 'done' : 'manage…'}
          </button>
        </label>
        <select value={encoder} onChange={(e) => pickEncoder(e.target.value)}>
          {visibleEncoders.map((e) => (
            <option key={e.id} value={e.id}>{e.label}</option>
          ))}
        </select>
        {manageEncoders && (
          <div className="encoder-manage">
            {ENCODERS.map((e) => (
              <label key={e.id} className="check-row">
                <input
                  type="checkbox"
                  checked={!disabledEncoders.includes(e.id)}
                  onChange={() => toggleEncoder(e.id)}
                />
                {e.label}
              </label>
            ))}
            <span className="sub">Unchecked encoders are hidden from the list above.</span>
          </div>
        )}
        {buildLacksEncoder && (
          <div className="warn-box tiny">
            "{selectedBuild!.label}" has no {enc.codecArg} encoder — the encode will fail.
          </div>
        )}
      </div>

      {enc.qualityArgs && (
        <div className="form-row">
          <label>{enc.qualityLabel}</label>
          <div className="inline">
            <input
              type="range"
              min={enc.qualityRange[0]} max={enc.qualityRange[1]}
              value={quality ?? enc.qualityDefault}
              onChange={(e) => setQualityStr(e.target.value)}
            />
            <input
              type="text" inputMode="numeric" className="num"
              value={qualityStr}
              onChange={(e) => setQualityStr(e.target.value)}
              onBlur={() => setQualityStr(String(quality ?? enc.qualityDefault))}
            />
          </div>
        </div>
      )}

      {enc.presetArgs && (
        <div className="form-row">
          <label>{enc.presetLabel}</label>
          <select value={preset} onChange={(e) => setPreset(e.target.value)}>
            {enc.presets.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      )}

      {enc.pixFmts.length > 0 && (
        <div className="form-row">
          <label>pixel format</label>
          <select value={pixFmt} onChange={(e) => setPixFmt(e.target.value)}>
            <option value="">encoder default</option>
            {enc.pixFmts.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
      )}

      <div className="form-row">
        <label>extra ffmpeg args</label>
        <input
          className="mono"
          placeholder={encoder === 'custom'
            ? '-c:v hevc_nvenc -cq 24 -preset p6'
            : '-x265-params "aq-mode=3:psy-rd=2"'}
          value={extraArgs}
          onChange={(e) => setExtraArgs(e.target.value)}
        />
      </div>

      <div className="form-row">
        <label>label (optional)</label>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="auto" />
      </div>

      {error && <div className="error-box">{error}</div>}
      <button className="primary" disabled={busy} onClick={add}>
        Encode variant
      </button>
    </div>
  );
}
