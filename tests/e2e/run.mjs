/**
 * The whole editor in a real Chromium: import, edit with the mouse and keys, grade, export, reload.
 *   npm run test:e2e
 * SEENDER_MEDIA  comma-separated files: at least three videos and one sound. Left out: ffmpeg makes test patterns.
 * SEENDER_SHOTS  a folder for screenshots and the exported files.
 * CHROMIUM       the browser to run (default /usr/bin/chromium).
 */
import { execFileSync } from 'node:child_process'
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
  const video = (name, source) => make(name, '-f', 'lavfi', '-i', `${source}=size=540x960:rate=30:duration=4`,
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac')
  return [video('one.mp4', 'testsrc2'), video('two.mp4', 'smptebars'), video('three.mp4', 'mandelbrot'),
    make('voice.wav', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5')]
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
  await page.waitForTimeout(2500)
  check('timeline: filmstrip is drawn', await colours(page, '.tl-film canvas, canvas.tl-film') > 3)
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
      for (const bar of document.querySelectorAll('.viewer-meter i')) most = Math.max(most, 100 - Number(/0px ([\d.]+)%|0 ([\d.]+)%/.exec(bar.style.clipPath)?.slice(1).find(Boolean) ?? 100))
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
  check('loud sound does not clip', peak > 0.8 && peak < 1, `peak ${peak.toFixed(3)}`)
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

const run = (name, job) => job().catch(e => check(`${name} ran to the end`, false, e.message.split('\n').slice(0, 6).join(' ')))
try {
  await Promise.all([run('desktop', desktop), run('tablet', () => narrow(820, 1100)), run('phone', () => narrow(390, 844))])
} finally {
  await browser.close()
  await server.close()
  if (!process.env.SEENDER_SHOTS && failures.length) console.log(`Screenshots: ${out}`)
  else fs.rmSync(temp, { recursive: true, force: true })
}
console.log(`${passed} passed, ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
