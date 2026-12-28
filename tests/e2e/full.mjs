/**
 * QA run of the whole editor: make a vertical film with real footage by mouse and keys, then check it.
 *   node tests/e2e/full.mjs build|looks|ender|light|export|share|layout|edges|keys|desktop (desktop under desktop.sh)
 * The browser profile is kept between stages, so each stage takes about a minute.
 * SEENDER_WORK   scratch folder (profile, 4K clip). SEENDER_SHOTS  proof folder.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))
const pack = process.env.SEENDER_PACK ?? path.join(os.homedir(), 'projects/edit-style/footage-pack')
const work = process.env.SEENDER_WORK ?? path.join(os.homedir(), '.cache/seender-build/work/qa')
const out = process.env.SEENDER_SHOTS ?? path.join(os.homedir(), 'projects/captains/proof/seender-full')
const stage = process.argv[2] ?? 'build'
fs.mkdirSync(path.join(work, 'media'), { recursive: true })
fs.mkdirSync(out, { recursive: true })

const big = path.join(work, 'media/house4k.mp4')
if (!fs.existsSync(big)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(pack, 'video/01_liar_house_shrinks_A_full.mp4'), '-vf', 'scale=2160:3840:flags=lanczos,fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '60', '-pix_fmt', 'yuv420p', big])
const vid = n => path.join(pack, 'video', `${n}.mp4`)
const voice = n => path.join(pack, 'narration', fs.readdirSync(path.join(pack, 'narration')).find(f => f.startsWith(`voice_${n}_`) && f.endsWith('take1.wav')))
export const STORY = [
  { file: big, line: '01', frames: 90 },
  { file: vid('02_burnt_cake_A_two_people'), line: '02', frames: 81 },
  { file: vid('03_roof_hits_head_A_full'), line: '03', frames: 75 },
  { file: vid('04_mayor_carrot_A_low'), line: '04', frames: 69 },
  { file: vid('05_house_as_coat_A_full'), line: '06', frames: 75 },
  { file: vid('06_tiny_dog_A_runs_up'), line: '07', frames: 78 },
  { file: vid('07_liar_grows_A_wide'), line: '09', frames: 90 },
  { file: vid('08_all_point_A_wide'), line: '10', frames: 75 },
]
const CAKE = vid('02_burnt_cake_D_close_cake')
const MUSIC = path.join(pack, 'music/music_sneaky-funny_104bpm.wav')
const SFX = path.join(pack, 'sound-effects/sfx_house-shrinks_small.wav')
const MEDIA = [...STORY.map(s => s.file), CAKE, ...STORY.map(s => voice(s.line)), MUSIC, SFX]

let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ================================================================ the real Linux app
/** Run as: desktop.sh node tests/e2e/full.mjs desktop. Opens the browser's .fcpxml with its media and exports it with FFmpeg. */
async function desktop() {
  const { createServer: http } = await import('node:http')
  const { start } = await import('../desktop/driver.mjs')
  const xml = path.join(out, 'film.fcpxml')
  const files = [xml, ...MEDIA]
  // The system's file windows cannot be driven: the page fetches the bytes and hands them to the dialog's own file inputs.
  const give = http((req, res) => { res.setHeader('access-control-allow-origin', '*'); fs.createReadStream(files[+req.url.slice(1)]).pipe(res) })
  await new Promise(done => give.listen(0, '127.0.0.1', done))
  const app = await start(path.join(root, 'src-tauri/target/debug/seender'))
  const until = async (what, body, ms = 60_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await app.run(body)) return true
    await app.shot(path.join(work, 'desktop-failed.png'))
    throw new Error(`waited too long for: ${what}. Screen says: ${await app.run(`return document.querySelector('[role=dialog]')?.innerText ?? ''`)}`)
  }
  const press = name => app.run(`const all = [...document.querySelectorAll('button')].filter(b => b.offsetParent).reverse(); const b = all.find(b => b.innerText.trim() === args[0]) ?? all.find(b => b.getAttribute('aria-label') === args[0]) ?? all.find(b => b.innerText.trim().startsWith(args[0])); if (!b) throw new Error('no button ' + args[0]); b.click()`, name)
  const hand = (accept, list) => app.run(`const t = new DataTransfer()
    for (const [url, name] of args[1]) t.items.add(new File([await (await fetch(url)).blob()], name, { type: name.endsWith('wav') ? 'audio/wav' : name.endsWith('mp4') ? 'video/mp4' : 'application/xml' }))
    const i = document.querySelector(args[0]); i.files = t.files; i.dispatchEvent(new Event('change', { bubbles: true }))`,
  accept, list.map(f => [`http://127.0.0.1:${give.address().port}/${files.indexOf(f)}`, path.basename(f)]))
  try {
    const target = await app.run(`for (let i = 0; i < 100 && !(window.editor && document.querySelector('.toolbar')); i++) await new Promise(r => setTimeout(r, 100))
      const { invoke } = window.__TAURI_INTERNALS__, real = window.fetch
      const movie = await invoke('begin_media_copy', { id: crypto.randomUUID(), name: 'movie.mp4' })
      window.fetch = (url, o) => String(url).startsWith('ipc:') && String(url).split('/').pop() === 'export_dialog'
        ? Promise.resolve(new Response(JSON.stringify(movie), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })) : real.call(window, url, o)
      return movie`)
    await press('Import Final Cut XML')
    await hand('input[type=file][accept*=fcpxml]', [xml])
    await until('the XML read', `return /wanted|found/.test(document.querySelector('[role=dialog]')?.innerText ?? '')`)
    await hand('input[type=file][multiple][accept*=video]', MEDIA)
    await until('the media matched', `return /found by name/.test(document.querySelector('[role=dialog]')?.innerText ?? '')`)
    console.log('import dialog:', (await app.run(`return document.querySelector('[role=dialog]').innerText`)).replace(/\n/g, ' | '))
    await press('Open with')
    await until('the project open', `return !document.querySelector('[role=dialog]')`, 120_000)
    await sleep(6000)
    await app.shot(path.join(out, '22-linux-app.png'))
    const now = await app.run(`const ops = await import('/src/core/ops.ts'), p = window.editor.getState().project
      const bare = v => Array.isArray(v) ? v.map(bare) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !['id', 'assetId', 'parentId', 'path', 'compoundId'].includes(k)).map(([k, x]) => [k, bare(x)])) : typeof v === 'number' ? Math.round(v * 1000) / 1000 : v
      return { settings: p.settings, total: ops.projectDuration(p), clips: ops.placeAll(p).map(c => { const { connected, ...clip } = c.clip; return bare({ lane: c.lane, at: c.at, ...clip, inside: p.compounds?.[clip.compoundId]?.storyline }) }) }`)
    const was = JSON.parse(fs.readFileSync(path.join(work, 'film.json')))
    const same = now.total === was.total && now.clips.length === was.clips.length && now.clips.every((c, i) => ['lane', 'at', 'duration', 'start'].every(k => c[k] === was.clips[i][k]) && isDeepStrictEqual(c.keys, was.clips[i].keys) && isDeepStrictEqual(c.retime, was.clips[i].retime))
    check('the Linux app has the same clips, times, keyframes and speed', same, `${now.clips.length} clips, ${now.total} frames, ${now.settings.width}x${now.settings.height}`)
    const lost = await app.run(`const p = window.editor.getState().project; return Object.values(p.compounds ?? {}).flatMap(c => c.storyline.flatMap(i => [i, ...i.connected])).filter(c => c.kind === 'media' && !p.assets[c.assetId]).length`)
    check('the clips inside the compound have their files', lost === 0, `${lost} lost`)
    await sleep(3000)
    await press('Share: export movie')
    const t0 = Date.now()
    await press('Export')
    await until('the export', `return /^Saved to|failed/i.test(document.querySelector('.export-status')?.innerText ?? '')`, 240_000)
    const said = await app.run(`return document.querySelector('.export-status').innerText`)
    await app.shot(path.join(out, '23-linux-exported.png'))
    const ok = /^Saved to/.test(said)
    if (ok) fs.copyFileSync(target, path.join(out, 'film-desktop.mp4'))
    check('the Linux app exports the MP4', ok, `${((Date.now() - t0) / 1000).toFixed(0)} s, ${said}`)
  } finally {
    await app.stop()
    give.close()
  }
}
if (stage === 'desktop') {
  await desktop()
  console.log(`${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

const PORT = Number(process.env.SEENDER_WEB_PORT ?? 5321)
let relay, relayPort
if (stage === 'share' || stage === 'layout') {
  relayPort = await new Promise(done => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
  relay = spawn('npm', ['start', '--silent'], { cwd: path.join(root, 'server'), detached: true, stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, SEENDER_PORT: String(relayPort), SEENDER_DATA: path.join(work, `rooms-${stage}`), SEENDER_GAME_CHECK: '' } })
  process.env.SEENDER_RELAY = `http://127.0.0.1:${relayPort}`
}
const server = await createServer({ root, server: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' })
await server.listen()
const url = `http://127.0.0.1:${PORT}/`
const launch = { executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] }

const contexts = []
async function open(profile, width = 1440, height = 900, extra = {}) {
  const context = await chromium.launchPersistentContext(path.join(work, profile), { ...launch, viewport: { width, height }, acceptDownloads: true, ...extra })
  contexts.push(context)
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(20_000)
  page.problems = []
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') page.problems.push(`${m.type()}: ${m.text()}`) })
  page.on('pageerror', e => page.problems.push(`page error: ${e.message}`))
  await page.addInitScript(() => { delete window.showSaveFilePicker })
  await page.goto(url)
  await page.locator('.toolbar').waitFor()
  await sleep(1200)
  return page
}

// ---------------------------------------------------------------- reading state
const info = page => page.evaluate(async () => {
  const ops = await import('/src/core/ops.ts')
  const s = window.editor.getState(), p = s.project
  return {
    total: ops.projectDuration(p), playhead: s.playhead, past: s.past.length, ppf: s.pxPerFrame, settings: p.settings, selection: s.selection,
    clips: ops.placeAll(p).map(c => ({ id: c.clip.id, name: c.clip.name, kind: c.clip.kind, lane: c.lane, at: c.at, duration: c.clip.duration, start: c.clip.start,
      keys: c.clip.keys, retime: c.clip.retime, color: c.clip.color, eq: c.clip.eq, transition: c.clip.transition?.duration })),
  }
})
const describe = s => s.clips.map(c => `${c.lane}:${c.at}+${c.duration} ${c.name.slice(0, 22)}`).join('\n')

// ---------------------------------------------------------------- doing things, as a person
const el = (page, id) => page.locator(`.tl-scroll [data-id="${id}"]`)
const box = async (page, id) => { const b = await el(page, id).boundingBox(); if (!b) throw new Error(`clip ${id} is not on screen`); return b }
const key = (page, k) => page.keyboard.press(k)
const fit = async page => { await page.locator('.tl-scroll').hover(); await key(page, 'Shift+Z'); await sleep(200) }
async function click(page, id, frac = 0.5, mods = []) {
  const b = await box(page, id)
  for (const m of mods) await page.keyboard.down(m)
  await page.mouse.click(b.x + Math.max(10, b.width * frac), b.y + b.height / 2)
  for (const m of mods) await page.keyboard.up(m)
}
async function seek(page, frame) {
  const r = await page.getByTestId('ruler').boundingBox()
  const s = await info(page)
  await page.mouse.click(r.x + 12 + frame * s.ppf, r.y + 6)
  let now = (await info(page)).playhead
  while (now !== frame) { await key(page, now < frame ? 'ArrowRight' : 'ArrowLeft'); const next = (await info(page)).playhead; if (next === now) break; now = next }
  return now
}
async function drag(page, x, y, dx, dy = 0) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
  await sleep(120)
}
/** Drag the end grip until the clip is this many frames long. */
async function trimEnd(page, id, frames) {
  for (let i = 0; i < 3; i++) {
    const s = await info(page), c = s.clips.find(x => x.id === id)
    if (c.duration === frames) return c.duration
    const b = await box(page, id)
    await drag(page, b.x + b.width - 3, b.y + b.height / 2, (frames - c.duration) * s.ppf)
  }
  return (await info(page)).clips.find(x => x.id === id).duration
}
const tile = (page, file) => page.locator('.tile', { has: page.locator(`.tile-name[title="${path.basename(file)}"]`) })
async function useTile(page, file, k) {
  await tile(page, file).scrollIntoViewIfNeeded()
  await tile(page, file).click()
  await key(page, k)
  await sleep(120)
  return (await info(page)).selection[0]
}
async function field(page, name, value) {
  const f = page.getByRole('textbox', { name, exact: true })
  await f.click()
  await f.fill(String(value))
  await f.press('Enter')
  await sleep(100)
}
const tab = (page, name) => page.locator('.inspector .tabs').getByRole('button', { name, exact: true }).click()
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) })

// ================================================================ build
async function build() {
  fs.rmSync(path.join(work, 'profile'), { recursive: true, force: true })
  const page = await open('profile')
  await shot(page, '01-empty')
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(MEDIA)
  await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length === n, MEDIA.length, { timeout: 90_000 })
  await sleep(1500)
  await shot(page, '02-imported')

  // Pictures, appended with E.
  const ids = []
  for (const s of STORY) { await key(page, 'Home'); ids.push(await useTile(page, s.file, 'e')) }
  let s = await info(page)
  console.log('project size after appending the 4K clip first:', s.settings.width, s.settings.height)
  // The film is to be 1080x1920: set it in the project settings, with nothing selected.
  await key(page, 'Escape')
  await page.getByLabel('Frame size').selectOption('1080x1920')
  s = await info(page)
  check('8 clips appended in order, project set vertical', s.clips.length === 8 && s.settings.width === 1080 && s.settings.height === 1920, `${s.settings.width}x${s.settings.height} @${s.settings.fps.num}/${s.settings.fps.den}`)
  console.log('badge on 4K tile:', await tile(page, big).locator('.copy-badge').innerText().catch(() => 'none'))
  await fit(page)
  await key(page, 'n') // snapping off, so a drag lands exactly
  for (let i = 0; i < ids.length; i++) { const got = await trimEnd(page, ids[i], STORY[i].frames); if (got !== STORY[i].frames) check(`trim clip ${i + 1} to ${STORY[i].frames}`, false, got); await fit(page) }
  s = await info(page)
  check('trimmed by dragging the ends', s.total === STORY.reduce((n, c) => n + c.frames, 0), `${s.total} frames`)

  // Blade the last clip and delete the tail.
  await key(page, 'b')
  await click(page, ids[7], 0.8)
  await key(page, 'a')
  s = await info(page)
  check('blade makes two clips', s.clips.filter(c => c.lane === 0).length === 9)
  const tail = s.clips.filter(c => c.lane === 0).at(-1)
  await click(page, tail.id); await key(page, 'Backspace')
  s = await info(page)
  check('delete removes the tail', s.clips.length === 8, `${s.total} frames`)
  await fit(page)

  // Roll the first cut and slip the second clip, with the trim tool.
  await key(page, 't')
  const before = (await info(page)).clips
  let b = await box(page, ids[0])
  s = await info(page)
  await drag(page, b.x + b.width - 3, b.y + b.height / 2, 6 * s.ppf)
  s = await info(page)
  const d = i => s.clips.find(c => c.id === ids[i]).duration - before.find(c => c.id === ids[i]).duration
  check('roll: first clip longer, second shorter, total same', d(0) > 0 && d(1) === -d(0) && s.total === STORY.reduce((n, c) => n + c.frames, 0) - (before.length ? STORY[7].frames - before.find(c => c.id === ids[7]).duration : 0), `${d(0)} / ${d(1)}`)
  const start0 = s.clips.find(c => c.id === ids[2]).start
  b = await box(page, ids[2])
  await drag(page, b.x + b.width / 2, b.y + b.height / 2, -20 * s.ppf)
  s = await info(page)
  check('slip: same place and length, other part of the file', s.clips.find(c => c.id === ids[2]).start !== start0 && d(2) === 0, `start ${start0} to ${s.clips.find(c => c.id === ids[2]).start}`)
  await key(page, 'a')

  // A connected close-up above the second clip.
  const at = i => s.clips.find(c => c.id === ids[i]).at
  await seek(page, at(1) + 30)
  const cake = await useTile(page, CAKE, 'q')
  s = await info(page)
  check('Q connects a picture above', s.clips.find(c => c.id === cake).lane === 1)
  await fit(page)
  await trimEnd(page, cake, 36)

  // Narration below each clip, then music and the sound effect.
  const voices = []
  for (let i = 0; i < 8; i++) { s = await info(page); await seek(page, at(i) + 2); voices.push(await useTile(page, voice(STORY[i].line), 'q')) }
  await key(page, 'Home')
  const music = await useTile(page, MUSIC, 'q')
  await fit(page)
  s = await info(page)
  await seek(page, at(0) + 45)
  const sfx = await useTile(page, SFX, 'q')
  await fit(page)
  s = await info(page)
  const pictureEnd = () => Math.max(...s.clips.filter(c => c.lane === 0).map(c => c.at + c.duration))
  const mb = await box(page, music)
  check('music can be seen whole to drag its end', mb.x + mb.width <= 1440 - 2, `right edge ${Math.round(mb.x + mb.width)}`)
  await trimEnd(page, music, pictureEnd())
  s = await info(page)
  check('music ends with the picture', s.total === pictureEnd(), `total ${s.total}, picture ${pictureEnd()}`)
  await fit(page)
  await shot(page, '03-assembled')
  fs.writeFileSync(path.join(work, 'ids.json'), JSON.stringify({ ids, cake, voices, music, sfx }))
  console.log(describe(s))
  console.log('problems:', page.problems.slice(0, 8))
  await page.getByText('Saved', { exact: true }).waitFor()
}

// ================================================================ looks: keyframes, speed, grade, titles, compound, sound
async function looks() {
  const page = await open('profile')
  const { ids, cake, voices, music } = JSON.parse(fs.readFileSync(path.join(work, 'ids.json')))
  await fit(page)
  const get = async id => (await info(page)).clips.find(c => c.id === id)

  // Transform keyframes on the third clip: scale and position.
  let c = await get(ids[2])
  await click(page, c.id)
  await seek(page, c.at + 3)
  await page.getByRole('button', { name: 'Add Scale keyframe' }).click()
  await page.getByRole('button', { name: 'Add Position Y keyframe' }).click()
  await seek(page, c.at + 55)
  await field(page, 'Scale', 135)
  await field(page, 'Position Y', 120)
  c = await get(c.id)
  check('transform keyframes: two scale and two position keys', c.keys?.scale?.length === 2 && c.keys?.y?.length === 2, JSON.stringify(c.keys))
  // Opacity on the connected close-up.
  let k = await get(cake)
  await click(page, cake)
  await seek(page, k.at)
  await page.getByRole('button', { name: 'Add Opacity keyframe' }).click()
  await field(page, 'Opacity', 0)
  await seek(page, k.at + 12)
  await field(page, 'Opacity', 100)
  k = await get(cake)
  check('opacity keyframes on the connected clip', k.keys?.opacity?.length === 2 && k.keys.opacity[0].value === 0 && k.keys.opacity[1].value === 1, JSON.stringify(k.keys))
  await seek(page, k.at + 6)
  await shot(page, '04-keyframes')

  // Speed: a ramp on the coat clip from the speed menu, double speed on the liar clip.
  const five = await get(ids[4])
  await click(page, ids[4])
  await key(page, 'Control+r')
  await page.getByRole('menu', { name: 'Speed' }).getByRole('menuitem', { name: 'Ramp to Slow' }).click()
  c = await get(ids[4])
  check('speed ramp', !!c.retime && c.duration !== five.duration, `${five.duration} to ${c.duration} frames, ${c.retime?.points.length} points`)
  await fit(page)
  const seven = await get(ids[6])
  await click(page, ids[6])
  await page.getByRole('group', { name: 'Speed presets' }).getByRole('button', { name: '2×' }).click()
  c = await get(ids[6])
  check('steady 200% speed halves the length', Math.abs(c.duration - seven.duration / 2) <= 1, `${seven.duration} to ${c.duration}`)
  await fit(page)
  await shot(page, '05-speed')

  // Colour and a look on the first clip.
  c = await get(ids[0])
  await click(page, c.id)
  await seek(page, c.at + 40)
  await tab(page, 'Colour')
  for (const [name, frac] of [['Exposure', 0.56], ['Saturation', 0.68], ['Temperature', 0.66]]) {
    const b = await page.getByRole('slider', { name }).boundingBox()
    await page.mouse.click(b.x + b.width * frac, b.y + b.height / 2)
  }
  const looksNames = await page.locator('.looks button').allInnerTexts()
  console.log('looks offered:', looksNames.join(', '))
  await page.locator('.looks button').nth(2).click()
  c = await get(c.id)
  check('colour grade and look', c.color?.exposure > 0 && c.color?.saturation > 0 && !!c.color?.look, JSON.stringify(c.color))
  await shot(page, '06-grade')

  // Two titles.
  await seek(page, 6)
  await page.getByRole('button', { name: 'Titles', exact: true }).click()
  await page.locator('.title-row').filter({ hasText: 'Yellow' }).getByRole('button', { name: 'Add' }).click()
  await page.getByLabel('Title text').fill('LIES SHRINK HOUSES')
  await field(page, 'Font size', 90)
  c = await get(ids[7])
  await page.locator('.tl-scroll').click({ position: { x: 5, y: 8 } })
  await seek(page, c.at + 8)
  await page.locator('.title-row').filter({ hasText: 'Centred' }).getByRole('button', { name: 'Add' }).click()
  await page.getByLabel('Title text').fill('So… who grew?')
  await page.getByRole('button', { name: 'Media', exact: true }).click()
  let s = await info(page)
  check('two titles', s.clips.filter(x => x.kind === 'title').length === 2)
  await shot(page, '07-titles')

  // Compound: the mayor clip and the coat clip.
  await fit(page)
  const total = s.total
  await click(page, ids[3])
  await click(page, ids[4], 0.5, ['Control'])
  s = await info(page)
  check('ctrl-click selects two', s.selection.length === 2, s.selection.length)
  await key(page, 'Alt+g')
  s = await info(page)
  const comp = s.clips.find(x => x.kind === 'compound')
  check('compound clip made, same length', !!comp && s.total === total, `${total} to ${s.total}`)
  fs.writeFileSync(path.join(work, 'ids.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(work, 'ids.json'))), compound: comp?.id }))
  await fit(page)
  await shot(page, '08-compound')

  // EQ on the first voice, ducking on the music.
  await click(page, voices[0])
  await page.getByLabel('EQ preset').selectOption('voice')
  check('EQ preset on a voice', (await get(voices[0])).eq === 'voice')
  await click(page, music, 0.6)
  await page.getByRole('button', { name: 'Duck under voices' }).click()
  await sleep(500)
  let m = await get(music)
  check('music ducked under the voices', (m.keys?.volumeDb?.length ?? 0) > 3, `${m.keys?.volumeDb?.length} volume keys, notice: ${await page.locator('.notice').innerText().catch(() => '')}`)
  await shot(page, '09-ducked')
  s = await info(page)
  console.log(describe(s), '\ntotal', s.total, (s.total / 30).toFixed(2), 's')
  console.log('problems:', page.problems.slice(0, 8))
  await page.getByText('Saved', { exact: true }).waitFor()
}

// ================================================================ ender
async function ender() {
  const page = await open('profile')
  await fit(page)
  let s = await info(page)
  const lengthBefore = s.total
  // A real mistake, made with keys: hold the last frame over and over, so the film ends on a long still.
  const last = s.clips.filter(c => c.lane === 0).at(-1)
  await click(page, last.id)
  await seek(page, last.at + last.duration - 1)
  for (let i = 0; i < 4; i++) { await key(page, 'Shift+H'); await sleep(100) }
  s = await info(page)
  console.log('after holding:', lengthBefore, 'to', s.total)
  await fit(page)
  const panel = page.getByRole('dialog', { name: 'Ender' })
  await page.getByRole('button', { name: 'Ender, the assistant' }).click()
  const settle = async () => {
    await panel.waitFor()
    await sleep(2000)
    // In the dev server the panel can stay on "Watching and listening" for good. Closing and opening it again gets out.
    const stuck = await panel.getByText('Watching and listening').waitFor({ state: 'detached', timeout: 30_000 }).then(() => false, () => true)
    if (stuck) {
      check('Ender finishes watching and listening within 30 s of opening', false, 'still waiting; closed and opened it again')
      await panel.getByRole('button', { name: 'Close Ender' }).click()
      await page.getByRole('button', { name: 'Ender, the assistant' }).click()
    }
    await panel.getByText('Watching and listening').waitFor({ state: 'detached', timeout: 60_000 })
    await sleep(500)
    await panel.getByText('Trying edits…').waitFor({ state: 'detached', timeout: 90_000 })
  }
  await settle()
  const score = async () => Number((await panel.getByTestId('ender-score').innerText()).replace('Score ', ''))
  const cards = async () => (await panel.locator('.ender-cards li').evaluateAll(l => l.map(e => `[${e.className}] ${e.innerText.replace(/\n/g, ' ')}`)))
  const before = await score(), list = await cards()
  console.log('score', before, '\n' + list.join('\n'))
  await shot(page, '10-ender-before')
  const blunder = panel.locator('.ender-cards li.blunder').filter({ has: page.getByRole('button', { name: 'Fix', exact: true }) }).first()
  check('Ender shows a ?? card with a Fix button', await blunder.count() === 1)
  if (await blunder.count()) {
    const n = await panel.locator('.ender-cards li.blunder').count()
    await blunder.getByRole('button', { name: 'Fix', exact: true }).click()
    await sleep(700); await settle()
    const after = await score()
    check('Fix raises the score', after > before, `${before} to ${after}, ?? ${n} to ${await panel.locator('.ender-cards li.blunder').count()}, length ${s.total} to ${(await info(page)).total}`)
    fs.writeFileSync(path.join(work, 'score.json'), JSON.stringify({ before, after }))
    await shot(page, '11-ender-fixed')
  }
  s = await info(page)
  console.log((await cards()).join('\n'))
  // Dead air. "Cut all" would take this film under 20 s, so two pauses are cut with their own buttons.
  const spans = await panel.locator('.ender-spans li').allInnerTexts()
  console.log('dead air spans:', spans.length, spans.join(' / ').replace(/\n/g, ' '))
  console.log('button:', await panel.getByRole('button', { name: /^Cut all dead air/ }).innerText().catch(() => 'none'))
  await panel.getByRole('region', { name: 'Dead air' }).scrollIntoViewIfNeeded()
  await shot(page, '12-dead-air')
  const n = s.total
  for (let i = 0; i < 2; i++) {
    const rows = panel.locator('.ender-spans li')
    if (!await rows.count()) break
    const lengths = await rows.locator('.ender-time').allInnerTexts()
    const short = lengths.findIndex(t => parseFloat(t.split('·')[1]) < 1.3)
    if (short < 0) break
    const was = (await info(page)).total
    await rows.nth(short).getByRole('button', { name: /^Cut the pause/ }).click()
    await sleep(500); await settle()
    console.log('cut', lengths[short], ':', was, 'to', (await info(page)).total)
  }
  s = await info(page)
  check('dead air cut shortens the film', s.total < n, `${n} to ${s.total} frames, score now ${await score()}`)
  await shot(page, '13-ender-after')
  await panel.getByRole('button', { name: 'Close Ender' }).click()
  await fit(page)
  await shot(page, '14-after-ender')
  console.log(describe(await info(page)), '\ntotal', (await info(page)).total / 30)
  console.log('problems:', page.problems.slice(0, 8))
  await page.getByText('Saved', { exact: true }).waitFor()
}

// ================================================================ light copies
const scrub = (page, from, length) => page.evaluate(async ([from, length]) => {
  const c = document.querySelector('[data-testid=viewer-canvas]'), times = []
  let x = 7
  for (let i = 0; i < 30; i++) {
    x = (x * 1103515245 + 12345) % 2147483648
    let frame = from + Math.floor((x / 2147483648) * length)
    if (String(frame) === c.dataset.frame) frame = from + ((frame - from + 17) % length)
    const t = performance.now()
    window.editor.getState().seek(frame) // a mouse cannot time a seek
    while (c.dataset.frame !== String(frame)) {
      if (performance.now() - t > 30000) throw new Error('the frame never came')
      await new Promise(r => setTimeout(r, 2))
    }
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return { median: Math.round(times[15]), worst: Math.round(times[29]) }
}, [from, length])

async function light() {
  const page = await open('profile')
  await fit(page)
  const badges = await page.locator('.copy-badge').allInnerTexts()
  check('light copy badge on the video tiles', badges.length > 0 && badges.every(b => /Light copy$/.test(b.trim())), `${badges.length} badges: ${[...new Set(badges)].join(', ')}`)
  const read = () => page.evaluate(async () => {
    const { source } = await import('/src/media/source.ts')
    const a = Object.values(window.editor.getState().project.assets).find(x => x.name.startsWith('house4k'))
    const s = await source(a)
    return `${await s.video.getDisplayWidth()}x${await s.video.getDisplayHeight()}`
  })
  const clip = (await info(page)).clips.find(c => c.name.startsWith('house4k'))
  const toggle = page.getByRole('button', { name: 'Light copies' })
  const onLight = await read(), a = await scrub(page, clip.at, clip.duration)
  await seek(page, 10); await sleep(500); await shot(page, '15-light')
  await toggle.click(); await sleep(1000)
  const onOriginal = await read(), text = await toggle.innerText()
  const b = await scrub(page, clip.at, clip.duration)
  await seek(page, 10); await sleep(500); await shot(page, '16-original')
  check('the Light/Original switch changes what is read', onLight !== onOriginal && text === 'Original', `Light reads ${onLight}, Original reads ${onOriginal}`)
  check('seeking on the 4K clip is quicker light than original', a.median < b.median, `median of 30 seeks: light ${a.median} ms (worst ${a.worst}), original ${b.median} ms (worst ${b.worst})`)
  await toggle.click()
  console.log('problems:', page.problems.length, [...new Set(page.problems.map(x => x.split('\n')[0]))].slice(0, 5))
}

// ================================================================ two people
const whole = page => page.evaluate(() => {
  const { path: _, ...project } = window.editor.getState().project
  project.assets = Object.fromEntries(Object.entries(project.assets).map(([id, a]) => [id, { ...a, path: undefined }]))
  return JSON.parse(JSON.stringify(project))
})
async function same(name, a, b, ms = 15_000) {
  const end = Date.now() + ms
  let x, y
  do { [x, y] = await Promise.all([whole(a), whole(b)]); if (isDeepStrictEqual(x, y)) return check(name, true); await sleep(200) } while (Date.now() < end)
  check(name, false, Object.keys(x).filter(k => !isDeepStrictEqual(x[k], y[k])).join(', '))
}
async function pair(name, a, b) {
  const files = [path.join(work, 'a.png'), path.join(work, 'b.png')]
  await a.screenshot({ path: files[0] }); await b.screenshot({ path: files[1] })
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', files[0], '-i', files[1], '-filter_complex', 'hstack=inputs=2', path.join(out, `${name}.png`)])
}
/** Two browsers of their own (two profiles, two processes) in one room, with the film. */
async function room(width = 1440) {
  for (const p of ['profile.a', 'profile.b']) fs.rmSync(path.join(work, p), { recursive: true, force: true })
  fs.cpSync(path.join(work, 'profile'), path.join(work, 'profile.a'), { recursive: true })
  const a = await open('profile.a', width), b = await open('profile.b', width)
  await a.getByRole('button', { name: 'Share: work together' }).click()
  await a.getByLabel('Your name').fill('Ada')
  await a.getByLabel('Server address').fill(`http://127.0.0.1:${relayPort}`)
  await a.getByRole('button', { name: 'Share this project' }).click()
  const link = await a.getByLabel('Invite link', { exact: true }).inputValue()
  await a.getByRole('button', { name: 'Close' }).click()
  await b.getByRole('button', { name: 'Share: work together' }).click()
  await b.getByLabel('Your name').fill('Ben')
  await b.getByLabel('Invite link to join').fill(link)
  const t0 = Date.now()
  await b.getByRole('button', { name: 'Join', exact: true }).click()
  await b.getByRole('button', { name: 'Go to Ada' }).waitFor()
  await same('B joins by the invite link and has the whole project', a, b, 30_000)
  const missing = () => b.evaluate(async () => {
    const { platform } = await import('/src/platform/index.ts')
    const list = Object.values(window.editor.getState().project.assets)
    const got = await Promise.all(list.map(x => Promise.all([platform.open(x).catch(() => null), platform.openProxy(x).catch(() => null)])))
    return list.filter((x, i) => !got[i][0] && !got[i][1]).map(x => x.name)
  })
  let gone = await missing()
  while (gone.length && Date.now() - t0 < 120_000) { await sleep(2000); gone = await missing() }
  check('B gets every media file', !gone.length, gone.length ? `still missing after 120 s: ${gone}` : `${((Date.now() - t0) / 1000).toFixed(0)} s`)
  await fit(a); await fit(b)
  return { a, b }
}
const enderPanel = async page => {
  await page.getByRole('button', { name: 'Ender, the assistant' }).click()
  const panel = page.getByRole('dialog', { name: 'Ender' })
  await sleep(2000)
  await panel.getByText('Watching and listening').waitFor({ state: 'detached', timeout: 30_000 }).catch(async () => {
    console.log('Ender stuck listening; closed and opened again')
    await panel.getByRole('button', { name: 'Close' }).first().click(); await page.getByRole('button', { name: 'Ender, the assistant' }).click(); await sleep(2000)
  })
  return panel
}

async function share() {
  const { a, b } = await room()
  await pair('multiplayer-1-joined', a, b)
  // Make a blunder again (hold the last picture), so Ender has something to fix.
  let s = await info(a)
  const last = s.clips.filter(c => c.lane === 0).at(-1)
  await click(a, last.id, 0.8)
  await seek(a, s.total - 2)
  for (let i = 0; i < 4; i++) { await key(a, 'Shift+H'); await sleep(150) }
  await fit(a); await fit(b)
  await same('the held picture reaches B', a, b)
  const panel = await enderPanel(b)
  const fix = panel.getByRole('button', { name: 'Fix', exact: true }).first()
  await fix.waitFor({ timeout: 30_000 })
  await pair('multiplayer-2-ender-card', a, b)

  // A has the SFX in the hand, B presses Fix, then A lets go.
  s = await info(a)
  const sfx = s.clips.find(c => c.name.startsWith('sfx_'))
  // It can lie on a lane below what the window shows.
  await a.locator(`.tl-clip[data-id="${sfx.id}"]`).evaluate(e => e.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  await sleep(200)
  const before = s.total, bx = await box(a, sfx.id)
  await a.mouse.move(bx.x + bx.width / 2, bx.y + bx.height / 2)
  await a.mouse.down()
  await a.mouse.move(bx.x + bx.width / 2 + 45 * s.ppf, bx.y + bx.height / 2, { steps: 10 })
  await fix.click()
  await sleep(600)
  await pair('multiplayer-3-mid-gesture', a, b)
  await a.mouse.up()
  await sleep(1500)
  await same('after Fix in B during a drag in A, both are identical', a, b)
  const sfxAt = async p => (await info(p)).clips.find(c => c.id === sfx.id).at
  const fixed = (await info(a)).total, moved = await sfxAt(a)
  check("B's Ender fix is there in both", fixed < before, `${before} to ${fixed} frames`)
  check("A's move is there in both", moved !== sfx.at && moved === await sfxAt(b), `sound effect ${sfx.at} to ${moved}`)
  await pair('multiplayer-4-both-edits', a, b)

  // Undo is one's own.
  await a.locator('.toolbar').getByRole('button', { name: /^Undo/ }).click(); await sleep(1500)
  await same('after A undoes, both are identical', a, b)
  check("A's undo takes back A's move only", await sfxAt(a) === sfx.at && (await info(a)).total === fixed, `sound effect at ${await sfxAt(a)}, length ${(await info(a)).total}`)
  await a.keyboard.press('Control+Shift+Z'); await sleep(1500)
  await b.locator('.toolbar').getByRole('button', { name: /^Undo/ }).click(); await sleep(1500)
  await same('after B undoes, both are identical', a, b)
  check("B's undo takes back B's fix only", (await info(b)).total === before && await sfxAt(b) === moved, `length ${(await info(b)).total}, sound effect at ${await sfxAt(b)}`)

  // Both hands at once: two titles dragged in the same second.
  s = await info(a)
  const titles = s.clips.filter(c => c.kind === 'title')
  const pull = async (p, id, frames) => { const q = await info(p), r = await box(p, id); await drag(p, r.x + r.width / 2, r.y + r.height / 2, frames * q.ppf) }
  await Promise.all([pull(a, titles[0].id, 15), pull(b, titles[1].id, -30)])
  await sleep(1500)
  await same('two drags in the same second: both identical', a, b)
  const after = await info(a)
  check('neither drag is lost', titles.every(t => after.clips.find(c => c.id === t.id).at !== t.at), titles.map(t => `${t.at} to ${after.clips.find(c => c.id === t.id).at}`).join(', '))
  await pair('multiplayer-5-two-drags', a, b)
  for (const [n, p] of [['A', a], ['B', b]]) console.log(n, 'problems:', p.problems.length, [...new Set(p.problems.map(x => x.split('\n')[0]))].filter(x => !/GL Driver/.test(x)).slice(0, 8))
}

// ================================================================ export, and the XML back in
/** Everything about the film that another editor has to keep, with ids left out. */
const film = page => page.evaluate(async () => {
  const ops = await import('/src/core/ops.ts')
  const p = window.editor.getState().project
  const bare = v => Array.isArray(v) ? v.map(bare) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).filter(([k]) => !['id', 'assetId', 'parentId', 'path', 'compoundId'].includes(k)).map(([k, x]) => [k, bare(x)]))
    : typeof v === 'number' ? Math.round(v * 1000) / 1000 : v
  return { settings: p.settings, total: ops.projectDuration(p), clips: ops.placeAll(p).map(c => { const { connected, ...clip } = c.clip; return bare({ lane: c.lane, at: c.at, ...clip, inside: p.compounds?.[clip.compoundId]?.storyline }) }) }
})
function differences(a, b, at = '', list = []) {
  if (isDeepStrictEqual(a, b)) return list
  if (a && b && typeof a === 'object' && typeof b === 'object') for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[k], b[k], `${at}.${k}`, list)
  else list.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}`)
  return list
}
async function exportStage() {
  fs.rmSync(path.join(work, 'profile.x'), { recursive: true, force: true })
  fs.cpSync(path.join(work, 'profile'), path.join(work, 'profile.x'), { recursive: true })
  const page = await open('profile.x')
  const was = await film(page)
  fs.writeFileSync(path.join(work, 'film.json'), JSON.stringify(was, null, 1))
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  const dialog = page.getByRole('dialog', { name: 'Export movie' })
  console.log('sizes offered:', await dialog.getByLabel('Size').locator('option').allInnerTexts(), 'dialog:', (await dialog.innerText()).replace(/\n/g, ' | '))
  await shot(page, '17-export')
  const t0 = Date.now()
  const movie = page.waitForEvent('download', { timeout: 200_000 })
  await dialog.getByRole('button', { name: 'Export', exact: true }).click()
  await (await movie).saveAs(path.join(out, 'film-web.mp4'))
  check('the browser exports an MP4', fs.statSync(path.join(out, 'film-web.mp4')).size > 500_000, `${((Date.now() - t0) / 1000).toFixed(0)} s, ${(await dialog.getByRole('status').innerText())}`)
  await shot(page, '18-exported')
  await dialog.getByRole('button', { name: 'Close' }).first().click()

  await page.getByRole('button', { name: 'Export Final Cut XML' }).click()
  const xml = page.getByRole('dialog', { name: 'Export Final Cut XML' })
  console.log('XML notes:', (await xml.innerText()).replace(/\n/g, ' | '))
  await shot(page, '19-export-xml')
  const saved = page.waitForEvent('download')
  await xml.getByRole('button', { name: 'Save .fcpxml' }).click()
  const file = path.join(out, 'film.fcpxml')
  await (await saved).saveAs(file)
  await xml.getByRole('button', { name: 'Close' }).last().click()
  let dtd = ''
  try { execFileSync('xmllint', ['--noout', '--dtdvalid', path.join(root, 'tests/fixtures/FCPXMLv1_11.dtd'), file], { stdio: 'pipe' }) } catch (e) { dtd = String(e.stderr).slice(0, 600) }
  check('the .fcpxml is valid against the 1.11 DTD', !dtd, dtd)

  await page.getByRole('button', { name: 'Import Final Cut XML' }).click()
  const imp = page.getByRole('dialog', { name: 'Import Final Cut XML' })
  let chooser = page.waitForEvent('filechooser')
  await imp.getByRole('button', { name: 'Choose .fcpxml file' }).click()
  await (await chooser).setFiles(file)
  chooser = page.waitForEvent('filechooser')
  await imp.getByRole('button', { name: 'Choose media files' }).click()
  await (await chooser).setFiles(MEDIA)
  console.log('import dialog:', (await imp.innerText()).replace(/\n/g, ' | '))
  await shot(page, '20-import-xml')
  await imp.getByRole('button', { name: /^Open/ }).click()
  await imp.waitFor({ state: 'detached', timeout: 60_000 })
  await sleep(1500); await fit(page)
  await shot(page, '21-reimported')
  const now = await film(page)
  const diff = differences(was, now)
  fs.writeFileSync(path.join(work, 'fcpxml-diff.txt'), diff.join('\n'))
  check('reimported: same clips, times, keyframes and speed', !diff.length, `${was.clips.length} clips before, ${now.clips.length} after, ${was.total} and ${now.total} frames, ${diff.length} differences`)
  console.log(diff.slice(0, 40).join('\n'))

  // Every clip, also inside a compound, must still point at a file the project has.
  const lost = await page.evaluate(() => {
    const p = window.editor.getState().project
    const all = list => list.flatMap(i => [i, ...i.connected])
    return [...all(p.storyline), ...Object.values(p.compounds ?? {}).flatMap(c => all(c.storyline))].filter(c => c.assetId && !p.assets[c.assetId]).map(c => c.name)
  })
  check('reimported: every clip still has its media, inside the compound too', !lost.length, lost.join(', '))
  const inside = (await info(page)).clips.find(c => c.kind === 'compound')
  await seek(page, inside.at + 40); await sleep(1500)
  await shot(page, '21b-reimported-inside-compound')
}

// ================================================================ layout
const offscreen = page => page.evaluate(() => {
  const bad = []
  for (const e of document.querySelectorAll('button, input, select, [role=dialog]')) {
    const r = e.getBoundingClientRect()
    if (!r.width || !r.height || e.closest('.tl-scroll')) continue
    const name = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('role') || e.tagName).trim().slice(0, 30)
    if (r.bottom > innerHeight + 1 && e.closest('[role=dialog]')) continue // the panel scrolls
    if (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1) bad.push(`${name} outside the window`)
    else {
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      if (top && !e.contains(top) && !top.contains(e) && !e.closest('[role=dialog]') && !top.closest('[role=dialog]') && !top.closest('label')) bad.push(`${name} covered by .${String(top.className).split(' ')[0]}`)
    }
  }
  const size = s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && `${Math.round(r.width)}x${Math.round(r.height)}` }
  return { sideways: document.documentElement.scrollWidth - innerWidth, viewer: size('[data-testid=viewer-canvas]'), timeline: size('.tl-scroll'), bad: [...new Set(bad)] }
})
async function layout() {
  const { a, b } = await room()
  const pa = await enderPanel(a), pb = await enderPanel(b)
  await sleep(3000)
  const note = async p => (await p.innerText()).split('\n').filter(l => /Score|could not|\?\?|dead air \(|No blunders/i.test(l)).join(' | ')
  const na = await note(pa), nb = await note(pb)
  check("the joiner's Ender says the same as the owner's", na === nb, `A: ${na} || B: ${nb}`)
  await pair('multiplayer-6-ender-both', a, b)
  for (const width of [1440, 820, 390]) {
    const height = width === 390 ? 844 : 900
    for (const p of [a, b]) await p.setViewportSize({ width, height })
    await sleep(1000)
    const got = await offscreen(a)
    console.log(width, JSON.stringify(got))
    check(`layout at ${width}: nothing off screen or covered`, got.sideways <= 0 && !got.bad.length, `sideways ${got.sideways}, ${got.bad.length} bad`)
    await pair(`multiplayer-layout-${width}`, a, b)
    await a.screenshot({ path: path.join(out, `layout-${width}.png`) })
  }
  await b.setViewportSize({ width: 1440, height: 900 })
  await b.reload(); await b.locator('.toolbar').waitFor(); await sleep(6000)
  const again = await note(await enderPanel(b))
  console.log('B after a reload:', again)
}

// ================================================================ edges
async function freshWith(files, profile = 'profile.e', width = 1440) {
  fs.rmSync(path.join(work, profile), { recursive: true, force: true })
  const page = await open(profile, width)
  if (files.length) {
    const chooser = page.waitForEvent('filechooser')
    await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
    await (await chooser).setFiles(files)
    await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length === n, files.length)
    await sleep(2500)
  }
  return page
}
const quiet = page => [...new Set(page.problems.map(x => x.split('\n')[0]))].filter(x => !/GL Driver/.test(x))
const said = page => page.locator('[role=status], [role=alert], .notice, .toast').allInnerTexts().then(t => t.filter(Boolean).join(' | '))
const timeline = page => page.evaluate(() => JSON.stringify([window.editor.getState().project.storyline, window.editor.getState().project.markers]))
const V = STORY[1].file, W2 = STORY[2].file, S = voice('02')
const colours = page => page.evaluate(() => {
  const c = document.querySelector('[data-testid=viewer-canvas]'), t = new OffscreenCanvas(32, 32), g = t.getContext('2d'); g.drawImage(c, 0, 0, 32, 32)
  const d = g.getImageData(0, 0, 32, 32).data, seen = new Set(); for (let i = 0; i < d.length; i += 4) seen.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`); return seen.size
})

async function edges() {
  // Empty project.
  let page = await freshWith([])
  for (const k of [' ', 'e', 'w', 'q', 'Control+b', 'Backspace', 'Shift+H', 'Alt+g', 'Alt+t', 'ArrowDown', 'End', 'm', 'Shift+Z', 'Control+z', 'Control+v', 'i']) await page.keyboard.press(k)
  await sleep(500)
  let s = await info(page)
  check('empty project: every editing key is harmless', s.total === 0 && !quiet(page).length, `length ${s.total}, playhead ${s.playhead}, ${quiet(page)}`)
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  let d = page.getByRole('dialog', { name: 'Export movie' })
  check('empty project: export says so and is off', await d.getByRole('button', { name: 'Export', exact: true }).isDisabled(), (await d.innerText()).split('\n')[1])
  await shot(page, '30-empty-export'); await d.getByRole('button', { name: 'Close' }).first().click()
  await page.getByRole('button', { name: 'Ender, the assistant' }).click(); await sleep(2000)
  console.log('empty project, Ender says:', (await page.getByRole('dialog', { name: 'Ender' }).innerText()).replace(/\n/g, ' | ').slice(0, 250))
  await shot(page, '31-empty-ender')
  await page.context().close()

  // A brand-new project, reloaded at once after its first edit.
  page = await freshWith([W2])
  await useTile(page, W2, 'e')
  await page.reload(); await page.locator('.toolbar').waitFor(); await sleep(2000)
  check('a new project reloaded right after its first edit is kept', (await info(page)).clips.length === 1, `${(await info(page)).clips.length} clip`)
  // Reloads that cut each other off while the app is still starting.
  for (const ms of [0, 40, 80, 120, 200, 300]) { await page.reload({ waitUntil: 'commit' }); await sleep(ms) }
  await page.reload(); await page.locator('.toolbar').waitFor(); await sleep(2000)
  check('many reloads in a row open the same project', (await info(page)).clips.length === 1, `${(await info(page)).clips.length} clip`)
  await page.context().close()

  // Undo all the way back, and redo.
  page = await freshWith([V, W2, S])
  const start = await timeline(page)
  await useTile(page, V, 'e'); await useTile(page, W2, 'e'); await key(page, 'Home'); await useTile(page, S, 'q'); await fit(page)
  s = await info(page)
  await click(page, s.clips.find(c => c.lane === 0).id); await key(page, 'Shift+H'); await key(page, 'm'); await key(page, 'Control+a'); await key(page, 'Alt+g'); await sleep(300)
  const end = await timeline(page), steps = (await info(page)).past
  for (let i = 0; i < steps + 3; i++) await key(page, 'Control+z')
  s = await info(page)
  check('undo all the way back gives the empty timeline, media kept', await timeline(page) === start && Object.keys(await page.evaluate(() => window.editor.getState().project.assets)).length === 3 && await page.locator('.toolbar').getByRole('button', { name: 'Undo' }).isDisabled(), `${steps} steps, length now ${s.total}`)
  for (let i = 0; i < steps + 3; i++) await key(page, 'Control+Shift+Z')
  check('redo all the way forward gives the same film', await timeline(page) === end, `${steps} steps`)

  // Reload in the middle of an edit. First after a normal pause, then right after edits that follow each other.
  await sleep(2000)
  await key(page, 'Escape'); await key(page, 'Home'); await useTile(page, W2, 'e'); await sleep(1500)
  let want = await timeline(page)
  await page.reload(); await page.locator('.toolbar').waitFor(); await sleep(2000)
  check('reload 1.5 s after an edit keeps it', await timeline(page) === want, `${(await info(page)).total} frames`)
  const marks = () => page.evaluate(() => window.editor.getState().project.markers.length)
  const had = await marks()
  await key(page, 'Home')
  for (let i = 0; i < 16; i++) { for (let k = 0; k < 7; k++) await key(page, 'ArrowRight'); await key(page, 'm'); await sleep(500) }
  const made = await marks() - had
  await page.reload(); await page.locator('.toolbar').waitFor(); await sleep(2000)
  check('16 edits, one every 0.5 s, then reload: they are kept', await marks() - had === made, `${made} made, ${await marks() - had} kept`)
  await fit(page)
  want = await timeline(page)
  s = await info(page)
  const last = s.clips.filter(c => c.lane === 0).at(-1), b = await box(page, last.id)
  await page.mouse.move(b.x + b.width - 3, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width - 80, b.y + b.height / 2, { steps: 5 })
  await page.reload(); await page.locator('.toolbar').waitFor(); await sleep(2000); await page.mouse.up()
  check('reload during a drag leaves the film as before the drag', await timeline(page) === want, `${(await info(page)).total} frames`)
  console.log('after reload, undo available:', !await page.locator('.toolbar').getByRole('button', { name: 'Undo' }).isDisabled(), 'colours in viewer:', await colours(page))
  await shot(page, '32-after-reload')

  // Delete media in use.
  const assets = () => page.evaluate(() => Object.values(window.editor.getState().project.assets).map(a => a.name))
  await tile(page, V).click(); await key(page, 'Backspace'); await sleep(400)
  check('Delete on media in use refuses and says why', (await assets()).length === 3 && /was not deleted/.test(await page.locator('body').innerText()), (await page.locator('body').innerText()).match(/.*was not deleted.*/)?.[0])
  await shot(page, '33-delete-in-use')
  await tile(page, V).click({ button: 'right' }); await page.getByRole('menuitem', { name: 'Delete' }).click(); await sleep(400)
  check('right-click Delete on media in use refuses too', (await assets()).length === 3)
  await key(page, 'Escape')
  const had3 = (await info(page)).clips.length
  await tile(page, V).click(); await key(page, 'Control+a'); await key(page, 'Backspace'); await sleep(300)
  check('a media tile clicked, then Ctrl+A and Delete: the clips are deleted', (await info(page)).clips.length === 0, `${(await info(page)).clips.length} of ${had3} clips left`)
  // With the clips away the media can go too; then undo back.
  await tile(page, V).click(); await key(page, 'Backspace'); await sleep(600)
  const gone = (await assets()).length
  await key(page, 'Control+z'); await key(page, 'Control+z'); await sleep(1500)
  await key(page, 'Home'); await sleep(800)
  check('delete unused media, then undo: clips and pictures come back', gone === 2 && (await assets()).length === 3 && await colours(page) > 5, `${gone} assets after delete, ${(await assets()).length} after undo, viewer colours ${await colours(page)}`)
  await page.context().close()

  // Very short clips.
  page = await freshWith([V, W2])
  await useTile(page, V, 'e'); await useTile(page, W2, 'e'); await fit(page)
  await key(page, 'Home'); await key(page, 'ArrowRight'); await key(page, 'Escape'); await key(page, 'Control+b')
  s = await info(page)
  check('cut at the playhead makes a 1-frame clip', s.clips[0].duration === 1, s.clips.map(c => c.duration).join(', '))
  await shot(page, '34-one-frame-clip')
  const one = s.clips[0].id
  const bb = await box(page, one)
  console.log('a 1-frame clip is', bb.width.toFixed(1), 'px wide at Fit')
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2)
  console.log('clicking it selects it:', (await info(page)).selection.includes(one))
  await page.evaluate(id => window.editor.getState().select([id]), one) // too thin for a mouse at Fit
  await key(page, 'Alt+t'); await sleep(300)
  s = await info(page)
  console.log('dissolve on the 1-frame clip:', s.clips[0].transition, '| lengths', s.clips.map(c => c.duration).join(', '), '| says:', await said(page))
  await page.evaluate(id => window.editor.getState().select([id]), one); await key(page, 'Alt+g'); await sleep(300)
  console.log('compound of 1 frame:', (await info(page)).clips[0].duration)
  await key(page, 'Control+z'); await page.evaluate(() => { const st = window.editor.getState(); st.select(st.project.storyline.slice(1).map(i => i.id)) }); await key(page, 'Backspace')
  s = await info(page)
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  d = page.getByRole('dialog', { name: 'Export movie' })
  const dl = page.waitForEvent('download', { timeout: 60_000 })
  await d.getByRole('button', { name: 'Export', exact: true }).click()
  const f = path.join(work, 'one-frame.mp4')
  await (await dl).saveAs(f).catch(() => {})
  const frames = fs.existsSync(f) ? execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', f]).toString().trim() : 'none'
  check('a film of one frame exports', s.total === 1 && frames === '1', `timeline ${s.total} frame, movie ${frames}; ${await d.getByRole('status').innerText().catch(() => '')}`)
  console.log('problems:', quiet(page).slice(0, 6))
  await page.context().close()

  // A phone, alone.
  page = await freshWith([V], 'profile.e', 390)
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(800)
  console.log('390 alone:', JSON.stringify(await offscreen(page)))
  await page.getByRole('button', { name: 'Ender, the assistant' }).click(); await sleep(2000)
  console.log('390 with Ender, inputs off screen:', await page.evaluate(() => [...document.querySelectorAll('input')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.bottom > innerHeight + 1 || r.right > innerWidth + 1) }).map(e => `${e.type} "${e.getAttribute('aria-label') ?? e.placeholder}" in ${e.closest('[role=dialog]')?.getAttribute('aria-label') ?? e.closest('[class]')?.className} at ${Math.round(e.getBoundingClientRect().x)},${Math.round(e.getBoundingClientRect().y)}`)))
}

// ================================================================ README shortcuts, each with real keys
async function keys() {
  const V = STORY[1].file, W2 = STORY[2].file, S = voice('02')
  const page = await freshWith([V, W2, S], 'profile.k')
  const st = () => page.evaluate(() => { const s = window.editor.getState(); return { rate: s.rate, ph: s.playhead, tool: s.tool, snap: s.snapping, ppf: s.pxPerFrame, markers: s.project.markers.length, past: s.past.length, sel: s.selection.length, comp: Object.keys(s.project.compounds ?? {}).length } })
  const all = async () => (await info(page)).clips
  const main = async () => (await all()).filter(c => c.lane === 0)
  const press = async k => { await page.keyboard.press(k); await sleep(120) }
  const say = (name, ok, detail = '') => check(`key ${name}`, ok, detail)
  const sig = async () => (await all()).map(c => `${c.lane}:${c.at}+${c.duration}`).join(' ')

  await tile(page, V).click(); await press('e'); const e = (await main()).length
  await press('Home'); await tile(page, W2).click(); await press('w'); const w = await main()
  await tile(page, S).click(); await press('q')
  say('E W Q', e === 1 && w.length === 2 && w[0].name.startsWith('03') && (await all()).some(c => c.lane < 0), await sig())
  await fit(page); await click(page, (await main())[0].id)
  await press('Home'); await press('Space'); await sleep(700); let a = await st(); await press('Space'); let b = await st()
  say('Space', a.rate === 1 && a.ph > 5 && b.rate === 0, `frame ${a.ph} after 0.7 s`)
  await press('l'); a = await st(); await press('l'); b = await st(); await press('k'); const k = await st(); await seek(page, 200); await press('j'); await sleep(400); const j = await st(); await press('k')
  say('J K L', a.rate === 1 && b.rate > 1 && k.rate === 0 && j.rate < 0, `L ${a.rate}, LL ${b.rate}, K ${k.rate}, J ${j.rate}`)
  await press('End'); await press('j'); await sleep(500); const fromEnd = await st(); await press('k')
  say('J from the end of the timeline plays backwards', fromEnd.rate < 0 && fromEnd.ph < (await info(page)).total, `speed ${fromEnd.rate}, frame ${fromEnd.ph}`)
  await press('Home'); await press('ArrowRight'); await press('Shift+ArrowRight'); a = await st(); await press('ArrowLeft'); b = await st()
  say('arrows', a.ph === 11 && b.ph === 10, `${a.ph}, ${b.ph}`)
  await press('Home'); await press('ArrowDown'); a = await st(); await press('ArrowDown'); await press('ArrowUp'); b = await st()
  say('up/down to cuts', a.ph > 0 && b.ph === a.ph, `${a.ph}, back ${b.ph}`)
  const tools = []; for (const t of ['t', 'b', 'a']) { await press(t); tools.push((await st()).tool) }
  say('A T B', tools.join() === 'trim,blade,select', tools.join())
  const snap = (await st()).snap; await press('n'); a = await st(); await press('n'); await press('m'); b = await st()
  say('N, M', a.snap !== snap && b.markers === 1, `snapping ${snap} to ${a.snap}, ${b.markers} marker`)
  a = await st(); await press('Control+='); b = await st(); await press('Control+-'); await press('Control+-'); const c = await st(); await press('Shift+Z'); const d = await st()
  say('Ctrl +/- and Shift+Z', b.ppf > a.ppf && c.ppf <= a.ppf && Math.abs(d.ppf - a.ppf) < 0.01, [a, b, c, d].map(x => x.ppf.toFixed(2)).join(' '))

  let was = await sig(); await press('Home'); await press('Shift+ArrowRight'); await press('Control+b'); let now = await sig()
  say('Ctrl+B', (await main()).length === 3, now)
  await press('Control+z'); a = await sig(); await press('Control+Shift+Z'); b = await sig()
  say('Ctrl+Z, Shift+Ctrl+Z', a === was && b === now)
  await press('Control+z')
  let m = await main()
  await click(page, m[0].id); await press('Control+c'); await press('End'); await press('Control+v'); now = await main()
  say('Ctrl+C, V', now.length === 3 && now[2].name === m[0].name, now.map(c => c.name.slice(0, 2)).join())
  await click(page, now[2].id); await press('Control+x'); a = (await main()).length; await press('End'); await press('Control+v'); b = (await main()).length
  say('Ctrl+X', a === 2 && b === 3, `${a} then ${b}`)
  await click(page, (await main())[2].id); await press('Control+d'); say('Ctrl+D', (await main()).length === 4, `${(await main()).length} clips`)
  await press('Control+z'); await press('Control+z'); await press('Control+z'); await press('Control+z'); await fit(page)
  m = await main()
  await click(page, m[0].id); await press('Control+c'); await press('Home'); await press('Shift+ArrowRight'); const n0 = (await all()).filter(c => c.lane > 0).length; await press('Alt+v')
  say('Alt+V', (await all()).filter(c => c.lane > 0).length === n0 + 1, await sig())
  await press('Control+z')
  await click(page, m[0].id); await press('Control+r'); const menu = await page.getByRole('menu', { name: 'Speed' }).isVisible()
  say('Ctrl+R', menu, 'speed menu open'); await press('Escape')
  await click(page, m[0].id); await press('v'); a = await page.locator(`.tl-scroll [data-id="${m[0].id}"]`).getAttribute('class'); await press('v'); b = await page.locator(`.tl-scroll [data-id="${m[0].id}"]`).getAttribute('class')
  say('V', / off/.test(a) && !/ off/.test(b))
  await click(page, m[0].id); await press('Backspace'); a = await main(); await press('Control+z')
  await click(page, m[0].id); await press('Shift+Backspace'); b = await main(); await press('Control+z')
  say('Backspace, Shift+Backspace', a.length === 1 && a[0].at === 0 && b.length === 2 && b[1].at === m[1].at, `ripple ${a.length} clip at ${a[0]?.at}; lift leaves ${b.map(c => c.name.slice(0, 3) + '@' + c.at).join()}`)
  await click(page, m[0].id); await press('Alt+t'); const t1 = (await main())[0].transition; await press('Control+z')
  say('Alt+T', t1 > 0, `${t1} frames`)
  await click(page, m[0].id, 0.5); await press('Alt+g'); a = await main(); b = await st()
  say('Alt+G', a.some(c => c.kind === 'compound') && b.comp === 1)
  await click(page, a.find(c => c.kind === 'compound').id); await press('Control+Shift+G'); now = await main()
  say('Shift+Ctrl+G', !now.some(c => c.kind === 'compound') && now.length === 2, await sig())
  await fit(page); m = await main()
  const q = (await all()).find(c => c.lane < 0)
  await click(page, q.id); await press('.'); await press('Shift+.'); a = (await all()).find(c => c.id === q.id).at; await press(','); b = (await all()).find(c => c.id === q.id).at
  say(', . nudge a connected clip', a === q.at + 11 && b === a - 1, `${q.at}, ${a}, ${b}`)
  await trimEnd(page, m[0].id, 100); m = await main(); await press('t'); let bx = await box(page, m[0].id)
  await page.mouse.click(bx.x + bx.width - 3, bx.y + bx.height / 2); was = await sig(); await press('.'); await press('Shift+.'); now = await sig() // later only: the next clip has no spare start
  say(', . nudge the chosen cut with the trim tool', was !== now, `${was} -> ${now}`)
  await press('a'); await press('Control+z'); await press('Control+z'); await press('Control+z'); await fit(page)
  m = await main(); await click(page, m[1].id, 0.5); await press('Home'); await press('ArrowDown'); await press('Shift+ArrowRight'); const len = (await info(page)).total; await press('Shift+H')
  say('Shift+H', (await info(page)).total === len + 60, `${len} to ${(await info(page)).total}`)
  await press('Control+z'); await fit(page)
  await click(page, (await all()).find(c => c.lane < 0).id)
  const line = page.locator('.tl-scroll [data-testid=volume-line] polyline.hit').first()
  const lb = await line.boundingBox()
  if (lb) { await page.keyboard.down('Alt'); await page.mouse.click(lb.x + lb.width * 0.4, lb.y + lb.height / 2); await page.keyboard.up('Alt'); await sleep(200) }
  const keyed = async () => (await all()).map(c => c.keys?.volumeDb?.length ?? 0).reduce((x, y) => x + y, 0)
  a = await keyed()
  say('Alt-click volume line', a === 1, `${a} keyframes${lb ? '' : ', no line found'}`)
  if (a) { await page.locator('.tl-scroll .tl-key[data-volume]').first().click(); const count = (await all()).length; await press('Backspace'); say('Backspace on a keyframe', await keyed() === 0 && (await all()).length === count) }
  m = await main(); await click(page, m[0].id)
  await page.mouse.click((await box(page, m[0].id)).x + 40, (await box(page, m[0].id)).y + 20, { button: 'right' })
  const items = await page.getByRole('menu', { name: 'Clip' }).innerText().catch(() => '')
  say('right-click menu', /Cut|Copy|Delete/.test(items), items.replace(/\n/g, ' ').slice(0, 200))
  await shot(page, '37-clip-menu'); await press('Escape')
  const t = await tile(page, V).boundingBox()
  await page.mouse.move(t.x + t.width * 0.25, t.y + t.height / 3); await press('i'); await page.mouse.move(t.x + t.width * 0.75, t.y + t.height / 3); await press('o')
  await shot(page, '38-marks')
  await press('End'); await tile(page, V).click({ position: { x: 5, y: 60 } }); await press('e')
  const added = (await main()).at(-1)
  say('I O', added.start > 20 && added.duration > 40 && added.duration < 120, `appended ${added.duration} frames from ${added.start}`)
  console.log('problems:', quiet(page).slice(0, 6))
}

const stages = { build, looks, ender, light, share, export: exportStage, layout, edges, keys }
try {
  if (stages[stage]) await stages[stage]()
  else throw new Error(`no stage called ${stage}`)
} catch (e) {
  check('the stage finishes', false, e.stack?.split('\n').slice(0, 6).join('\n'))
  for (const [i, c] of contexts.entries()) await c.pages()[0]?.screenshot({ path: path.join(work, `failed-${i}.png`) }).catch(() => {})
} finally {
  for (const c of contexts) await c.close().catch(() => {})
  await server.close()
  if (relay) process.kill(-relay.pid)
}
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
