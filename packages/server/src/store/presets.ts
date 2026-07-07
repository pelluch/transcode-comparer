import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Preset, VariantParams } from '@tc/shared';
import { config } from '../config.js';

const presetsFile = () => path.join(config.configDir, 'presets.json');

function load(): Preset[] {
  try {
    const raw = fs.readFileSync(presetsFile(), 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save(presets: Preset[]) {
  fs.mkdirSync(config.configDir, { recursive: true });
  const tmp = presetsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(presets, null, 2));
  fs.renameSync(tmp, presetsFile());
}

export function listPresets(): Preset[] {
  return load();
}

export function upsertPreset(name: string, params: VariantParams, id?: string): Preset {
  const presets = load();
  const existing = id
    ? presets.find((p) => p.id === id)
    : presets.find((p) => p.name === name);
  if (existing) {
    existing.name = name;
    existing.params = params;
    existing.updatedAt = Date.now();
    save(presets);
    return existing;
  }
  const preset: Preset = {
    id: crypto.randomUUID().slice(0, 8),
    name,
    params,
    updatedAt: Date.now(),
  };
  presets.push(preset);
  save(presets);
  return preset;
}

export function deletePreset(id: string): boolean {
  const presets = load();
  const next = presets.filter((p) => p.id !== id);
  if (next.length === presets.length) return false;
  save(next);
  return true;
}
