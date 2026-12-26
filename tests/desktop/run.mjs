/**
 * The real Linux app from import to finished movie. Needs `npm run dev` running and a debug build (cargo build in src-tauri).
 *   SEENDER_MEDIA=a.mp4,b.mp4,voice.wav node tests/desktop/run.mjs
 * Set WAYLAND_DISPLAY to a hidden compositor and XDG_DATA_HOME to an empty folder: the app keeps its projects there.
 * The system's file windows cannot be driven, so the test answers for them.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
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
  await wait(2500)
  await app.shot(path.join(out, 'desktop-editor.png'))

  // The voice much too loud on purpose: it has to be heard, and the movie must not clip.
  await app.run(`const ops = await import('/src/core/ops.ts'), s = window.editor.getState(); s.seek(0); s.select([])
    s.edit(p => ops.placeAll(p).filter(c => c.clip.assetId && !p.assets[c.clip.assetId].hasVideo).reduce((q, c) => ops.updateClip(q, c.clip.id, { volumeDb: 12 }), p))`)
  await press(' ')
  const meter = await app.run(`let most = 0
    for (let i = 0; i < 50; i++) {
      for (const bar of document.querySelectorAll('.viewer-meter i')) most = Math.max(most, 100 - parseFloat(bar.style.clipPath.replace('inset(', '').split(' ')[1]))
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
  for (const [name, frame] of [['plain and see-through', 30], ['early dissolve', film.cut - 8], ['late dissolve', film.cut + 8], ['fade out', film.total - 6]]) {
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
    const made = execFileSync('ffmpeg', ['-v', 'error', '-i', movie, '-vf', `select=eq(n\\,${frame}),scale=${W}:${H}:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    const off = seen.reduce((n, x, i) => n + Math.abs(x - made[i]), 0) / seen.length
    const light = seen.reduce((n, x) => n + x, 0) / seen.length
    check(`viewer and movie agree: ${name}`, seen.length === made.length && off < 4, `off by ${off.toFixed(1)} of 255, brightness ${light.toFixed(0)}`)
  }

  await click('Close')
  await click('Export Final Cut XML')
  await click('Save .fcpxml')
  await until('the XML', `return /^Saved as/.test(document.querySelector('[role=dialog] [role=status]')?.innerText ?? '')`)
  copyFileSync(target.xml, path.join(out, 'desktop-project.fcpxml'))
  check('Final Cut XML is saved', true)
  await click('Close')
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
