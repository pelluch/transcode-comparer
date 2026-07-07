/**
 * VMAF model registry. The model encodes an assumed viewing setup, so it
 * must be fixed per session (every variant in a comparison shares one model)
 * for scores to be comparable. Values are libvmaf `model=version=` strings.
 */

export type VmafModel = 'vmaf_v0.6.1' | 'vmaf_4k_v0.6.1';

export interface VmafModelInfo {
  id: VmafModel;
  label: string;
  /** shown in the picker to explain when to reach for it */
  hint: string;
}

export const VMAF_MODELS: VmafModelInfo[] = [
  {
    id: 'vmaf_v0.6.1',
    label: 'HD (1080p)',
    hint: 'Default model, trained for ~1080p viewing distance.',
  },
  {
    id: 'vmaf_4k_v0.6.1',
    label: '4K (UHD)',
    hint: 'Trained for a 4K display at 1.5× screen-height viewing distance.',
  },
];

export const DEFAULT_VMAF_MODEL: VmafModel = 'vmaf_v0.6.1';

export function isVmafModel(v: unknown): v is VmafModel {
  return VMAF_MODELS.some((m) => m.id === v);
}

/**
 * Pick a sensible default model from the source resolution: UHD sources
 * (≥3840 wide or ≥2160 tall) default to the 4K model, everything else HD.
 */
export function defaultVmafModel(width: number, height: number): VmafModel {
  return width >= 3840 || height >= 2160 ? 'vmaf_4k_v0.6.1' : 'vmaf_v0.6.1';
}
