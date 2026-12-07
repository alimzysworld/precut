import type { MusicMeasurements, MusicPart } from './music-arrange';
import type { StoryPoint } from './music-story';

/** Complete bars internally, a possible pickup at the opening, untouched outro
 * at picture end. Arbitrary picture lengths cannot also be whole-bar totals. */
export function arrangeBars(m: MusicMeasurements, durationS: number, startS = 0, shape: StoryPoint[] = []): MusicPart[] {
  if (!Number.isFinite(durationS) || durationS <= 0 || durationS > 1800) throw Error('Choose an edit under 30 minutes.');
  const bars = m.bars.filter(t=>Number.isFinite(t) && t>=0 && t<m.durationS).sort((a,b)=>a-b);
  if(bars.length<2)throw Error('Could not find bars in this track.');
  const cadenceLength=m.durationS-bars[Math.max(0,bars.length-4)];
  const cadence=bars.find(t=>m.durationS-t<=Math.min(durationS/4,cadenceLength)) ?? bars.at(-1)!;
  const outro = (m.durationS-cadence<=durationS ? cadence : undefined) ?? [...bars].reverse().find(t=>m.durationS-t<=durationS) ?? Math.max(0,m.durationS-durationS);
  const tail=m.durationS-outro, prefix=durationS-tail, parts:MusicPart[]=[];
  const barLengths=bars.slice(1).map((b,i)=>b-bars[i]).sort((a,b)=>a-b);
  const barLength=barLengths[Math.floor(barLengths.length/2)];
  let elapsed=0,cursor=-1,lastPoint:StoryPoint|undefined;
  const sectionAt=(t:number)=>Math.max(0,m.sections.reduce((last,s,i)=>s<=t ? i : last,-1));
  const firstBar=(s:number)=>Math.min(bars.length-2,Math.max(0,bars.findIndex(t=>t>=s)));
  const endingBar=Math.max(1,bars.indexOf(outro));
  // Walk forward through the song before repeating. A story point chooses
  // where to enter, not a tiny loop to hold until the next point. Keep the
  // recorded ending aside; when more length is needed, repeat the whole body.
  const pickup=(barLength-prefix%barLength)%barLength;
  while(elapsed<prefix-1e-7){
    const point=[...shape].reverse().find(p=>p.atS<prefix && p.atS<=Math.max(0,elapsed-pickup+barLength/2)+1e-7) ?? shape[0];
    if(cursor<0 || point?.section!==lastPoint?.section){
      const enter=firstBar(point ? m.sections[point.section] : startS);
      // NAT10: the walk may already have flowed into the section this point asks for (a short opening held under the
      // talking runs into the body before the payoff). Carry on through it rather than replay its first bars.
      const playing=cursor>=0 && cursor<bars.length-1 ? sectionAt(bars[cursor]) : -1;
      if(!(point && playing===point.section && cursor>enter))cursor=enter;
    }
    lastPoint=point;
    if(cursor>=endingBar && (!point || m.sections[point.section]<outro))cursor=0;
    if(cursor>=bars.length-1)cursor=0;
    cursor=Math.min(cursor,bars.length-2);
    const a=bars[cursor],b=bars[cursor+1];
    parts.push({sourceS:a,sourceE:b,atS:elapsed,section:sectionAt(a)});
    elapsed+=b-a;cursor++;
  }
  // Only the opening may be a partial bar, including on an uneven grid.
  const excess=elapsed-prefix;
  while(parts.length && parts[0].sourceE-parts[0].sourceS<=excess-parts[0].atS+1e-7)parts.shift();
  if(parts.length)parts[0].sourceS+=Math.max(0,excess-parts[0].atS);
  for(const [i,p] of parts.entries())p.atS=i===0 ? 0 : p.atS-excess;
  parts.push({sourceS:outro,sourceE:m.durationS,atS:prefix,section:Math.max(0,m.sections.reduce((last,t,i)=>t<=outro ? i : last,-1))});
  return parts;
}
