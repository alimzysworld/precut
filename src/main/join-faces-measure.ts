// FACE1b: measure the face on single source frames of face-matched joins the face track did not sample. Each frame is cut
// from the same picture the track reads (the clip's preview, else its original) with an exact seek, the frames of a clip
// go into one short ProRes file at one frame a second, and the face track's own helper (pipeline/subject.swift: the same
// Vision request, ranking and decode size) measures it. Each frame is measured once: kept per clip at
// <shoot>/.sidething/join-faces/<key>.json, and in memory (join-faces.ts) for the synchronous framing code.
import { BrowserWindow } from 'electron';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Clip } from '../shared/schema';
import type { CutItem } from './export';
import { tool, toolEnvironment } from './tools';
import { currentActivity, runActivity } from './activity';
import { joinFaceKey, joinFaceMissing, knownJoinFace, rememberJoinFaces, type JoinFace } from './join-faces';

export const JOIN_FACES_VERSION = 'face1b-1';
export const JOIN_FACES_LABEL = 'Lining up faces at cuts';
const BATCH = 24;   // frames per helper run (one ffmpeg input each)
type Cached = { version: string; key: string; media: { file: string; size: number; mtimeMs: number }; rate: number; frames: Record<string, JoinFace | null> };
const pending = new Map<string, Promise<void>>(), background = new Map<string, Promise<void>>();
const tried = new Set<string>();   // frames a background run could not measure: not tried again this session (no refresh loop)
let queue: Promise<Map<number, JoinFace | null>> = Promise.resolve(new Map());   // one measurement at a time: the Mac is shared with exports

const inside = (file: string, folder: string) => file === folder || file.startsWith(folder + path.sep);
/** The picture the face track reads (pipeline/subject.py media()): the clip's preview when it exists, else the original. */
async function media(root: string, clip: Clip): Promise<string> {
  const realRoot = await fs.realpath(root);
  if (clip.proxy && path.basename(clip.proxy) === clip.proxy) {
    const proxies = path.join(realRoot, '.sidething', 'proxies'), file = path.join(proxies, clip.proxy);
    const real = await fs.realpath(file).catch(() => null);
    if (real && inside(real, proxies) && (await fs.stat(real)).isFile()) return real;
  }
  const original = await fs.realpath(path.resolve(realRoot, clip.file));
  if (!inside(original, realRoot)) throw new Error('The clip must stay inside this shoot.');
  return original;
}
async function cacheFile(root: string, clip: Clip, rate: number): Promise<string> {
  const realRoot = await fs.realpath(root), directory = path.join(realRoot, '.sidething', 'join-faces');
  await fs.mkdir(directory, { recursive: true });
  if ((await fs.lstat(directory)).isSymbolicLink() || await fs.realpath(directory) !== directory) throw new Error('Face measurements must stay inside this shoot.');
  return path.join(directory, `${createHash('sha256').update(JSON.stringify([joinFaceKey(clip), rate])).digest('hex').slice(0, 32)}.json`);
}
async function readCached(file: string, key: string, rate: number, source: { file: string; size: number; mtimeMs: number }): Promise<Cached | null> {
  const saved = await fs.readFile(file, 'utf8').then(JSON.parse, () => null) as Cached | null;
  return saved?.version === JOIN_FACES_VERSION && saved.key === key && saved.rate === rate && saved.frames && typeof saved.frames === 'object' &&
    saved.media?.file === source.file && saved.media.size === source.size && saved.media.mtimeMs === source.mtimeMs ? saved : null;
}

/** Faces on source frames `frames` of `file` (rate: the clip's frame rate), by the face track's helper. A frame the
 * decoder could not read is left out (not cached); a frame without a face is null. */
async function measureFrames(file: string, frames: number[], rate: number, signal?: AbortSignal): Promise<Map<number, JoinFace | null>> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'precut-join-faces-')), found = new Map<number, JoinFace | null>();
  try {
    for (let start = 0; start < frames.length; start += BATCH) {
      const batch = frames.slice(start, start + BATCH), movie = path.join(work, `frames-${start}.mov`);
      // An input seek a quarter frame before frame n decodes from n exactly (ffmpeg drops the frames before the seek).
      const inputs = batch.flatMap(n => ['-ss', String(Math.max(0, (n - .25) / rate)), '-i', file]);
      const filter = [...batch.map((_, k) => `[${k}:v]trim=end_frame=1,setpts=PTS-STARTPTS[v${k}]`), `${batch.map((_, k) => `[v${k}]`).join('')}concat=n=${batch.length}:v=1:a=0,setpts=N/TB[out]`].join(';');
      await promisify(execFile)(tool('ffmpeg'), ['-v', 'error', '-nostdin', '-y', ...inputs, '-filter_complex', filter, '-map', '[out]', '-r', '1', '-c:v', 'prores_ks', '-profile:v', '3', movie],
        { env: toolEnvironment(), timeout: 120_000, signal, killSignal: 'SIGKILL', maxBuffer: 1 << 20 });
      const { stdout } = await promisify(execFile)(tool('subject'), [movie, '1'], { env: toolEnvironment(), timeout: 120_000, signal, killSignal: 'SIGKILL', maxBuffer: 1 << 22 });
      for (const line of stdout.split('\n')) {
        let row: { t?: number; kind?: string; skipped?: boolean; x?: number; y?: number; w?: number; h?: number };
        try { row = JSON.parse(line); } catch { continue; }
        const n = Number.isInteger(row.t) ? batch[row.t!] : undefined;
        if (n === undefined || row.skipped) continue;
        found.set(n, row.kind === 'face' && [row.x, row.y, row.w, row.h].every(Number.isFinite) ? { x: row.x!, y: row.y!, w: row.w!, h: row.h! } : null);
      }
    }
  } finally { await fs.rm(work, { recursive: true, force: true }); }
  return found;
}

/** The clip's cache file and what it holds for the picture as it is now (a remade preview starts again), into memory. */
async function readClip(root: string, clip: Clip, rate: number) {
  const source = await media(root, clip), stat = await fs.stat(source), realRoot = await fs.realpath(root);
  const stamp = { file: path.relative(realRoot, source), size: stat.size, mtimeMs: stat.mtimeMs }, file = await cacheFile(root, clip, rate);
  const saved = await readCached(file, joinFaceKey(clip), rate, stamp);
  if (saved) rememberJoinFaces(clip, Object.entries(saved.frames).map(([n, face]) => [Number(n), face]));
  return { source, stamp, file, saved };
}
/** Frames `frames` of the cut's clip: read from the shoot's cache, the rest measured and added to it. */
async function clipFaces(root: string, cut: CutItem, frames: number[], signal?: AbortSignal): Promise<void> {
  const clip = cut.seg!.clip, rate = cut.clipFpsR.num / cut.clipFpsR.den, key = joinFaceKey(clip);
  const { source, stamp, file, saved } = await readClip(root, clip, rate), missing = frames.filter(n => knownJoinFace(clip, n) === undefined);
  if (!missing.length) return;
  const measured = await (queue = queue.catch(() => new Map()).then(() => measureFrames(source, missing, rate, signal)));
  // Another measurement of this clip may have saved meanwhile: merge with what is on disk now.
  const latest = await readCached(file, key, rate, stamp) ?? saved;
  const all = { ...latest?.frames, ...Object.fromEntries([...measured].map(([n, face]) => [String(n), face])) };
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(temporary, JSON.stringify({ version: JOIN_FACES_VERSION, key, media: stamp, rate, frames: all } satisfies Cached)); await fs.rename(temporary, file); }
  finally { await fs.rm(temporary, { force: true }); }
  rememberJoinFaces(clip, measured);
}

/** The faces the version's matched joins read (preview.ts joinFaceFrames), into memory before the pictures are framed. A
 * frame not cached is measured: waited for (export), or in the background (the draft), the join framed on the face
 * track's samples until the timeline is read again. A clip that cannot be measured keeps those samples. */
export async function loadJoinFaces(root: string, wanted: { cut: CutItem; n: number }[], wait: boolean): Promise<void> {
  const byClip = new Map<string, { cut: CutItem; frames: Set<number> }>();
  for (const { cut, n } of wanted) {
    if (!cut.seg || !joinFaceMissing(cut, n)) continue;
    const key = `${joinFaceKey(cut.seg.clip)}\n${cut.clipFpsR.num / cut.clipFpsR.den}`;
    const entry = byClip.get(key) ?? { cut, frames: new Set<number>() };
    entry.frames.add(n); byClip.set(key, entry);
  }
  if (!byClip.size) return;
  const run = (signal?: AbortSignal) => Promise.all([...byClip].map(([key, { cut, frames }]) => {
    const at = `${root}\n${key}`, list = [...frames].sort((a, b) => a - b);
    const job = (pending.get(at) ?? Promise.resolve()).catch(() => {}).then(() => clipFaces(root, cut, list, signal));
    pending.set(at, job); void job.finally(() => { if (pending.get(at) === job) pending.delete(at); }).catch(() => {});
    return job.catch(error => console.error('[join-faces]', cut.seg!.clip.id, error));
  }));
  if (wait) { await run(currentActivity()?.signal); return; }
  // The draft: read what the shoot already measured now; measure the rest in the background, then refresh the windows.
  for (const [, { cut, frames }] of byClip) {
    const clip = cut.seg!.clip;
    await readClip(root, clip, cut.clipFpsR.num / cut.clipFpsR.den).catch(() => { /* measured below, or framed on the face track */ });
    for (const n of frames) if (!joinFaceMissing(cut, n) || tried.has(`${root}\n${joinFaceKey(clip)}\n${n}`)) frames.delete(n);
  }
  for (const [key, entry] of byClip) if (!entry.frames.size) byClip.delete(key);
  const at = `${root}\n${[...byClip.keys()].sort().join('\n')}`;
  if (!byClip.size || background.has(at)) return;
  background.set(at, runActivity({ kind: 'render', root, target: null, label: JOIN_FACES_LABEL, cancelable: true }, async activity => {
    await run(activity.signal);
    for (const [, { cut, frames }] of byClip) for (const n of frames) if (joinFaceMissing(cut, n)) tried.add(`${root}\n${joinFaceKey(cut.seg!.clip)}\n${n}`);
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('api:sidekick-changed', root);
  }).catch(error => { console.error('[join-faces]', error); }).finally(() => background.delete(at)));
}
