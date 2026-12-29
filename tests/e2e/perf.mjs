/**
 * How smooth the timeline is, and whether it keeps memory: a real built app in a real Chromium, driven by mouse and keys.
 *   node tests/e2e/perf.mjs [name]
 * The film: 50 clips on 6 tracks (storyline, two above, three below) with pictures and waveforms.
 * SEENDER_CLIPS  another number of clips (default 50).   SEENDER_SLOW  slow the processor this many times (default 4, about a school laptop).
 * SEENDER_ONLY   comma-separated parts (skim, scrub, zoom, settle, scroll, trim, drag, box (also its release), split, play, memory).
 * SEENDER_ROUNDS how often the memory part repeats its work (default 8).
 * SEENDER_PERF   folder for <name>.json and <name>.png (default: a temporary one).
 * SEENDER_PROFILE=1  also list the functions that took the most time in each part.
 * SEENDER_TRACE=1    also list what the browser itself spent its time on (style, layers, painting), on the page's own thread.
 * SEENDER_APP    a folder with the built app: made when it is empty, used as it is when not. To compare two versions, run them in turns.
 * CHROMIUM       the browser to run (default /usr/bin/chromium).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build, preview } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-perf-'))
const name = process.argv[2] ?? 'perf'
const out = process.env.SEENDER_PERF ?? temp
const clips = +(process.env.SEENDER_CLIPS ?? 50), slow = +(process.env.SEENDER_SLOW ?? 4)
const only = process.env.SEENDER_ONLY?.split(',')
fs.mkdirSync(out, { recursive: true })
const wait = ms => new Promise(r => setTimeout(r, ms))

const make = (file, ...args) => { execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, path.join(temp, file)]); return path.join(temp, file) }
const video = (file, source, hz) => make(file, '-f', 'lavfi', '-i', `${source}=size=640x360:rate=30`, '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=12`,
  '-c:v', 'libx264', '-preset', 'veryfast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '12')
const media = [video('one.mp4', 'testsrc2', 330), video('two.mp4', 'testsrc', 440), video('three.mp4', 'smptebars', 550),
  make('voice.wav', '-f', 'lavfi', '-i', "aevalsrc='0.6*sin(700*t)*abs(sin(3*t))':d=20"), make('music.wav', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(300*t)*abs(sin(t))':d=60")]

// The app as people get it (React's fast build), only with the store within reach.
const outDir = process.env.SEENDER_APP ?? path.join(temp, 'app')
if (!fs.existsSync(path.join(outDir, 'index.html'))) await build({ root, logLevel: 'error', define: { 'import.meta.env.DEV': 'true' }, build: { outDir, emptyOutDir: true, minify: false } })
const server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } })
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
const problems = []
page.on('pageerror', e => problems.push(`page error: ${e.message}`))
page.on('console', m => { if (m.type() === 'error') problems.push(m.text()) })
const cdp = await context.newCDPSession(page)
await cdp.send('Performance.enable')
const results = { clips, slow, parts: {} }

try {
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.waitForFunction(() => window.editor && document.querySelector('.toolbar'))
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(media)
  await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length === n, media.length, { timeout: 60_000 })

  await page.evaluate(total => {
    const p = window.editor.getState().project, assets = Object.values(p.assets)
    const films = assets.filter(a => a.hasVideo), voice = assets.find(a => a.name.startsWith('voice')), music = assets.find(a => a.name.startsWith('music'))
    let n = 0
    const clip = (kind, name, duration, more = {}) => ({ id: `clip-${n++}`, kind, name, start: 0, duration, enabled: true, use: 'all', volumeDb: 0, fadeIn: 0, fadeOut: 0, opacity: 1,
      transform: { x: 0, y: 0, scale: 1, rotation: 0 }, ...more })
    const storyline = []
    // Ten clips a round: four in the storyline and six hung on them, on two tracks above and three below.
    for (let round = 0; n < total; round++) for (let k = 0; k < 4 && n < total; k++) {
      const film = films[(round + k) % films.length]
      const item = { ...clip('media', `Scene ${round * 4 + k + 1}`, 60 + 15 * k, { assetId: film.id, start: 30 + 10 * k }), connected: [] }
      const hang = (lane, offset, c) => { if (n <= total) item.connected.push({ ...c, lane, offset }) }
      if (k === 0) hang(1, 10, clip('media', 'Cutaway', 45, { assetId: films[(round + 1) % films.length].id, start: 60, use: 'video' }))
      if (k === 0 && n < total) hang(-2, 0, clip('media', 'Music', 240, { assetId: music.id, start: (round * 240) % 1500, volumeDb: -12 }))
      if (k === 1 && n < total) hang(2, 5, clip('title', 'Title', 40, { title: { text: `Title ${round}`, font: 'Helvetica Neue', size: 90, bold: true, color: '#ffffff', align: 'center', shadow: true } }))
      if (k === 1 && n < total) hang(-1, 0, clip('media', 'Voice', 70, { assetId: voice.id, start: (round * 40) % 500 }))
      if (k === 2 && n < total) hang(1, 20, clip('media', 'Cutaway', 50, { assetId: film.id, start: 200, use: 'video', keys: { scale: [{ at: 200, value: 1, ease: 'smooth' }, { at: 249, value: 1.4, ease: 'smooth' }] } }))
      if (k === 3 && n < total) hang(-3, 12, clip('media', 'Effect', 25, { assetId: voice.id, start: 90 }))
      storyline.push(item)
    }
    window.editor.getState().load({ ...p, storyline })
  }, clips)
  const film = await page.evaluate(() => {
    const p = window.editor.getState().project, hung = p.storyline.flatMap(i => i.connected)
    return { clips: p.storyline.length + hung.length, tracks: new Set(hung.map(c => c.lane)).size + 1, frames: p.storyline.reduce((n, c) => n + c.duration, 0) }
  })
  // Other programs spoil the numbers: a round that began on a busy computer does not count.
  results.load = os.loadavg()[0]
  console.log(`film: ${film.clips} clips on ${film.tracks} tracks, ${film.frames} frames; processor slowed ${slow} times; load of the computer ${results.load.toFixed(1)}`)
  results.film = film
  await page.keyboard.press('Shift+Z')
  await wait(4000) // Pictures, waveforms and measurements come in.
  await page.screenshot({ path: path.join(out, `${name}.png`) })

  // Every frame the page draws, how long it took to come, and every task that held it up.
  await page.evaluate(() => {
    const w = window.perf = { gaps: [], long: [], on: false }
    let last = 0
    const tick = t => { if (w.on && last) w.gaps.push(t - last); last = w.on ? t : 0; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    // Pictures painted in the timeline.
    const paint = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (this.canvas.className === 'tl-film') w.pictures++; return paint.apply(this, a) }
    new PerformanceObserver(l => { if (w.on) for (const e of l.getEntries()) w.long.push(e.duration) }).observe({ entryTypes: ['longtask'] })
  })
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]))
  /** `steps`: how many moves of the hand the work is divided by. */
  async function part(what, steps, run) {
    if (only && !only.includes(what.split(' ')[0])) return
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow })
    await wait(300)
    await page.evaluate(() => Object.assign(window.perf, { gaps: [], long: [], pictures: 0, on: true }))
    if (process.env.SEENDER_PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start') }
    if (process.env.SEENDER_TRACE) await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink', 'cc', '__metadata'] })
    const a = await metrics()
    await run()
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    const b = await metrics()
    if (process.env.SEENDER_PROFILE) {
      const { profile } = await cdp.send('Profiler.stop'), own = new Map(), nodes = new Map(profile.nodes.map(n => [n.id, n]))
      profile.samples.forEach((id, i) => { const c = nodes.get(id).callFrame, key = `${c.functionName || '(nameless)'}:${c.lineNumber}`; own.set(key, (own.get(key) ?? 0) + profile.timeDeltas[i] / 1000) })
      console.log([...own].filter(([k]) => !k.startsWith('(idle)')).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([k, v]) => `      ${(v / steps).toFixed(2)} ms  ${k}`).join('\n'))
    }
    if (process.env.SEENDER_TRACE) {
      const events = JSON.parse((await browser.stopTracing()).toString()).traceEvents, own = new Map()
      const threads = new Map(events.filter(e => e.name === 'thread_name').map(e => [`${e.pid}:${e.tid}`, e.args.name]))
      for (const e of events) if (e.ph === 'X' && e.dur) {
        const key = `${threads.get(`${e.pid}:${e.tid}`) ?? '?'} / ${e.name}`, o = own.get(key) ?? { ms: 0, n: 0 }
        own.set(key, { ms: o.ms + e.dur / 1000, n: o.n + 1 })
      }
      console.log([...own].sort((x, y) => y[1].ms - x[1].ms).slice(0, 45).map(([k, o]) => `      ${(o.ms / steps).toFixed(2).padStart(7)} ms  ${String(o.n).padStart(6)} x  ${k}`).join('\n'))
    }
    const { gaps, long, pictures } = await page.evaluate(() => { window.perf.on = false; return window.perf })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    gaps.sort((x, y) => x - y)
    const ms = key => (b[key] - a[key]) * 1000 / steps
    const r = results.parts[what] = {
      steps, pictures: pictures / steps, p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0, worst: gaps.at(-1) ?? 0, late: 100 * gaps.filter(g => g > 25).length / (gaps.length || 1),
      long: long.length, task: ms('TaskDuration'), script: ms('ScriptDuration'), style: ms('RecalcStyleDuration'), layout: ms('LayoutDuration'), layouts: (b.LayoutCount - a.LayoutCount) / steps,
    }
    const f = (v, n = 1) => v.toFixed(n).padStart(6)
    console.log(`${what.padEnd(22)} work/step ${f(r.task)} ms (script ${f(r.script)}, style ${f(r.style)}, layout ${f(r.layout)})  frames: 95% within ${f(r.p95)} ms, worst ${f(r.worst)}, late ${f(r.late)} %, long tasks ${r.long}, pictures ${f(r.pictures)}`)
  }

  const box = async sel => (await page.locator(sel).first().boundingBox())
  const area = await box('.tl-scroll'), ruler = await box('.tl-ruler')
  const clipBox = id => box(`[data-id="${id}"]`)
  const sweep = async (n, at) => { for (let i = 0; i < n; i++) { await page.mouse.move(...at(i / (n - 1))); await wait(4) } }
  const across = t => area.x + 30 + (area.width - 80) * (0.5 - Math.cos(t * Math.PI * 4) / 2)
  const story = area.y + (await page.evaluate(() => parseFloat(document.querySelector('.tl-lane0').style.top))) + 38
  const drag = async (from, n, to) => { await page.mouse.move(...from); await page.mouse.down(); await sweep(n, to); await page.keyboard.press('Escape'); await page.mouse.up() }
  const same = async run => {
    const before = await page.evaluate(() => (window.kept = window.editor.getState().project) && 1)
    await run()
    if (before && !await page.evaluate(() => window.kept === window.editor.getState().project)) throw new Error('a cancelled drag changed the film')
  }

  await part('skim', 150, () => sweep(150, t => [across(t), story]))
  await page.keyboard.press('b')
  await part('skim blade', 150, () => sweep(150, t => [across(t), story]))
  await page.keyboard.press('a')
  await part('scrub', 150, async () => { await page.mouse.move(across(0), ruler.y + 10); await page.mouse.down(); await sweep(150, t => [across(t), ruler.y + 10]); await page.mouse.up() })
  // Two fingers on a trackpad move the zoom a little at a time, the wheel of a mouse in big steps.
  // The zoom is around the playhead: it stands under the pointer, so that builds which zoom around that show the same clips.
  await page.evaluate(x => { const s = window.editor.getState(); s.seek((document.querySelector('.tl-scroll').scrollLeft + x - 12) / s.pxPerFrame) }, area.width / 2)
  for (const [what, by, pause, n] of [['zoom', 12, 8, 100], ['zoom wheel', 60, 8, 100], ['zoom notches', 100, 80, 30]]) await part(what, n, async () => {
    await page.mouse.move(area.x + area.width / 2, story)
    await page.keyboard.down('Control')
    for (let i = 0; i < n; i++) { await page.mouse.wheel(0, i % (n / 2) < n / 4 ? -by : by); await wait(pause) }
    await page.keyboard.up('Control')
  })
  // The moment the hand rests: a few steps of zoom, then half a second of nothing, over and over.
  await part('settle', 12, async () => {
    await page.mouse.move(area.x + area.width / 2, story)
    await page.keyboard.down('Control')
    for (let i = 0; i < 12; i++) { for (let k = 0; k < 5; k++) { await page.mouse.wheel(0, i % 6 < 3 ? -30 : 30); await wait(16) } await wait(500) }
    await page.keyboard.up('Control')
  })
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+=')
  await wait(2500)
  await part('scroll', 100, async () => { await page.mouse.move(area.x + area.width / 2, story); for (let i = 0; i < 100; i++) { await page.mouse.wheel(i % 50 < 25 ? 80 : -80, 0); await wait(8) } })
  await page.keyboard.press('Shift+Z')
  await wait(500)
  const second = await clipBox('clip-6')
  const edge = [second.x + second.width - 2, story]
  await part('trim', 100, () => same(() => drag(edge, 100, t => [edge[0] - 12 + 14 * Math.cos(t * 20), story])))
  const hung = await clipBox('clip-1')
  await part('drag connected', 100, () => same(() => drag([hung.x + hung.width / 2, hung.y + 20], 100, t => [across(t), hung.y + 20])))
  await part('drag storyline', 100, () => same(() => drag([second.x + second.width / 2, story], 100, t => [across(t), story])))
  await part('box', 100, () => drag([area.x + area.width - 30, area.y + 4], 100, t => [across(t), area.y + 10 + t * (area.height - 30)]))
  await part('split', 40, async () => {
    for (let i = 0; i < 40; i++) {
      await page.evaluate(f => window.editor.getState().seek(f), Math.round(film.frames * (i + 0.37) / 40))
      await page.keyboard.press('Control+b')
      await wait(20)
    }
  })
  await part('split undo', 40, async () => { for (let i = 0; i < 40; i++) { await page.keyboard.press('Control+z'); await wait(20) } })
  // The clips are chosen when the box is let go: ten times all of them, ten times a few.
  const letGo = async to => { await page.mouse.move(area.x + area.width - 30, area.y + 4); await page.mouse.down(); await page.mouse.move(to, area.y + area.height - 30, { steps: 3 }); await page.mouse.up(); await wait(150) }
  await part('box release', 20, async () => { for (let i = 0; i < 10; i++) { await letGo(area.x + 20); await letGo(area.x + area.width - 80) } })
  await page.evaluate(() => window.editor.getState().select([]))
  await page.keyboard.press('Home')
  await part('play', 5, async () => { await page.keyboard.press('Space'); await wait(5000); await page.keyboard.press('Space') })

  if (results.parts.play) {
    results.play = await page.evaluate(() => ({ ...document.querySelector('[data-testid=viewer-canvas]').dataset }))
    console.log(`playback: ${results.play.drawn} frames drawn, ${results.play.dropped} dropped, clock ${results.play.clock}`)
  }

  if (!only || only.includes('memory')) {
    // The same work again and again: what stays after the garbage is gone must not keep growing.
    const pid = (await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo')).processInfo
    const real = () => Object.fromEntries(['renderer', 'GPU'].map(type => [type, Math.max(0, ...pid.filter(p => p.type === type).map(p => +(fs.readFileSync(`/proc/${p.id}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)?.[1] ?? 0) / 1024))]))
    results.memory = []
    for (let round = 0; round <= +(process.env.SEENDER_ROUNDS ?? 8); round++) {
      if (round) {
        await page.mouse.move(area.x + area.width / 2, story)
        await page.keyboard.down('Control')
        for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, i < 20 ? -50 - round : 50 + round); await wait(15) }
        await page.keyboard.up('Control')
        await drag(edge, 30, t => [edge[0] - 20 * t, story])
        for (let i = 0; i < 25; i++) { await page.evaluate(f => window.editor.getState().seek(f), Math.round(film.frames * (i + 0.2) / 25)); await page.keyboard.press('Control+b') }
        for (let i = 0; i < 25; i++) await page.keyboard.press('Control+z')
        await page.keyboard.press('Shift+Z')
        await wait(1200)
      }
      await cdp.send('HeapProfiler.collectGarbage')
      await cdp.send('HeapProfiler.collectGarbage')
      const m = await metrics()
      const r = { round, heap: m.JSHeapUsedSize / 1e6, nodes: m.Nodes, listeners: m.JSEventListeners, ...real() }
      results.memory.push(r)
      console.log(`memory after round ${round}: heap ${r.heap.toFixed(1)} MB, page process ${r.renderer.toFixed(0)} MB, graphics process ${r.GPU.toFixed(0)} MB, ${r.nodes} nodes, ${r.listeners} listeners`)
    }
  }
  results.problems = problems
  if (problems.length) console.log(`problems:\n${problems.join('\n')}`)
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(results, null, 1))
} finally {
  await browser.close()
  await server.close()
  if (out !== temp) fs.rmSync(temp, { recursive: true, force: true })
  else console.log(`results in ${temp}`)
}
process.exit(problems.length ? 1 : 0)
