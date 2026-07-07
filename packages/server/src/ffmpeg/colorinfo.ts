import type { ColorInfo } from '@tc/shared';

interface ProbedColorFields {
  color_range?: string;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
}

/**
 * Build a ColorInfo from ffprobe stream fields, guessing untagged values
 * by resolution (>= 720p -> bt709, SD -> smpte170m). The guess is surfaced
 * in the UI and overridable at the session level.
 */
export function colorInfoFromProbe(s: ProbedColorFields, height: number): ColorInfo {
  const hd = height >= 600;
  const def = hd ? 'bt709' : 'smpte170m';
  const defPrimaries = hd ? 'bt709' : 'smpte170m';
  const defTransfer = hd ? 'bt709' : 'smpte170m';

  const known = (v: string | undefined) => v !== undefined && v !== 'unknown' && v !== '';
  let guessed = false;

  let range: 'tv' | 'pc';
  if (s.color_range === 'pc' || s.color_range === 'jpeg' || s.color_range === 'full') {
    range = 'pc';
  } else if (s.color_range === 'tv' || s.color_range === 'mpeg' || s.color_range === 'limited') {
    range = 'tv';
  } else {
    range = 'tv';
    guessed = true;
  }

  let matrix: string;
  if (known(s.color_space)) {
    matrix = s.color_space!;
  } else {
    matrix = def;
    guessed = true;
  }

  let primaries: string;
  if (known(s.color_primaries)) {
    primaries = s.color_primaries!;
  } else {
    primaries = defPrimaries;
    guessed = true;
  }

  let transfer: string;
  if (known(s.color_transfer)) {
    transfer = s.color_transfer!;
  } else {
    transfer = defTransfer;
    guessed = true;
  }

  return { range, matrix, primaries, transfer, guessed };
}

/** Output metadata tags: passed on every encode so files are correctly flagged. */
export function colorMetadataArgs(c: ColorInfo): string[] {
  return [
    '-color_range', c.range,
    '-colorspace', c.matrix,
    '-color_primaries', c.primaries,
    '-color_trc', c.transfer,
  ];
}

/** setparams filter string: stamps colorimetry onto frames inside a filter chain. */
export function setparamsFilter(c: ColorInfo): string {
  return `setparams=range=${c.range}:colorspace=${c.matrix}:color_primaries=${c.primaries}:color_trc=${c.transfer}`;
}

/** PQ or HLG transfer — display proxies must tone-map to SDR */
export function isHdr(c: ColorInfo): boolean {
  return c.transfer === 'smpte2084' || c.transfer === 'arib-std-b67';
}
