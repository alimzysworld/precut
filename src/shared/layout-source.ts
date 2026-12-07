import type { Clip, CutEdit, CutVersion, DraftPiece, DraftTimeline, LayoutChoice, LayoutSourceTarget, PieceLook } from './schema';
import { balancedLook } from './clip-balance';
import { clipName } from './clip-name';

export function matchesLayoutSource(p: Pick<DraftPiece, 'layoutSourceTarget'>, target?: LayoutSourceTarget): boolean {
  const own = p.layoutSourceTarget;
  return !!own && !!target && own.s === target.s && own.e === target.e && own.slot === target.slot;
}
/** An explicit source look replaces the underlying piece override; old layouts retain their existing recipe. */
export function pictureLook(version: Pick<CutVersion, 'balances' | 'pieceFx'>, p: Pick<DraftPiece, 'clipId' | 'layoutSource'>, piece: number, preview?: PieceLook | null) {
  return balancedLook(version, p.clipId, piece, preview === undefined ? p.layoutSource?.look : preview);
}
export function cutawayAt(version: CutVersion, timeline: DraftTimeline | null | undefined, time: number) {
  const pictures = timeline?.pieces.filter(p => p.layoutSourceTarget && p.layoutSourceTarget.s <= time && time < p.layoutSourceTarget.e && p.startS <= time && time < p.endS).sort((a,b) => b.layer-a.layer) ?? [];
  const p = pictures[0], target = p?.layoutSourceTarget;
  if (!p || !target) return;
  const layout = version.layouts?.find(l => l?.kind === 'scene' && l.s === target.s && l.e === target.e);
  const source = layout?.sources?.[target.slot];
  if (!layout || !source) return;
  const underlying=version.pieces?.[p.piece ?? -1];
  if (!layout.cutaway && p.clipId===underlying?.clipId) return;
  return { target, layout, source, piece: p.piece ?? 0 };
}
export type CutawayTarget = NonNullable<ReturnType<typeof cutawayAt>>;
export function cutawayName(c: CutawayTarget, clips: Clip[]) {
  return `Cutaway: ${clipName(clips.find(clip => clip.id === c.source.clipId), {s:c.source.s, timelineS:c.target.s})}`;
}
/** Feed the existing controls their usual piece model, then route the resulting effects back to the source. */
export function cutawayVersion(version: CutVersion, c: CutawayTarget): CutVersion {
  const pieces = version.pieces?.map((p,i) => i === c.piece ? {...p, clipId:c.source.clipId, s:c.source.s, timelineS:c.target.s} : p);
  const pieceFx = Array.from({length:version.pieces?.length ?? 0}, (_,i) => i === c.piece ? {...version.pieceFx?.[i], look:pictureLook(version,{clipId:c.source.clipId,layoutSource:c.source},c.piece), transform:c.source.transform ?? version.pieceFx?.[i]?.transform} : version.pieceFx?.[i] ?? null);
  const balances={...version.balances};delete balances[c.source.clipId];
  return {...version, pieces, pieceFx,balances};
}
export function cutawayEdit(c: CutawayTarget, edit: CutEdit, field: 'look' | 'transform'): CutEdit {
  if (edit.kind === 'batch') return { ...edit, edits:edit.edits.map(e => cutawayEdit(c,e,field)) };
  if (edit.kind !== 'pieceFx') throw new Error('Choose a cutaway colour or transform control.');
  const source = {...c.source};
  if (field === 'look') {
    if (edit.fx?.look === undefined) delete source.look;
    else source.look = edit.fx.look;
  } else {
    if (edit.fx?.transform === undefined) delete source.transform;
    else source.transform = edit.fx.transform;
  }
  const layout: LayoutChoice = {...c.layout, sources:{...c.layout.sources, [c.target.slot]:source}};
  return {kind:'layoutRange',s:c.target.s,e:c.target.e,layout};
}

/** Update effects on a retained geometry plan after an undo or a local save. */
export function withLayoutSourceEffects<T extends DraftPiece>(pictures:T[], layouts:CutVersion['layouts']):T[] {
  return pictures.map(p => {
    const t=p.layoutSourceTarget;
    if (!t) return p;
    const source=layouts?.find(l=>l?.kind==='scene' && l.s===t.s && l.e===t.e)?.sources?.[t.slot];
    return source && JSON.stringify(source)!==JSON.stringify(p.layoutSource) ? {...p,layoutSource:source} : p;
  });
}
export function hasSourceDiffusion(pictures: Pick<DraftPiece,'layoutSource'>[]) {
  return pictures.some(p=>p.layoutSource?.look?.diffusion!==undefined);
}
