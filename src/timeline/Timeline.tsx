/**
 * The magnetic timeline. A drag never writes to the store while it moves: it shows `preview`, an edit of the project as
 * it was when the drag began, and writes that edit once on release. So a drag is one undo step and Escape just drops it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { setKey, stretchClip } from '../core/craft'
import * as ops from '../core/ops'
import { valueAt } from '../core/animate'
import { useEditor } from '../core/store'
import { fpsOf, timecode } from '../core/time'
import type { Id, PlacedClip, Project } from '../core/types'
import { Presence } from '../collab/Presence'
import { useRetention } from '../retention'
import { clipRate, localAt, MAX_DB, MIN_DB, speedLabel, VIDEO_PROPS } from '../ui/controls'
import { useControls, type KeyPick } from '../ui/controlState'
import { useUi } from '../ui/uiState'
import { ClipMenu } from './ClipMenu'
import { at, ClipView } from './ClipView'
import { Header } from './Header'
import {
  DOWN_H, MAX_ZOOM, MIN_ZOOM, PAD, SNAP_PX, STORY_H, clampLane, frameAt, laneAt, laneHeight, laneTop, layoutFor, moveDrag, nearestSnap, snapSpan, trimDrag,
  storyIndexFor, trimSnapPoints, xOf, type Layout, canSlip, cutAt, toolDrag, keyDrag, louder, volumeDrag,
} from './math'
import { forgetText, paintBox, paintScene } from './motion'
import { drawRuler } from './ruler'
import { useShortcuts, type Commands, type Edge } from './shortcuts'
import './timeline.css'

const RULER_H = 24
const CHUNK = 400
const ASSET_TYPE = 'application/x-seender-asset'

interface Preview {
  project: Project
  /** Clips being dragged. */
  ids: Id[]
  layout: Layout
  snap: number | null
  trim?: { id: Id; edge: 'start' | 'end'; limit: boolean; mode?: 'roll' | 'slip' }
}

interface Pointer { clientX: number; clientY: number }

const REACH = 20_000
const slides = { x: new WeakMap<HTMLElement, Animation>(), y: new WeakMap<HTMLElement, Animation>() }
/**
 * Puts a line, or the box under the pointer, at `to`. It is a stopped animation, wound to the right moment, because Chromium works out the layers of the whole
 * page again for every new `transform`, but not for this. With many clips that took longer than a frame.
 */
function slide(el: HTMLElement, to: number, way: 'x' | 'y' = 'x') {
  let line = slides[way].get(el)
  if (!line) {
    // Two properties, so that both ways add up.
    const steps = way === 'x' ? { transform: [`translateX(${-REACH}px)`, `translateX(${REACH}px)`] } : { translate: [`0 ${-REACH}px`, `0 ${REACH}px`] }
    line = el.animate(steps, { duration: 2 * REACH, fill: 'both' })
    line.pause()
    slides[way].set(el, line)
  }
  line.currentTime = Math.max(-REACH, Math.min(REACH, to)) + REACH
}

/** The zoom the clips were drawn at, and which part of the film: pixels at that zoom. */
interface Drawn { ppf: number; lo: number; hi: number }
const CROWD = 150
/** How long the view must rest before the clips themselves come back. */
const REST_MS = 120
/** How fast a zoom glides: two thirds of the way in this time. */
const GLIDE_MS = 40

const setNotice = (hint: string) => useUi.setState({ hint })

const drawAt = (ppf: number, from: number, width: number): Drawn => ({ ppf, lo: from - CHUNK / 2, hi: from + width + CHUNK * 1.5 })

/** Whether what is drawn still serves a view of `from` to `to` in a film that ends at `end`, all in pixels at zoom `ppf`. */
const holds = (d: Drawn, ppf: number, from: number, to: number, end: number) => d.ppf === ppf && Math.max(PAD, from) >= d.lo && Math.min(to, end) <= d.hi

export function Timeline() {
  const project = useEditor(s => s.project)
  const selection = useEditor(s => s.selection)
  const tool = useEditor(s => s.tool)
  const ppf = useEditor(s => s.pxPerFrame)
  const report = useRetention()
  const picked = useControls(s => s.key)

  const body = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLCanvasElement>(null)
  const playheadEl = useRef<HTMLDivElement>(null)
  const skimmerEl = useRef<HTMLDivElement>(null)
  const snapEl = useRef<HTMLDivElement>(null)
  const cutEl = useRef<HTMLDivElement>(null)
  const tipEl = useRef<HTMLDivElement>(null)
  const ghostEl = useRef<HTMLDivElement>(null)

  const [view, setView] = useState({ width: 800, height: 260, from: 0 })
  const [preview, setPreviewState] = useState<Preview | null>(null)
  const [edge, setEdgeState] = useState<Edge | null>(null)
  const notice = useUi(s => s.hint)
  const [ghost, setGhost] = useState<{ name: string; w: number; h: number } | null>(null)

  const shown = preview?.project ?? project
  const placed = useMemo(() => ops.placeAll(shown), [shown])
  const duration = useMemo(() => placed.reduce((n, c) => Math.max(n, c.at + c.clip.duration), 0), [placed])
  const restLayout = useMemo(() => layoutFor(project, view.height), [project, view.height])
  const layout = preview?.layout ?? restLayout
  const contentW = Math.ceil(xOf(duration, ppf) + view.width * 0.6)
  const pendingScroll = useRef<number | null>(null)

  // While the view zooms or scrolls, one painted picture of the clips in view stands in for them (motion.ts), and the clips
  // themselves stay as they were, hidden. They are drawn again when the view rests. A drag always shows the real ones.
  const [stirred, setStirred] = useState(false)
  const moving = stirred && !preview
  const viewFrom = pendingScroll.current === null ? view.from : Math.floor(pendingScroll.current / CHUNK) * CHUNK
  const [held, setHeld] = useState<Drawn>({ ppf, lo: 0, hi: 0 })
  const drawn = moving || holds(held, ppf, viewFrom, viewFrom + view.width + CHUNK, xOf(duration, ppf)) ? held : drawAt(ppf, viewFrom, view.width)
  if (drawn !== held) setHeld(drawn)

  const grades = useMemo(() => new Map(report.clips.map(c => [c.clipId, c])), [report.clips])
  /** The storyline clip that comes after each one. */
  const after = useMemo(() => new Map(shown.storyline.map((c, i) => [c.id, shown.storyline[i + 1]?.id])), [shown])
  /** The edges that light up: a rolled cut does on both of its sides. */
  const edges = useMemo(() => {
    const lit = new Map<Id, 'start' | 'end'>()
    if (!edge) return lit
    const next = edge.mode === 'roll' ? after.get(edge.id) : undefined
    if (next) lit.set(next, 'start')
    return lit.set(edge.id, edge.edge)
  }, [edge, after])

  // Event handlers live longer than a render, so they read the latest values here.
  const now = useRef({ layout, placed, selection, edges, grades, picked, moving })
  now.current = { layout, placed, selection, edges, grades, picked, moving }
  const edgeRef = useRef<Edge | null>(null)
  const drag = useRef<{ cancel(): void } | null>(null)
  const hover = useRef<Pointer | null>(null)
  const snapFrame = useRef<number | null>(null)
  snapFrame.current = preview?.snap ?? null

  const setEdge = useCallback((e: Edge | null) => { edgeRef.current = e; setEdgeState(e) }, [])

  // ---------------------------------------------------------------- things that move without rendering

  /** Where the view stands, as last read. Reading it from the page makes the browser lay everything out, so moving a line must not. */
  const seat = useRef({ left: 0, top: 0, width: 0 })
  const place = useCallback((el: HTMLElement | null, frame: number | null) => {
    if (!el) return
    const { left, width } = seat.current
    const x = frame === null ? -10 : xOf(frame, useEditor.getState().pxPerFrame) - left
    el.style.display = frame === null || x < -1 || x > width ? 'none' : 'block'
    slide(el, x)
  }, [])

  /** Frame and clip under the pointer, snapped when snapping is on. Finding what to snap to goes through the whole film: `snaps` false skips it. */
  const probe = useCallback((e: Pointer, snaps = true) => {
    const sc = scroller.current!
    const rect = sc.getBoundingClientRect()
    const x = e.clientX - rect.left + sc.scrollLeft
    const y = e.clientY - rect.top + sc.scrollTop
    const s = useEditor.getState()
    const raw = Math.max(0, frameAt(x, s.pxPerFrame))
    const point = snaps && s.snapping ? nearestSnap([...ops.snapPoints(s.project), s.playhead], raw, SNAP_PX / s.pxPerFrame) : null
    return { x, y, raw, frame: point ?? Math.round(raw), inRuler: e.clientY < rect.top }
  }, [])

  const drawHover = useCallback(() => {
    const e = hover.current
    const sc = scroller.current
    const cut = cutEl.current
    if (!sc || !cut) return
    // The skimmer steps aside while something is being dragged.
    if (!e || drag.current) { place(skimmerEl.current, null); cut.style.display = 'none'; return }
    const s = useEditor.getState()
    const blading = s.tool === 'blade'
    const { frame, raw, x, y, inRuler } = probe(e, blading)
    place(skimmerEl.current, blading ? null : Math.round(raw))
    const l = now.current.layout
    const under = blading && !inRuler && ops.placeAll(s.project).find(c => {
      const top = laneTop(l, c.lane)
      return x >= xOf(c.at, s.pxPerFrame) && x < xOf(c.at + c.clip.duration, s.pxPerFrame) && y >= top && y < top + laneHeight(c.lane)
    })
    if (!under) { cut.style.display = 'none'; return }
    place(cut, frame)
    cut.style.top = `${RULER_H + laneTop(l, under.lane) - seat.current.top}px`
    cut.style.height = `${laneHeight(under.lane)}px`
  }, [place, probe])

  const motionEl = useRef<HTMLCanvasElement>(null)
  const boxEl = useRef<HTMLCanvasElement>(null)
  /** Paints the box being dragged at the next frame; nothing to paint without one. */
  const boxPainter = useRef<{ frame: number; paint: (() => void) | null }>({ frame: 0, paint: null })
  const motion = useRef<{ kind: 'zoom' | 'scroll' | null; timer: number; again: number; shows: readonly unknown[] }>({ kind: null, timer: 0, again: 0, shows: [] })

  const paintMotion = useCallback((anew = false) => {
    const { moving, ...scene } = now.current, m = motion.current, canvas = motionEl.current, sc = scroller.current
    if (!moving || !canvas || !sc) return
    const s = useEditor.getState()
    const { left, top, width } = seat.current
    const shows = [left, top, width, sc.clientHeight, s.pxPerFrame, scene.placed, scene.selection, scene.edges, scene.grades, scene.picked, window.devicePixelRatio]
    if (!anew && shows.every((v, i) => v === m.shows[i])) return
    m.shows = shows
    paintScene(canvas, {
      ...scene, project: s.project, ppf: s.pxPerFrame, left, top, width, height: shows[3] as number,
      ready: m.kind === 'zoom' ? null : () => { m.again ||= requestAnimationFrame(() => { m.again = 0; paintMotion(true) }) },
    })
  }, [])

  /** The view stands still, or something needs the clips themselves: they come back at once. */
  const settle = useCallback(() => {
    const m = motion.current
    if (!m.kind) return
    m.kind = null
    m.shows = []
    clearTimeout(m.timer)
    flushSync(() => setStirred(false))
  }, [])

  const stir = useCallback((kind: 'zoom' | 'scroll') => {
    if (drag.current) return
    const m = motion.current
    m.kind = kind
    clearTimeout(m.timer)
    m.timer = window.setTimeout(settle, REST_MS)
    setStirred(true)
  }, [settle])
  useEffect(() => () => { clearTimeout(motion.current.timer); cancelAnimationFrame(motion.current.again) }, [])

  /** What the ruler shows now: it is only drawn again when that changes. */
  const rulerShows = useRef<readonly unknown[]>([])
  const sync = useCallback(() => {
    const sc = scroller.current
    if (!sc) return
    const s = useEditor.getState()
    // Read everything first, then write.
    const left = sc.scrollLeft, width = sc.clientWidth, height = sc.clientHeight
    seat.current = { left, top: sc.scrollTop, width }
    const drawing = [width, left, s.pxPerFrame, s.project.settings.fps, s.project.markers, window.devicePixelRatio] as const
    if (ruler.current && drawing.some((v, i) => v !== rulerShows.current[i])) {
      rulerShows.current = drawing
      drawRuler(ruler.current, width, RULER_H, left, s.pxPerFrame, s.project.settings.fps, s.project.markers)
    }
    drawHover()
    place(playheadEl.current, s.playhead)
    place(snapEl.current, snapFrame.current)
    paintMotion()
    const from = Math.floor(left / CHUNK) * CHUNK
    setView(v => (v.from === from && v.width === width && v.height === height ? v : { from, width, height }))
  }, [place, drawHover, paintMotion])

  /** A turned page has put its place in `seat` already; the clips are drawn there at once. */
  const onScroll = useCallback(() => {
    const sc = scroller.current!
    if (sc.scrollLeft !== seat.current.left || sc.scrollTop !== seat.current.top) stir('scroll')
    boxPainter.current.paint?.()
    sync()
  }, [stir, sync])

  useLayoutEffect(() => {
    if (pendingScroll.current !== null) { scroller.current!.scrollLeft = pendingScroll.current; pendingScroll.current = null }
    sync()
  }, [ppf, project, preview, view.width, view.height, tool, moving, selection, grades, picked, edges, sync])

  useEffect(() => {
    const observer = new ResizeObserver(sync)
    // The ruler is a drawing: it needs a new one when its letters have arrived.
    void document.fonts?.load("11px 'Google Sans Flex'").then(() => { rulerShows.current = []; forgetText(); sync() }, () => {})
    observer.observe(scroller.current!)
    return () => observer.disconnect()
  }, [sync])

  useEffect(() => useEditor.subscribe((s, old) => {
    if (s.playhead === old.playhead) return
    const { left, width } = seat.current
    const x = xOf(s.playhead, s.pxPerFrame) - left
    // Turn the page when the playhead leaves the window.
    if (!drag.current && (x < 0 || x > width - 16)) {
      const sc = scroller.current!
      sc.scrollLeft = left + (s.rate < 0 || (!s.rate && x < 0) ? x - width * 0.85 : x - width * 0.1)
      seat.current.left = sc.scrollLeft
    }
    place(playheadEl.current, s.playhead)
  }), [place])

  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 2500); return () => clearTimeout(t) }, [notice])

  // ---------------------------------------------------------------- zoom

  /** The zoom that shows the whole film. Zooming out further than that would only make it tiny. */
  const fitZoom = useCallback(() => {
    const total = ops.projectDuration(useEditor.getState().project)
    return total ? (scroller.current!.clientWidth - PAD - 40) / total : null
  }, [])

  /** Where the last zoom kept the playhead. Asked again at every step, rounding would walk it away from there. */
  const anchor = useRef({ frame: -1, left: 0, at: 0 })
  /** Zooms around the playhead. When it is out of view it comes in at the edge it is behind. */
  const zoomNow = useCallback((next: number) => {
    const sc = scroller.current!
    const s = useEditor.getState()
    next = Math.max(next, Math.min(s.pxPerFrame, fitZoom() ?? 0))
    const left = pendingScroll.current ?? sc.scrollLeft, width = sc.clientWidth
    const head = xOf(s.playhead, s.pxPerFrame) - left, h = anchor.current
    const same = h.frame === s.playhead && Math.abs(h.left - left) <= 1 && h.at <= width
    const at = same ? h.at : head < 0 ? width * 0.1 : head > width ? width * 0.9 : head
    if (next !== s.pxPerFrame) stir('zoom')
    s.setZoom(next)
    const set = useEditor.getState().pxPerFrame
    if (set === s.pxPerFrame) return
    pendingScroll.current = Math.max(0, xOf(s.playhead, set) - at)
    anchor.current = { frame: s.playhead, left: pendingScroll.current, at }
  }, [fitZoom, stir])

  /** A wheel or a key asks for a zoom, and the view glides there. More of them on the way move the goal. */
  const glide = useRef({ goal: 0, raf: 0, last: 0 })
  const stopGlide = useCallback(() => { cancelAnimationFrame(glide.current.raf); glide.current.raf = 0 }, [])
  useEffect(() => stopGlide, [stopGlide])
  const zoomTo = useCallback((next: number) => { stopGlide(); zoomNow(next) }, [stopGlide, zoomNow])
  const zoomBy = useCallback((factor: number, direct = false) => {
    const g = glide.current, ppf = useEditor.getState().pxPerFrame
    const least = Math.max(MIN_ZOOM, Math.min(ppf, fitZoom() ?? 0))
    g.goal = Math.max(least, Math.min(MAX_ZOOM, (g.raf ? g.goal : ppf) * factor))
    if (direct) return zoomTo(g.goal)
    if (g.raf) return
    const step = (now: number) => {
      const from = useEditor.getState().pxPerFrame, way = g.goal / from
      const share = matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 1 - Math.exp(-Math.max(1, Math.min(50, now - g.last)) / GLIDE_MS)
      g.last = now
      zoomNow(Math.abs(Math.log(way)) < 0.01 ? g.goal : from * way ** share)
      const { pxPerFrame } = useEditor.getState()
      g.raf = pxPerFrame === from || pxPerFrame === g.goal ? 0 : requestAnimationFrame(step)
    }
    g.last = performance.now() - 16
    g.raf = requestAnimationFrame(step)
  }, [fitZoom, zoomNow, zoomTo])

  const fit = useCallback(() => {
    stopGlide()
    const sc = scroller.current!
    const zoom = fitZoom()
    if (!zoom) return
    const was = useEditor.getState().pxPerFrame
    useEditor.getState().setZoom(zoom)
    // Only a new zoom draws again and takes this up; left behind, it would pull the view back at some later edit.
    if (useEditor.getState().pxPerFrame !== was) pendingScroll.current = 0
    sc.scrollLeft = 0
  }, [fitZoom, stopGlide])

  /** The speed menu under the selected clip. */
  const speedMenu = useCallback(() => {
    settle()
    const id = useEditor.getState().selection[0]
    const r = (scroller.current!.querySelector(`[data-id="${id}"]`) ?? scroller.current!).getBoundingClientRect()
    useControls.setState({ menu: { kind: 'speed', x: Math.max(8, r.left), y: r.top } })
  }, [settle])

  const commands = useMemo<Commands>(() => ({
    speedMenu,
    dragging: () => !!drag.current,
    zoomBy, fit, edge: edgeRef, setEdge, notice: setNotice,
  }), [zoomBy, fit, setEdge, speedMenu])
  useShortcuts(commands)

  useEffect(() => {
    const el = body.current!
    let turned = -Infinity
    const wheel = (e: WheelEvent) => {
      const sc = scroller.current!
      const unit = e.deltaMode === 1 ? 16 : 1
      e.preventDefault()
      if (e.ctrlKey || e.altKey || e.metaKey) {
        const delta = (e.deltaY || e.deltaX) * unit
        // A trackpad, or a wheel that spins fast, is smooth by itself: only the single notches of a mouse need a glide.
        zoomBy(Math.exp(-Math.max(-60, Math.min(60, delta)) * 0.005), Math.abs(delta) < 40 || e.timeStamp - turned < 50)
        turned = e.timeStamp
      } else if (e.shiftKey) sc.scrollTop += (e.deltaY || e.deltaX) * unit
      else {
        sc.scrollLeft += (e.deltaX || e.deltaY) * unit
        if (e.deltaX) sc.scrollTop += e.deltaY * unit
      }
    }
    // Two fingers on a touch screen. The second one ends what the first one began.
    const fingers = new Map<number, { x: number; y: number }>()
    let pinch: { apart: number; ppf: number } | null = null
    let chosen: { ids: Id[]; edge: Edge | null } = { ids: [], edge: null }
    const apart = () => { const [a, b] = [...fingers.values()]; return Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }
    const press = (e: PointerEvent) => {
      stopGlide()
      if (e.pointerType !== 'touch') return
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (fingers.size < 2) { chosen = { ids: useEditor.getState().selection, edge: edgeRef.current }; return }
      e.stopPropagation()
      e.preventDefault()
      if (fingers.size === 2) {
        drag.current?.cancel()
        useEditor.getState().select(chosen.ids)
        setEdge(chosen.edge)
      }
      pinch = fingers.size === 2 ? { apart: apart(), ppf: useEditor.getState().pxPerFrame } : null
    }
    const move = (e: PointerEvent) => {
      const finger = fingers.get(e.pointerId)
      if (!finger) return
      finger.x = e.clientX
      finger.y = e.clientY
      if (pinch) zoomTo(pinch.ppf * apart() / pinch.apart)
    }
    const lift = (e: PointerEvent) => { if (fingers.delete(e.pointerId)) pinch = null }
    // Safari tells of a pinch on the trackpad this way, other browsers with a wheel and Ctrl.
    let began = 1
    const gesture = (e: Event) => {
      e.preventDefault()
      if (fingers.size) return
      if (e.type === 'gesturestart') began = useEditor.getState().pxPerFrame
      else zoomTo(began * (e as Event & { scale: number }).scale)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('pointerdown', press, true)
    el.addEventListener('gesturestart', gesture)
    el.addEventListener('gesturechange', gesture)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', lift)
    window.addEventListener('pointercancel', lift)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('pointerdown', press, true)
      el.removeEventListener('gesturestart', gesture)
      el.removeEventListener('gesturechange', gesture)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', lift)
      window.removeEventListener('pointercancel', lift)
    }
  }, [zoomBy, zoomTo, stopGlide, setEdge])

  // ---------------------------------------------------------------- pointer

  /**
   * Follow the pointer until it is released. `move` runs on every change, also while the view scrolls by itself at an edge.
   * Escape runs `cancel`.
   */
  const track = useCallback((down: Pointer, move: (p: Pointer, dragged: boolean) => void, up: (dragged: boolean) => void, cancel: () => void) => {
    let last: Pointer = down
    let dragged = false
    let raf = 0
    const run = () => { move(last, dragged); drawHover() }
    const autoScroll = () => {
      const sc = scroller.current!
      const r = sc.getBoundingClientRect()
      const over = last.clientX < r.left + 24 ? last.clientX - r.left - 24 : last.clientX > r.right - 24 ? last.clientX - r.right + 24 : 0
      const before = sc.scrollLeft
      if (dragged && over) sc.scrollLeft += Math.max(-24, Math.min(24, over))
      if (sc.scrollLeft !== before) run()
      raf = requestAnimationFrame(autoScroll)
    }
    const onMove = (e: PointerEvent) => {
      last = { clientX: e.clientX, clientY: e.clientY }
      hover.current = last
      dragged ||= Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 3
      run()
    }
    const end = () => {
      drag.current = null
      cancelAnimationFrame(raf)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', abort)
      window.removeEventListener('keydown', onKey, true)
      setPreviewState(null); setGhost(null)
      if (tipEl.current) tipEl.current.style.display = 'none'
    }
    const onUp = () => { end(); up(dragged) }
    const abort = () => { end(); cancel() }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      abort()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', abort)
    window.addEventListener('keydown', onKey, true)
    drag.current = { cancel: abort }
    raf = requestAnimationFrame(autoScroll)
  }, [drawHover])

  useEffect(() => () => drag.current?.cancel(), [])

  /** Keep a preview only when it differs, so moving within one frame renders nothing. */
  const lastKey = useRef('')
  const setPreview = useCallback((key: string, make: () => Preview) => {
    if (key === lastKey.current) return
    lastKey.current = key
    setPreviewState(make())
  }, [])

  const startSeek = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    const s = useEditor.getState()
    s.setRate(0)
    const seek = (p: Pointer) => useEditor.getState().seek(probe(p).frame)
    // The playhead itself is one of probe's snap points; a scrub must not stick to where it already is.
    const scrub = (p: Pointer) => {
      const { raw } = probe(p)
      const st = useEditor.getState()
      const point = st.snapping ? nearestSnap(ops.snapPoints(st.project), raw, SNAP_PX / st.pxPerFrame) : null
      st.seek(point ?? raw)
    }
    seek(e)
    track(e, scrub, () => {}, () => useEditor.getState().seek(s.playhead))
  }

  /** What the pointer is on. While the view moves the clips are hidden, so they come back first. */
  const under = (e: React.MouseEvent): HTMLElement => {
    if (!motion.current.kind) return e.target as HTMLElement
    settle()
    return document.elementFromPoint(e.clientX, e.clientY) as HTMLElement
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const sc = scroller.current!
    const rect = sc.getBoundingClientRect()
    // Leave the scrollbars to the browser.
    if (e.button !== 0 || e.clientX - rect.left >= sc.clientWidth || e.clientY - rect.top >= sc.clientHeight) return
    e.preventDefault()
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    const s = useEditor.getState()
    const at = probe(e)
    const target = under(e)
    const id = target.closest<HTMLElement>('[data-id]')?.dataset.id
    const additive = e.shiftKey || e.metaKey || e.ctrlKey
    const found = id ? ops.findPlaced(s.project, id) : undefined

    if (s.tool === 'blade') {
      if (id) s.edit(p => ops.blade(p, at.frame, id))
      return
    }
    useControls.setState({ key: null })
    if (!found || !id) return startBox(e, at, additive)

    const key = target.closest<HTMLElement>('[data-key]')
    if (key) return startKey(e, id, Number(key.dataset.key), key.dataset.volume !== undefined)
    if (target.closest('[data-vol]') && !additive) return startVolume(e, at, id)
    if (target.closest('[data-stretch]') && !additive) return startStretch(e, at, id)

    const fade = target.closest<HTMLElement>('[data-fade]')?.dataset.fade
    if (fade && !additive) return startFade(e, id, fade as 'fadeIn' | 'fadeOut')

    const clipEl = target.closest<HTMLElement>('.tl-clip')!.getBoundingClientRect()
    const grip = Math.min(s.tool === 'trim' ? 14 : 7, clipEl.width / 3)
    const side = e.clientX - clipEl.left <= grip ? 'start' : clipEl.right - e.clientX <= grip ? 'end' : null
    if (s.tool === 'trim' && !additive) {
      const cut = side && cutAt(s.project, id, side)
      if (cut) return startTool(e, at, cut, 'roll')
      if (!side && canSlip(s.project, found.clip)) return startTool(e, at, id, 'slip')
    }
    if (side && !additive) return startTrim(e, at, id, side)
    startMove(e, at, id, additive)
  }

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    drag.current?.cancel()
    const target = under(e)
    const id = target.closest<HTMLElement>('[data-id]')?.dataset.id
    const s = useEditor.getState()
    const found = id ? ops.findPlaced(s.project, id) : undefined
    if (id && found && !s.selection.includes(id)) s.select([id])
    const key = target.closest<HTMLElement>('[data-key]')
    if (key && found) useControls.setState({ key: { id: found.clip.id, at: found.clip.start + Number(key.dataset.key), volume: key.dataset.volume !== undefined } })
    if (!id) s.select([])
    setEdge(null)
    useControls.setState({ menu: { kind: key ? 'key' : 'clip', x: e.clientX, y: e.clientY } })
  }

  /** The label that follows the pointer while something is dragged. */
  const showTip = (p: Pointer, text: string, limit = false) => {
    const tip = tipEl.current!
    const r = body.current!.getBoundingClientRect()
    tip.textContent = text
    tip.className = limit ? 'tl-tip limit' : 'tl-tip'
    tip.style.display = 'block'
    tip.style.transform = `translate(${Math.max(4, Math.min(r.width - tip.offsetWidth - 4, p.clientX - r.left - tip.offsetWidth / 2))}px, ${Math.max(2, p.clientY - r.top - 34)}px)`
  }

  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`

  /** Roll the cut after clip `id`, or slip `id`. */
  const startTool = (e: React.PointerEvent, at: ReturnType<typeof probe>, id: Id, mode: 'roll' | 'slip') => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    s.select([id])
    setEdge({ id, edge: 'end', mode })
    const layout = now.current.layout
    let want = 0
    let moved = 0
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      want = Math.round((probe(p).x - at.x) / useEditor.getState().pxPerFrame)
      const t = toolDrag(base, id, mode, want)
      moved = t.delta
      setPreview(`${mode}:${want}:${t.delta}`, () => ({ project: t.project, ids: [], layout, snap: mode === 'roll' ? g.at + g.clip.duration + t.delta : null, trim: { id, edge: 'end', limit: t.limit, mode } }))
      // Slip counts the source: a drag to the right shows an earlier part.
      showTip(p, `${mode === 'roll' ? 'Roll' : 'Slip'} ${signed(mode === 'roll' ? t.delta : -t.delta)} frames`, t.limit)
    }, dragged => { if (dragged && moved) useEditor.getState().edit(q => toolDrag(q, id, mode, moved).project) }, () => {})
  }

  /** The end of the speed bar: the same part of the file in more or less time. */
  const startStretch = (e: React.PointerEvent, at: ReturnType<typeof probe>, id: Id) => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    s.select([id])
    setEdge(null)
    const layout = now.current.layout
    let length = g.clip.duration
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      length = Math.max(1, g.clip.duration + Math.round((probe(p).x - at.x) / useEditor.getState().pxPerFrame))
      const project = stretchClip(base, id, length)
      const is = ops.findPlaced(project, id)!.clip
      setPreview(`stretch:${length}`, () => ({ project, ids: [], layout, snap: null, trim: { id, edge: 'end', limit: false } }))
      showTip(p, `${speedLabel(clipRate(is))}  |  ${timecode(is.duration, base.settings.fps)}`)
    }, dragged => { if (dragged) useEditor.getState().edit(q => stretchClip(q, id, length)) }, () => {})
  }

  /** A keyframe on the clip: a click picks it and puts the playhead on it, a drag moves it. */
  const startKey = (e: React.PointerEvent, id: Id, frame: number, volume: boolean) => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    if (!s.selection.includes(id)) s.select([id])
    setEdge(null)
    const layout = now.current.layout
    const props = volume ? ['volumeDb' as const] : VIDEO_PROPS
    const db = volume ? valueAt(g.clip, 'volumeDb', frame) : 0
    const pick: KeyPick = { id, at: g.clip.start + frame, volume }
    useControls.setState({ key: pick })
    // Done again on the film as it is at the end: someone else may have changed it during the drag.
    let result: ((q: Project) => Project) | null = null
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      const to = localAt(frame + Math.round((p.clientX - e.clientX) / useEditor.getState().pxPerFrame), 0, g.clip.duration)
      const level = Math.max(MIN_DB, Math.min(MAX_DB, Math.round((db + (e.clientY - p.clientY) * 0.5) * 10) / 10))
      const op = result = keyDrag(g.clip, props, frame, to, volume ? level : undefined)
      useControls.setState({ key: { ...pick, at: g.clip.start + to } })
      setPreview(`key:${to}:${level}`, () => ({ project: op(base), ids: [], layout, snap: null, trim: { id, edge: 'start', limit: false } }))
      showTip(p, volume ? `${level.toFixed(1)} dB  |  ${timecode(g.at + to, base.settings.fps)}` : timecode(g.at + to, base.settings.fps))
    }, dragged => {
      if (!dragged) return useEditor.getState().seek(g.at + frame)
      if (result) useEditor.getState().edit(result)
    }, () => useControls.setState({ key: pick }))
  }

  /** The volume line: drag to set the level, Alt-click to put a keyframe on it. */
  const startVolume = (e: React.PointerEvent, at: ReturnType<typeof probe>, id: Id) => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    setEdge(null)
    if (e.altKey) {
      const frame = localAt(Math.round(at.raw), g.at, g.clip.duration)
      s.edit(p => setKey(p, id, 'volumeDb', frame))
      useControls.setState({ key: { id, at: g.clip.start + frame, volume: true } })
      return
    }
    const layout = now.current.layout
    let result: ((q: Project) => Project) | null = null
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      const by = (e.clientY - p.clientY) * 0.5
      const op = result = volumeDrag(g.clip, by)
      setPreview(`vol:${by}`, () => ({ project: op(base), ids: [], layout, snap: null, trim: { id, edge: 'start', limit: false } }))
      showTip(p, `${louder(valueAt(g.clip, 'volumeDb', at.raw - g.at), by).toFixed(1)} dB`)
    }, dragged => { if (dragged && result) useEditor.getState().edit(result) }, () => {})
  }

  const startBox = (e: React.PointerEvent, at: ReturnType<typeof probe>, additive: boolean) => {
    const before = useEditor.getState().selection
    setEdge(null)
    let last: Pointer = e
    let hit: PlacedClip[] = []
    /** The clips between where the drag began and where the pointer is now. */
    const reach = () => {
      const to = probe(last, false)
      const x = Math.min(at.x, to.x), y = Math.min(at.y, to.y), w = Math.abs(to.x - at.x), h = Math.abs(to.y - at.y)
      const { layout: l, placed } = now.current, { pxPerFrame } = useEditor.getState()
      hit = placed.filter(c => {
        const top = laneTop(l, c.lane)
        return xOf(c.at, pxPerFrame) < x + w && xOf(c.at + c.clip.duration, pxPerFrame) > x && top < y + h && top + laneHeight(c.lane) > y
      })
      return { x, y, w, h }
    }
    const canvas = boxEl.current!, painter = boxPainter.current
    const close = () => { cancelAnimationFrame(painter.frame); boxPainter.current = { frame: 0, paint: null }; canvas.hidden = true }
    // Choosing hundreds of clips anew for each move is slow. So one painted picture shows them, and they are chosen once, at the end.
    painter.paint = () => {
      painter.frame ||= requestAnimationFrame(() => {
        painter.frame = 0
        const sc = scroller.current!, box = reach()
        paintBox(canvas, { layout: now.current.layout, ppf: useEditor.getState().pxPerFrame, left: sc.scrollLeft, top: sc.scrollTop, width: sc.clientWidth, height: sc.clientHeight }, box, hit)
        canvas.hidden = false
        if (!additive && useEditor.getState().selection.length) useEditor.getState().select([])
      })
    }
    track(e, (p, dragged) => {
      if (!dragged) return
      last = p
      painter.paint!()
    }, dragged => {
      close()
      const s = useEditor.getState()
      if (dragged) {
        reach()
        const ids = hit.map(c => c.clip.id)
        return s.select(additive ? [...new Set([...before, ...ids])] : ids)
      }
      if (!additive) s.select([])
      // A film that is playing plays on from here.
      s.seek(at.frame)
    }, () => { close(); useEditor.getState().select(before) })
  }

  const startMove = (e: React.PointerEvent, at: ReturnType<typeof probe>, id: Id, additive: boolean) => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    const was = s.selection
    const toggle = (e.metaKey || e.ctrlKey) && was.includes(id)
    const ids = was.includes(id) ? was : additive ? [...was, id] : [id]
    if (!toggle) s.select(ids)
    setEdge(null)
    const offset = at.x - xOf(g.at, s.pxPerFrame)
    const layout = now.current.layout
    const moving = ids.includes(id) ? ids : [id]
    const points = ops.snapPoints(ops.deleteClips(base, moving, true))
    let result: ((p: Project) => Project) | null = null
    let ghosted = false
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      const st = useEditor.getState()
      const to = probe(p)
      const r = body.current!.getBoundingClientRect()
      const away = p.clientY < r.top || p.clientY > r.bottom || p.clientX < 0 || p.clientX > window.innerWidth
      let lane = clampLane(base, laneAt(layout, to.y), moving)
      let left = Math.max(0, frameAt(to.x - offset, st.pxPerFrame))
      if (ops.isSound(base, g.clip) && g.lane !== 0 && lane >= 0) lane = -1
      let line: number | null = null
      if (lane !== 0 && st.snapping) {
        const snapped = snapSpan([...points, st.playhead], left, g.clip.duration, SNAP_PX / st.pxPerFrame)
        left = snapped.start
        line = snapped.line
      }
      left = Math.max(0, Math.round(left))
      const op = (q: Project) => moveDrag(q, moving, id, lane, left, to.raw)
      // Let go outside the timeline and nothing moves.
      result = away ? null : op
      if (away) setPreview('away', () => ({ project: base, ids: moving, layout, snap: null }))
      else setPreview(`${lane}:${left}:${line}:${lane ? '' : storyIndexFor(base, moving, to.raw)}`, () => ({ project: op(base), ids: moving, layout, snap: line }))
      if (!ghosted) { ghosted = true; setGhost({ name: g.clip.name, w: g.clip.duration * st.pxPerFrame, h: laneHeight(g.lane) }) }
      requestAnimationFrame(() => {
        const el = ghostEl.current
        if (!el) return
        // Over a lane the clip itself already follows the pointer.
        const seen = lane === 0 || away
        el.style.visibility = seen ? 'visible' : 'hidden'
        // Moving what is hidden costs as much as a new picture of the page.
        if (!seen) return
        slide(el, p.clientX - r.left - offset)
        slide(el, p.clientY - r.top - laneHeight(g.lane) / 2, 'y')
      })
    }, dragged => {
      const st = useEditor.getState()
      if (dragged) { if (result) st.edit(result); return }
      if (toggle) return st.select(was.filter(x => x !== id))
      if (!additive) st.select([id])
      st.seek(at.frame)
    }, () => useEditor.getState().select(was))
  }

  const startFade = (e: React.PointerEvent, id: Id, side: 'fadeIn' | 'fadeOut') => {
    const s = useEditor.getState()
    const base = s.project
    const { clip } = ops.findPlaced(base, id)!
    s.select([id])
    const layout = now.current.layout
    let result = -1
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      const by = Math.round((p.clientX - e.clientX) / useEditor.getState().pxPerFrame) * (side === 'fadeIn' ? 1 : -1)
      const frames = Math.max(0, Math.min(clip.duration - clip[side === 'fadeIn' ? 'fadeOut' : 'fadeIn'], clip[side] + by))
      result = frames
      const next = ops.updateClip(base, id, { [side]: frames })
      setPreview(String(frames), () => ({ project: next, ids: [], layout, snap: null, trim: { id, edge: 'start', limit: false } }))
      const tip = tipEl.current!
      const r = body.current!.getBoundingClientRect()
      tip.textContent = `${side === 'fadeIn' ? 'Fade in' : 'Fade out'}  ${(frames / fpsOf(base.settings.fps)).toFixed(2)} s`
      tip.className = 'tl-tip'
      tip.style.display = 'block'
      tip.style.transform = `translate(${Math.max(4, Math.min(r.width - tip.offsetWidth - 4, p.clientX - r.left - tip.offsetWidth / 2))}px, ${Math.max(2, p.clientY - r.top - 34)}px)`
    }, dragged => { if (dragged && result >= 0) useEditor.getState().edit(q => ops.updateClip(q, id, { [side]: result })) }, () => {})
  }

  const startTrim = (e: React.PointerEvent, at: ReturnType<typeof probe>, id: Id, side: 'start' | 'end') => {
    const s = useEditor.getState()
    const base = s.project
    const g = ops.findPlaced(base, id)!
    s.select([id])
    setEdge({ id, edge: side })
    const from = side === 'start' ? g.at : g.at + g.clip.duration
    const points = trimSnapPoints(base, id, side)
    const layout = now.current.layout
    let delta = 0
    lastKey.current = ''
    track(e, (p, dragged) => {
      if (!dragged) return
      const st = useEditor.getState()
      const to = probe(p)
      let want = Math.round((to.x - at.x) / st.pxPerFrame)
      let line = st.snapping ? nearestSnap([...points, st.playhead], from + (to.x - at.x) / st.pxPerFrame, SNAP_PX / st.pxPerFrame) : null
      if (line !== null) want = line - from
      const t = trimDrag(base, id, side, want)
      delta = t.delta
      if (t.delta !== want) line = null
      // In the storyline the start of a clip stays put and what follows ripples, so the line marks the edge as grabbed.
      setPreview(`${want}:${t.delta}:${t.limit}:${line}`, () => ({ project: t.project, ids: [], layout, snap: line, trim: { id, edge: side, limit: t.limit } }))
      const tip = tipEl.current!
      const r = body.current!.getBoundingClientRect()
      const length = g.clip.duration + t.change
      tip.textContent = `${t.change > 0 ? '+' : t.change < 0 ? '−' : ''}${Math.abs(t.change)}  |  ${timecode(length, base.settings.fps)}`
      tip.className = t.limit ? 'tl-tip limit' : 'tl-tip'
      tip.style.display = 'block'
      const x = Math.max(4, Math.min(r.width - tip.offsetWidth - 4, p.clientX - r.left - tip.offsetWidth / 2))
      tip.style.transform = `translate(${x}px, ${Math.max(2, p.clientY - r.top - 34)}px)`
    }, dragged => { if (dragged && delta) useEditor.getState().edit(q => ops.trimClip(q, id, side, delta)) }, () => {})
  }

  // ---------------------------------------------------------------- drop from the browser

  const dragging = useRef<{ asset: string; clip: ReturnType<typeof ops.clipFromAsset> } | null>(null)
  const dropOp = useRef<((p: Project) => Project) | null>(null)

  const clearDrop = useCallback(() => {
    lastKey.current = ''
    dropOp.current = null
    setPreviewState(null)
  }, [])

  useEffect(() => {
    // The data of a drag can only be read where it starts and where it is dropped, so note the asset at the start.
    let asset = ''
    const start = (e: DragEvent) => { asset = e.dataTransfer?.getData(ASSET_TYPE) ?? ''; dragging.current = null }
    const end = () => { asset = ''; dragging.current = null; clearDrop() }
    const el = body.current!
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes(ASSET_TYPE)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      const s = useEditor.getState()
      const found = s.project.assets[asset]
      if (!found) return
      if (dragging.current?.asset !== asset) dragging.current = { asset, clip: ops.clipFromAsset(s.project, found) }
      const { clip } = dragging.current
      const at = probe(e)
      const layout = now.current.layout
      let lane = at.inRuler ? 1 : clampLane(s.project, laneAt(layout, at.y), [])
      const sound = ops.isSound(s.project, clip)
      if (sound && lane >= 0) lane = -1
      let left = Math.round(at.raw)
      let line: number | null = null
      if (lane !== 0 && s.snapping) {
        const snapped = snapSpan([...ops.snapPoints(s.project), s.playhead], at.raw, clip.duration, SNAP_PX / s.pxPerFrame)
        left = Math.max(0, Math.round(snapped.start))
        line = snapped.line
      }
      const op = (p: Project) => (lane === 0 ? ops.insertClips(p, [clip], left, false) : ops.connectClip(p, clip, left, lane))
      dropOp.current = op
      setPreview(`drop:${lane}:${left}:${line}`, () => ({ project: op(s.project), ids: [clip.id], layout, snap: line }))
    }
    const leave = (e: DragEvent) => { if (!el.contains(e.relatedTarget as Node | null)) clearDrop() }
    const drop = (e: DragEvent) => {
      const id = e.dataTransfer?.getData(ASSET_TYPE)
      if (!id) return
      e.preventDefault()
      // A drop without a preview (the drag began in another window) still has to land somewhere sensible.
      if (asset !== id || !dropOp.current) { asset = id; over(e) }
      const op = dropOp.current
      const clip = dragging.current?.clip
      end()
      if (op && clip) { useEditor.getState().edit(op); useEditor.getState().select([clip.id]) }
    }
    window.addEventListener('dragstart', start)
    window.addEventListener('dragend', end)
    // Entering a clip that slid under the pointer must be accepted too, or releasing there drops nothing.
    const enter = (e: DragEvent) => { if (e.dataTransfer?.types.includes(ASSET_TYPE)) e.preventDefault() }
    el.addEventListener('dragenter', enter)
    el.addEventListener('dragover', over)
    el.addEventListener('dragleave', leave)
    el.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragstart', start)
      window.removeEventListener('dragend', end)
      el.removeEventListener('dragenter', enter)
      el.removeEventListener('dragover', over)
      el.removeEventListener('dragleave', leave)
      el.removeEventListener('drop', drop)
    }
  }, [probe, setPreview, clearDrop])

  // ---------------------------------------------------------------- picture

  /** With this many clips in view each is a few pixels wide: they jump to their new place, because sliding them all is slow. */
  const crowded = useMemo(() => placed.filter(c => xOf(c.at + c.clip.duration, drawn.ppf) >= drawn.lo && xOf(c.at, drawn.ppf) <= drawn.hi).length > CROWD, [placed, drawn])

  /** Everything in the box, in pixels at the zoom it was drawn at. */
  const clips = useMemo(() => {
    const { ppf, lo, hi } = drawn
    const chosen = new Set(selection)
    const trimming = tool === 'trim'
    const seen = placed.filter(c => xOf(c.at + c.clip.duration, ppf) >= lo && xOf(c.at, ppf) <= hi)
      // A fixed order keeps the DOM still while clips slide past each other, so the slide can be animated.
      .sort((a, b) => (a.clip.id < b.clip.id ? -1 : 1))
    // What ties a connected clip to the storyline. Among hundreds they are one drawing: an element each is slow.
    const links = seen.filter(c => c.lane !== 0).map(({ clip, lane, at }) => {
      const y = lane > 0 ? laneTop(layout, lane) + laneHeight(lane) : layout.storyTop + STORY_H
      return { id: clip.id, sound: clip.use === 'audio' || lane < 0, x: Math.round(xOf(at, ppf)) + 1, y, h: Math.max(0, (lane > 0 ? layout.storyTop : laneTop(layout, lane)) - y) }
    })
    let cut = 0
    const transitions = shown.storyline.flatMap(item => {
      cut += item.duration
      if (!item.transition) return []
      const w = Math.max(16, item.transition.duration * ppf)
      return [{ id: item.id, x: xOf(cut, ppf) - w / 2, w }]
    })
    return (
      <>
            {crowded ? (
              <svg className="tl-links" aria-hidden>
                {[false, true].map(sound => (
                  <path key={String(sound)} className={sound ? 'sound' : undefined} d={links.filter(l => l.sound === sound).map(l => `M${l.x} ${l.y}h2v${l.h}h-2z`).join('')} />
                ))}
              </svg>
            ) : links.map(l => <div key={`line-${l.id}`} className={`tl-link${l.sound ? ' sound' : ''}`} style={{ ...at(l.x, l.y, false), height: l.h }} />)}
            {seen.map(c => {
              // Whole pixels: sharp edges. Between two pixels an edge is a blur, which the browser sometimes kept when the clip was sharp again.
              const x = Math.round(xOf(c.at, ppf))
              // In a trim the clips behind it only move along: a width that flickers by a pixel would paint each of them again.
              const w = Math.max(1, preview?.trim && !crowded ? Math.round(c.clip.duration * ppf) : Math.round(xOf(c.at + c.clip.duration, ppf)) - x)
              const from = Math.max(0, Math.floor(lo - x))
              const g = grades.get(c.clip.id)
              const trimmed = preview?.trim?.id === c.clip.id ? preview.trim : null
              const next = after.get(c.clip.id)
              const chosenEdge = edges.get(c.clip.id) ?? null
              // A slipped clip has both of its edges at the limit.
              const limit = trimmed?.limit ? trimmed.mode === 'slip' ? 'both' : trimmed.edge
                : preview?.trim?.mode === 'roll' && preview.trim.limit && next !== c.clip.id && chosenEdge === 'start' ? 'start' : null
              const pick = picked?.id === c.clip.id ? picked : null
              return (
                <ClipView crowded={crowded} key={c.clip.id} clip={c.clip} asset={c.clip.assetId ? shown.assets[c.clip.assetId] : undefined}
                  project={c.clip.kind === 'compound' ? shown : undefined}
                  fps={shown.settings.fps} lane={c.lane} x={x} y={laneTop(layout, c.lane)} w={w} h={laneHeight(c.lane)} ppf={ppf}
                  from={from} span={Math.max(0, Math.ceil(Math.min(w, hi - x)) - from)}
                  selected={chosen.has(c.clip.id)} dragged={!!preview?.ids.includes(c.clip.id)}
                  edge={chosenEdge} limit={limit} slips={trimming && canSlip(shown, c.clip)}
                  rollStart={trimming && !!cutAt(shown, c.clip.id, 'start')} rollEnd={trimming && !!cutAt(shown, c.clip.id, 'end')}
                  pickedAt={pick?.at ?? null} pickedVolume={!!pick?.volume}
                  grade={g?.grade} reasons={g?.reasons.join('\n')} />
              )
            })}
            {transitions.map(t => (
              <div key={`x-${t.id}`} className="tl-dissolve" title="Cross Dissolve"
                style={{ transform: `translate(${t.x}px, ${layout.storyTop + 20}px)`, width: t.w }}>
                <svg viewBox="0 0 16 16" width="14" height="14"><path d="M1 2l7 6-7 6zM15 2L8 8l7 6z" fill="currentColor" /></svg>
              </div>
            ))}
      </>
    )
  }, [placed, shown, after, layout, drawn, crowded, preview, tool, edges, picked, selection, grades])

  return (
    <section className={`timeline tool-${tool}${preview ? ' previewing' : ''}${preview && !preview.trim && !crowded ? ' sliding' : ''}${preview?.trim ? ' trimming' : ''}`}>
      <Header onZoom={zoomTo} onFit={fit} least={duration ? (view.width - PAD - 40) / duration : null} notice={setNotice} />
      <div className="tl-body" ref={body}>
        <canvas ref={ruler} className="tl-ruler" style={{ height: RULER_H }} data-testid="ruler"
          onPointerDown={startSeek}
          onPointerMove={e => { hover.current = { clientX: e.clientX, clientY: e.clientY }; drawHover() }}
          onPointerLeave={() => { if (!drag.current) { hover.current = null; drawHover() } }} />
        <div className="tl-scroll" ref={scroller} onScroll={onScroll} onPointerDown={onPointerDown} onContextMenu={onContextMenu}
          onPointerMove={e => { hover.current = { clientX: e.clientX, clientY: e.clientY }; drawHover() }}
          onPointerLeave={() => { if (!drag.current) { hover.current = null; drawHover() } }}>
          <div className="tl-content" style={{ width: contentW, height: layout.height }}>
            <div className={`tl-drawn${crowded ? ' crowded' : ''}`} style={moving ? { contentVisibility: 'hidden' } : undefined}>
              <div className="tl-lane0" style={{ top: layout.storyTop, height: STORY_H }} />
              {clips}
            </div>
            {!shown.storyline.length && <div className="tl-empty" style={{ top: layout.storyTop, height: STORY_H, width: view.width - PAD * 2 }}>Drag media here</div>}
          </div>
        </div>
        <canvas ref={motionEl} className="tl-motion" data-testid="motion" hidden={!moving} style={{ top: RULER_H, width: view.width, height: view.height }} />
        <canvas ref={boxEl} className="tl-box" data-testid="box" hidden style={{ top: RULER_H, width: view.width, height: view.height }} />
        <div className="tl-overlay">
          <div ref={skimmerEl} className="tl-skimmer" data-testid="skimmer" />
          <div ref={playheadEl} className="tl-playhead" data-testid="playhead" />
          <div ref={snapEl} className="tl-snap" data-testid="snapline" />
          <div ref={cutEl} className="tl-cut" data-testid="cutline" />
        </div>
        <Presence scroller={scroller} layout={layout} />
        {ghost && <div ref={ghostEl} className="tl-ghost" style={{ width: ghost.w, height: ghost.h, maxWidth: DOWN_H * 12 }}>{ghost.name}</div>}
        <div ref={tipEl} className="tl-tip" />
        {preview && <div className="tl-shield" />}
        {notice && <div className="tl-notice">{notice}</div>}
      </div>
      <ClipMenu notice={setNotice} />
    </section>
  )
}
