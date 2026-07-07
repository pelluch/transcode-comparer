import os from 'node:os';
import type { ColorInfo, VariantParams } from '@tc/shared';
import { getEncoder } from '@tc/shared';
import { config } from '../config.js';
import { colorMetadataArgs, isHdr as isHdrColor, setparamsFilter } from './colorinfo.js';
import { tokenizeArgs } from './args.js';

/**
 * Pure argv builders for every pipeline stage. All return the argument
 * array passed to the ffmpeg binary — never shell strings. Paths used in
 * filtergraph option values (log files) must not contain ':' or ',' —
 * guaranteed because we generate them under the cache dir with UUID names.
 */

export interface MezzanineSpec {
  srcPath: string;
  startSec: number;
  durationSec: number;
  /** rational, e.g. "24000/1001" — output is forced CFR at this rate */
  fpsRational: string;
  deinterlace: boolean;
  color: ColorInfo;
  outPath: string;
}

export function mezzanineArgs(s: MezzanineSpec): string[] {
  const vf = [
    setparamsFilter(s.color),
    ...(s.deinterlace ? ['bwdif=mode=send_frame'] : []),
    'crop=trunc(iw/2)*2:trunc(ih/2)*2',
    `fps=${s.fpsRational}`,
  ].join(',');
  return [
    '-y', '-hide_banner',
    '-ss', s.startSec.toFixed(3),
    '-t', s.durationSec.toFixed(3),
    '-i', s.srcPath,
    '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', vf,
    '-c:v', 'ffv1', '-level', '3', '-slices', '16', '-slicecrc', '1',
    ...colorMetadataArgs(s.color),
    s.outPath,
  ];
}

export interface EncodeSpec {
  mezzPath: string;
  params: VariantParams;
  color: ColorInfo;
  outPath: string;
}

export function encodeArgs(s: EncodeSpec): string[] {
  const enc = getEncoder(s.params.encoder);
  const args: string[] = [
    '-y', '-hide_banner',
    '-i', s.mezzPath,
    '-an', '-sn', '-dn',
  ];
  if (enc.codecArg) args.push('-c:v', enc.codecArg);
  if (enc.qualityArgs && s.params.quality !== undefined) {
    args.push(...enc.qualityArgs(s.params.quality));
  }
  if (enc.presetArgs && s.params.preset !== undefined && s.params.preset !== '') {
    args.push(...enc.presetArgs(s.params.preset));
  }
  if (s.params.pixFmt) args.push('-pix_fmt', s.params.pixFmt);
  args.push(...tokenizeArgs(s.params.extraArgs));
  args.push(...colorMetadataArgs(s.color));
  args.push(s.outPath);
  return args;
}

export interface ProxySpec {
  inPath: string;
  color: ColorInfo;
  outPath: string;
}

/**
 * Browser-playable proxy: H.264 8-bit yuv420p, visually transparent
 * (CRF 10), short GOP for snappy seeking, no B-frames so currentTime
 * seeks land predictably.
 *
 * Color handling: browsers are only reliable with SDR limited-range
 * video, so proxies are normalized — HDR (PQ/HLG) sources get the
 * classic zscale->linear->tonemap(hable)->bt709 chain; SDR sources get
 * range normalization to limited plus dithered depth reduction.
 * Pixel-exact truth stays with the real encoded files; proxies are a
 * viewing surface.
 */
export function proxyArgs(s: ProxySpec): string[] {
  let vf: string;
  let outColor: ColorInfo;
  if (config.caps.zscale && isHdrColor(s.color)) {
    vf = [
      'zscale=t=linear:npl=100',
      'format=gbrpf32le',
      'zscale=p=bt709',
      'tonemap=tonemap=hable:desat=0',
      'zscale=t=bt709:m=bt709:r=limited:d=error_diffusion',
      'format=yuv420p',
    ].join(',');
    outColor = { range: 'tv', matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', guessed: s.color.guessed };
  } else if (config.caps.zscale) {
    vf = 'zscale=r=limited:d=error_diffusion,format=yuv420p';
    outColor = { ...s.color, range: 'tv' };
  } else {
    vf = 'format=yuv420p';
    outColor = s.color;
  }
  return [
    '-y', '-hide_banner',
    '-i', s.inPath,
    '-an', '-sn', '-dn',
    '-vf', vf,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '10', '-g', '12', '-bf', '0',
    ...colorMetadataArgs(outColor),
    '-movflags', '+faststart',
    s.outPath,
  ];
}

export interface SingleThumbSpec {
  srcPath: string;
  atSec: number;
  width: number;
  height: number;
  outPath: string;
  /** decode only the keyframe at/before the seek point — much faster, slightly imprecise */
  keyframeOnly: boolean;
}

/**
 * One thumbnail via seek + single-frame decode. Generating N of these in
 * parallel beats a full/keyframe-only decode of the whole file by orders
 * of magnitude on long sources, and gives per-thumb progress for free.
 * HDR frames get a cheap tone-map so thumbnails aren't washed out.
 */
export function singleThumbArgs(s: SingleThumbSpec, color: ColorInfo): string[] {
  const tonemap = config.caps.zscale && isHdrColor(color)
    ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable,zscale=t=bt709:m=bt709:r=limited,'
    : '';
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    ...(s.keyframeOnly ? ['-skip_frame', 'nokey'] : []),
    '-ss', s.atSec.toFixed(3),
    '-i', s.srcPath,
    '-map', '0:v:0', '-an',
    '-frames:v', '1',
    '-vf', `${tonemap}scale=${s.width}:${s.height}`,
    '-q:v', '5',
    s.outPath,
  ];
}

export interface FrameWindowSpec {
  inPath: string;
  /** first frame of the window (0-based) */
  startFrame: number;
  frameCount: number;
  fps: number;
  color: ColorInfo;
  /** printf pattern, e.g. .../%06d.png */
  outPattern: string;
}

/**
 * Extract a window of frames as PNGs from the REAL encoded file — the
 * ground truth the inspection view shows. Seek target sits half a frame
 * before the window so container timestamp rounding (mkv stores ms) can't
 * drop the first frame; output numbering starts at the window offset.
 * HDR gets the same tone-map as proxies so all streams stay comparable.
 */
export function frameWindowArgs(s: FrameWindowSpec): string[] {
  const t = Math.max(0, (s.startFrame - 0.5) / s.fps);
  const hdr = config.caps.zscale && isHdrColor(s.color);
  const convert = hdr
    ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=limited,format=yuv420p,'
    : '';
  // after tone-mapping the frames are bt709/limited regardless of source tags
  const range = hdr ? 'tv' : s.color.range;
  const matrix = hdr ? 'bt709' : s.color.matrix;
  return [
    '-y', '-hide_banner',
    '-ss', t.toFixed(6),
    '-i', s.inPath,
    '-map', '0:v:0', '-an',
    '-frames:v', String(s.frameCount),
    '-vf', `${convert}scale=in_range=${range}:in_color_matrix=${matrix}:flags=accurate_rnd+full_chroma_int,format=rgb24`,
    '-start_number', String(s.startFrame),
    '-f', 'image2',
    s.outPattern,
  ];
}

/** escape a path for use inside a lavfi filtergraph option value */
export function escapeLavfiPath(p: string): string {
  return p.replace(/\\/g, '\\\\').replace(/([':,;\[\]])/g, '\\$1');
}

/**
 * ffprobe args streaming per-frame scene-change score and average luma as
 * CSV on stdout (downscaled 4 fps decode). Frame tags are streamed rather
 * than written via metadata=print files, which silently truncate on
 * filtergraph reinit (format/SAR changes mid-stream).
 */
export function analyzeProbeArgs(srcPath: string): string[] {
  const graph =
    `movie=${escapeLavfiPath(srcPath)},fps=4,scale=384:-2,` +
    'select=gte(scene\\,0),signalstats';
  return [
    '-v', 'error',
    '-f', 'lavfi', '-i', graph,
    '-show_entries', 'frame=pts_time:frame_tags=lavfi.scene_score,lavfi.signalstats.YAVG',
    '-of', 'csv=p=0',
  ];
}

export interface MetricsSpec {
  distortedPath: string;
  referencePath: string;
  /** working pix_fmt for the comparison, max depth of the pair (e.g. yuv420p10le) */
  metricPixFmt: string;
  vmafModel: string;
  vmafLogPath: string;
  ssimLogPath: string;
  psnrLogPath: string;
  xpsnrLogPath: string;
}

/**
 * One decode of each side feeds all four metric filters via split.
 * Input 0 (distorted) is libvmaf's "main". Branches are built
 * independently so degrading to separate runs is trivial.
 */
export function metricsArgs(s: MetricsSpec): string[] {
  const nThreads = Math.max(1, os.cpus().length);
  const pre = (label: string, input: number) =>
    `[${input}:v]setpts=PTS-STARTPTS,format=${s.metricPixFmt},split=4` +
    `[${label}0][${label}1][${label}2][${label}3]`;
  const graph = [
    pre('d', 0),
    pre('r', 1),
    `[d0][r0]libvmaf=model=version=${s.vmafModel}:n_threads=${nThreads}:log_fmt=json:log_path=${s.vmafLogPath}[t0]`,
    `[d1][r1]ssim=stats_file=${s.ssimLogPath}[t1]`,
    `[d2][r2]psnr=stats_file=${s.psnrLogPath}[t2]`,
    `[d3][r3]xpsnr=stats_file=${s.xpsnrLogPath}[t3]`,
  ].join(';');
  return [
    '-y', '-hide_banner',
    '-i', s.distortedPath,
    '-i', s.referencePath,
    '-filter_complex', graph,
    '-map', '[t0]', '-map', '[t1]', '-map', '[t2]', '-map', '[t3]',
    '-f', 'null', '-',
  ];
}
