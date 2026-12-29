/**
 * The real Linux app from import to finished movie. Needs `npm run dev` running and a debug build (cargo build in src-tauri).
 *   SEENDER_MEDIA=a.mp4,b.mp4,voice.wav node tests/desktop/run.mjs
 * Set WAYLAND_DISPLAY to a hidden compositor and XDG_DATA_HOME to an empty folder: the app keeps its projects there.
 * The system's file windows cannot be driven, so the test answers for them.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { start } from './driver.mjs'

/** The loudest sample of a movie: 1 is as loud as a file can be. */
function peakOf(file) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 })
  let most = 0
  for (let i = 0; i + 4 <= raw.length; i += 4) most = Math.max(most, Math.abs(raw.readFloatLE(i)))
  return most
}

const media = process.env.SEENDER_MEDIA?.split(',')
if (!media || !process.env.XDG_DATA_HOME) throw new Error('Set SEENDER_MEDIA and XDG_DATA_HOME')
const out = process.env.SEENDER_SHOTS ?? process.env.XDG_DATA_HOME
mkdirSync(out, { recursive: true })
const binary = new URL('../../src-tauri/target/debug/seender', import.meta.url).pathname
const isSound = f => /\.(wav|mp3|m4a|aac|ogg|flac)$/i.test(f)
let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`) }
const wait = ms => new Promise(r => setTimeout(r, ms))

const READY = `for (let i = 0; i < 100 && !(window.editor && document.querySelector('.toolbar')); i++) await new Promise(r => setTimeout(r, 100));`
let app = await start(binary)
const until = async (what, body, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await app.run(body)) return true
  throw new Error(`waited too long for: ${what}`)
}
const click = name => app.run(`const b = [...document.querySelectorAll('button')].find(b => b.offsetParent && (b.getAttribute('aria-label') ?? b.innerText.trim()) === args[0]); if (!b) throw new Error('no button ' + args[0]); b.click()`, name)
const press = key => app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: args[0], code: args[1], bubbles: true, cancelable: true }))`, key, key === ' ' ? 'Space' : key.length === 1 ? `Key${key.toUpperCase()}` : key)
const bright = `const c = document.querySelector('[data-testid=viewer-canvas]'), t = new OffscreenCanvas(32, 32), g = t.getContext('2d'); g.drawImage(c, 0, 0, 32, 32);
  const seen = new Set(), d = g.getImageData(0, 0, 32, 32).data; for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); return seen.size > 5`

try {
  const target = await app.run(`${READY}
    const { invoke } = window.__TAURI_INTERNALS__, real = window.fetch
    const files = await Promise.all(args[0].map(path => invoke('open_media', { path })))
    const movie = await invoke('begin_media_copy', { id: crypto.randomUUID(), name: 'movie.mp4' }), xml = await invoke('begin_media_copy', { id: crypto.randomUUID(), name: 'project.fcpxml' })
    const answers = { pick_media: files, export_dialog: movie, save_dialog: xml }
    window.fetch = (url, o) => { const cmd = String(url).split('/').pop(); return String(url).startsWith('ipc:') && cmd in answers
      ? Promise.resolve(new Response(JSON.stringify(answers[cmd]), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })) : real.call(window, url, o) }
    return { movie, xml }`, media)
  await click('Import media')
  await until('the media in the browser', `return document.querySelectorAll('.tile').length === ${media.length}`)
  await until('thumbnails', `return [...document.querySelectorAll('.tile canvas')].every(c => !c.hidden)`)
  check('import and thumbnails', true)
  for (const [i, f] of media.entries()) {
    await app.run(`document.querySelectorAll('.tile')[args[0]].click()`, i)
    if (isSound(f)) await press('Home')
    await press(isSound(f) ? 'q' : 'e')
  }
  // A dissolve with the button, then a fade and a see-through picture in picture.
  await app.run(`const s = window.editor.getState(); s.select([s.project.storyline[0].id])`)
  await click('Cross dissolve')
  const film = await app.run(`
    const ops = await import('/src/core/ops.ts'), s = window.editor.getState()
    s.edit(p => { const last = p.storyline.at(-1); const q = ops.updateClip(p, last.id, { fadeOut: 20 })
      return ops.connectClip(q, { ...ops.clipFromAsset(q, q.assets[p.storyline[0].assetId], 0, 40), opacity: 0.5, transform: { x: 0.1, y: -0.2, scale: 0.4, rotation: 10 } }, 20) })
    s.seek(30); s.select([])
    const p = window.editor.getState().project
    return { settings: p.settings, cut: p.storyline[0].duration, dissolve: p.storyline[0].transition?.duration, total: ops.projectDuration(p) }`)
  check('the dissolve button works', film.dissolve > 1, `${film.dissolve} frames`)
  await until('a picture in the viewer', bright)
  check('the viewer shows a picture', true)
  await until('a score', `return /^[+-]\\d/.test(document.querySelector('.evalbar')?.innerText.trim() ?? '')`, 60_000)
  // Each small picture was once decoded from its key frame again: three clips took over ten seconds here.
  const pictures = Date.now()
  await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Z', code: 'KeyZ', shiftKey: true, bubbles: true }))`)
  await until('the small pictures in the clips', `const strips = [...document.querySelectorAll('.tl-clip canvas.tl-film')].filter(c => c.width)
    return strips.length > 0 && strips.every(c => { const d = c.getContext('2d').getImageData(0, 4, c.width, 1).data; for (let x = 4; x < c.width; x += 8) if (!d[x * 4 + 3]) return false; return true })`, 30_000)
  check('every clip is full of small pictures', Date.now() - pictures < 6000, `after ${((Date.now() - pictures) / 1000).toFixed(1)} s`)
  await wait(2500)
  await app.shot(path.join(out, 'desktop-editor.png'))

  // The voice much too loud on purpose: it has to be heard, and the movie must not clip.
  await app.run(`const ops = await import('/src/core/ops.ts'), s = window.editor.getState(); s.seek(0); s.select([])
    s.edit(p => ops.placeAll(p).filter(c => c.clip.assetId && !p.assets[c.clip.assetId].hasVideo).reduce((q, c) => ops.updateClip(q, c.clip.id, { volumeDb: 12 }), p))`)
  await press(' ')
  const meter = await app.run(`let most = 0
    for (let i = 0; i < 50; i++) {
      for (const bar of document.querySelectorAll('.viewer-meter i')) most = Math.max(most, 100 - parseFloat(bar.style.backgroundSize || '100'))
      await new Promise(r => setTimeout(r, 30))
    }
    return { most, at: window.editor.getState().playhead }`)
  await press(' ')
  check('it plays with sound', meter.most > 10 && meter.at > 10, `meter ${meter.most.toFixed(0)}%, frame ${meter.at}`)

  await click('Share: export movie')
  const t0 = Date.now()
  await click('Export')
  await until('the export', `const t = document.querySelector('.export-status')?.innerText ?? ''; if (/failed/i.test(t)) throw new Error(t); return /^Saved to/.test(t)`, 240_000)
  const said = await app.run(`return document.querySelector('.export-status').innerText`)
  await app.shot(path.join(out, 'desktop-exported.png'))
  const movie = path.join(out, 'desktop-export.mp4')
  copyFileSync(target.movie, movie)
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', movie]))
  const v = info.streams.find(s => s.codec_type === 'video')
  check('the movie has every frame', +v.nb_read_packets === film.total && v.width === film.settings.width, `${v.nb_read_packets} frames ${v.width}x${v.height}, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${said.replace(/.*\(/s, '').replace(')', '')}`)
  check('the movie has sound', info.streams.some(s => s.codec_type === 'audio'))
  const peak = peakOf(movie)
  check('loud sound does not clip', peak > 0.8 && peak < 1, `peak ${peak.toFixed(3)}`)

  // What the viewer draws must be what the movie shows.
  const W = 90, H = Math.round(W * film.settings.height / film.settings.width)
  const agree = async (file, name, frame) => {
    const seen = await app.run(`
      const { Compositor } = await import('/src/media/compositor.ts'), p = window.editor.getState().project, k = new Compositor()
      const big = new OffscreenCanvas(p.settings.width, p.settings.height); k.draw(big.getContext('2d'), await k.prepare(p, args[0])); k.dispose()
      // The plain average of each block, as FFmpeg's 'area' does: a canvas skips pixels when it shrinks this much.
      const [w, h] = [args[1], args[2]], bw = big.width / w, bh = big.height / h, d = big.getContext('2d').getImageData(0, 0, big.width, big.height).data
      const sum = new Float64Array(w * h * 3), n = new Float64Array(w * h)
      for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
        const to = Math.min(h - 1, Math.floor(y / bh)) * w + Math.min(w - 1, Math.floor(x / bw)), at = (y * big.width + x) * 4
        n[to]++; for (let c = 0; c < 3; c++) sum[to * 3 + c] += d[at + c]
      }
      return [...sum].map((v, i) => Math.round(v / n[Math.floor(i / 3)]))`, frame, W, H)
    // To RGB at full size first, as the viewer does. In one step FFmpeg takes a rough short cut, off by 6 in blue on busy footage.
    const made = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${frame}),scale=flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp,scale=${W}:${H}:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    const off = seen.reduce((n, x, i) => n + Math.abs(x - made[i]), 0) / seen.length
    const light = seen.reduce((n, x) => n + x, 0) / seen.length
    check(`viewer and movie agree: ${name}`, seen.length === made.length && off < 4, `off by ${off.toFixed(1)} of 255, brightness ${light.toFixed(0)}`)
  }
  for (const [name, frame] of [['plain and see-through', 30], ['early dissolve', film.cut - 8], ['late dissolve', film.cut + 8], ['fade out', film.total - 6]])
    await agree(movie, name, frame)

  await click('Close')
  // The save window answers with one path for everything: the picture is copied away before the XML takes its place.
  await app.run(`window.editor.getState().seek(30)`)
  await click('Save this frame as a picture (Shift+F)')
  await until('the saved frame', `return /^Saved the frame/.test(document.querySelector('.notice')?.innerText ?? '')`)
  const still = path.join(out, 'desktop-frame.png')
  copyFileSync(target.xml, still)
  const png = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', still])).streams[0]
  check('the frame is saved as a full-size picture', png.codec_name === 'png' && png.width === film.settings.width && png.height === film.settings.height, `${png.codec_name} ${png.width}x${png.height}`)
  await click('Export Final Cut XML')
  await click('Save .fcpxml')
  await until('the XML', `return /^Saved as/.test(document.querySelector('[role=dialog] [role=status]')?.innerText ?? '')`)
  copyFileSync(target.xml, path.join(out, 'desktop-project.fcpxml'))
  check('Final Cut XML is saved', true)
  await click('Close')

  // Keyframes, speed, colour and a compound, one after another. The first film comes back afterwards.
  const parts = await app.run(`
    const ops = await import('/src/core/ops.ts'), craft = await import('/src/core/craft.ts'), { NEUTRAL } = await import('/src/core/color.ts'), s = window.editor.getState()
    window.__film = s.project
    const videos = Object.values(s.project.assets).filter(a => a.kind === 'video' && a.hasVideo)
    const parts = {}
    let q = { ...s.project, storyline: [] }
    const add = (name, asset, length, change = (p) => p, start = 15) => {
      q = ops.appendClips(q, [ops.clipFromAsset(q, asset, start, length)])
      const id = q.storyline.at(-1).id
      q = change(q, id)
      parts[name] = { at: ops.startOf(q, q.storyline.length - 1), length: q.storyline.at(-1).duration }
    }
    const one = videos[0], two = videos[1] ?? videos[0]
    const line = (p, id, prop, from, to, frames) => craft.setKeys(p, id, prop, [{ frame: 0, value: from }, { frame: frames - 1, value: to }])
    add('zoom', one, 30, (p, id) => line(line(p, id, 'scale', 1, 1.6, 30), id, 'rotation', 0, 6, 30))
    add('pan', two, 30, (p, id) => line(ops.updateClip(p, id, { transform: { x: 0, y: 0, scale: 1.4, rotation: 0 } }), id, 'x', -0.1, 0.1, 30))
    add('ramp', one, 60, (p, id) => craft.speedRamp(p, id, 0.5, 2))
    add('reversed', two, 45, (p, id) => craft.setSpeed(p, id, -1))
    add('colour', one, 30, (p, id) => ops.updateClip(p, id, { color: { ...NEUTRAL, look: 'teal-orange', exposure: 0.5, contrast: 0.2 } }))
    add('compound', one, 30, (p, id) => {
      let r = ops.connectClip(p, { ...ops.clipFromAsset(p, two, 30, 30), transform: { x: 0.1, y: -0.2, scale: 0.4, rotation: -8 } }, ops.startOf(p, p.storyline.length - 1))
      const pip = r.storyline.at(-1).connected[0].id
      r = line(r, pip, 'x', -0.12, 0.12, 30)
      const g = craft.groupClips(r, [id])
      r = ops.updateClip(g.project, g.id, { opacity: 0.9, transform: { x: 0.02, y: 0.03, scale: 0.85, rotation: 4 }, color: { ...NEUTRAL, look: 'warm-film' } })
      return r
    })
    add('slow zoom', one, 1, (p, id) => line(craft.holdFrame(p, id, 0, 59), id, 'scale', 1, 1.06, 60))
    add('animated title', two, 30, (p, id) => {
      const r = ops.connectClip(p, ops.titleClip(p, 'Zooming words', {}, 1), ops.startOf(p, p.storyline.length - 1))
      return line(r, r.storyline.at(-1).connected[0].id, 'scale', 0.6, 2, 30)
    })
    s.edit(() => q)
    s.seek(0)
    return parts`)
  await click('Share: export movie')
  const t1 = Date.now()
  await click('Export')
  await until('the second export', `const t = document.querySelector('.export-status')?.innerText ?? ''; if (/failed/i.test(t)) throw new Error(t); return /^Saved to/.test(t)`, 600_000)
  const moving = path.join(out, 'desktop-picture.mp4')
  copyFileSync(target.movie, moving)
  await click('Close')
  const all = Object.values(parts).reduce((n, x) => n + x.length, 0)
  console.log(`     ${all} frames in ${((Date.now() - t1) / 1000).toFixed(1)} s`)
  // The preset in the window, and then a limit that the first try cannot meet.
  await click('Share: export movie')
  await app.run(`[...document.querySelectorAll('.export-presets button')].find(b => b.innerText.startsWith('Under 10 MB')).click()`)
  await click('Export')
  await until('the export under 10 MB', `const t = document.querySelector('.export-status')?.innerText ?? ''; if (/failed/i.test(t)) throw new Error(t); return /^Saved to/.test(t)`, 240_000)
  const kept = await app.run(`return document.querySelector('.export-status').innerText`)
  await app.shot(path.join(out, 'desktop-under-10.png'))
  check('Under 10 MB: the file is under it', statSync(target.movie).size <= 10_000_000 && !/over 10 MB/.test(kept), `${statSync(target.movie).size} bytes`)
  await click('Close')
  const limit = 900_000
  const small = await app.run(`
    const { exportMovie } = await import('/src/media/export.ts'), { project } = window.editor.getState(), notes = new Set()
    const o = { format: 'mp4', width: project.settings.width, height: project.settings.height, fps: project.settings.fps, videoBitrate: 1500000, audioBitrate: 96000, maxBytes: args[0] }
    const r = await exportMovie(project, o, (f, n) => notes.add(n), new AbortController().signal)
    return { bytes: r.bytes, shrunk: r.shrunk, again: [...notes].filter(n => /trying again/.test(n)).length }`, limit)
  copyFileSync(target.movie, path.join(out, 'desktop-limited.mp4'))
  const fits = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', target.movie])).streams.find(s => s.codec_type === 'video')
  const whole = await app.run(`const ops = await import('/src/core/ops.ts'); return ops.projectDuration(window.editor.getState().project)`)
  check('a film over its limit is made again smaller, whole and under it', small.again === 1 && small.bytes <= limit && statSync(target.movie).size === small.bytes && fits.width === small.shrunk?.width && +fits.nb_read_packets === whole,
    `${small.bytes} of ${limit} bytes, ${fits.width}x${fits.height}, ${fits.nb_read_packets} of ${whole} frames`)
  check('nothing half made is left beside it', !existsSync(`${target.movie}.part`))
  const mid = name => parts[name].at + Math.floor(parts[name].length / 2)
  for (const name of ['zoom', 'pan', 'ramp', 'reversed', 'colour', 'compound', 'animated title']) await agree(moving, name, mid(name))
  await agree(moving, 'ramp, fast end', parts.ramp.at + parts.ramp.length - 3)

  // A still picture under a slow zoom: every frame of the movie changes about as much as the one before.
  const { at, length } = parts['slow zoom']
  const gray = execFileSync('ffmpeg', ['-v', 'error', '-i', moving, '-vf', `select=between(n\\,${at}\\,${at + length - 2}),format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 })
  const size = film.settings.width * film.settings.height
  const steps = []
  for (let f = 1; f < gray.length / size; f++) {
    let n = 0
    for (let i = 0; i < size; i++) n += Math.abs(gray[f * size + i] - gray[(f - 1) * size + i])
    steps.push(n / size)
  }
  const sorted = [...steps].sort((a, b) => a - b), middle = sorted[sorted.length >> 1]
  check('a slow zoom is smooth', steps.length > 40 && sorted[0] > 0.5 * middle && sorted.at(-1) < 1.6 * middle,
    `${steps.length} steps, change ${sorted[0].toFixed(2)} to ${sorted.at(-1).toFixed(2)}, middle ${middle.toFixed(2)}`)

  // Flat colours from a real file come out as they went in. WebKit's own way is up to 5 too dark in green.
  const patches = [[255, 255, 255], [128, 128, 128], [40, 200, 60], [220, 40, 40], [40, 60, 220], [225, 172, 140], [30, 80, 50], [0, 0, 0]]
  const flat = path.join(out, 'patches.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...patches.flatMap(c => ['-f', 'lavfi', '-i', `color=0x${c.map(v => v.toString(16).padStart(2, '0')).join('')}:size=80x160:rate=30:duration=0.5,format=gbrp`]),
    '-filter_complex', `hstack=inputs=${patches.length},scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd,format=yuv420p`, '-c:v', 'libx264', '-crf', '4', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', flat])
  const shown = await app.run(`
    const { Input, BlobSource, ALL_FORMATS } = await import('/node_modules/.vite/deps/mediabunny.js'), { VideoReader } = await import('/src/media/reader.ts')
    const input = new Input({ source: new BlobSource(new Blob([Uint8Array.from(atob(args[0]), c => c.charCodeAt(0))])), formats: ALL_FORMATS })
    const reader = new VideoReader(await input.getPrimaryVideoTrack()), g = new OffscreenCanvas(640, 160).getContext('2d')
    ;(await reader.frameAt(0.2)).draw(g, 0, 0)
    reader.dispose()
    return Array.from({ length: 8 }, (_, i) => [...g.getImageData(i * 80 + 40, 80, 1, 1).data].slice(0, 3))`, readFileSync(flat).toString('base64'))
  const worst = Math.max(...shown.flatMap((c, i) => c.map((v, k) => Math.abs(v - patches[i][k]))))
  check('flat colours come out as they went in', worst <= 2, `at most ${worst} of 255 apart`)

  // The graphics card and the plain processor way colour a picture alike.
  const colour = await app.run(`
    const { colorize } = await import('/src/media/colorFilter.ts'), { bake, applyCube, NEUTRAL } = await import('/src/core/color.ts')
    const cube = bake({ ...NEUTRAL, look: 'teal-orange', exposure: 0.5 })
    const c = new OffscreenCanvas(64, 64), g = c.getContext('2d')
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { g.fillStyle = 'rgb(' + x * 4 + ',' + y * 4 + ',' + ((x + y) * 2) + ')'; g.fillRect(x, y, 1, 1) }
    const want = g.getImageData(0, 0, 64, 64).data
    applyCube(want, cube)
    const done = colorize(c, cube), back = new OffscreenCanvas(64, 64).getContext('2d')
    back.drawImage(done, 0, 0)
    const got = back.getImageData(0, 0, 64, 64).data
    let most = 0
    for (let i = 0; i < got.length; i++) most = Math.max(most, Math.abs(got[i] - want[i]))
    return { webgl: !!new OffscreenCanvas(1, 1).getContext('webgl2'), most }`)
  check('colour on the graphics card matches the processor', colour.most <= 2, `WebGL2 ${colour.webgl ? 'yes' : 'no'}, at most ${colour.most} of 255 apart`)

  // Backwards and fast clips still play in the viewer.
  for (const name of ['reversed', 'ramp']) {
    await app.run(`const s = window.editor.getState(); s.seek(args[0]); s.select([])`, parts[name].at)
    await wait(500)
    await press(' ')
    await wait(1200)
    await press(' ')
    const stats = await app.run(`const d = document.querySelector('[data-testid=viewer-canvas]').dataset; return { drawn: +d.drawn, dropped: +d.dropped }`)
    check(`the viewer keeps up: ${name}`, stats.drawn > stats.dropped, `${stats.drawn} drawn, ${stats.dropped} skipped`)
  }
  await app.run(`window.editor.getState().edit(() => window.__film)`)
  await until('the project to be saved', `return document.querySelector('.save-state').innerText === 'Saved'`)
  await app.stop()

  app = await start(binary)
  await app.run(READY)
  await until('the project after a restart', `return window.editor.getState().project.storyline.length === ${media.filter(f => !isSound(f)).length}`)
  await until('its picture', bright)
  check('after a restart the project and its media are back', true)

  // Deleting a project takes its file away and leaves the user's own media alone.
  const saved = () => readdirSync(process.env.XDG_DATA_HOME, { recursive: true }).filter(f => /projects\/.+\.json$/.test(f))
  const [id, name] = await app.run(`const p = window.editor.getState().project; return [p.id, p.name]`)
  const before = saved()
  await app.run(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Projects').click()`)
  await until('the project list', `return !!document.querySelector('[aria-label="Delete ${name}"]')`)
  await click(`Delete ${name}`)
  await click('Delete')
  await until('another project', `return window.editor.getState().project.id !== '${id}'`)
  await wait(500)
  check('a deleted project is gone and the media files stay', before.some(f => f.includes(id)) && !saved().some(f => f.includes(id)) && media.every(f => existsSync(f)))
} catch (e) {
  check('ran to the end', false, e.message)
  await app.shot(path.join(out, 'desktop-failed.png')).catch(() => {})
} finally { await app.stop() }
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
