/** Random edits on a small film. Shared by the tests that check what must be true after any edit. */
import * as craft from '../src/core/craft'
import * as ops from '../src/core/ops'
import type { Asset, KeyProp, Project } from '../src/core/types'
import { bladeAt, copyClips, moveDrag, nudgeEdge, paste } from '../src/timeline/math'

const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
const asset = (id: string, kind: Asset['kind'], seconds: number): Asset =>
  ({ id, kind, name: `${id}.mp4`, seconds, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', size: 1, width: 1280, height: 720, fps: { num: 30, den: 1 }, audioChannels: 2, audioRate: 48000 })

const PROPS: KeyProp[] = ['x', 'y', 'scale', 'rotation', 'opacity', 'volumeDb']

export function play(seed: number, steps: number, after: (p: Project, step: string) => void, from?: Project) {
  const r = random(seed), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1)), pick = <T>(a: T[]) => a[int(0, a.length - 1)]
  let p = ops.createProject('fuzz')
  for (const a of [asset('a', 'video', 4), asset('b', 'video', 2.53), asset('s', 'audio', 3), asset('i', 'image', 0)]) p = ops.addAsset(p, a)
  p = from ?? ops.appendClips(p, ['a', 'b', 'a'].map(k => ops.clipFromAsset(p, p.assets[k])))
  const edits: Record<string, () => Project> = {
    append: () => ops.appendClips(p, [ops.clipFromAsset(p, pick(Object.values(p.assets)))]),
    insert: () => ops.insertClips(p, [ops.clipFromAsset(p, pick(Object.values(p.assets)), int(0, 20), int(5, 50))], int(0, 300), r() < 0.5),
    connect: () => ops.connectClip(p, ops.clipFromAsset(p, pick(Object.values(p.assets)), 0, int(10, 90)), int(0, 300)),
    title: () => ops.connectClip(p, ops.titleClip(p, 'Words', {}, 1), int(0, 300)),
    blade: () => bladeAt(p, int(0, 300), r() < 0.5 ? [id()] : []),
    delete: () => ops.deleteClips(p, [id()], r() < 0.3),
    lift: () => ops.replaceWithGap(p, [id()]),
    trim: () => ops.trimClip(p, id(), pick(['start', 'end']), int(-60, 60)),
    nudge: () => nudgeEdge(p, { id: id(), edge: pick(['start', 'end']) }, int(-10, 10)),
    roll: () => craft.rollEdit(p, id(), int(-40, 40)),
    slip: () => craft.slipClip(p, id(), int(-40, 40)),
    story: () => ops.moveToStoryline(p, id(), int(0, p.storyline.length)),
    lane: () => ops.moveToLane(p, id(), int(0, 300), pick([-2, -1, 1, 2])),
    drag: () => moveDrag(p, [id(), id()], id(), int(0, 300), pick([-2, -1, 0, 1, 2]), int(0, 300)),
    paste: () => paste(p, copyClips(p, [id(), id()]), int(0, 300), r() < 0.5).project,
    dissolve: () => ops.addDissolve(p, id(), int(2, 40)).project,
    key: () => craft.setKey(p, id(), pick(PROPS), int(0, 40), r()),
    unkey: () => craft.removeKey(p, id(), pick(PROPS), int(0, 40), r() < 0.5),
    speed: () => craft.setSpeed(p, id(), pick([0.25, 0.5, 1, 2, 4, -1, -2, 1.37])),
    ramp: () => craft.speedRamp(p, id(), pick([0.5, 1, 2]), pick([0.5, 1, 3])),
    stretch: () => craft.stretchClip(p, id(), int(5, 200)),
    hold: () => craft.holdFrame(p, id(), int(0, 60), int(1, 60)),
    group: () => craft.groupClips(p, [id(), id()]).project,
    ungroup: () => craft.ungroupClip(p, pick([id(), ...ops.placeAll(p).filter(c => c.clip.kind === 'compound').map(c => c.clip.id)])),
    fade: () => { const c = pick(ops.placeAll(p)).clip; return ops.updateClip(p, c.id, { fadeIn: int(0, c.duration >> 1), fadeOut: int(0, c.duration >> 1) }) },
  }
  const id = () => pick(ops.placeAll(p)).clip.id
  for (let i = 0; i < steps; i++) {
    if (!p.storyline.length) p = edits.append()
    const name = pick(Object.keys(edits))
    p = edits[name]()
    after(p, name)
  }
}
