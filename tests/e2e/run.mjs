/**
 * The whole editor in a real Chromium: import, edit with the mouse and keys, grade, export, reload.
 *   npm run test:e2e
 * SEENDER_MEDIA  comma-separated files: at least three videos and one sound. Left out: ffmpeg makes test patterns.
 * SEENDER_SHOTS  a folder for screenshots and the exported files.
 * SEENDER_ONLY   comma-separated parts to run (desktop, tablet, phone, library, controls, controls 390, filmstrip, looks, zooming, box, painted, keys, export, helpers, playhead zoom, phone touch, light copies).
 * CHROMIUM       the browser to run (default /usr/bin/chromium).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-e2e-'))
const out = process.env.SEENDER_SHOTS ?? path.join(temp, 'shots')
fs.mkdirSync(out, { recursive: true })

function testPatterns() {
  const make = (name, ...args) => {
    const file = path.join(temp, name)
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file])
    return file
  }
  const video = (name, source) => make(name, '-f', 'lavfi', '-i', `${source}=size=540x960:rate=30`, 
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '4')
  return [video('one.mp4', 'testsrc2'), video('two.mp4', 'testsrc'), video('three.mp4', 'mandelbrot'),
    make('voice.wav', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5,volume=12dB')]
}
const media = process.env.SEENDER_MEDIA?.split(',') ?? testPatterns()
const isSound = f => /\.(wav|mp3|m4a|aac|ogg|flac)$/i.test(f)
const videos = media.filter(f => !isSound(f)), sound = media.find(isSound)

let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(name)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`)
}

const server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })

async function openPage(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const problems = []
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('pageerror', e => problems.push(`page error: ${e.message}`))
  page.on('response', r => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`) })
  // The system's save window cannot be driven, so files are downloaded instead.
  await page.addInitScript(() => { delete window.showSaveFilePicker })
  await page.goto(url)
  return { context, page, problems }
}
const state = page => page.evaluate(() => {
  const s = window.editor.getState()
  return {
    clips: s.project.storyline.map(c => ({ id: c.id, kind: c.kind, name: c.name, duration: c.duration, start: c.start, transition: c.transition, connected: c.connected.map(k => ({ id: k.id, kind: k.kind, lane: k.lane })) })),
    total: s.project.storyline.reduce((n, c) => n + c.duration, 0),
    assets: Object.keys(s.project.assets).length, settings: s.project.settings, playhead: s.playhead, rate: s.rate, tool: s.tool, selection: s.selection, ppf: s.pxPerFrame,
  }
})
async function importMedia(page, files) {
  const before = (await state(page)).assets
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(files)
  await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length === n, before + files.length, { timeout: 60_000 })
}
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)
/** How many clearly different colours a canvas shows: 1 is a blank picture. */
const colours = (page, selector) => page.evaluate(s => {
  const c = document.querySelector(s)
  if (!c || !c.width) return 0
  const t = new OffscreenCanvas(32, 32), g = t.getContext('2d')
  g.drawImage(c, 0, 0, 32, 32)
  const d = g.getImageData(0, 0, 32, 32).data, seen = new Set()
  for (let i = 0; i < d.length; i += 4) seen.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`)
  return seen.size
}, selector)

/** Waits until a zoom has glided to its end. */
const zoomed = page => page.evaluate(async () => {
  for (let same = 0, was = 0; same < 3;) { await new Promise(requestAnimationFrame); const now = window.editor.getState().pxPerFrame; same = now === was ? same + 1 : 0; was = now }
})

/** How full each filmstrip is, in percent: 100 is painted from end to end, with no holes. */
const strips = page => page.evaluate(() => [...document.querySelectorAll('canvas.tl-film')].map(c => {
  const g = new OffscreenCanvas(c.width, 1).getContext('2d')
  g.drawImage(c, 0, -(c.height >> 1))
  const d = g.getImageData(0, 0, c.width, 1).data
  let n = 0
  for (let i = 3; i < d.length; i += 4) if (d[i]) n++
  return Math.round(100 * n / c.width)
}))

/** Pictures that fail to load for a while (a file being swapped, a busy computer) must not leave holes for good. */
async function filmstripRetry() {
  const { context, page } = await openPage(1440, 900)
  await importMedia(page, videos)
  await page.evaluate(() => {
    const make = OffscreenCanvas.prototype.transferToImageBitmap, end = Date.now() + 5000
    let n = 0
    OffscreenCanvas.prototype.transferToImageBitmap = function () {
      if (this.height < 100 && Date.now() < end && n++ % 3 === 0 && (window.failed = (window.failed ?? 0) + 1)) throw new Error('test: this picture fails')
      return make.call(this)
    }
  })
  for (const v of videos) { await page.locator('.tile', { hasText: path.basename(v) }).click(); await page.keyboard.press('e') }
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(2000)
  await page.screenshot({ path: path.join(out, 'film-1-failing.png') })
  let filled = await strips(page)
  check('filmstrip: the test really makes pictures fail', await page.evaluate(() => window.failed) > 0, `${filled.join(' ')} % full, ${await page.evaluate(() => window.failed)} failed`)
  for (let i = 0; i < 40 && !filled.every(x => x >= 99); i++) { await page.waitForTimeout(500); filled = await strips(page) }
  await page.screenshot({ path: path.join(out, 'film-2-after.png') })
  check('filmstrip: failed pictures are asked for again until there are no holes', filled.length === videos.length && filled.every(x => x >= 99), `${filled.join(' ')} % full`)
  await context.close()
}

/** The window with the keyboard shortcuts: opened by ? and by its button, closed by Escape, and every key it lists does something. */
async function keysWindow() {
  for (const [width, height] of [[1440, 900], [1180, 820], [1024, 768], [820, 1180], [390, 844]]) {
    const { context, page, problems } = await openPage(width, height)
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' }), open = () => dialog.isVisible()
    await page.locator('.toolbar').waitFor()
    await page.evaluate(async () => {
      const ops = await import('/src/core/ops.ts'), s = window.editor.getState()
      s.edit(p => ops.appendClips(p, [ops.titleClip(p, 'One'), ops.titleClip(p, 'Two')]))
      s.select([window.editor.getState().project.storyline[0].id])
    })
    await page.waitForTimeout(200)
    await page.keyboard.press('?')
    const byKey = await open()
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(out, `keys-${width}.png`) })
    const fit = await dialog.evaluate(el => {
      const r = el.getBoundingClientRect(), body = el.querySelector('.modal-body')
      const cut = [...el.querySelectorAll('.shortcuts dl > div, .shortcuts section')].filter(x => x.scrollWidth > x.clientWidth + 1 || x.getBoundingClientRect().right > r.right).map(x => x.innerText)
      return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, scrolls: body.scrollHeight - body.clientHeight, cut }
    })
    check(`keys ${width}: ? opens the list, all of it is there`, byKey && fit.inside && !fit.cut.length && (width < 600 || fit.scrolls <= 0), JSON.stringify(fit))
    await page.keyboard.press('Delete')
    await page.keyboard.press('Escape')
    const s = await state(page)
    check(`keys ${width}: Escape closes it, and the clips behind it were not touched`, !await open() && s.clips.length === 2 && s.selection.length === 1, `${s.clips.length} clips, ${s.selection.length} selected`)
    await page.keyboard.press('?')
    await page.keyboard.press('?')
    check(`keys ${width}: ? closes it too`, !await open())
    const button = page.getByRole('button', { name: 'Keyboard shortcuts' })
    if (width >= 600) {
      await button.click()
      const shown = await open()
      await page.keyboard.press('Escape')
      await page.locator('.project-name').click()
      await page.keyboard.type('What?')
      check(`keys ${width}: the button opens it, typing a ? in a name does not`, shown && !await open())
      await page.keyboard.press('Escape')
    } else check(`keys ${width}: no button on a phone`, !await button.isVisible())
    const cut = await page.evaluate(() => [...document.querySelectorAll('.toolbar button')].filter(b => b.offsetParent).filter(b => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 0.5 }).map(b => b.title))
    check(`keys ${width}: the toolbar still fits`, await noOverflow(page) && !cut.length, cut.join(', '))
    if (width === 1440) {
      const dead = await page.evaluate(async () => {
        const { SHORTCUTS } = await import('/src/ui/shortcutList.ts'), { handleKey } = await import('/src/timeline/shortcuts.ts'), { useUi } = await import('/src/ui/uiState.ts')
        const names = { Space: ' ', '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown', Esc: 'Escape' }, dead = []
        const cmd = { dragging: () => false, zoomBy() {}, fit() {}, edge: { current: null }, setEdge() {}, notice() {}, speedMenu() {} }
        const start = window.editor.getState().project
        for (const { items } of SHORTCUTS) for (const item of items) if (!item.hand) for (const combo of item.keys) {
          // These belong to the browser panel, and have checks of their own.
          if (['E', 'W', 'Q', 'I', 'O'].includes(combo)) continue
          window.editor.getState().load(start)
          window.editor.getState().select([start.storyline[0].id])
          const parts = combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+'), last = parts.pop()
          const letter = /^[A-Z]$/.test(last)
          const e = new KeyboardEvent('keydown', { key: names[last] ?? (letter ? last.toLowerCase() : last), code: letter ? `Key${last}` : '', ctrlKey: parts.includes('Mod'), shiftKey: parts.includes('Shift'), altKey: parts.includes('Alt') })
          if (!handleKey(e, cmd)) dead.push(combo)
          useUi.setState({ dialog: null })
        }
        return dead
      })
      check('keys: every key in the list does something', !dead.length, dead.join(' '))
    }
    check(`keys ${width}: no errors on the page`, !problems.length, problems.join(' | '))
    await context.close()
  }
}

/** While the view moves one painted picture stands in for the clips. It must look like them: every kind of clip, at several zooms, compared pixel by pixel. */
async function painted() {
  const { context, page, problems } = await openPage(1440, 900)
  await importMedia(page, media)
  const ids = await page.evaluate(async sound => {
    const ops = await import('/src/core/ops.ts'), craft = await import('/src/core/craft.ts'), { getState } = window.editor
    let ids
    getState().edit(p => {
      const all = Object.values(p.assets), films = all.filter(a => a.hasVideo), voice = all.find(a => a.name === sound)
      const add = (length, more = {}) => { const c = { ...ops.clipFromAsset(p, films[p.storyline.length % films.length], 0, length), ...more }; p = ops.appendClips(p, [c]); return c.id }
      const plain = add(100, { name: 'A very long name that never fits into a clip, whatever the zoom is' })
      const slow = add(80), fast = add(90), off = add(70, { enabled: false }), faded = add(110, { fadeIn: 20, fadeOut: 25 })
      const keyed = add(90), one = add(60), two = add(60), last = add(90, { volumeDb: -9 })
      p = craft.setSpeed(p, slow, 0.5)
      p = craft.setSpeeds(p, fast, [{ share: 0.4, rate: 2 }, { share: 0.6, rate: 0.5 }])
      p = ops.connectClip(p, ops.titleClip(p, 'Über title', {}, 2), 30)
      p = ops.connectClip(p, { ...ops.clipFromAsset(p, films[1], 0, 70), use: 'video' }, 150)
      p = ops.connectClip(p, ops.clipFromAsset(p, voice, 0, 120), 60)
      p = ops.connectClip(p, { ...ops.clipFromAsset(p, voice, 0, 60), enabled: false }, 100)
      for (const [frame, value] of [[10, 0], [40, -20], [70, 0]]) { p = craft.setKey(p, keyed, 'volumeDb', frame, value); p = craft.setKey(p, keyed, 'scale', frame, 1 + frame / 100) }
      p = craft.groupClips(p, [one, two], 'Two in one').project
      p = ops.addDissolve(p, plain, 20).project
      p = ops.replaceWithGap(p, [last])
      ids = { plain, slow, keyed, faded }
      return p
    })
    return ids
  }, path.basename(sound))
  // The view comes to rest only when this test lets it.
  await page.evaluate(() => { const set = window.setTimeout; window.setTimeout = (f, ms, ...a) => (window.hold && ms === 120 ? (window.rest = f, 0) : set(f, ms, ...a)) })
  const area = await page.locator('.tl-scroll').boundingBox()
  const clip = { x: area.x, y: area.y, width: area.width - 12, height: area.height - 12 }
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const pixels = file => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 28 })
  /** A screenshot once nothing changes any more: small pictures come in after a while, later on a busy computer. */
  const still = async file => {
    let last = null
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(1000)
      const now = await page.screenshot({ path: file, clip })
      if (last?.equals(now)) return
      last = now
    }
  }
  for (const [name, turns, chosen, left] of [['whole', 0, 'keyed', 0], ['near', 5, 'faded', 200], ['close', 10, 'keyed', 1500], ['far', -6, 'slow', 0]]) {
    await page.keyboard.press('Shift+Z')
    await page.evaluate(id => window.editor.getState().select([id]), ids[chosen])
    await page.waitForTimeout(300)
    await page.evaluate(() => { window.hold = true })
    await page.mouse.move(area.x + 200, area.y + 60)
    await page.keyboard.down('Control')
    for (let i = 0; i < Math.abs(turns); i++) { await page.mouse.wheel(0, turns > 0 ? -60 : 60); await frame() }
    await zoomed(page)
    await page.keyboard.up('Control')
    await page.mouse.move(5, 5)
    // A small push, so that the pictures of exactly this place are asked for too.
    await page.evaluate(async left => { const sc = document.querySelector('.tl-scroll'); sc.scrollLeft = left + 3; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); sc.scrollLeft = left }, left)
    const moving = await page.evaluate(() => !document.querySelector('.tl-motion').hidden)
    const files = ['moving', 'rest'].map(x => path.join(out, `painted-${name}-${x}.png`))
    await still(files[0])
    await page.evaluate(() => { window.hold = false; window.rest?.(); window.rest = null })
    const resting = await page.evaluate(() => document.querySelector('.tl-motion').hidden)
    await still(files[1])
    const [a, b] = files.map(pixels), W = Math.round(clip.width), rows = new Map()
    let wrong = 0
    for (let i = 0; i < a.length; i += 3) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 48) { wrong++; const y = Math.floor(i / 3 / W); rows.set(y, (rows.get(y) ?? 0) + 1) }
    const share = 100 * wrong / (a.length / 3)
    check(`painted: ${name}: the moving timeline looks like the one at rest`, moving && resting && a.length === b.length && share < 0.15,
      `${share.toFixed(3)} % of the pixels differ, most in rows ${[...rows].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([y, n]) => `${y}:${n}`).join(' ')}`)
  }
  check('painted: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

/** While the zoom moves a painted picture stands in for the clips: they must stand where they belong all the time, and be sharp at rest. */
async function zooming() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) })
  await importMedia(page, media)
  // Ten rounds of the videos, with a title and a sound on some of them.
  await page.evaluate(async sound => {
    const ops = await import('/src/core/ops.ts'), { getState } = window.editor
    getState().edit(p => {
      const all = Object.values(p.assets), films = all.filter(a => a.hasVideo)
      for (let i = 0; i < 24; i++) p = ops.appendClips(p, [ops.clipFromAsset(p, films[i % films.length], 0, 20 + 7 * (i % 4))])
      for (let i = 0; i < 6; i++) p = ops.connectClip(p, ops.titleClip(p, `T${i}`, {}, 1), 25 + i * 110)
      return ops.connectClip(p, ops.clipFromAsset(p, all.find(a => a.name === sound), 0, 90), 40)
    })
  }, path.basename(sound))
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(800)
  /** The largest distance between where a clip in view stands and where the zoom says it should, in pixels; and clips that are missing. */
  const off = () => page.evaluate(async () => {
    const ops = await import('/src/core/ops.ts'), s = window.editor.getState(), sc = document.querySelector('.tl-scroll'), r = sc.getBoundingClientRect()
    let worst = 0, missing = 0, seen = 0
    for (const c of ops.placeAll(s.project)) {
      const left = r.left - sc.scrollLeft + 12 + c.at * s.pxPerFrame, right = left + c.clip.duration * s.pxPerFrame
      if (right < r.left || left > r.right) continue
      seen++
      const b = document.querySelector(`[data-id="${c.clip.id}"]`)?.getBoundingClientRect()
      if (b) worst = Math.max(worst, Math.abs(b.left - left), Math.abs(b.right - right)); else missing++
    }
    return { worst, missing, seen, moving: !document.querySelector('.tl-motion').hidden }
  })
  /** The same for the painted picture: at the start of every storyline clip in view stands its dark edge, beside the name. */
  const offPainted = () => page.evaluate(() => {
    const s = window.editor.getState(), sc = document.querySelector('.tl-scroll'), c = document.querySelector('.tl-motion')
    if (c.hidden) return { moving: false, wrong: 0, seen: 0 }
    const y = parseFloat(document.querySelector('.tl-lane0').style.top) - sc.scrollTop + 11
    const row = c.getContext('2d').getImageData(0, Math.round(y * devicePixelRatio), c.width, 1).data
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().match(/[0-9a-f]{2}/gi).map(x => parseInt(x, 16))
    let at = 0, wrong = 0, seen = 0
    for (const clip of s.project.storyline) {
      const x = Math.round(12 + at * s.pxPerFrame) - Math.round(sc.scrollLeft)
      at += clip.duration
      if (x < 1 || x >= c.width - 1) continue
      seen++
      if (![-1, 0, 1].some(d => bg.every((v, i) => Math.abs(row[(x + d) * 4 + i] - v) < 12))) wrong++
    }
    return { moving: true, wrong, seen }
  })
  const area = await page.locator('.tl-scroll').boundingBox(), story = area.y + await page.evaluate(() => parseFloat(document.querySelector('.tl-lane0').style.top)) + 38
  const steps = [], wrong = []
  await page.keyboard.down('Control')
  // In and out again, each time with the playhead in another place, and past both ends.
  for (const [n, at, by] of [[30, 0.3, -20], [16, 0.8, 30], [20, 0.5, -60], [40, 0.95, 45], [14, 0.05, -35]]) {
    await page.mouse.move(area.x + area.width * at, story)
    await page.evaluate(x => { const s = window.editor.getState(); s.seek(Math.max(0, (document.querySelector('.tl-scroll').scrollLeft + x - 12) / s.pxPerFrame)) }, area.width * at)
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, by)
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const o = await offPainted()
      steps.push(o)
      if (o.wrong) wrong.push(`${by} step ${i}: ${JSON.stringify(o)}`)
      if (n === 30 && i === 9) await shot('zoom-1-moving-in')
      if (n === 16 && i === 5) await shot('zoom-2-moving-out')
    }
  }
  check('zoom: every storyline clip in view stands where it belongs, at every step', !wrong.length, wrong.slice(0, 3).join(' | ') || `${steps.length} steps, ${steps.reduce((n, x) => n + x.seen, 0)} edges`)
  check('zoom: the test really caught the painted picture', steps.filter(x => x.moving && x.seen).length > 60, steps.filter(x => x.moving && x.seen).length)
  await page.keyboard.up('Control')
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(600)
  // A click in the middle of a zoom takes the clip under the pointer.
  await page.mouse.move(area.x + area.width * 0.5, story)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -40)
  await zoomed(page)
  await page.keyboard.up('Control')
  const under = await page.evaluate(async x => {
    const ops = await import('/src/core/ops.ts'), s = window.editor.getState(), sc = document.querySelector('.tl-scroll')
    const frame = (x - sc.getBoundingClientRect().left + sc.scrollLeft - 12) / s.pxPerFrame
    return ops.placeAll(s.project).find(c => c.lane === 0 && c.at <= frame && frame < c.at + c.clip.duration).clip.id
  }, area.x + area.width * 0.5)
  const { moving } = await off()
  await page.mouse.click(area.x + area.width * 0.5, story)
  check('zoom: a click while it moves takes the clip under the pointer', moving && (await state(page)).selection[0] === under, `moving ${moving}`)
  let filled = []
  for (let i = 0; i < 40 && !(filled.length && filled.every(x => x >= 99)); i++) { await page.waitForTimeout(500); filled = await strips(page) }
  const rest = await off()
  const sharp = await page.evaluate(() => [...document.querySelectorAll('.tl-clip canvas')].every(c => Math.abs(c.width / devicePixelRatio - c.getBoundingClientRect().width) <= 1))
  check('zoom: at rest the clips themselves are back and every strip is sharp and full', !rest.moving && rest.worst < 0.6 && sharp && filled.every(x => x >= 99), JSON.stringify({ ...rest, sharp, filled: Math.min(...filled) }))
  await shot('zoom-3-rest')

  // The clips behind a trim only move along: the same width at every step, or each of them is painted again at each step.
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(600)
  const [cut, next] = (await state(page)).clips.slice(3), box = await page.locator(`.tl-scroll [data-id="${cut.id}"]`).boundingBox()
  const widths = () => page.evaluate(id => Object.fromEntries([...document.querySelectorAll('.tl-clip')].filter(el => el.dataset.id !== id).map(el => [el.dataset.id, el.style.width])), cut.id)
  const seen = [], places = []
  await page.mouse.move(box.x + box.width - 3, story)
  await page.mouse.down()
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(box.x + box.width - 3 - i, story)
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    if (await page.evaluate(() => !!document.querySelector('.timeline.trimming'))) { seen.push(await widths()); places.push(await page.locator(`.tl-scroll [data-id="${next.id}"]`).boundingBox().then(b => b.x)) }
  }
  await shot('zoom-5-trim')
  const flicker = seen.length ? Object.keys(seen[0]).filter(id => seen.some(x => x[id] !== seen[0][id])) : []
  check('trim: the clips behind it move along without changing width', seen.length > 10 && new Set(places).size > 5 && !flicker.length, `${seen.length} steps, ${new Set(places).size} places, ${flicker.length} clips changed`)
  await page.mouse.up()
  await page.waitForTimeout(300)
  const settled = await off()
  check('trim: at rest every clip stands where it belongs', settled.worst < 0.6 && !settled.missing, JSON.stringify(settled))

  // A long film seen whole: clips do not slide, and a storyline drag still lands on the cut under the pointer.
  await page.evaluate(async () => {
    const ops = await import('/src/core/ops.ts')
    window.editor.getState().edit(p => { const film = Object.values(p.assets).find(a => a.hasVideo); for (let i = 0; i < 200; i++) p = ops.appendClips(p, [{ ...ops.clipFromAsset(p, film, 0, 30), name: `N${i}` }]); return p })
  })
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(600)
  // Every pixel across the slivers is a clip or a gap, none is a blur of both. Clips used to keep a blurred drawing from before.
  const line = path.join(temp, 'slivers.png')
  await page.screenshot({ path: line, clip: { x: 30, y: Math.round(story), width: 1300, height: 1 } })
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', line, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']), colours = new Map()
  for (let i = 0; i < raw.length; i += 3) { const c = raw.readUIntBE(i, 3); colours.set(c, (colours.get(c) ?? 0) + 1) }
  const blurred = [...colours.values()].sort((a, b) => b - a).slice(2).reduce((n, x) => n + x, 0)
  check('long film: the slivers are sharp', blurred <= 12, `${blurred} of 1300 pixels blurred`)
  const before = await state(page), who = before.clips[100], target = before.clips[180]
  const from = await page.locator(`.tl-scroll [data-id="${who.id}"]`).boundingBox(), to = await page.locator(`.tl-scroll [data-id="${target.id}"]`).boundingBox()
  await page.mouse.move(from.x + from.width / 2, story)
  await page.mouse.down()
  await page.mouse.move(to.x + 1, story, { steps: 12 })
  await page.waitForTimeout(200)
  await shot('zoom-4-long-film-drag')
  const live = await page.evaluate(() => ({ previewing: !!document.querySelector('.timeline.previewing'), sliding: !!document.querySelector('.timeline.sliding') }))
  const ghost = await page.locator('.tl-ghost').boundingBox()
  check('drag: the box with the name is under the pointer', Math.abs(ghost.x - (to.x + 1 - from.width / 2)) < 1.5 && Math.abs(ghost.y + ghost.height / 2 - story) < 2, JSON.stringify(ghost))
  // Over a lane the clip itself follows the pointer, back in the storyline the box is there again.
  await page.mouse.move(to.x + 1, story - 80, { steps: 4 })
  await page.waitForTimeout(150)
  const hidden = await page.locator('.tl-ghost').evaluate(el => getComputedStyle(el).visibility)
  await page.mouse.move(to.x + 1, story, { steps: 4 })
  await page.waitForTimeout(150)
  const back = await page.locator('.tl-ghost').boundingBox()
  check('drag: the box hides over a lane and comes back in its place', hidden === 'hidden' && Math.abs(back.x - ghost.x) < 1 && Math.abs(back.y - ghost.y) < 1, `${hidden} ${JSON.stringify(back)}`)
  await page.mouse.up()
  const after = await state(page), index = after.clips.findIndex(c => c.id === who.id)
  check('long film: a dragged storyline clip lands before the clip under the pointer', live.previewing && !live.sliding && after.clips[index + 1].id === target.id && after.total === before.total, `100 to ${index}, ${JSON.stringify(live)}`)
  check('zoom: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

/** A box dragged over the clips: a painted picture shows what it touches, and letting go chooses exactly that. */
async function boxed() {
  const { context, page, problems } = await openPage(1440, 900)
  await importMedia(page, media)
  const twoFrames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  /** How much of each clip's edge has the colour of a chosen clip in the painted picture, in percent; and whether it shows. */
  const painted = () => page.evaluate(() => {
    const c = document.querySelector('.tl-box'), r = c.getBoundingClientRect()
    if (c.hidden) return { shown: false, edged: [], box: null }
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height), want = getComputedStyle(document.documentElement).getPropertyValue('--select').trim().match(/[0-9a-f]{2}/gi).map(x => parseInt(x, 16))
    const is = (x, y) => { const i = (Math.round(y * devicePixelRatio) * d.width + Math.round(x * devicePixelRatio)) * 4; return d.data[i + 3] > 200 && want.every((v, k) => Math.abs(d.data[i + k] - v) < 24) }
    const edged = [...document.querySelectorAll('.tl-clip')].filter(el => {
      const b = el.getBoundingClientRect(), x = b.left - r.left, y = b.top - r.top + b.height / 2
      return is(x + 1, y) || is(x + 0.5, y)
    }).map(el => el.dataset.id)
    return { shown: true, edged: edged.sort() }
  })
  for (const [size, count] of [['short film', 8], ['long film', 240]]) {
    await page.evaluate(async ([n, sound]) => {
      const ops = await import('/src/core/ops.ts'), { getState } = window.editor
      getState().select([])
      getState().edit(p => {
        const all = Object.values(p.assets), films = all.filter(a => a.hasVideo)
        for (let i = 0; i < n; i++) p = ops.appendClips(p, [ops.clipFromAsset(p, films[i % films.length], 0, 60)])
        for (let i = 0; i < n; i += 4) p = ops.connectClip(p, ops.clipFromAsset(p, all.find(a => a.name === sound), 0, 50), 5 + i * 60)
        return p
      })
    }, [count, path.basename(sound)])
    await page.keyboard.press('Shift+Z')
    await page.waitForTimeout(700)
    const area = await page.locator('.tl-scroll').boundingBox()
    // Begins right of the film, at the top, and ends in the middle of the storyline.
    const start = [area.x + area.width - 12, area.y + 4], story = area.y + await page.evaluate(() => parseFloat(document.querySelector('.tl-lane0').style.top)) + 38
    const touching = (x, y) => page.evaluate(([l, t, r, b]) => [...document.querySelectorAll('.tl-clip')].filter(el => { const c = el.getBoundingClientRect(); return c.left < r && c.right > l && c.top < b && c.bottom > t }).map(el => el.dataset.id).sort(), [x, start[1], start[0], y])
    const drag = async (x, y) => { await page.mouse.move(...start); await page.mouse.down(); await page.mouse.move(x, y, { steps: 6 }); await twoFrames() }
    const middle = area.x + area.width * 0.5
    await drag(middle, story)
    const during = await painted(), wanted = await touching(middle, story)
    await page.screenshot({ path: path.join(out, `box-${count}-dragging.png`) })
    check(`box, ${size}: the clips it touches light up while it is dragged`, during.shown && wanted.length > 2 && JSON.stringify(during.edged) === JSON.stringify(wanted), `${during.edged.length} lit, ${wanted.length} touched`)
    // The last move and the release in one go: nothing of it may be lost.
    await page.mouse.move(middle - 90, story)
    await page.mouse.up()
    const more = await touching(middle - 90, story), chosen = (await state(page)).selection
    await twoFrames()
    await page.screenshot({ path: path.join(out, `box-${count}-chosen.png`) })
    const marked = await page.evaluate(() => [...document.querySelectorAll('.tl-clip.sel')].map(el => el.dataset.id).sort())
    check(`box, ${size}: letting go chooses exactly those clips`, more.length > wanted.length && JSON.stringify([...chosen].sort()) === JSON.stringify(more) && JSON.stringify(marked) === JSON.stringify(more) && !(await painted()).shown, `${chosen.length} chosen, ${more.length} touched, ${marked.length} marked`)
    // Escape puts back what was chosen; with Shift the box adds to it.
    await drag(area.x + 40, story)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    const back = (await state(page)).selection
    check(`box, ${size}: Escape puts back what was chosen`, JSON.stringify(back) === JSON.stringify(chosen) && !(await painted()).shown, `${back.length} of ${chosen.length}`)
    await page.evaluate(() => { const s = window.editor.getState(); s.select([s.project.storyline[0].id]) })
    await page.keyboard.down('Shift')
    await drag(middle, story)
    await page.mouse.up()
    await page.keyboard.up('Shift')
    const added = (await state(page)).selection
    check(`box, ${size}: with Shift it adds to what was chosen`, added.length === wanted.length + 1 && wanted.every(id => added.includes(id)), `${added.length} chosen`)
  }
  // Zoomed in, the wheel moves the film under a box that is being dragged: the corner where it began moves along.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+=')
  await page.evaluate(() => { document.querySelector('.tl-scroll').scrollLeft = 1500 })
  await page.waitForTimeout(500)
  const area = await page.locator('.tl-scroll').boundingBox()
  await page.mouse.move(area.x + 700, area.y + 4)
  await page.mouse.down()
  await page.mouse.move(area.x + 900, area.y + area.height - 20, { steps: 4 })
  await page.mouse.wheel(300, 0)
  await page.waitForTimeout(100)
  const seen = await painted(), wide = await page.evaluate(([l, r]) => [...document.querySelectorAll('.tl-clip')].filter(el => { const c = el.getBoundingClientRect(); return c.left < r && c.right > l }).map(el => el.dataset.id).sort(), [area.x + 400, area.x + 900])
  await page.mouse.up()
  const got = [...(await state(page)).selection].sort()
  check('box: it grows when the wheel moves the film under it', got.length > 2 && JSON.stringify(got) === JSON.stringify(wide) && JSON.stringify(seen.edged.filter(id => wide.includes(id))) === JSON.stringify(seen.edged), `${got.length} chosen, ${wide.length} touched, ${seen.edged.length} lit in view`)
  check('box: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

async function desktop() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) })
  const tile = f => page.locator('.tile', { hasText: path.basename(f) })
  const clip = id => page.locator(`.tl-scroll [data-id="${id}"]`)
  const key = k => page.keyboard.press(k)

  await importMedia(page, media)
  let s = await state(page)
  check('import: every file is in the browser', await page.locator('.tile').count() === media.length)
  const wanted = await page.evaluate(n => { const a = Object.values(window.editor.getState().project.assets).find(x => x.name === n); return [a.width, a.height] }, path.basename(videos[0]))
  check('import: the project takes the size of the first video', s.settings.width === wanted[0] && s.settings.height === wanted[1], `${s.settings.width}x${s.settings.height}`)
  await page.waitForFunction(() => [...document.querySelectorAll('.tile canvas')].every(c => !c.hidden))
  check('import: thumbnails show pictures', await colours(page, '.tile canvas') > 3)

  for (const v of videos) { await tile(v).click(); await key('e') }
  s = await state(page)
  check('E appends each clip', s.clips.length === videos.length)
  await key('Home')
  await tile(sound).click(); await key('q')
  s = await state(page)
  check('Q connects the sound below', s.clips[0].connected[0]?.lane < 0)
  await key('Shift+Z')
  let filled = await strips(page)
  for (let i = 0; i < 40 && !filled.every(x => x >= 99); i++) { await page.waitForTimeout(500); filled = await strips(page) }
  check('timeline: filmstrips are drawn', filled.length === videos.length && filled.every(x => x >= 99), `${filled.join(' ')} % full`)
  check('timeline: waveform is drawn', await colours(page, '.tl-wave canvas, canvas.tl-wave') > 1)
  await shot('01-assembled')

  // Blade, ripple delete, undo, redo.
  const total = s.total
  let box = await clip(s.clips[0].id).boundingBox()
  await key('b')
  await page.mouse.click(box.x + box.width * 0.6, box.y + 40)
  s = await state(page)
  check('blade cuts a clip in two and keeps the length', s.clips.length === videos.length + 1 && s.total === total)
  await key('a')
  const cut = s.clips[1]
  box = await clip(cut.id).boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + 40)
  await key('Backspace')
  s = await state(page)
  check('delete closes the gap', s.clips.length === videos.length && s.total === total - cut.duration)
  await key('Control+z')
  check('undo', (await state(page)).total === total)
  await key('Control+Shift+z')
  check('redo', (await state(page)).total === total - cut.duration)

  // Trim the end of the second clip with the mouse.
  s = await state(page)
  box = await clip(s.clips[1].id).boundingBox()
  await page.mouse.move(box.x + box.width - 2, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 60, box.y + 40, { steps: 6 })
  await page.mouse.up()
  let t = await state(page)
  const less = s.clips[1].duration - t.clips[1].duration
  check('trimming an end ripples', less > 0 && t.total === s.total - less, `${less} frames`)

  // Drag the first clip after the second.
  const [first, second] = t.clips
  box = await clip(first.id).boundingBox()
  const target = await clip(second.id).boundingBox()
  await page.mouse.move(box.x + 20, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width * 0.9, box.y + 40, { steps: 12 })
  await page.mouse.up()
  s = await state(page)
  check('dragging reorders', s.clips[0].id === second.id && s.clips[1].id === first.id && s.total === t.total)

  // Drag from the browser onto the timeline.
  const scroll = await page.locator('.tl-scroll').boundingBox()
  box = await clip(s.clips.at(-1).id).boundingBox()
  await tile(videos[0]).dragTo(page.locator('.tl-scroll'), { targetPosition: { x: box.x + box.width - 8 - scroll.x, y: box.y + 40 - scroll.y } })
  t = await state(page)
  check('dragging media from the browser adds it', t.clips.length === s.clips.length + 1)

  // A dissolve between clips that may have no spare source.
  await clip(t.clips[0].id).click({ position: { x: 30, y: 40 } })
  await page.getByRole('button', { name: 'Cross dissolve' }).click()
  s = await state(page)
  check('the dissolve button adds a dissolve', s.clips[0].transition?.duration > 0, `${s.clips[0].transition?.duration} frames`)
  check('the dissolve shows on the timeline', await page.locator('.tl-dissolve').count() === 1)
  await key('Alt+t')
  check('Alt+T takes it away', !(await state(page)).clips[0].transition)
  await key('Alt+t')

  // A title, typed in the inspector.
  await key('Home')
  await page.getByRole('button', { name: 'Titles' }).click()
  await page.locator('.title-row').first().getByRole('button', { name: 'Add' }).click()
  await page.getByLabel('Title text').fill('Made in SeEnder')
  s = await state(page)
  check('a title is connected above', s.clips[0].connected.some(c => c.kind === 'title' && c.lane > 0))
  await page.waitForTimeout(400)
  await shot('02-title')
  await page.getByRole('button', { name: 'Media', exact: true }).click()

  // The title is placed by dragging it on the picture, and catches on the middle.
  const title = page.getByTestId('viewer-title')
  box = await title.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 - 90, { steps: 8 })
  await page.mouse.up()
  const moved = await page.evaluate(() => window.editor.getState().project.storyline[0].connected.find(c => c.kind === 'title').transform)
  check('a title can be dragged on the picture', moved.y < -0.1 && moved.x === 0, `${moved.x}, ${moved.y.toFixed(2)}`)
  const box2 = await title.boundingBox()
  check('its frame stays on the words', Math.abs(box2.y - box.y + 90) < 2 && Math.abs(box2.x - box.x) < 1)
  await key('Control+z')
  check('one drag is one undo step', await page.evaluate(y => window.editor.getState().project.storyline[0].connected.find(c => c.kind === 'title').transform.y !== y, moved.y))
  await key('Control+Shift+z')
  await page.waitForTimeout(300)
  await shot('02b-title-moved')

  // A storyline clip dragged far up goes one lane up; let go outside the window it stays where it was.
  s = await state(page)
  const last = s.clips.at(-1)
  const carry = async (dx, dy) => {
    const b = await clip(last.id).boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + 50)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + 50 + dy, { steps: 8 })
  }
  await carry(0, -900)
  await page.mouse.up()
  check('a clip let go outside the timeline stays', JSON.stringify((await state(page)).clips) === JSON.stringify(s.clips))
  await carry(0, -140)
  await page.mouse.up()
  const lanes = (await state(page)).clips.flatMap(c => c.connected.map(k => k.lane))
  const used = Math.max(0, ...s.clips.flatMap(c => c.connected.map(k => k.lane)))
  check('a clip lifted off the storyline goes one lane up at most', Math.max(...lanes) <= used + 1 && lanes.length > s.clips.flatMap(c => c.connected).length, `lanes ${lanes}`)
  await key('Control+z')

  // Fades are dragged on the clip.
  await clip(last.id).click({ position: { x: 40, y: 40 } })
  box = await clip(last.id).locator('[data-fade=fadeIn]').boundingBox()
  await page.mouse.move(box.x + 4, box.y + 4)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 4, { steps: 6 })
  await shot('02c-fade')
  await page.mouse.up()
  const faded = await page.evaluate(i => window.editor.getState().project.storyline.find(c => c.id === i).fadeIn, last.id)
  check('a fade can be dragged on the timeline', faded > 0, `${faded} frames`)

  // Playing.
  await page.locator('.tl-scroll').click({ position: { x: scroll.width - 30, y: 12 } })
  await key('Home')
  await key('Space')
  await page.waitForTimeout(1500)
  s = await state(page)
  await key('Space')
  const at = (await state(page)).playhead / (s.settings.fps.num / s.settings.fps.den)
  check('Space plays in real time', at > 1 && at < 2.2, `${at.toFixed(2)} s after 1.5 s`)
  // Over the voice: that is where there is something to hear.
  await page.evaluate(() => { const e = window.editor.getState(); e.seek(e.project.storyline[0].duration + 6) })
  await key('Space')
  await page.waitForTimeout(500)
  const loud = await page.evaluate(async () => {
    let most = 0
    for (let i = 0; i < 20; i++) {
      for (const bar of document.querySelectorAll('.viewer-meter i')) most = Math.max(most, 100 - parseFloat(bar.style.backgroundSize || '100'))
      await new Promise(r => setTimeout(r, 25))
    }
    return most
  })
  check('the meter shows the sound', loud > 10, `${loud.toFixed(0)}% of the bar`)
  await shot('02d-meter')
  await key('Space')
  await key('Home')
  await key('Space')
  await page.waitForTimeout(400)
  await clip((await state(page)).clips[1].id).click({ position: { x: 40, y: 40 } })
  await page.waitForTimeout(400)
  check('clicking a clip does not stop the film', (await state(page)).rate === 1)
  await key('k')
  await key('l'); await key('l')
  check('L twice plays at double speed', (await state(page)).rate === 2)
  await key('k')
  check('K stops', (await state(page)).rate === 0)
  check('the viewer shows a picture', await colours(page, '[data-testid=viewer-canvas]') > 3)

  // The grade.
  await page.waitForFunction(() => /^[+-]\d/.test(document.querySelector('.evalbar')?.innerText.trim() ?? ''), null, { timeout: 60_000 })
  await page.waitForTimeout(1500)
  check('the eval bar has a score', true, (await page.locator('.evalbar').innerText()).trim())
  await page.getByRole('button', { name: 'Open the retention report' }).click()
  await shot('03-retention-report')
  await page.locator('.retention-close').click()

  // Sound that outlasts the picture is named before the export, and can be cut there.
  await page.evaluate(() => { const e = window.editor.getState(); e.seek(e.project.storyline.reduce((n, c) => n + c.duration, 0) - 10) })
  const steps = await page.evaluate(() => window.editor.getState().past.length)
  await tile(sound).click(); await key('q')
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  check('the export warns about a black ending', await page.getByText(/will be black/).count() === 1)
  await shot('03b-black-ending')
  await page.getByRole('button', { name: 'End with the picture' }).click()
  check('one click ends the film with the picture', await page.getByText(/will be black/).count() === 0)
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  while (await page.evaluate(() => window.editor.getState().past.length) > steps) await key('Control+z')

  // Movie, with the voice much too loud on purpose: it must not clip.
  await page.evaluate(async () => { const ops = await import('/src/core/ops.ts'); window.editor.getState().edit(p => ops.placeAll(p).filter(c => c.clip.assetId && !p.assets[c.clip.assetId].hasVideo).reduce((q, c) => ops.updateClip(q, c.clip.id, { volumeDb: 12 }), p)) })
  const seconds = (await state(page)).total * s.settings.fps.den / s.settings.fps.num
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  const download = page.waitForEvent('download', { timeout: 240_000 })
  const t0 = Date.now()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const file = path.join(out, 'web-export.mp4')
  await (await download).saveAs(file)
  await page.getByText(/^Saved as/).waitFor()
  await shot('04-exported')
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]))
  const v = info.streams.find(x => x.codec_type === 'video'), a = info.streams.find(x => x.codec_type === 'audio')
  check('the movie has the right size and length', v?.width === s.settings.width && v?.height === s.settings.height && Math.abs(info.format.duration - seconds) < 0.15,
    `${v?.codec_name} ${v?.width}x${v?.height} ${Number(info.format.duration).toFixed(2)} s of ${seconds.toFixed(2)}, made in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  check('the movie has AAC sound', a?.codec_name === 'aac')
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 })
  let peak = 0
  for (let i = 0; i + 4 <= raw.length; i += 4) peak = Math.max(peak, Math.abs(raw.readFloatLE(i)))
  check('loud sound does not clip', peak > 0.7 && peak < 1, `peak ${peak.toFixed(3)}`)
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'])
  check('the movie decodes without an error', true)
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()

  // Final Cut XML out and back in.
  await page.getByRole('button', { name: 'Export Final Cut XML' }).click()
  const xmlButton = page.getByRole('button', { name: 'Save .fcpxml' })
  if (await xmlButton.isEnabled()) {
    const saved = page.waitForEvent('download')
    await xmlButton.click()
    const xml = path.join(out, 'project.fcpxml')
    await (await saved).saveAs(xml)
    check('the XML is FCPXML 1.11', /<fcpxml version="1\.11"/.test(fs.readFileSync(xml, 'utf8')))
    const dtd = new URL('../fixtures/FCPXMLv1_11.dtd', import.meta.url).pathname
    if (fs.existsSync(dtd)) {
      let error = ''
      try { execFileSync('xmllint', ['--noout', '--dtdvalid', dtd, xml], { stdio: 'pipe' }) } catch (e) { error = String(e.stderr).slice(0, 400) }
      check("the XML passes Apple's own rules (DTD)", !error, error)
    }
    await shot('05-xml-export')
    await page.getByRole('button', { name: 'Close', exact: true }).last().click()
    const before = await state(page)
    await page.getByRole('button', { name: 'Import Final Cut XML' }).click()
    await page.locator('input[type=file][accept*=fcpxml]').setInputFiles(xml)
    await page.locator('input[type=file][multiple]').setInputFiles(media)
    await shot('06-xml-import')
    await page.getByRole('button', { name: /^Open with/ }).click()
    await page.locator('[role=dialog]').waitFor({ state: 'detached' })
    const after = await state(page)
    const shape = x => JSON.stringify(x.clips.map(c => [c.kind, c.duration, c.start, c.transition?.duration ?? 0, c.connected.map(k => [k.kind, k.lane])]))
    check('the XML comes back as the same edit', shape(before) === shape(after), shape(before) === shape(after) ? '' : `${shape(before)} / ${shape(after)}`)
    await page.waitForTimeout(1500)
    await shot('07-xml-reopened')
  } else check('Final Cut XML', false, await page.locator('[role=dialog]').innerText())

  // Close and come back.
  await page.getByText('Saved', { exact: true }).waitFor()
  const kept = await state(page)
  await page.reload()
  await page.waitForFunction(n => window.editor?.getState().project.storyline.length === n, kept.clips.length)
  await page.waitForTimeout(1500)
  check('after a reload the edit is still there', (await state(page)).total === kept.total)
  check('after a reload the picture is still there', await colours(page, '[data-testid=viewer-canvas]') > 3)
  check('nothing overflows at 1440', await noOverflow(page))
  check('no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

async function narrow(width, height) {
  const { context, page, problems } = await openPage(width, height)
  const shot = name => page.screenshot({ path: path.join(out, `${width}-${name}.png`) })
  await importMedia(page, media)
  const drawer = page.getByRole('button', { name: 'Media browser' })
  await drawer.click()
  for (const v of videos.slice(0, 2)) {
    await page.locator('.tile', { hasText: path.basename(v) }).click()
    await page.getByRole('button', { name: /^Append/ }).click()
  }
  await shot('browser')
  await page.getByRole('button', { name: 'Close browser' }).click()
  await page.keyboard.press('Shift+Z')
  const s = await state(page)
  check(`${width}: clips can be added`, s.clips.length === 2)
  await page.locator(`.tl-scroll [data-id="${s.clips[1].id}"]`).click()
  await page.keyboard.press('Backspace')
  check(`${width}: a clip can be deleted`, (await state(page)).clips.length === 1)
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(2000)
  await shot('editor')
  check(`${width}: the viewer shows a picture`, await colours(page, '[data-testid=viewer-canvas]') > 3)
  check(`${width}: nothing overflows`, await noOverflow(page))
  const cut = await page.evaluate(() => [...document.querySelectorAll('.toolbar button, .tl-header button, .viewer-bar button')]
    .filter(b => b.offsetParent).filter(b => { const r = b.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 0.5 }).map(b => b.title || b.innerText))
  check(`${width}: every button is on the screen`, !cut.length, cut.join(', '))
  check(`${width}: no errors on the page`, !problems.length, problems.join(' | '))
  await context.close()
}

// ---------------------------------------------------------------- media browser and project list

/** Notes what the page sends to the speakers: how many blocks are sounding and the loudest sample. */
const listen = page => page.evaluate(() => {
  window.heard = { live: 0, peak: 0 }
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (...args) {
    for (const v of this.buffer.getChannelData(0)) window.heard.peak = Math.max(window.heard.peak, Math.abs(v))
    window.heard.live++
    this.addEventListener('ended', () => window.heard.live--)
    return start.apply(this, args)
  }
})
const heard = page => page.evaluate(() => window.heard)
const lineAt = tile => tile.locator('.play-line').evaluate(e => parseFloat(e.style.left)).catch(() => null)
const assetNames = page => page.evaluate(() => Object.values(window.editor.getState().project.assets).map(a => a.name))
const storedMedia = page => page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('media', { create: true })
  const names = []
  for await (const name of dir.keys()) names.push(name)
  return names.length
})

async function library() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `lib-${name}.png`) })
  const tile = f => page.locator('.tile', { hasText: path.basename(f) })
  const key = k => page.keyboard.press(k)
  const [one, two] = videos
  const name = f => path.basename(f)
  const playing = () => page.locator('.play-line').count()

  // Importing is not an undo step.
  await importMedia(page, [one, sound])
  check('library: importing leaves nothing to undo', await page.getByRole('button', { name: 'Undo' }).isDisabled())
  await tile(one).click(); await key('e')
  await importMedia(page, [two])
  const size = (await state(page)).settings
  for (let i = 0; i < 5; i++) await key('Control+z')
  let s = await state(page)
  check('library: undoing everything keeps the media and the frame size', s.clips.length === 0 && s.assets === 3 && s.settings.width === size.width, `${s.assets} assets, ${s.settings.width} wide`)
  await key('Control+Shift+z')
  check('library: redo still works after an import', (await state(page)).clips.length === 1)

  // Audio tiles draw their waveform.
  await page.getByLabel(`Waveform of ${name(sound)}`).waitFor()
  check('library: the sound tile draws its waveform', await colours(page, `canvas[aria-label="Waveform of ${name(sound)}"]`) > 1)

  // Space plays the source in the tile.
  await listen(page)
  // Near the start of the clip, so it is still playing when a busy computer is slow to look.
  await tile(two).click({ position: { x: 12, y: 30 } })
  await key('Space')
  await tile(two).locator('.play-line').waitFor()
  await page.waitForTimeout(700)
  const early = await lineAt(tile(two))
  const picture = () => tile(two).locator('.playing-picture canvas').evaluate(c => c.toDataURL())
  const first = await picture()
  await page.waitForTimeout(900)
  const later = await lineAt(tile(two))
  s = await state(page)
  check('preview: Space plays the tile, not the project', later > early && s.rate === 0 && s.playhead === 0, `line ${early?.toFixed(1)}% to ${later?.toFixed(1)}%`)
  check('preview: the picture moves', await picture() !== first && await colours(page, '.playing-picture canvas') > 3)
  await shot('1-preview')
  await key('Space')
  await page.waitForTimeout(200)
  check('preview: Space again stops it', await playing() === 0)
  await key('Space'); await tile(two).locator('.play-line').waitFor()
  await key('Escape')
  check('preview: Escape stops it', await playing() === 0)
  await key('Space'); await tile(two).locator('.play-line').waitFor()
  await tile(one).click()
  check('preview: selecting another tile stops it', await playing() === 0)

  // The skimmer and the marks set where it starts and ends.
  const thumb = await tile(two).locator('.thumb').boundingBox()
  await tile(two).click()
  await page.mouse.move(thumb.x + thumb.width * 0.5, thumb.y + thumb.height / 2)
  await key('Space')
  await page.waitForTimeout(400)
  let at = await lineAt(tile(two))
  check('preview: starts where the pointer skims', at >= 49 && at < 80, `${at?.toFixed(1)}%`)
  await key('Space')
  await page.mouse.move(thumb.x + thumb.width * 0.4, thumb.y + thumb.height / 2); await key('i')
  await page.mouse.move(thumb.x + thumb.width * 0.5, thumb.y + thumb.height / 2); await key('o')
  await page.mouse.move(700, 100)
  await key('Space')
  await page.waitForTimeout(150)
  at = await lineAt(tile(two))
  check('preview: starts at the in point', at >= 39 && at < 50, `${at?.toFixed(1)}%`)
  await tile(two).locator('.play-line').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
  check('preview: stops at the out point', await playing() === 0)

  // Sound only, and the timeline takes the keys back.
  await tile(sound).click(); await key('Space')
  await page.waitForTimeout(600)
  check('preview: a sound file shows its position', await lineAt(tile(sound)) > 0)
  const h = await heard(page)
  check('preview: it is heard', h.peak > 0.01 && h.live > 0, `loudest sample ${h.peak.toFixed(2)}`)
  await shot('1b-sound-preview')
  await key('Space')
  await page.waitForTimeout(200)
  check('preview: stopping silences it', await playing() === 0 && (await heard(page)).live === 0)
  await key('Space'); await tile(sound).locator('.play-line').waitFor()
  await page.locator('.tl-scroll').click({ position: { x: 600, y: 12 } })
  check('preview: clicking the timeline stops it', await playing() === 0)
  await key('Home'); await key('Space')
  await page.waitForTimeout(600)
  check('preview: then Space plays the project', (await state(page)).rate === 1 && await playing() === 0)
  await tile(two).click(); await key('Space')
  await tile(two).locator('.play-line').waitFor()
  check('preview: starting it stops the project', (await state(page)).rate === 0)
  await page.getByRole('button', { name: /^Play/ }).first().click()
  await page.waitForTimeout(300)
  check('preview: the viewer play button stops it', await playing() === 0 && (await state(page)).rate === 1)
  await key('k')

  // Removing media.
  await tile(one).click(); await key('Delete')
  const notice = await page.locator('.notice').innerText()
  check('delete: media in use stays, and says why', (await state(page)).assets === 3 && /1 clip uses it/.test(notice), notice.trim())
  await page.getByRole('button', { name: 'Dismiss message' }).click()
  await tile(two).click(); await key('Backspace')
  s = await state(page)
  check('delete: Backspace on a tile removes unused media only', s.assets === 2 && s.clips.length === 1 && !(await assetNames(page)).includes(name(two)))
  await key('Control+z')
  check('delete: Undo brings it back', (await state(page)).assets === 3)
  await tile(two).click(); await key('Space')
  await tile(two).locator('.play-line').waitFor()
  check('delete: it still plays after Undo', await lineAt(tile(two)) !== null)
  await key('Space')
  await tile(two).click({ button: 'right' })
  const items = await page.locator('.tile-menu button').allInnerTexts()
  check('menu: right click offers four actions', items.join() === 'Append,Insert,Connect,Delete', items.join())
  await shot('2-tile-menu')
  await page.getByRole('menuitem', { name: 'Append' }).click()
  check('menu: Append adds it', (await state(page)).clips.length === 2)
  await tile(sound).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  check('menu: Delete removes unused media', (await state(page)).assets === 2)
  await key('Control+z')
  const clips = (await state(page)).clips
  await page.locator(`.tl-scroll [data-id="${clips[1].id}"]`).click()
  await key('Backspace')
  s = await state(page)
  check('delete: Backspace in the timeline still deletes the clip', s.clips.length === 1 && s.assets === 3)

  // Projects.
  const nameField = page.getByLabel('Project name', { exact: true })
  check('rename: the name in the toolbar says it can be clicked', /click to rename/.test(await nameField.getAttribute('title')))
  await nameField.click(); await page.keyboard.type('Beach film'); await key('Enter')
  check('rename: typing in the toolbar renames', await page.evaluate(() => window.editor.getState().project.name) === 'Beach film')
  const openList = async () => { await page.getByRole('button', { name: 'Projects', exact: true }).click(); await page.locator('.menu').waitFor() }
  const rows = () => page.locator('.menu-name').allInnerTexts()
  const fresh = async () => {
    const before = await page.evaluate(() => window.editor.getState().project.id)
    await openList(); await page.getByRole('button', { name: 'New project', exact: true }).click()
    // "Saved" still belongs to the old project until the new one is open.
    await page.waitForFunction(id => window.editor.getState().project.id !== id, before)
    await page.getByText('Saved', { exact: true }).waitFor()
  }
  await page.getByText('Saved', { exact: true }).waitFor()
  await fresh(); await fresh()
  await openList()
  await page.waitForFunction(() => document.querySelectorAll('.menu-name').length === 3)
  check('projects: new ones get distinct names', (await rows()).sort().join() === 'Beach film,Untitled,Untitled 2', (await rows()).join())
  await page.getByRole('button', { name: 'Rename Untitled', exact: true }).click()
  await page.getByLabel('New name for Untitled').fill('Second film'); await key('Enter')
  await page.locator('.menu-name', { hasText: 'Second film' }).waitFor()
  check('projects: rename one that is not open', (await rows()).includes('Second film'))
  await shot('3-projects')
  const media0 = await storedMedia(page)
  await page.getByRole('button', { name: 'Delete Beach film' }).click()
  await shot('4-delete-asks')
  await page.getByRole('button', { name: 'Cancel' }).click()
  check('projects: Cancel keeps it', (await rows()).length === 3 && await storedMedia(page) === media0)
  await page.getByRole('button', { name: 'Delete Beach film' }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.menu-name').length === 2)
  check('projects: delete removes it and its stored media', media0 === 3 && await storedMedia(page) === 0, `${media0} files before, ${await storedMedia(page)} after`)
  const current = await page.evaluate(() => window.editor.getState().project.name)
  await page.getByRole('button', { name: `Delete ${current}`, exact: true }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.waitForFunction(n => window.editor.getState().project.name !== n, current)
  await page.waitForTimeout(1500)
  check('projects: deleting the open one opens another', (await rows()).length === 1, (await rows()).join())
  const last = (await rows())[0]
  await page.getByRole('button', { name: `Delete ${last}`, exact: true }).click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.waitForTimeout(1500)
  check('projects: deleting the last one makes a new one', (await rows()).join() === 'Untitled', (await rows()).join())
  await page.reload()
  await page.getByText('Saved', { exact: true }).waitFor()
  await openList()
  await page.locator('.menu-name').first().waitFor()
  check('projects: deleted ones stay gone after a reload', (await rows()).join() === 'Untitled', (await rows()).join())
  check('library: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

/** Wheel, keys and two fingers zoom around the playhead, the ruler is sharp at every zoom, and Shift+Z shows the whole film. */
async function playheadZoom() {
  for (const [width, height, scale] of [[1440, 900, 1], [1440, 900, 1.25], [390, 844, 3]]) {
    const phone = width < 500, tag = `playhead zoom ${width}${scale === 1.25 ? ' at 125%' : ''}`
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, hasTouch: phone, isMobile: phone })
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    const problems = []
    page.on('pageerror', e => problems.push(e.message))
    await page.goto(url)
    await importMedia(page, media)
    await page.evaluate(async () => {
      const ops = await import('/src/core/ops.ts')
      window.editor.getState().edit(p => { const films = Object.values(p.assets).filter(a => a.hasVideo); for (let i = 0; i < 40; i++) p = ops.appendClips(p, [ops.clipFromAsset(p, films[i % films.length], 0, 60)]); return p })
    })
    const shot = name => page.screenshot({ path: path.join(out, `playhead-${width}${scale === 1.25 ? '-125' : ''}-${name}.png`) })
    const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    /** Where the playhead stands in the view, by the numbers and on the page, and every colour in the ruler's row of ticks. */
    const look = () => page.evaluate(() => {
      const s = window.editor.getState(), sc = document.querySelector('.tl-scroll'), c = document.querySelector('.tl-ruler'), line = document.querySelector('.tl-playhead')
      const px = c.getContext('2d').getImageData(0, c.height - 2, c.width, 1).data, ticks = [], colours = new Set()
      for (let i = 0; i < c.width; i++) if (px[i * 4 + 3]) { colours.add([...px.slice(i * 4, i * 4 + 4)].join()); ticks.push(i) }
      return { ppf: s.pxPerFrame, head: 12 + s.playhead * s.pxPerFrame - sc.scrollLeft, shown: line.style.display !== 'none', at: line.getBoundingClientRect().left - sc.getBoundingClientRect().left,
        view: sc.clientWidth, whole: 12 + 2400 * s.pxPerFrame <= sc.clientWidth, left: sc.scrollLeft, ticks: ticks.length, colours: [...colours], sharp: c.width === Math.round(c.clientWidth * devicePixelRatio) }
    })
    const area = await page.locator('.tl-scroll').boundingBox()
    // The pointer is far from the playhead: the zoom must not care.
    if (!phone) await page.mouse.move(area.x + area.width * 0.9, area.y + 40)
    await page.keyboard.press('Shift+Z')
    await page.evaluate(() => window.editor.getState().seek(1000))
    await zoomed(page)
    const start = await look()
    check(`${tag}: Shift+Z shows the whole film`, start.whole && start.left === 0 && start.ppf * 2400 > start.view * 0.8, JSON.stringify([start.ppf, start.view]))
    await shot('1-fit')

    const seen = []
    const step = async () => { await frame(); seen.push(await look()) }
    if (phone) {
      // Two fingers on the glass, moved apart and together again.
      const cdp = await context.newCDPSession(page), y = area.y + area.height / 2, mid = area.x + area.width / 2
      const touch = (type, apart) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: apart ? [{ x: mid - apart, y, id: 0 }, { x: mid + apart, y, id: 1 }] : [] })
      const before = JSON.stringify((await state(page)).clips)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mid - 20, y, id: 0 }] })
      await touch('touchStart', 20)
      for (let a = 20; a <= 160; a += 7) { await touch('touchMove', a); await step() }
      await shot('2-near')
      const near = seen.at(-1).ppf / start.ppf
      for (let a = 160; a >= 60; a -= 10) { await touch('touchMove', a); await step() }
      await touch('touchEnd')
      check(`${tag}: two fingers zoom as far as they move apart`, Math.abs(near - 8) < 0.5 && Math.abs(seen.at(-1).ppf / start.ppf - 3) < 0.3, `${near.toFixed(2)} times, then ${(seen.at(-1).ppf / start.ppf).toFixed(2)}`)
      const s = await state(page)
      check(`${tag}: the first finger changes nothing in the film`, JSON.stringify(s.clips) === before && s.playhead === 1000 && !s.selection.length, `playhead ${s.playhead}, ${s.selection.length} chosen`)
    } else {
      await page.keyboard.down('Control')
      for (let i = 0; i < 24; i++) { await page.mouse.wheel(0, -60); await step(); if (i === 4) await shot('2-middle') }
      await shot('3-near')
      for (let i = 0; i < 14; i++) { await page.mouse.wheel(0, 60); await step() }
      await page.keyboard.up('Control')
      await zoomed(page)
      // One notch of a mouse wheel is a glide of small steps, not a jump.
      const jump = await page.evaluate(async () => {
        const from = window.editor.getState().pxPerFrame, all = [from]
        document.querySelector('.tl-scroll').dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }))
        for (let i = 0; i < 60; i++) { await new Promise(requestAnimationFrame); all.push(window.editor.getState().pxPerFrame) }
        return { steps: new Set(all).size - 1, whole: all.at(-1) / from, down: all.some((v, i) => i && v < all[i - 1]) }
      })
      check(`${tag}: one notch of the wheel glides`, jump.steps >= 3 && !jump.down && Math.abs(jump.whole - Math.exp(0.3)) < 0.01, JSON.stringify(jump))
    }
    // One pixel: the browser scrolls by whole pixels of the screen.
    const lost = seen.filter(x => !x.shown || Math.abs(x.head - start.head) > 1 || Math.abs(x.at - x.head) > 1.5)
    check(`${tag}: the playhead stays in its place at every step`, seen.length > 20 && !lost.length, lost.length ? JSON.stringify(lost[0]) : `${seen.length} steps, zoom ${Math.min(...seen.map(x => x.ppf)).toFixed(2)} to ${Math.max(...seen.map(x => x.ppf)).toFixed(2)}`)

    // Out of view it comes in, and stays.
    await page.waitForTimeout(300)
    for (const [side, scroll] of [['left', 1e6], ['right', 0]]) {
      await page.evaluate(x => { document.querySelector('.tl-scroll').scrollLeft = x }, scroll)
      await page.waitForTimeout(300)
      const away = await look()
      await page.keyboard.press('Control+=')
      await zoomed(page)
      const back = await look()
      check(`${tag}: a playhead out of view on the ${side} comes back in`, !away.shown && back.shown && back.head > 0 && back.head < back.view && back.ppf > away.ppf, JSON.stringify([Math.round(away.head), Math.round(back.head), back.view]))
      await page.evaluate(() => window.editor.getState().setZoom(2))
      await page.waitForTimeout(200)
    }

    // Only the two tick colours: a tick between two pixels of the screen would show as a third, softer one.
    const soft = []
    for (let v = 0; v <= 1; v += 0.05) {
      await page.evaluate(v => window.editor.getState().setZoom(0.02 * 2000 ** v), v)
      await frame()
      const x = await look()
      if (!x.sharp || !x.ticks || x.colours.some(c => !['95,99,104,255', '60,64,67,255'].includes(c))) soft.push([x.ppf.toFixed(2), x.ticks, ...x.colours])
    }
    check(`${tag}: the ruler's ticks are sharp at every zoom`, !soft.length, soft.length ? JSON.stringify(soft[0]) : '21 zooms')
    await page.keyboard.press('Shift+Z')
    await zoomed(page)
    await page.waitForTimeout(300)
    const end = await look()
    check(`${tag}: Shift+Z goes back to the whole film`, end.whole && end.left === 0 && Math.abs(end.ppf - start.ppf) < 1e-6)
    check(`${tag}: no errors on the page`, !problems.length, problems.join(' | '))
    await context.close()
  }
}

/** A phone with a finger: tall enough buttons, whole labels, nothing sideways. */
async function phoneTouch() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  await page.goto(url)
  await importMedia(page, media)
  const small = () => page.evaluate(() => [...document.querySelectorAll('.toolbar button, .browser button, .tl-header button, .viewer-bar button, .menu button')]
    .filter(b => b.offsetParent || b.closest('.drawer-open, .menu'))
    .map(b => [b.getAttribute('aria-label') || b.title || b.innerText, b.getBoundingClientRect()])
    .filter(([, r]) => r.width && (r.height < 31.5 || r.left < -0.5 || r.right > innerWidth + 0.5))
    .map(([n, r]) => `${n} ${Math.round(r.height)}px ${Math.round(r.left)}-${Math.round(r.right)}`))
  const labels = await page.locator('.toolbar button', { hasText: 'XML' }).allInnerTexts()
  check('phone: the XML buttons say which is which', labels.join() === 'XML in,XML out', labels.join())
  await page.locator('.toolbar').getByRole('button', { name: 'Share: work together' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Share this project' }).waitFor()
  const cut = await page.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].filter(b => b.scrollWidth > b.clientWidth + 1).map(b => b.innerText || b.ariaLabel))
  check('phone: no button in the Share dialog is cut off', !cut.length, cut.join())
  await page.keyboard.press('Escape')
  let bad = await small()
  check('phone: toolbar and panel buttons are 32 px and on screen', !bad.length, bad.join(', '))
  await page.screenshot({ path: path.join(out, 'lib-390-editor.png') })
  await page.getByRole('button', { name: 'Media browser' }).click()
  bad = await small()
  check('phone: browser buttons are 32 px and on screen', !bad.length, bad.join(', '))
  await page.screenshot({ path: path.join(out, 'lib-390-browser.png') })
  await page.getByRole('button', { name: 'Close browser' }).click()
  await page.getByText('Saved', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.locator('.menu-name').first().waitFor()
  bad = await small()
  check('phone: the project list fits', !bad.length && await noOverflow(page), bad.join(', '))
  await page.screenshot({ path: path.join(out, 'lib-390-projects.png') })
  await context.close()
}

// ---------------------------------------------------------------- the Final Cut controls

/** Keyframes, speed, colour, trim tool, compound clips and the clipboard, by mouse and keys. */
async function controls() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `ctl-${name}.png`) })
  const key = k => page.keyboard.press(k)
  const tile = f => page.locator('.tile', { hasText: path.basename(f) })
  const clip = id => page.locator(`.tl-scroll [data-id="${id}"]`)
  const story = () => page.evaluate(() => window.editor.getState().project.storyline)
  const at = (i, fn) => page.evaluate(([i, fn]) => new Function('c', `return ${fn}`)(window.editor.getState().project.storyline[i]), [i, fn])
  const steps = () => page.evaluate(() => window.editor.getState().past.length)
  const seek = f => page.evaluate(f => window.editor.getState().seek(f), f)
  const middle = async loc => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2] }
  const drag = async ([x, y], dx, dy = 0, during) => {
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 8 })
    const seen = await during?.()
    await page.mouse.up()
    return seen
  }
  const pick = async i => { const b = await clip((await story())[i].id).boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2 - 8) }
  const tab = name => page.locator('.inspector .tabs').getByRole('button', { name, exact: true }).click()
  /** One Undo takes the last action back, and only that. */
  const undoes = async (name, before) => {
    await key('Control+z')
    const now = JSON.stringify(await story())
    check(`${name}: one undo step`, now === before)
  }
  const snap = async () => JSON.stringify(await story())

  await importMedia(page, media)
  for (const v of videos.slice(0, 2)) { await tile(v).click(); await key('e') }
  await key('Home'); await tile(sound).click(); await key('q')
  await key('Shift+Z')

  // Keyframes.
  await pick(0); await seek(0)
  await page.getByRole('button', { name: 'Add Scale keyframe' }).click()
  await seek(45)
  let was = await snap()
  await page.getByLabel('Scale', { exact: true }).fill('150'); await key('Enter')
  check('keys: typing on an animated field adds a keyframe', await at(0, 'c.keys.scale.length') === 2 && await at(0, 'c.keys.scale[1].value') === 1.5)
  check('keys: they show on the timeline', await page.locator('.tl-key:not([data-volume])').count() === 2)
  check('keys: the diamond is filled on a keyframe', await page.locator('.diamond.on').count() === 1)
  await page.getByLabel('Scale: way to the next keyframe').selectOption('hold')
  check('keys: the way to the next one can be chosen', await at(0, 'c.keys.scale[1].ease') === 'hold')
  await key('Control+z')
  await undoes('keys: add', was)
  await key('Control+Shift+z')
  await page.getByRole('button', { name: 'Previous Scale keyframe' }).click()
  check('keys: the arrow jumps to the previous one', (await state(page)).playhead === 0)
  await shot('01-keyframes')
  was = await snap()
  await drag(await middle(page.locator('.tl-key[data-key="45"]')), 40)
  check('keys: a diamond can be dragged', await at(0, 'c.keys.scale[1].at - c.start') > 45)
  await undoes('keys: move', was)
  await page.locator('.tl-key[data-key="45"]').click()
  await key('Backspace')
  check('keys: Delete takes the clicked keyframe, not the clip', await at(0, 'c.keys.scale.length') === 1 && (await story()).length === 2)
  await undoes('keys: delete', was)
  await page.locator('.tl-key[data-key="45"]').click({ button: 'right' })
  await shot('02-key-menu')
  await page.getByRole('menuitem', { name: 'Delete Keyframe' }).click()
  check('keys: the menu deletes it too', await at(0, 'c.keys.scale.length') === 1)
  await key('Control+z')
  await page.locator('.inspector').getByRole('button', { name: 'Reset', exact: true }).click()
  check('keys: Reset clears the animation', await at(0, '!c.keys && c.transform.scale === 1'))

  // One-click moves.
  await seek(20); was = await snap()
  await page.getByRole('button', { name: 'Punch in' }).click()
  check('punch in: 115% at the playhead', await at(0, 'c.keys.scale.map(k => k.value).join()') === '1,1.15')
  await undoes('punch in', was)
  await page.getByRole('button', { name: 'Slow zoom' }).click()
  check('slow zoom: 100 to 110% over the clip', Math.abs(await at(0, 'c.keys.scale[1].value') - 1.1) < 1e-9)
  await undoes('slow zoom', was)

  // Speed.
  const length = await at(0, 'c.duration')
  await key('Control+r')
  await page.getByRole('menu', { name: 'Speed' }).waitFor()
  await shot('03-speed-menu')
  await page.getByRole('menuitemcheckbox', { name: '50%' }).click()
  check('speed: the menu makes slow motion', Math.abs(await at(0, 'c.duration') - length * 2) <= 1, `${length} to ${await at(0, 'c.duration')}`)
  check('speed: an orange bar says 50%', (await page.locator('.tl-speed .slow').innerText()) === '50%')
  await undoes('speed: menu', was)
  await key('Control+Shift+z')
  await key('Shift+Z')
  await page.waitForTimeout(600)
  const slow = await snap()
  await drag(await middle(page.locator('[data-stretch]')), -(await clip((await story())[0].id).boundingBox()).width * 0.75)
  check('speed: dragging the end of the bar makes it faster', await at(0, 'c.duration') < length && await page.locator('.tl-speed .fast').count() === 1,
    `${await at(0, 'c.duration')} frames, ${await page.locator('.tl-speed').innerText()}`)
  await undoes('speed: drag', slow)
  await seek(30); was = await snap()
  await key('Shift+H')
  check('speed: Shift+H holds the frame for 2 s', await page.locator('.tl-speed .hold').count() === 1)
  await shot('04-speed-bar')
  await undoes('speed: hold', was)
  await page.getByRole('button', { name: 'Ramp to slow' }).click()
  check('speed: a ramp shows its stretches', await page.locator('.tl-speed span').count() > 3)
  await page.waitForTimeout(600)
  await shot('04b-ramp')
  await page.getByRole('button', { name: 'Reverse' }).click()
  await page.getByRole('button', { name: 'Reset speed' }).click()
  check('speed: Reset brings the clip back', await at(0, '!c.retime') && await page.locator('.tl-speed').count() === 0)

  // Colour: a drag of the slider is live and one step.
  await tab('Colour')
  const slider = page.getByRole('slider', { name: 'Exposure' })
  was = await snap()
  let box = await slider.boundingBox()
  const live = await drag([box.x + box.width / 2, box.y + box.height / 2], box.width * 0.25, 0, () => at(0, 'c.color?.exposure'))
  check('colour: the value changes while the slider moves', live > 0.5, live)
  await undoes('colour', was)
  await key('Control+Shift+z')
  await slider.dblclick({ position: { x: box.width * 0.8, y: box.height / 2 } })
  check('colour: double-click resets one slider', await at(0, '!c.color'))
  await drag([box.x + box.width / 2, box.y + box.height / 2], box.width * 0.2)
  await page.getByRole('button', { name: 'Copy grade' }).click()
  await page.getByRole('button', { name: 'Dismiss message' }).click()
  await pick(1); await page.getByRole('button', { name: 'Paste grade' }).click()
  check('colour: the grade pastes to another clip', await at(1, 'c.color?.exposure') === await at(0, 'c.color.exposure'))
  await shot('05-colour')

  // Trim tool. Both clips get spare source on both sides of the cut first.
  await page.evaluate(async () => {
    const ops = await import('/src/core/ops.ts')
    const e = window.editor.getState()
    const [a, b] = e.project.storyline
    e.edit(p => ops.trimClip(ops.trimClip(ops.trimClip(p, a.id, 'start', 20), a.id, 'end', -20), b.id, 'start', 30))
  })
  await key('Shift+Z'); await key('t')
  await page.waitForTimeout(600)
  let [a, b] = await story()
  box = await clip(a.id).boundingBox()
  was = await snap()
  let total = (await state(page)).total
  const tip = await drag([box.x + box.width - 3, box.y + 40], 24, 0, async () => { await shot('06-roll'); return page.locator('.tl-tip').innerText() })
  check('roll: dragging a cut moves it and keeps the length', await at(0, 'c.duration') > a.duration && (await state(page)).total === total, tip)
  check('roll: the frames moved are shown', /^Roll \+\d+ frames$/.test(tip), tip)
  await undoes('roll', was)
  const start = await at(0, 'c.start')
  await drag([box.x + box.width / 2, box.y + 40], -20)
  check('slip: dragging the middle shows a later part, in place', await at(0, 'c.start') > start && await at(0, 'c.duration') === a.duration)
  await undoes('slip', was)
  const red = await drag([box.x + box.width / 2, box.y + 40], -900, 0, async () => { await shot('07-slip-limit'); return page.locator('.tl-clip.limit-both').count() })
  check('slip: a red edge where the source runs out', red === 1)
  await key('Control+z')
  await clip(a.id).click({ position: { x: box.width / 2, y: 40 } })
  await key('Period')
  check('slip: the period key nudges it', await at(0, 'c.start') === start - 1)
  await key('Control+z')
  await page.mouse.click(box.x + box.width - 3, box.y + 40)
  await key('Shift+Period')
  check('roll: Shift+period nudges the chosen cut 10 frames', await at(0, 'c.duration') === a.duration + 10 && (await state(page)).total === total)
  await key('Control+z')
  await key('a')
  await drag([box.x + box.width - 3, box.y + 40], -20)
  check('trim: with the select tool an edge ripples', (await state(page)).total < total)
  await key('Control+z')

  // Compound clips.
  await pick(0)
  box = await clip(b.id).boundingBox()
  await page.keyboard.down('Shift'); await page.mouse.click(box.x + box.width / 2, box.y + 40); await page.keyboard.up('Shift')
  was = await snap(); total = (await state(page)).total
  await key('Alt+g')
  let now = await story()
  check('compound: Alt+G makes one clip of two', now.length === 1 && now[0].kind === 'compound' && (await state(page)).total === total)
  check('compound: name and icon on the timeline', await page.locator('.tl-compound .tl-name svg').count() === 1 && /Compound Clip/.test(await page.locator('.tl-compound .tl-name').innerText()))
  await tab('Info')
  await page.getByLabel('Compound clip name').fill('Opening'); await key('Enter')
  check('compound: it can be renamed', (await story())[0].name === 'Opening')
  await shot('08-compound')
  await key('Control+z')
  await key('Control+Shift+G')
  now = await story()
  check('compound: Shift+Ctrl+G breaks it apart', now.length === 2 && now.every(c => c.kind === 'media') && (await state(page)).total === total)
  await key('Control+z')
  check('compound: break apart is one undo step', (await story()).length === 1)
  await undoes('compound', was)

  // Copy, cut, paste, duplicate, with the keys and the menu.
  await pick(0)
  was = await snap()
  await key('Control+c'); await key('End'); await key('Control+v')
  now = await story()
  const ids = now.flatMap(c => [c.id, ...c.connected.map(k => k.id)])
  check('paste: a copy with its own ids', now.length === 3 && new Set(ids).size === ids.length)
  await undoes('paste', was)
  // The view followed the playhead to the end: show the whole film again.
  await key('Shift+Z'); await page.waitForTimeout(400)
  await pick(0); await key('Control+x')
  check('cut: takes the clip out', (await story()).length === 1)
  await key('Home'); await key('Control+v')
  check('cut: and paste puts it back', (await story()).length === 2)
  await key('Control+z'); await key('Control+z')
  await pick(0); await key('Control+d')
  check('duplicate: Ctrl+D puts a copy after it', (await story()).length === 3 && (await story())[1].duration === a.duration)
  await undoes('duplicate', was)
  await pick(0); await key('v')
  check('V switches a clip off', await at(0, '!c.enabled'))
  await key('v')
  box = await clip((await story())[1].id).boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + 40, { button: 'right' })
  await shot('09-clip-menu')
  check('menu: right click selects and offers the edits', await page.getByRole('menuitem', { name: /New Compound Clip|Replace with Gap|Speed|Disable|Cut|Delete/ }).count() >= 6)
  await page.getByRole('menuitem', { name: 'Replace with Gap' }).click()
  check('menu: replace with gap', (await story())[1].kind === 'gap')
  await key('Control+z')

  // The volume line of the music.
  const music = (await story())[0].connected[0].id
  const level = () => page.evaluate(() => window.editor.getState().project.storyline[0].connected[0])
  await clip(music).click({ position: { x: 60, y: 8 } })
  await tab('Audio')
  const line = page.locator('.tl-volume .seen')
  box = await line.boundingBox()
  was = await snap()
  await page.keyboard.down('Alt'); await page.mouse.click(box.x + box.width * 0.5, box.y); await page.keyboard.up('Alt')
  check('volume: Alt-click adds a point', (await level()).keys?.volumeDb.length === 1)
  await undoes('volume: add', was)
  await drag([box.x + box.width * 0.3, box.y], 0, 10)
  check('volume: dragging the line turns it down', (await level()).volumeDb < 0, `${(await level()).volumeDb} dB`)
  await undoes('volume: drag', was)
  await page.getByLabel('EQ preset').selectOption('voice')
  check('sound: an EQ preset is set', (await level()).eq === 'voice')
  await page.getByRole('button', { name: 'Duck under voices' }).click()
  const said = await page.locator('.notice').innerText().catch(() => '')
  const ducked = !!(await level()).keys?.volumeDb
  check('sound: ducking turns down, or says why not', ducked || /voice|measured/.test(said), ducked ? 'ducked' : said.trim())
  await shot('10-sound')
  check('controls: nothing overflows at 1440', await noOverflow(page))
  check('controls: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

/** The same controls on a phone's width: the inspector is a drawer. */
async function controlsNarrow() {
  const { context, page, problems } = await openPage(390, 844)
  const shot = name => page.screenshot({ path: path.join(out, `ctl-390-${name}.png`) })
  await importMedia(page, media)
  await page.getByRole('button', { name: 'Media browser' }).click()
  await page.locator('.tile', { hasText: path.basename(videos[0]) }).click()
  await page.getByRole('button', { name: /^Append/ }).click()
  await page.getByRole('button', { name: 'Close browser' }).click()
  await page.keyboard.press('Shift+Z')
  const id = (await state(page)).clips[0].id
  const clip = page.locator(`.tl-scroll [data-id="${id}"]`)
  await clip.click({ position: { x: 60, y: 40 } })
  await page.keyboard.press('Control+r')
  await page.getByRole('menuitemcheckbox', { name: '50%' }).click()
  await page.keyboard.press('Shift+Z')
  await page.waitForTimeout(800)
  await shot('speed-bar')
  await clip.click({ button: 'right', position: { x: 60, y: 40 } })
  await shot('menu')
  const inside = sel => page.locator(sel).evaluate(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight })
  check('390: the menu is whole', await inside('.clip-menu'))
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Inspector', exact: true }).click()
  const fits = () => page.locator('.inspector .pane').evaluate(e => e.scrollWidth <= e.clientWidth)
  for (const name of ['Video', 'Colour', 'Audio']) {
    await page.locator('.inspector .tabs').getByRole('button', { name, exact: true }).click()
    if (name === 'Video') await page.getByRole('button', { name: 'Add Scale keyframe' }).click()
    check(`390: the ${name} pane fits sideways`, await fits())
    await shot(name.toLowerCase())
    await page.locator('.inspector .pane').evaluate(e => { e.scrollTop = e.scrollHeight })
    await shot(`${name.toLowerCase()}-end`)
  }
  check('390: nothing overflows', await noOverflow(page))
  check('390 controls: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

// What the viewer really shows for a grade, a .cube file and a compound clip.
async function looks() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `look-${name}.png`) })
  const mean = () => page.evaluate(async () => {
    await new Promise(r => setTimeout(r, 500))
    const c = document.querySelector('[data-testid=viewer-canvas]'), g = new OffscreenCanvas(32, 32).getContext('2d')
    g.drawImage(c, 0, 0, 32, 32)
    const d = g.getImageData(8, 0, 16, 32).data, sum = [0, 0, 0]
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += d[i + k] / (d.length / 4)
    return sum.map(Math.round)
  })
  const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
  await importMedia(page, videos.slice(0, 2))
  for (const v of videos.slice(0, 2)) { await page.locator('.tile', { hasText: path.basename(v) }).click(); await page.keyboard.press('e') }
  await page.evaluate(() => { const e = window.editor.getState(); e.seek(20); e.select([e.project.storyline[0].id]) })
  const plain = await mean()
  await page.locator('.inspector').getByText('Colour', { exact: true }).click()
  await page.getByRole('button', { name: 'Black and white' }).click()
  const [r, g, b] = await mean()
  check('looks: black and white takes the colour out of the viewer', apart([r, g, b], [g, b, r]) <= 3, `${[r, g, b]}, was ${plain}`)
  await shot('1-black-and-white')

  const saving = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save as .cube' }).click()
  const cube = path.join(temp, 'saved.cube')
  await (await saving).saveAs(cube)
  check('looks: the look is saved as a .cube file', /LUT_3D_SIZE 33/.test(fs.readFileSync(cube, 'utf8')))
  await page.getByRole('button', { name: 'Reset colour' }).click()
  check('looks: reset brings the colours back', apart(await mean(), plain) <= 2)
  await page.getByLabel('Cube file').setInputFiles(cube)
  check('looks: the .cube file comes back the same', apart(await mean(), [r, g, b]) <= 3, `${await mean()}`)
  const bad = path.join(temp, 'bad.cube')
  fs.writeFileSync(bad, 'not a cube')
  await page.getByLabel('Cube file').setInputFiles(bad)
  await page.getByText(/Cannot use bad\.cube/).waitFor()
  check('looks: a broken .cube file is explained', true)
  await page.getByRole('button', { name: 'Reset colour' }).click()

  await page.evaluate(() => { const e = window.editor.getState(); e.select(e.project.storyline.map(c => c.id)) })
  await page.keyboard.press('Alt+g')
  check('looks: a compound clip shows what is inside it', apart(await mean(), plain) <= 3 && (await state(page)).clips.length === 1, `${await mean()} for ${plain}`)
  await shot('2-compound')
  check('looks: no errors in the console', problems.length === 0, problems.join(' | '))
  await context.close()
}

// ---------------------------------------------------------------- light copies

/** What a stored video file is like, and a grey thumbnail of each asked second. */
const inspect = (page, id, folder, seconds) => page.evaluate(async ([id, folder, seconds]) => {
  const m = await import('/@id/mediabunny')
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true })
  const file = await (await dir.getFileHandle(folder === 'proxies' ? `${id}.mp4` : id)).getFile()
  const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  const origin = Math.max(0, await input.getFirstTimestamp())
  let frames = 0, sinceKey = 0, longest = 0
  for await (const packet of new m.EncodedPacketSink(track).packets(undefined, undefined, { verifyKeyPackets: true })) {
    frames++
    if (packet.type === 'key') sinceKey = 0
    longest = Math.max(longest, ++sinceKey)
  }
  const canvas = new OffscreenCanvas(64, 36), g = canvas.getContext('2d', { willReadFrequently: true })
  const sink = new m.VideoSampleSink(track), pictures = []
  for (const t of seconds) {
    const sample = await sink.getSample(origin + t)
    sample.draw(g, 0, 0, 64, 36)
    sample.close()
    pictures.push([...g.getImageData(0, 0, 64, 36).data].filter((_, i) => i % 4 === 1))
  }
  return { width: await track.getDisplayWidth(), height: await track.getDisplayHeight(), seconds: await input.computeDuration(), frames, longest, pictures }
}, [id, folder, seconds])

/** The middle pixel of the viewer. */
const middle = page => page.evaluate(() => {
  const c = document.querySelector('[data-testid=viewer-canvas]'), t = new OffscreenCanvas(1, 1), g = t.getContext('2d')
  g.drawImage(c, c.width / 2, c.height / 2, 1, 1, 0, 0, 1, 1)
  return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3)
})
const isRed = ([r, g, b]) => r > 180 && g < 60 && b < 60

async function lightCopies() {
  const { context, page, problems } = await openPage(1440, 900)
  const shot = name => page.screenshot({ path: path.join(out, `light-${name}.png`) })
  const big = path.join(temp, 'big.mp4')
  // A picture that changes every frame, so a copy that is off by a frame shows.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', big])
  await importMedia(page, [big])
  await page.locator('.copy-badge.ready').waitFor({ timeout: 120_000 })
  check('light: a copy is made by itself after import', true)
  const id = await page.evaluate(() => Object.keys(window.editor.getState().project.assets)[0])
  const times = [0, 0.5, 1.234, 2.7]
  const original = await inspect(page, id, 'media', times), copy = await inspect(page, id, 'proxies', times)
  check('light: the short side is 720', copy.width === 1280 && copy.height === 720, `${copy.width}x${copy.height}`)
  check('light: same length and frames', copy.frames === original.frames && Math.abs(copy.seconds - original.seconds) < 0.05, `${copy.frames} frames ${copy.seconds.toFixed(3)} s, original ${original.frames} ${original.seconds.toFixed(3)} s`)
  check('light: a key frame at least every 15 frames', copy.longest <= 15, `longest run ${copy.longest}`)
  const off = copy.pictures.map((p, i) => p.reduce((n, v, k) => n + Math.abs(v - original.pictures[i][k]), 0) / p.length)
  check('light: the same frame at the same time', off.every(x => x < 6), off.map(x => x.toFixed(1)).join(' '))

  await page.locator('.tile').click()
  await page.keyboard.press('e')
  await page.waitForTimeout(1000)
  await shot('1-tile')
  // A red light copy in place of the real one shows which file is being read.
  await page.evaluate(async id => {
    const canvas = new OffscreenCanvas(1280, 720), g = canvas.getContext('2d')
    const m = await import('/@id/mediabunny')
    const output = new m.Output({ format: new m.Mp4OutputFormat(), target: new m.BufferTarget() })
    const source = new m.CanvasSource(canvas, { codec: 'avc', bitrate: 1e6 })
    output.addVideoTrack(source, { frameRate: 30 })
    await output.start()
    for (let f = 0; f < 90; f++) { g.fillStyle = '#f00'; g.fillRect(0, 0, 1280, 720); await source.add(f / 30, 1 / 30) }
    await output.finalize()
    const { platform } = await import('/src/platform/index.ts')
    await platform.storeProxy(window.editor.getState().project.assets[id], new Blob([output.target.buffer]))
    const { reopen } = await import('/src/media/proxies.ts')
    reopen(id)
  }, id)
  await page.waitForTimeout(1200)
  check('light: the viewer shows the light copy', isRed(await middle(page)), String(await middle(page)))
  const toggle = page.getByRole('button', { name: 'Light copies' })
  await toggle.click()
  await page.waitForTimeout(1200)
  check('light: Original quality shows the original', !isRed(await middle(page)), String(await middle(page)))
  await toggle.click()
  await page.waitForTimeout(1200)

  const exported = async (name, start) => {
    const download = page.waitForEvent('download', { timeout: 240_000 })
    await start()
    const file = path.join(out, name)
    await (await download).saveAs(file)
    await page.getByText(/^Saved as/).waitFor()
    return [...execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'crop=2:2,format=rgb24', '-f', 'rawvideo', '-'])].slice(0, 3)
  }
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  const fromOriginal = await exported('light-export.mp4', () => page.getByRole('button', { name: 'Export', exact: true }).click())
  check('light: an export reads the original, not the light copy', !isRed(fromOriginal), String(fromOriginal))
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()

  // The original goes away: the light copy stands in, and an export asks first.
  await page.evaluate(async id => (await (await navigator.storage.getDirectory()).getDirectoryHandle('media')).removeEntry(id), id)
  await page.reload()
  await page.waitForFunction(() => window.editor?.getState().project.storyline.length === 1)
  await page.waitForTimeout(2000)
  check('light: a missing original shows its light copy', isRed(await middle(page)), String(await middle(page)))
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  await page.getByText(/Export with the light copy\?/).waitFor()
  await shot('2-export-asks')
  check('light: the export asks before using a light copy', true)
  const fromCopy = await exported('light-export-copy.mp4', () => page.getByRole('button', { name: 'Export with the light copy' }).click())
  check('light: and uses it when told to', isRed(fromCopy), String(fromCopy))
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()

  await page.getByRole('button', { name: 'Backup', exact: true }).click()
  check('backup: the web version says it needs the Linux app', await page.getByText(/needs the SeEnder app for Linux/).count() === 1)
  await shot('3-backup-web')
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()

  // Remove unused media: the clip goes first, then the item and its copies.
  await page.locator('.tl-scroll [data-id]').first().click()
  await page.keyboard.press('Backspace')
  await page.getByRole('button', { name: 'Remove unused media' }).click()
  await shot('4-unused')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByRole('alert').filter({ hasText: /came free/ }).waitFor()
  const left = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory(), names = []
    for (const folder of ['media', 'proxies']) for await (const n of (await root.getDirectoryHandle(folder, { create: true })).keys()) names.push(n)
    return names
  })
  const said = await page.getByRole('alert').innerText()
  check('unused: the item and its copies are gone', !(await state(page)).assets && !left.length && /Removed 1 unused item\..*(KB|MB) came free/.test(said), `${said.trim()} / ${left}`)
  await shot('5-freed')
  check('light: no errors on the page', !problems.length, problems.join(' | '))
  await context.close()
}

/** The export window: presets, the size it promises, how it is left while it works, and saving again. */
async function exportWindow() {
  for (const [width, height] of [[1440, 900], [820, 1180], [390, 844]]) {
    const { context, page, problems } = await openPage(width, height)
    const shot = n => page.screenshot({ path: path.join(out, `export-${width}-${n}.png`) })
    const dialog = page.getByRole('dialog', { name: 'Export movie' }), preset = n => dialog.getByRole('button', { name: n })
    const showing = async () => ({ size: await dialog.locator('#ex-size option:checked').innerText(), quality: await dialog.locator('#ex-quality').inputValue(), format: await dialog.locator('#ex-format').inputValue(),
      on: await dialog.locator('.export-presets [aria-pressed=true] b').allInnerTexts() })
    await page.locator('.toolbar').waitFor()
    // Noise is the hardest picture there is to make small: the 10 MB must hold for it too.
    const noise = path.join(temp, 'noise.mp4')
    if (!fs.existsSync(noise)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'anoisesrc=d=24:a=0.3', '-vf', 'noise=alls=60:allf=t', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '24', noise])
    await importMedia(page, [noise])
    await page.evaluate(async () => {
      const ops = await import('/src/core/ops.ts')
      window.editor.getState().edit(p => ops.appendClips(p, [ops.clipFromAsset(p, Object.values(p.assets)[0])]))
    })
    const open = () => page.getByRole('button', { name: 'Share: export movie' }).click()
    await open()
    await page.waitForTimeout(200)
    await shot('1-open')
    const fit = await dialog.evaluate(el => { const r = el.getBoundingClientRect(), b = el.querySelector('.modal-body')
      return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, wide: b.scrollWidth <= b.clientWidth, cut: [...el.querySelectorAll('button, .form-row span')].filter(x => x.scrollWidth > x.clientWidth + 1 && x.clientWidth).map(x => x.innerText) } })
    check(`export ${width}: the window fits`, fit.inside && fit.wide && !fit.cut.length, JSON.stringify(fit))
    const start = await showing()
    check(`export ${width}: it starts with the project's own size`, start.on.join() === 'Everyday' && /^1280 × 720 \(project\)/.test(start.size), JSON.stringify(start))
    await preset('Best').click()
    const best = await showing()
    await dialog.locator('#ex-format').selectOption('webm')
    const own = await showing()
    await preset('Under 10 MB').click()
    const small = await showing()
    check(`export ${width}: a preset sets the fields, and another choice belongs to none`, best.quality === 'high' && !own.on.length && small.quality === 'fit' && small.format === 'mp4' && small.on.join() === 'Under 10 MB', JSON.stringify([best, own, small]))
    if (width !== 820) { await context.close(); check(`export ${width}: no errors on the page`, !problems.length, problems.join(' | ')); continue }

    const promised = await dialog.getByTestId('export-size').innerText()
    const progress = () => dialog.locator('.export-status').innerText()
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await page.waitForFunction(() => /left|almost/.test(document.querySelector('.export-status')?.innerText ?? ''), null, { timeout: 60_000 })
    check('export: it says how long it still takes, and the tab says how far it is', /^\d+% exported/.test(await page.title()), `${await progress()} / ${await page.title()}`)
    await page.keyboard.press('Escape')
    await page.mouse.click(5, 5)
    await page.waitForTimeout(200)
    await shot('2-leaving')
    check('export: Escape or a click outside asks first', await dialog.getByText('The export is still running.').isVisible())
    await dialog.getByRole('button', { name: 'Keep going' }).click()
    const before = await progress()
    await page.waitForTimeout(1500)
    check('export: and it goes on', !/still running/.test(await progress()) && await progress() !== before, `${before} to ${await progress()}`)
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: 'Stop and close' }).click()
    await page.waitForTimeout(500)
    check('export: Stop and close does both, and the tab has its name back', !await dialog.isVisible() && !/%/.test(await page.title()), await page.title())

    // The save window is cancelled, then opened again: the movie is still there.
    await page.evaluate(() => {
      let asked = 0
      window.showSaveFilePicker = async () => { if (!asked++) throw new DOMException('test', 'AbortError'); throw new DOMException('test', 'NotAllowedError') }
    })
    await open()
    await preset('Under 10 MB').click()
    await dialog.getByRole('button', { name: 'Export', exact: true }).click()
    await dialog.getByText(/^Not saved yet/).waitFor({ timeout: 240_000 })
    await shot('3-not-saved')
    const download = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Save the movie' }).click()
    const file = path.join(out, 'export-under-10.mp4')
    await (await download).saveAs(file)
    await dialog.getByText(/^Saved as/).waitFor()
    await shot('4-saved')
    const bytes = fs.statSync(file).size, info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]))
    check('export: a cancelled save can be done again', Math.abs(info.format.duration - 24) < 0.2, `${info.format.duration} s, ${info.streams[0].width}x${info.streams[0].height}`)
    check('export: noise too stays under 10 MB, with a smaller picture, and the window says so', bytes < 10e6 && /made smaller to fit/.test(await dialog.locator('.export-status').innerText()), `${(bytes / 1e6).toFixed(2)} MB, ${promised}`)
    await page.keyboard.press('Escape')
    check('export: when it is done, Escape closes the window', !await dialog.isVisible())
    check(`export ${width}: no errors on the page`, !problems.length, problems.join(' | '))
    await context.close()
  }
}

/** Saving a frame, hearing some clips alone, and undo that says what it did. */
async function helpers() {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const { context, page, problems } = await openPage(width, height)
    const shot = n => page.screenshot({ path: path.join(out, `helpers-${width}-${n}.png`) })
    await page.locator('.toolbar').waitFor()
    const film = path.join(temp, 'helpers.mp4')
    if (!fs.existsSync(film)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-f', 'lavfi', '-i', 'sine=440', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:a', 'aac', '-t', '60', film])
    await importMedia(page, [film])
    await page.evaluate(async () => {
      const ops = await import('/src/core/ops.ts'), s = window.editor.getState()
      s.edit(p => ops.appendClips(p, [ops.clipFromAsset(p, Object.values(p.assets)[0])]))
      s.edit(p => ops.connectClip(p, ops.titleClip(p, 'Quiet'), 300, 1))
      s.seek(75)
    })
    await page.waitForTimeout(500)

    const bar = await page.locator('.viewer-bar').evaluate(el => { const r = el.getBoundingClientRect(); return { cut: [...el.querySelectorAll('button, output')].filter(b => { const q = b.getBoundingClientRect(); return q.left < r.left - 0.5 || q.right > r.right + 0.5 }).length, small: Math.min(...[...el.querySelectorAll('button')].map(b => b.offsetWidth)),
      over: [...el.querySelectorAll('button, output')].some((b, i, all) => i && b.getBoundingClientRect().left < all[i - 1].getBoundingClientRect().right - 0.5) } })
    check(`helpers ${width}: the bar under the picture has room for everything`, !bar.cut && !bar.over && bar.small >= 28, JSON.stringify(bar))
    const download = page.waitForEvent('download')
    if (width > 600) await page.keyboard.press('Shift+F')
    else await page.getByRole('button', { name: /^Save this frame/ }).click()
    const picture = path.join(out, `helpers-${width}-frame.png`), saved = await download
    await saved.saveAs(picture)
    const real = path.join(temp, 'real.png')
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', film, '-vf', 'select=eq(n\\,75)', '-frames:v', '1', real])
    const log = spawnSync('ffmpeg', ['-i', picture, '-i', real, '-lavfi', '[0]format=gbrp[a];[1]format=gbrp[b];[a][b]psnr', '-f', 'null', '-'], { encoding: 'utf8' }).stderr
    const alike = Number(/average:([\d.]+|inf)/.exec(log)?.[1].replace('inf', '99')), size = /Video: png.*?(\d+x\d+)/.exec(log)?.[1]
    check(`helpers ${width}: the saved frame is that frame of the original, in full size`, size === '1920x1080' && alike > 28, `${saved.suggestedFilename()}, ${size}, ${alike} dB`)
    await page.locator('.notice').getByRole('button').click()

    const loudest = () => page.evaluate(async () => {
      let most = 0
      for (let i = 0; i < 25; i++) { await new Promise(r => setTimeout(r, 40)); if (i > 12) for (const b of document.querySelectorAll('.viewer-meter i')) most = Math.max(most, 100 - parseFloat(b.style.backgroundSize || '100')) }
      return most
    })
    const pick = lane => page.evaluate(async lane => { const ops = await import('/src/core/ops.ts'), s = window.editor.getState(); s.select([ops.placeAll(s.project).find(c => c.lane === lane).clip.id]) }, lane)
    // A busy computer can take a while to start the sound.
    const heard = () => page.waitForFunction(() => [...document.querySelectorAll('.viewer-meter i')].some(b => parseFloat(b.style.backgroundSize || '100') < 90), null, { timeout: 8000 }).catch(() => {})
    await pick(1)
    await page.keyboard.press('Space')
    await heard()
    const all = await loudest()
    await page.keyboard.press('Alt+S')
    // The bars fall a little with every picture, and a busy computer draws few.
    await page.waitForFunction(() => [...document.querySelectorAll('.viewer-meter i')].every(b => parseFloat(b.style.backgroundSize || '100') > 99.5), null, { timeout: 8000 }).catch(() => {})
    const alone = await loudest(), pill = page.getByRole('button', { name: 'Solo is on: hear everything' }), shown = await pill.isVisible()
    await shot('solo')
    const header = await page.locator('.tl-header').evaluate(el => { const r = el.getBoundingClientRect(); return [...el.querySelectorAll('button, input, .tl-solo svg')].every(c => c.getBoundingClientRect().right <= r.right + 0.5) && el.querySelector('.tl-solo svg').getBoundingClientRect().right <= el.querySelector('.tl-solo').getBoundingClientRect().right })
    await pill.click()
    await heard()
    const again = await loudest()
    await page.keyboard.press('Space')
    check(`helpers ${width}: solo silences the others while it plays, and its button brings them back`, all > 10 && alone < 1 && again > 10 && shown && header && !await pill.isVisible(), `${all.toFixed(0)}%, ${alone.toFixed(0)}%, ${again.toFixed(0)}%, header fits: ${header}`)
    check(`helpers ${width}: solo is no edit`, await page.evaluate(() => window.editor.getState().past.length) === 2)

    await pick(0)
    await page.evaluate(() => window.editor.getState().seek(120))
    await page.keyboard.press('Control+B')
    await page.keyboard.press('Control+Z')
    const said = await page.locator('.tl-notice').innerText()
    await shot('undo')
    await page.keyboard.press('Control+Shift+Z')
    const redone = await page.locator('.tl-notice').innerText(), undo = page.locator('.toolbar').getByRole('button', { name: 'Undo' })
    await undo.hover()
    check(`helpers ${width}: undo and redo say what they did`, said === 'Undo: split' && redone === 'Redo: split' && await undo.getAttribute('title') === 'Undo: split', `${said} / ${redone} / ${await undo.getAttribute('title')}`)
    check(`helpers ${width}: no errors on the page`, !problems.length, problems.join(' | '))
    await context.close()
  }
}

const only = process.env.SEENDER_ONLY?.split(',')
const run = async (name, job) => (only && !only.includes(name)) || job().catch(e => check(`${name} ran to the end`, false, e.message.split('\n').slice(0, 6).join(' ')))
try {
  await Promise.all([run('desktop', desktop), run('tablet', () => narrow(820, 1100)), run('phone', () => narrow(390, 844))])
  await run('library', library)
  await run('controls', controls)
  await run('controls 390', controlsNarrow)
  await run('filmstrip', filmstripRetry)
  await run('looks', looks)
  await run('zooming', zooming)
  await run('box', boxed)
  await run('painted', painted)
  await run('keys', keysWindow)
  await run('export', exportWindow)
  await run('helpers', helpers)
  await run('playhead zoom', playheadZoom)
  await run('phone touch', phoneTouch)
  await run('light copies', lightCopies)
} finally {
  await browser.close()
  await server.close()
  if (!process.env.SEENDER_SHOTS && failures.length) console.log(`Screenshots: ${out}`)
  else fs.rmSync(temp, { recursive: true, force: true })
}
console.log(`${passed} passed, ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
