import path from 'node:path';
import type { SourceInfo } from '@tc/shared';
import { sourcesDir } from '../config.js';

const sources = new Map<string, SourceInfo>();

export function putSource(s: SourceInfo) {
  sources.set(s.id, s);
}

export function getSource(id: string): SourceInfo | undefined {
  return sources.get(id);
}

export function findSourceByPath(p: string): SourceInfo | undefined {
  return [...sources.values()].find((s) => s.path === p);
}

export function sourceDir(id: string): string {
  return path.join(sourcesDir(), id);
}
