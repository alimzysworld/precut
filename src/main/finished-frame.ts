import type { Clip, CutVersion } from '../shared/schema';
import type { CutItem } from './export';
import { clipDimensions } from '../shared/media';

/** Only pictures used by this edit can raise its delivery resolution. */
export function finishedSources(cuts: CutItem[], broll: Clip[], clips: Clip[],
  version: Pick<CutVersion, 'layouts' | 'angleCuts'>): Clip[] {
  const ids = new Set([
    ...(version.angleCuts ?? []).map(c => c.clipId),
    ...(version.layouts ?? []).flatMap(l => [
      ...(l?.screen ? [l.screen.clipId] : []),
      ...Object.values(l?.sources ?? {}).map(s => s.clipId),
    ]),
  ]);
  return [...cuts.flatMap(c => c.seg ? [c.seg.clip] : []), ...broll, ...clips.filter(c => ids.has(c.id))];
}

/** Settings names the short side, regardless of orientation. Templates describe
 * the design aspect, not a resolution ceiling; saved edits need no migration.
 * Missing source dimensions conservatively retain the template's ceiling.
 */
export function finishedFrame(template: { width: number; height: number }, outputHeight: number,
  clips: Clip[]): { w: number; h: number } {
  const short = Math.min(template.width, template.height);
  // A cover crop can only use the pixels inside the design aspect. For example,
  // 3840x2160 landscape footage supplies 1215x2160 to a 9:16 frame.
  const scales = clips.flatMap(c => {
    const { width, height } = clipDimensions(c);
    return [width, height].every(n => Number.isFinite(n) && n > 0)
      ? [Math.min(width / template.width, height / template.height)] : [];
  });
  const scale = Math.min(outputHeight / short, scales.length ? Math.max(...scales) : 1);
  // Even pixels for H.264; rounding down never exceeds the source ceiling.
  return { w: Math.max(2, Math.floor(template.width * scale / 2) * 2),
    h: Math.max(2, Math.floor(template.height * scale / 2) * 2) };
}
