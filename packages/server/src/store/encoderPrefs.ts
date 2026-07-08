import fs from 'node:fs';
import path from 'node:path';
import { ENCODERS } from '@tc/shared';
import { config } from '../config.js';

const prefsFile = () => path.join(config.configDir, 'encoder-prefs.json');

function load(): string[] {
  try {
    const data = JSON.parse(fs.readFileSync(prefsFile(), 'utf8'));
    if (Array.isArray(data?.disabled)) return data.disabled.filter((x: unknown) => typeof x === 'string');
    return [];
  } catch {
    return [];
  }
}

function save(disabled: string[]) {
  fs.mkdirSync(config.configDir, { recursive: true });
  const tmp = prefsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ disabled }, null, 2));
  fs.renameSync(tmp, prefsFile());
}

/** ids of encoders hidden from the picker; unknown ids are dropped */
export function getDisabledEncoders(): string[] {
  const known = new Set(ENCODERS.map((e) => e.id));
  return load().filter((id) => known.has(id));
}

/** replace the disabled set; only known encoder ids are kept */
export function setDisabledEncoders(ids: string[]): string[] {
  const known = new Set(ENCODERS.map((e) => e.id));
  const next = [...new Set(ids)].filter((id) => known.has(id));
  save(next);
  return next;
}
