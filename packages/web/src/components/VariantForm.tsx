import { useEffect, useState } from 'react';
import { ENCODERS, getEncoder } from '@tc/shared';
import { api } from '../api/client';
import { useStore } from '../store';

export function VariantForm() {
  const session = useStore((s) => s.session)!;
  const presets = useStore((s) => s.presets);
  const setPresets = useStore((s) => s.setPresets);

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
  const [pixFmt, setPixFmt] = useState('');
  const [extraArgs, setExtraArgs] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listPresets().then(setPresets).catch(() => {});
  }, [setPresets]);

  const pickEncoder = (id: string) => {
    const e = getEncoder(id);
    setEncoder(id);
    setQualityStr(String(e.qualityDefault));
    setPreset(e.presetDefault);
    setPixFmt('');
  };

  const currentParams = () => ({
    encoder,
    quality: enc.qualityArgs ? quality : undefined,
    preset: enc.presetArgs ? preset : undefined,
    pixFmt: pixFmt || undefined,
    extraArgs,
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
        <label>encoder</label>
        <select value={encoder} onChange={(e) => pickEncoder(e.target.value)}>
          {ENCODERS.map((e) => (
            <option key={e.id} value={e.id}>{e.label}</option>
          ))}
        </select>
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
