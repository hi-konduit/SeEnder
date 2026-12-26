/** The other people, drawn over the timeline: playheads with names, pointers, and outlines on what they have selected. */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { placeAll } from '../core/ops'
import { useEditor } from '../core/store'
import { PAD, laneAt, laneHeight, laneTop, xOf, frameAt, type Layout } from '../timeline/math'
import { live, useCollab, type Transfer } from './state'
import './collab.css'

const WAIT: Record<Transfer, string> = { waiting: 'Waiting for the light copy', sending: 'Sending a copy…', tooBig: 'Too big to send' }

interface Props { scroller: RefObject<HTMLDivElement | null>; layout: Layout }

export function Presence(props: Props) {
  const inRoom = useCollab(s => s.status !== null)
  return inRoom ? <Layer {...props} /> : null
}

function Layer({ scroller, layout }: Props) {
  const peers = useCollab(s => s.peers)
  const transfers = useCollab(s => s.transfers)
  const project = useEditor(s => s.project)
  const ppf = useEditor(s => s.pxPerFrame)
  const [view, setView] = useState({ left: 0, top: 0, ruler: 0 })
  const own = useRef<HTMLDivElement>(null)
  const latest = useRef(layout)
  latest.current = layout

  useEffect(() => {
    const sc = scroller.current!
    const read = () => setView({ left: sc.scrollLeft, top: sc.scrollTop, ruler: sc.offsetTop })
    read()
    sc.addEventListener('scroll', read)
    // Our own pointer, told in frames and lanes: everyone has another zoom and window.
    const body = own.current!.parentElement!
    const move = (e: PointerEvent) => {
      const r = sc.getBoundingClientRect()
      const b = body.getBoundingClientRect()
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) return live.cursor(null)
      const frame = Math.max(0, frameAt(e.clientX - r.left + sc.scrollLeft, useEditor.getState().pxPerFrame))
      // Over the ruler the pointer has no lane.
      if (e.clientY < r.top) return live.cursor({ frame, lane: 0, down: -1 })
      const y = e.clientY - r.top + sc.scrollTop
      const lane = laneAt(latest.current, y)
      live.cursor({ frame, lane, down: (y - laneTop(latest.current, lane)) / laneHeight(lane) })
    }
    const gone = () => live.cursor(null)
    window.addEventListener('pointermove', move)
    document.documentElement.addEventListener('pointerleave', gone)
    return () => {
      sc.removeEventListener('scroll', read)
      window.removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', gone)
      gone()
    }
  }, [scroller])

  const placed = placeAll(project)
  const x = (frame: number) => xOf(frame, ppf) - view.left
  const box = (c: (typeof placed)[number]) => ({
    transform: `translate(${x(c.at)}px, ${laneTop(layout, c.lane) - view.top}px)`,
    width: Math.max(PAD / 2, c.clip.duration * ppf), height: laneHeight(c.lane),
  })

  return (
    <div className="co-layer" ref={own} aria-hidden>
      <div className="co-clips" style={{ top: view.ruler }}>
        {placed.map(c => {
          const state = c.clip.assetId ? transfers[c.clip.assetId] : undefined
          return state && <div key={c.clip.id} className="co-waiting" style={box(c)}><span>{WAIT[state]}</span></div>
        })}
        {peers.map(p => p.selection.map(id => {
          const c = placed.find(c => c.clip.id === id)
          return c && <div key={`${p.id}-${id}`} className="co-outline" data-peer={p.user.name} style={{ ...box(c), borderColor: p.user.color }} />
        }))}
      </div>
      {peers.map(p => (
        <div key={p.id} className="co-playhead" data-peer={p.user.name} style={{ transform: `translateX(${x(p.playhead)}px)`, background: p.user.color }}>
          <span className="co-tag" style={{ background: p.user.color }}>{p.user.name}</span>
        </div>
      ))}
      {peers.map(p => {
        const c = p.cursor
        if (!c) return null
        const y = c.down < 0 ? view.ruler / 2 : view.ruler + laneTop(layout, c.lane) + c.down * laneHeight(c.lane) - view.top
        return (
          <div key={p.id} className="co-cursor" data-peer={p.user.name} style={{ transform: `translate(${x(c.frame)}px, ${y}px)` }}>
            <svg width="12" height="17" viewBox="0 0 12 17"><path d="M1 1v13l3.2-2.8 2 4.6 2.4-1-2-4.5h4.4z" fill={p.user.color} stroke="#fff" strokeWidth="1" /></svg>
            <span className="co-tag" style={{ background: p.user.color }}>{p.user.name}</span>
          </div>
        )
      })}
    </div>
  )
}
