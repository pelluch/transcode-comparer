/**
 * Per-encoder capability table driving both the VariantForm UI and the
 * server-side argv builders. Quality/preset knobs map to different flags
 * per encoder; anything not covered here goes in extraArgs.
 */

export interface EncoderCaps {
  id: string;
  label: string;
  /** ffmpeg -c:v value; null for 'custom' (user supplies -c:v in extraArgs) */
  codecArg: string | null;
  /** render the quality knob as argv, or null if unsupported */
  qualityArgs: ((q: number) => string[]) | null;
  qualityLabel: string;
  qualityRange: [number, number];
  qualityDefault: number;
  /** render the preset knob as argv, or null if unsupported */
  presetArgs: ((p: string) => string[]) | null;
  presetLabel: string;
  presets: string[];
  presetDefault: string;
  /** pix_fmts to offer in the UI (encoder accepts more; extraArgs can override) */
  pixFmts: string[];
}

const X26X_PRESETS = [
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast',
  'medium', 'slow', 'slower', 'veryslow', 'placebo',
];

const range = (a: number, b: number) =>
  Array.from({ length: b - a + 1 }, (_, i) => String(a + i));

export const ENCODERS: EncoderCaps[] = [
  {
    id: 'libx265',
    label: 'x265 (HEVC)',
    codecArg: 'libx265',
    qualityArgs: (q) => ['-crf', String(q)],
    qualityLabel: 'CRF',
    qualityRange: [0, 51],
    qualityDefault: 22,
    presetArgs: (p) => ['-preset', p],
    presetLabel: 'Preset',
    presets: X26X_PRESETS,
    presetDefault: 'medium',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'libsvtav1',
    label: 'SVT-AV1',
    codecArg: 'libsvtav1',
    qualityArgs: (q) => ['-crf', String(q)],
    qualityLabel: 'CRF',
    qualityRange: [0, 63],
    qualityDefault: 30,
    presetArgs: (p) => ['-preset', p],
    presetLabel: 'Preset (0=slowest)',
    presets: range(0, 13),
    presetDefault: '6',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'libaom-av1',
    label: 'libaom AV1',
    codecArg: 'libaom-av1',
    // libaom needs -b:v 0 for constant-quality mode
    qualityArgs: (q) => ['-crf', String(q), '-b:v', '0'],
    qualityLabel: 'CRF',
    qualityRange: [0, 63],
    qualityDefault: 30,
    presetArgs: (p) => ['-cpu-used', p],
    presetLabel: 'cpu-used (0=slowest)',
    presets: range(0, 8),
    presetDefault: '4',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'librav1e',
    label: 'rav1e (AV1)',
    codecArg: 'librav1e',
    qualityArgs: (q) => ['-qp', String(q)],
    qualityLabel: 'QP',
    qualityRange: [0, 255],
    qualityDefault: 100,
    presetArgs: (p) => ['-speed', p],
    presetLabel: 'Speed (0=slowest)',
    presets: range(0, 10),
    presetDefault: '6',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'libx264',
    label: 'x264 (H.264)',
    codecArg: 'libx264',
    qualityArgs: (q) => ['-crf', String(q)],
    qualityLabel: 'CRF',
    qualityRange: [0, 51],
    qualityDefault: 20,
    presetArgs: (p) => ['-preset', p],
    presetLabel: 'Preset',
    presets: X26X_PRESETS,
    presetDefault: 'medium',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'libvpx-vp9',
    label: 'VP9',
    codecArg: 'libvpx-vp9',
    qualityArgs: (q) => ['-crf', String(q), '-b:v', '0'],
    qualityLabel: 'CRF',
    qualityRange: [0, 63],
    qualityDefault: 31,
    presetArgs: (p) => ['-cpu-used', p, '-deadline', 'good'],
    presetLabel: 'cpu-used (0=slowest)',
    presets: range(0, 5),
    presetDefault: '2',
    pixFmts: ['yuv420p', 'yuv420p10le'],
  },
  {
    id: 'custom',
    label: 'Custom (args only)',
    codecArg: null,
    qualityArgs: null,
    qualityLabel: '',
    qualityRange: [0, 0],
    qualityDefault: 0,
    presetArgs: null,
    presetLabel: '',
    presets: [],
    presetDefault: '',
    pixFmts: [],
  },
];

export function getEncoder(id: string): EncoderCaps {
  const enc = ENCODERS.find((e) => e.id === id);
  if (!enc) throw new Error(`unknown encoder: ${id}`);
  return enc;
}
