// FACE1b: the face on each face-matched join's own two source frames (the outgoing piece's last frame, the incoming
// piece's first), so the incoming face lands where the outgoing one really was, not where the face track (two samples a
// second) guesses between its samples. A frame the track measured itself is read from the track; any other is measured
// once with Vision (join-faces-measure.ts, cached per frame in the shoot) and kept in memory here. Pure, no electron:
// cutFraming, framingPlans and fxPictures read it synchronously, so the draft (the Chrome viewer and the Apple player)
// and the export frame every join on the same numbers.
import type { Clip } from '../shared/schema';
import type { CutItem } from './export';

/** A face's centre and size, fractions of its source picture (y from the top), as the face track stores it. */
export type JoinFace = { x: number; y: number; w: number; h: number };
type Measured = Map<number, JoinFace | null>;   // source frame -> face, or null: measured, no face on that frame

const measured = new Map<string, Measured>();
/** One clip's measured frames: by clip and by the media the face track reads (a remade proxy is another picture). */
export const joinFaceKey = (clip: Pick<Clip, 'id' | 'file' | 'proxy'>) => `${clip.id}\n${clip.proxy ?? clip.file}`;
const rateOf = (cut: CutItem) => cut.clipFpsR.num / cut.clipFpsR.den;
/** The source frame a cut shows at source second s (frame n starts at n / rate). */
export const sourceFrame = (cut: CutItem, s: number) => Math.round(s * rateOf(cut));
const valid = (p: { x: number; y: number; w: number; h: number }) => [p.x, p.y, p.w, p.h].every(Number.isFinite) &&
  p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && p.w > 0 && p.w <= 1 && p.h > 0 && p.h <= 1;

export function rememberJoinFaces(clip: Pick<Clip, 'id' | 'file' | 'proxy'>, frames: Iterable<[number, JoinFace | null]>): void {
  const key = joinFaceKey(clip), known = measured.get(key) ?? new Map();
  for (const [n, face] of frames) if (Number.isInteger(n) && n >= 0 && (face === null || valid(face))) known.set(n, face && { x: face.x, y: face.y, w: face.w, h: face.h });
  measured.delete(key); measured.set(key, known);
  if (measured.size > 256) measured.delete(measured.keys().next().value!);
}
/** What is known about frame n of the clip: its measured face, null (measured, none there), or undefined (not measured). */
export function knownJoinFace(clip: Pick<Clip, 'id' | 'file' | 'proxy'>, n: number): JoinFace | null | undefined {
  return measured.get(joinFaceKey(clip))?.get(n);
}
/** The face the track measured on frame n itself. The subject helper reads the frame shown at its sample time. */
function trackFace(clip: Clip, n: number, rate: number): JoinFace | undefined {
  const p = (clip.subject?.samples ?? []).find(p => p.kind === 'face' && Number.isFinite(p.t) && Math.floor(p.t * rate + 1e-6) === n && valid(p));
  return p && { x: p.x, y: p.y, w: p.w, h: p.h };
}
/** Whether frame n of the cut's clip still needs measuring: the track did not measure it and nothing is in memory. */
export function joinFaceMissing(cut: CutItem, n: number): boolean {
  const clip = cut.seg?.clip;
  return !!clip && !trackFace(clip, n, rateOf(cut)) && knownJoinFace(clip, n) === undefined;
}
/** The face on the very frame a cut shows at source second s, or undefined when that frame is not measured (or shows none). */
export function joinFaceAt(cut: CutItem, sourceS: number): JoinFace | undefined {
  const clip = cut.seg?.clip;
  if (!clip || !Number.isFinite(sourceS)) return undefined;
  const n = sourceFrame(cut, sourceS);
  return trackFace(clip, n, rateOf(cut)) ?? knownJoinFace(clip, n) ?? undefined;
}
/** Both faces of a join on their own frames, or nothing: an exact face on one side against the track's guess on the other
 * would not line up any better, so a join is matched on exact faces only when both are known. */
export function joinFacePair(previous: CutItem, outS: number, cut: CutItem, inS: number): { a: JoinFace; b: JoinFace } | undefined {
  const a = joinFaceAt(previous, outS), b = a && joinFaceAt(cut, inS);
  return a && b ? { a, b } : undefined;
}
/** QA only: forget every measured frame. */
export function forgetJoinFaces(): void { measured.clear(); }
