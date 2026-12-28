/**
 * What must be true of any project, whatever was done to it. Plain sentences about what is not.
 * Runs in the page too, so it uses nothing from outside.
 */
export function broken(p) {
  const out = []
  const whole = (n, what) => { if (!Number.isInteger(n)) out.push(`${what} is not a whole number: ${n}`) }
  const fps = p.settings.fps.num / p.settings.fps.den
  const seen = new Set()
  const spare = c => {
    if (c.kind === 'compound') {
      const inside = p.compounds?.[c.compoundId]
      if (!inside) out.push(`${c.name}: its compound is missing`)
      return inside ? inside.storyline.reduce((n, i) => n + i.duration, 0) : Infinity
    }
    const a = c.assetId && p.assets[c.assetId]
    if (c.kind === 'media' && !a) out.push(`${c.name}: its media is missing from the project`)
    if (!a || a.kind === 'image') return Infinity
    return Math.floor((c.retime ? c.retime.points.at(-1).at : a.seconds * fps) + 1e-6)
  }
  const clip = c => {
    const name = `${c.kind} "${c.name}"`
    if (seen.has(c.id)) out.push(`${name}: its id is used twice`)
    seen.add(c.id)
    whole(c.start, `${name} start`); whole(c.duration, `${name} length`); whole(c.fadeIn, `${name} fade in`); whole(c.fadeOut, `${name} fade out`)
    if (!(c.duration >= 1)) out.push(`${name}: length ${c.duration}`)
    if (c.start < 0) out.push(`${name}: starts before its source, at ${c.start}`)
    if (c.start + c.duration > Math.max(1, spare(c))) out.push(`${name}: runs past the end of its source, ${c.start}+${c.duration} of ${spare(c)}`)
    if (c.fadeIn < 0 || c.fadeOut < 0 || c.fadeIn > c.duration || c.fadeOut > c.duration) out.push(`${name}: fades ${c.fadeIn}/${c.fadeOut} do not fit in ${c.duration} frames`)
    for (const [prop, list] of Object.entries(c.keys ?? {})) {
      if (!list?.length) out.push(`${name}: empty keyframe list for ${prop}`)
      list?.forEach((k, i) => {
        whole(k.at, `${name} ${prop} keyframe`)
        if (!Number.isFinite(k.value)) out.push(`${name}: ${prop} keyframe value ${k.value}`)
        if (i && k.at <= list[i - 1].at) out.push(`${name}: ${prop} keyframes out of order`)
      })
    }
    for (const v of [c.opacity, c.volumeDb, ...Object.values(c.transform)]) if (!Number.isFinite(v)) out.push(`${name}: a value is ${v}`)
    c.retime?.points.forEach((k, i, all) => { if (i && !(k.at > all[i - 1].at)) out.push(`${name}: speed points out of order`) })
  }
  const line = (items, where) => {
    const lanes = new Map()
    let at = 0
    items.forEach((i, n) => {
      clip(i)
      const next = items[n + 1]
      if (i.transition && (!next || i.kind === 'gap' || next.kind === 'gap' || i.transition.duration > Math.min(i.duration, next.duration))) out.push(`${where}: dissolve after "${i.name}" does not fit`)
      for (const c of i.connected) {
        clip(c)
        whole(c.offset, `"${c.name}" offset`)
        if (c.kind === 'gap') out.push(`${where}: a gap is connected on lane ${c.lane}`)
        if (!c.lane) out.push(`${where}: connected "${c.name}" is on lane 0`)
        if (at + c.offset < 0) out.push(`${where}: "${c.name}" starts before the film`)
        lanes.set(c.lane, [...(lanes.get(c.lane) ?? []), { name: c.name, from: at + c.offset, to: at + c.offset + c.duration }])
      }
      at += i.duration
    })
    for (const [lane, list] of lanes) {
      list.sort((a, b) => a.from - b.from)
      list.forEach((c, i) => { if (i && c.from < list[i - 1].to) out.push(`${where}: "${list[i - 1].name}" and "${c.name}" overlap on lane ${lane} (${list[i - 1].from}-${list[i - 1].to}, ${c.from}-${c.to})`) })
    }
  }
  line(p.storyline, 'timeline')
  for (const c of Object.values(p.compounds ?? {})) { seen.clear(); line(c.storyline, `compound "${c.name}"`) }
  return out
}
