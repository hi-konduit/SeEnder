/**
 * Testers that are language models. Each gets one job, uses the editor in a real Chromium with mouse and keys, and reports
 * what is wrong. After every action the rules in rules.mjs are checked too, so a bug is caught when the model misses it.
 *   SEENDER_QA_URL=http://127.0.0.1:45950/v1 node tests/qa/haiku.mjs keyframes speed
 * Needs an OpenAI-style server. Starts the editor and a relay for the rooms by itself.
 * SEENDER_QA_MODEL, SEENDER_QA_KEY  the model and its key. SEENDER_PACK  footage folder. SEENDER_SHOTS  where the reports go.
 * SEENDER_QA_STEPS  answers per tester, with up to 4 actions each (14). `monkey-1`, `monkey-2` ... are testers without a model: random actions. Without names every mission runs, SEENDER_QA_AT_ONCE (1) at a time: more than one makes the computer slow for the person using it.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { MISSIONS } from './missions.mjs'
import { broken } from './rules.mjs'

const api = process.env.SEENDER_QA_URL ?? 'http://127.0.0.1:45950/v1', model = process.env.SEENDER_QA_MODEL ?? 'claude-haiku-5-5'
const root = fileURLToPath(new URL('../..', import.meta.url)), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-qa-run-'))
let web = '', relay = ''
const pack = process.env.SEENDER_PACK ?? path.join(os.homedir(), 'projects/edit-style/footage-pack')
const out = process.env.SEENDER_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'seender-qa-'))
const STEPS = Number(process.env.SEENDER_QA_STEPS ?? 14)
fs.mkdirSync(out, { recursive: true })
const file = name => ['video', 'narration', 'music', 'sound-effects'].map(d => path.join(pack, d, name)).find(f => fs.existsSync(f)) ?? name

const fn = (name, description, properties = {}, required = Object.keys(properties)) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
const S = { type: 'string' }, N = { type: 'number' }
const TOOLS = [
  fn('click', 'Click an element by its ref. `how`: "left" (default), "right", "double", "alt", "shift", "ctrl". Give dx (0..1) to click that far along its width.', { ref: N, how: S, dx: N }, ['ref']),
  fn('drag', 'Press on an element and drag it by pixels. grip: "middle", "start" (left edge) or "end" (right edge).', { ref: N, grip: S, by_x: N, by_y: N }, ['ref', 'by_x', 'by_y']),
  fn('keys', 'Press keys, one after another, for example ["Home","b","Control+z","Shift+ArrowRight"]. Letters are lower case.', { keys: { type: 'array', items: S } }),
  fn('type', 'Replace the text of a field or choose an option of a list, then press Enter.', { ref: N, text: S }),
  fn('slide', 'Set a slider to a value.', { ref: N, value: N }),
  fn('playhead', 'Click the ruler so that the playhead goes to this frame.', { frame: N }),
  fn('wait', 'Wait up to 5 seconds, for example while it plays.', { seconds: N }),
  fn('bug', 'Report something that is wrong, right after you saw it. Only what you saw in the state or the page text.', { title: S, did: S, expected: S, got: S, severity: S }),
  fn('done', 'You finished the job. Say in one or two sentences what worked and what did not.', { summary: S }),
]
const RULES = `You test SeEnder, a video editor in the browser with a magnetic timeline like Final Cut Pro. You use it as a person would and look for real bugs.
After every action you get the page as text: the elements you can use (with a ref number), messages, and the exact state of the timeline in frames (30 per second).
Compare the state before and after EVERY action with what a person expects from that action. A ref stays the same as long as the element is there.
Report a bug only when the numbers or the text show it is wrong, with those numbers. Ideas, taste and things you did wrong yourself are not bugs. Clips snap, close up gaps, and stop at the end of their source: that is right.
A video and its sound are one clip. Connected clips hang on the storyline clip under them. "offset" counts from that clip.
Keys: Space play/pause, E append / W insert / Q connect the selected media tile, B blade tool, A select tool, T trim tool, Control+b cut at the playhead, Backspace delete, Shift+Backspace leave a gap, Control+z undo, Control+Shift+z redo, Control+c/x/v/d, Alt+t dissolve, Alt+g compound, Control+Shift+g break apart, Shift+h hold frame, m marker, v disable, comma/period nudge, Shift+z fit, Home, End, arrows.
Call up to 4 tools in one answer when you know what to do: this saves time; each one is answered with the new state, the last one with the whole page. Do not explain. You have ${STEPS} answers, then call done.`

async function ask(messages) {
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(`${api}/chat/completions`, {
        method: 'POST', signal: AbortSignal.timeout(45_000), headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SEENDER_QA_KEY ?? 'local'}` },
        body: JSON.stringify({ model, max_tokens: 2500, messages, tools: TOOLS }),
      })
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`)
      const m = (await r.json()).choices?.[0]?.message
      if (!m) throw new Error('no answer')
      return m
    } catch (e) {
      if (tries >= 3) throw e
      await new Promise(done => setTimeout(done, 1500 * (tries + 1)))
    }
  }
}

/** The page as text. Runs in the page. */
function look() {
  const top = [...document.querySelectorAll('[role=dialog], [role=menu]')].filter(d => d.getBoundingClientRect().width).at(-1)
  const lines = [], refs = (window.__refs ??= [])
  for (const el of document.querySelectorAll('button, input, select, textarea, [role=menuitem], [role=option], [role=slider], .tile, .tl-clip')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || el.type === 'file') continue
    const x = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2)), y = r.y + r.height / 2
    const hit = document.elementFromPoint(x, y)
    if (!hit || !(el.contains(hit) || hit.contains(el))) continue
    if (top && !top.contains(el) && !el.closest('.notice')) continue
    const clip = el.classList.contains('tl-clip')
    const name = clip ? `clip ${el.dataset.id.slice(0, 5)}` : (el.getAttribute('aria-label') ?? el.labels?.[0]?.innerText ?? el.innerText ?? el.title ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
    const more = [el.disabled && 'disabled', el.getAttribute('aria-pressed') === 'true' && 'on', el.getAttribute('aria-selected') === 'true' && 'selected',
      el.value !== undefined && el.tagName !== 'BUTTON' && `value=${el.type === 'checkbox' ? el.checked : el.value}`, el.type === 'range' && `${el.min}..${el.max}`,
      el.tagName === 'SELECT' && `[${[...el.options].map(o => o.text).join('|').slice(0, 160)}]`].filter(Boolean).join(' ')
    let ref = refs.indexOf(el)
    if (ref < 0) ref = refs.push(el) - 1
    lines.push(`${ref} ${clip ? '' : el.tagName === 'INPUT' ? `${el.type} ` : ''}${name}${more ? ` (${more})` : ''}`)
  }
  const s = window.editor.getState(), p = s.project
  let at = 0
  const show = c => `${c.id.slice(0, 5)} ${c.kind} "${c.name}" len ${c.duration} src ${c.start}${c.enabled ? '' : ' DISABLED'}${c.fadeIn || c.fadeOut ? ` fade ${c.fadeIn}/${c.fadeOut}` : ''}${c.volumeDb ? ` ${c.volumeDb}dB` : ''}${c.opacity !== 1 ? ` opacity ${c.opacity}` : ''}` +
    `${Object.values(c.transform).join() !== '0,0,1,0' ? ` transform ${JSON.stringify(c.transform)}` : ''}${c.keys ? ` keys ${JSON.stringify(Object.fromEntries(Object.entries(c.keys).map(([k, l]) => [k, l.map(q => [q.at - c.start, +q.value.toFixed(3)])])))} (frame in clip, value)` : ''}` +
    `${c.retime ? ` speed ${JSON.stringify(c.retime.points.map(q => [+q.at.toFixed(1), +q.source.toFixed(1)]))} (own frame, source frame)` : ''}${c.color ? ` colour ${JSON.stringify(c.color)}` : ''}${c.eq ? ` eq ${c.eq}` : ''}${c.title ? ` text "${c.title.text}" size ${c.title.size} ${c.title.color}` : ''}${c.transition ? ` dissolve ${c.transition.duration}` : ''}`
  const film = p.storyline.map(i => { const line = [`@${at} ${show(i)}`, ...i.connected.map(c => `   lane ${c.lane} @${at + c.offset} (offset ${c.offset}) ${show(c)}`)].join('\n'); at += i.duration; return line })
  const c = document.querySelector('[data-testid=viewer-canvas]'), g = new OffscreenCanvas(8, 8).getContext('2d')
  let seen = 'none'
  if (c?.width) { g.drawImage(c, 0, 0, 8, 8); const d = g.getImageData(0, 0, 8, 8).data, sum = [0, 0, 0]; for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4] += d[i] / 64; seen = `rgb(${sum.map(Math.round).join()})` }
  const words = [...document.querySelectorAll('[role=alert], [role=status], .tl-notice, .notice')].map(e => e.innerText.trim()).filter(Boolean)
  return {
    text: `ELEMENTS\n${lines.join('\n')}\n${top ? `OPEN WINDOW\n${top.innerText.trim().replace(/\n+/g, '\n').slice(0, 1200)}\n` : ''}${words.length ? `MESSAGES ${[...new Set(words)].join(' / ').slice(0, 400)}\n` : ''}` +
      `STATE playhead ${s.playhead}, ${s.rate ? `playing x${s.rate}` : 'paused'}, tool ${s.tool}, snapping ${s.snapping}, selected [${s.selection.map(x => x.slice(0, 5))}], picture average ${seen}, project ${p.settings.width}x${p.settings.height}, markers [${p.markers.map(m => m.frame)}]\nTIMELINE\n${film.join('\n') || '(empty)'}`,
    project: JSON.parse(JSON.stringify(p)), playhead: s.playhead, rate: s.rate,
  }
}

async function person(browser, mission, label) {
  const [width, height] = mission.size ?? [1440, 900]
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, hasTouch: width < 600 })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('console', m => { if (m.type() === 'error' && !/WebSocket|ERR_|Failed to load/.test(m.text())) errors.push(m.text().slice(0, 300)) })
  page.on('pageerror', e => errors.push(`page error: ${e.message}`))
  await page.addInitScript(() => { delete window.showSaveFilePicker })
  await page.goto(web)
  await page.locator('.toolbar').waitFor()
  return { label, page, context, errors }
}
async function importFiles(page, names) {
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(names.map(file))
  await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length >= n, names.length, { timeout: 30_000 })
}

/** A opens a room and B comes in, with the buttons of the Share window. */
async function join(browser, mission, a) {
  await a.page.getByRole('button', { name: 'Share: work together' }).click()
  await a.page.getByLabel('Your name').fill('Ada')
  await a.page.getByLabel('Server address').fill(relay)
  await a.page.getByRole('button', { name: 'Share this project' }).click()
  const link = await a.page.getByLabel('Invite link', { exact: true }).inputValue()
  await a.page.getByRole('button', { name: 'Close' }).click()
  const b = await person(browser, mission, 'B')
  await b.page.getByRole('button', { name: 'Share: work together' }).click()
  await b.page.getByLabel('Your name').fill('Ben')
  await b.page.getByLabel('Invite link to join').fill(link)
  await b.page.getByRole('button', { name: 'Join', exact: true }).click()
  await b.page.getByRole('button', { name: 'Go to Ada' }).waitFor()
  return b
}
/** What the second person does after each action of the first one. Runs in the page. */
async function ben(step) {
  const o = await import('/src/core/ops.ts'), e = window.editor.getState(), list = o.placeAll(e.project), c = list[step % Math.max(1, list.length)]
  if (!c) return
  if (step % 3 === 0) e.edit(p => o.addMarker(p, step * 7))
  else if (step % 3 === 1) e.edit(p => o.trimClip(p, c.clip.id, 'end', -3))
  else e.edit(p => o.updateClip(p, c.clip.id, { opacity: 0.5 + step / 40 }))
}

async function act(page, name, a) {
  if (name === 'keys') { for (const k of [a.keys].flat().slice(0, 12)) await page.keyboard.press({ comma: ',', period: '.', space: 'Space' }[k] ?? k); return }
  if (name === 'wait') return page.waitForTimeout(Math.min(5, a.seconds || 1) * 1000)
  if (name === 'playhead') {
    const at = await page.evaluate(f => { const s = window.editor.getState(), left = document.querySelector('.tl-scroll').scrollLeft, r = document.querySelector('.tl-ruler, [data-testid=ruler]')?.getBoundingClientRect(); return r && { x: r.x + 12 + f * s.pxPerFrame - left, y: r.y + r.height / 2, in: 12 + f * s.pxPerFrame - left < r.width - 2 && 12 + f * s.pxPerFrame - left > 0 } }, a.frame)
    if (at?.in) return page.mouse.click(at.x, at.y)
    return page.evaluate(f => window.editor.getState().seek(f), a.frame)
  }
  const el = (await page.evaluateHandle(i => window.__refs[i], Number(a.ref))).asElement()
  if (!el) throw new Error(`There is no element ${a.ref} now.`)
  const box = await el.boundingBox()
  if (!box) throw new Error(`Element ${a.ref} is gone: look at the new list.`)
  if (name === 'click') {
    const mod = { alt: 'Alt', shift: 'Shift', ctrl: 'Control' }[a.how]
    const x = Math.min(width(page) - 2, box.x + box.width * Math.max(0.01, Math.min(0.99, a.dx ?? 0.5))), y = box.y + box.height / 2
    if (mod) await page.keyboard.down(mod)
    await page.mouse.click(x, y, { button: a.how === 'right' ? 'right' : 'left', clickCount: a.how === 'double' ? 2 : 1 })
    if (mod) await page.keyboard.up(mod)
  } else if (name === 'drag') {
    const x = a.grip === 'start' ? box.x + 3 : a.grip === 'end' ? box.x + box.width - 3 : box.x + box.width / 2, y = box.y + box.height / 2
    await page.mouse.move(x, y); await page.mouse.down()
    await page.mouse.move(x + a.by_x, y + a.by_y, { steps: 8 }); await page.mouse.up()
  } else if (name === 'type') {
    if (await el.evaluate(e => e.tagName === 'SELECT')) await el.selectOption({ label: a.text }).catch(() => el.selectOption(a.text))
    else { await el.fill(String(a.text)); await page.keyboard.press('Enter') }
  } else if (name === 'slide') {
    await el.evaluate((e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })) }, String(a.value))
  }
}
const width = page => page.viewportSize().width
const plain = p => JSON.stringify(p, (k, v) => (k === 'path' ? undefined : v))

/** Undo, redo, reload, XML and the finished movie, whatever the tester made. */
async function after(who, mission, found) {
  const { page } = who
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
  const close = page.getByRole('button', { name: 'Close', exact: true })
  if (await page.locator('[role=dialog]').count()) await close.last().click().catch(() => {})
  await page.evaluate(() => window.editor.getState().setRate(0))
  await page.waitForTimeout(300)
  const made = (await page.evaluate(look)).project
  if (!made.storyline.length) return { empty: true }
  const history = await page.evaluate(() => {
    const e = window.editor, now = JSON.stringify(e.getState().project), n = e.getState().past.length
    for (let i = 0; i < n; i++) e.getState().undo()
    for (let i = 0; i < n; i++) e.getState().redo()
    return { n, same: JSON.stringify(e.getState().project) === now }
  })
  if (!history.same) found.push(`undo ${history.n} times and redo: the project is not the same`)
  const xml = await page.evaluate(async () => {
    const { exportFcpxml, importFcpxml } = await import('/src/fcpxml/index.ts'), { placeAll, projectDuration } = await import('/src/core/ops.ts')
    // Gaps may grow: the import lays one under clips that hang past the end, and says so. The film itself must be the same.
    const shape = p => [`${projectDuration(p)} frames`, ...placeAll(p).filter(c => c.clip.kind !== 'gap').map(c => `${c.lane} ${c.at}+${c.clip.duration} ${c.clip.kind}`).sort()]
    try { const p = window.editor.getState().project, a = shape(p), b = shape(importFcpxml(exportFcpxml(p).xml).project); return JSON.stringify(a) === JSON.stringify(b) ? '' : `XML changed places: ${a.filter(x => !b.includes(x))} became ${b.filter(x => !a.includes(x))}` } catch (e) { return `XML failed: ${e.message}` }
  })
  if (xml) found.push(xml)
  await page.waitForTimeout(1500)
  await page.reload()
  await page.waitForFunction(() => window.editor?.getState().project.storyline.length, null, { timeout: 8000 }).catch(() => {})
  const again = (await page.evaluate(look)).project
  if (plain(again.storyline) !== plain(made.storyline)) found.push(`after a reload the timeline is not the same: ${made.storyline.length} clips became ${again.storyline.length}`)
  if (!mission.movie) return {}
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  // A long film on a busy computer is slow, not broken. It is stuck when the window says the same thing for a whole minute.
  let done = null
  page.once('download', d => { done = d })
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const movie = path.join(out, `${mission.name}.mp4`)
  for (let said = '', since = Date.now(); !done;) {
    await page.waitForTimeout(500)
    const now = await page.getByRole('dialog').innerText().catch(() => '')
    if (now !== said) { said = now; since = Date.now() }
    if (Date.now() - since < 60_000) continue
    fs.writeFileSync(path.join(out, `${mission.name}-stuck.json`), JSON.stringify(made))
    await page.screenshot({ path: path.join(out, `${mission.name}-stuck.png`) })
    found.push(`the export stood still for a minute at: ${said.replace(/\s+/g, ' ').slice(-200)}`)
    return {}
  }
  await done.saveAs(movie)
  const total = await page.evaluate(async () => (await import('/src/core/ops.ts')).projectDuration(window.editor.getState().project))
  const v = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', movie])).streams
  const frames = +v.find(s => s.codec_type === 'video').nb_read_packets
  if (frames !== total) found.push(`the movie has ${frames} frames, the timeline ${total}`)
  if (!v.some(s => s.codec_type === 'audio')) found.push('the movie has no sound')
  // Three moments of the movie beside the same moments in the viewer's own drawing.
  const W = 48, H = 27, apart = []
  for (const f of [0.2, 0.5, 0.8].map(k => Math.floor(total * k))) {
    const seen = await page.evaluate(async ([f, W, H]) => {
      const { Compositor } = await import('/src/media/compositor.ts'), p = window.editor.getState().project, k = new Compositor()
      const c = new OffscreenCanvas(p.settings.width, p.settings.height), g = c.getContext('2d'); k.draw(g, await k.prepare(p, f)); k.dispose()
      // The plain average of each block, as FFmpeg's 'area' does.
      const d = g.getImageData(0, 0, c.width, c.height).data, sum = new Float64Array(W * H * 3), n = new Float64Array(W * H)
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const to = Math.min(H - 1, Math.floor(y * H / c.height)) * W + Math.min(W - 1, Math.floor(x * W / c.width)), at = (y * c.width + x) * 4
        n[to]++; for (let q = 0; q < 3; q++) sum[to * 3 + q] += d[at + q]
      }
      return [...sum].map((v, i) => v / n[Math.floor(i / 3)])
    }, [f, W, H])
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', movie, '-vf', `select=eq(n\\,${f}),scale=flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp,scale=${W}:${H}:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    apart.push(+(seen.reduce((n, x, i) => n + Math.abs(x - raw[i]), 0) / seen.length).toFixed(1))
  }
  if (apart.some(x => x > 4)) found.push(`the movie looks different from the viewer: ${apart} of 255 apart`)
  return { frames, apart }
}

/** Everything that must hold after any action at all. */
async function rules(who, people, seen, { step, did }, found, shot) {
  const wrong = [...broken(seen.project), ...who.errors.splice(0)]
  if (await who.page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight)) wrong.push('the page is larger than the window')
  if (!seen.rate && seen.project.storyline.length) {
    const drawn = await who.page.waitForFunction(async () => {
      const { projectDuration } = await import('/src/core/ops.ts'), e = window.editor.getState(), c = document.querySelector('[data-testid=viewer-canvas]')
      return e.rate || !c?.getBoundingClientRect().width || +c.dataset.frame === Math.max(0, Math.min(e.playhead, projectDuration(e.project) - 1))
    }, null, { timeout: 4000 }).then(() => true, () => false)
    if (!drawn) wrong.push('the viewer does not show the frame at the playhead')
  }
  if (people[1]) {
    await people[1].page.evaluate(ben, step)
    let same = false
    for (let i = 0; i < 40 && !same; i++) { const [a, b] = await Promise.all(people.map(p => p.page.evaluate(look))); same = shared(a.project) === shared(b.project); if (!same) await who.page.waitForTimeout(150) }
    if (!same) { wrong.push('the two people do not see the same project after 6 seconds'); fs.writeFileSync(path.join(out, `room-apart-${step}.json`), JSON.stringify(await Promise.all(people.map(p => p.page.evaluate(look))).then(l => l.map(x => x.project)))) }
  }
  for (const w of wrong) if (!found.some(f => f.what === w)) { found.push({ step, what: w, did }); await shot(`rule-${step}`) }
}
/** The project without what each person keeps for themselves, in one fixed order of names. */
const shared = p => { const sort = v => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter(k => k !== 'path').map(k => [k, sort(v[k])])) : v); return JSON.stringify(sort(p)) }

/** A tester without a model: random clicks, drags and keys, the same ones for the same number. */
function monkey(seed) {
  let a = seed * 7919
  const chance = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const pick = list => list[Math.floor(chance() * list.length)], to = n => Math.round((chance() * 2 - 1) * n)
  const KEYS = ['q', 'w', 'e', 'b', 'a', 't', 'v', 'm', ',', '.', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'Shift+ArrowRight', 'Backspace', 'Shift+Backspace', 'Control+z', 'Control+z', 'Control+Shift+z', 'Control+b', 'Control+b',
    'Control+c', 'Control+x', 'Control+v', 'Control+d', 'Control+a', 'Alt+t', 'Alt+g', 'Control+Shift+g', 'Shift+h', 'Shift+z', 'Escape', 'Escape', 'Space', 'Delete']
  return seen => {
    const list = seen.text.split('\n').map(l => /^(\d+) (.*)$/.exec(l)).filter(Boolean).map(m => ({ ref: +m[1], what: m[2] }))
      .filter(e => !/disabled|Import|Export|Backup|Share|Projects|Save as|Load|full ?screen|Remove unused/i.test(e.what))
    const clips = list.filter(e => e.what.startsWith('clip ')), rest = list.filter(e => !e.what.startsWith('clip ')), x = chance()
    if (x < 0.3) return ['keys', { keys: [pick(KEYS)] }]
    if (x < 0.4) return ['playhead', { frame: Math.floor(chance() * 500) }]
    if (clips.length && x < 0.65) return ['drag', { ref: pick(clips).ref, grip: pick(['middle', 'start', 'end']), by_x: to(300), by_y: chance() < 0.4 ? to(120) : 0 }]
    if (clips.length && x < 0.8) return ['click', { ref: pick(clips).ref, dx: chance(), how: pick(['left', 'left', 'left', 'right', 'shift', 'alt', 'double']) }]
    const one = pick(rest)
    if (!one) return ['keys', { keys: ['Escape'] }]
    const range = /\((?:.* )?value=\S* (-?[\d.]+)\.\.(-?[\d.]+)/.exec(one.what)
    if (range) return ['slide', { ref: one.ref, value: +(+range[1] + chance() * (range[2] - range[1])).toFixed(2) }]
    if (/^(text|number) /.test(one.what)) return ['type', { ref: one.ref, text: pick(['0', '50', '150', '-20', '9999', '', 'abc', '12.5']) }]
    const options = /\[(.*)\]/.exec(one.what)
    if (options && / \(.*value=/.test(one.what)) return ['type', { ref: one.ref, text: pick(options[1].split('|')) }]
    return ['click', { ref: one.ref }]
  }
}

async function run(browser, mission) {
  const began = Date.now(), found = [], bugs = [], log = [], people = []
  let summary = ''
  try {
    const who = await person(browser, mission, 'A'); people.push(who)
    await importFiles(who.page, mission.files)
    for (const f of mission.place) await who.page.evaluate(async f => {
      const { appendClips, clipFromAsset } = await import('/src/core/ops.ts'), e = window.editor.getState(), a = Object.values(e.project.assets).find(x => x.name === f)
      e.edit(p => appendClips(p, [clipFromAsset(p, a)]))
    }, f)
    who.page.on('download', async d => { const f = path.join(temp, `${mission.name}-${d.suggestedFilename()}`); await d.saveAs(f).catch(() => {}); who.last = f })
    who.page.on('filechooser', c => { const f = mission.give === 'cube' ? cube : who.last; if (f) c.setFiles(f).catch(() => {}) })
    if (mission.room) people.push(await join(browser, mission, who))
    await who.page.keyboard.press('Shift+Z')
    await who.page.waitForTimeout(500)
    let seen = await who.page.evaluate(look)
    const messages = [{ role: 'system', content: RULES }, { role: 'user', content: `YOUR JOB: ${mission.job}\n\n${seen.text}` }]
    const shot = n => who.page.screenshot({ path: path.join(out, `${mission.name}-${n}.png`) })
    await shot('start')
    let step = 0, finished = false
    /** One action, and everything that must hold after it. */
    const doIt = async (name, args) => {
      let note = ''
      step++
      try { await act(who.page, name, args) } catch (e) { note = `That did not work: ${e.message.split('\n')[0]} ` }
      await who.page.waitForTimeout(mission.monkey ? 60 : 350)
      const before = seen
      seen = await who.page.evaluate(look)
      await rules(who, people, seen, { step, did: `${name} ${JSON.stringify(args)}` }, found, shot)
      log.push({ step, name, args, note, changed: plain(before.project) !== plain(seen.project), page: seen.text })
      return note
    }
    if (mission.monkey) {
      const next = monkey(mission.monkey)
      while (step < Number(process.env.SEENDER_QA_MONKEY ?? 120)) {
        if (!seen.project.storyline.length) await who.page.keyboard.press('Control+z')
        await doIt(...next(seen))
      }
      finished = true
    }
    for (let turn = 1; turn <= STEPS + 1 && !finished; turn++) {
      const m = await ask(messages)
      const calls = m.tool_calls?.slice(0, 5) ?? []
      if (!calls.length) {
        // Now and then the model says nothing or only talks. That is not the end of the job.
        summary = m.content ?? ''
        messages.push({ role: 'assistant', content: summary || '(nothing)' }, { role: 'user', content: 'Go on with the job: call a tool. When it is finished, call done.' })
        continue
      }
      messages.push({ role: 'assistant', content: m.content ?? null, tool_calls: calls })
      // Older pages are dropped: only the newest list is any use.
      for (const x of messages) if (x.role === 'tool' && x.content.includes('ELEMENTS')) x.content = x.content.slice(x.content.indexOf('STATE')).slice(0, 1500)
      for (const [i, call] of calls.entries()) {
        let args = {}
        try { args = JSON.parse(call.function.arguments || '{}') } catch { /* the action then says what is missing */ }
        const { name } = call.function
        const answer = content => messages.push({ role: 'tool', tool_call_id: call.id, content })
        if (name === 'done') { summary = args.summary ?? ''; finished = true; answer('ok'); continue }
        if (name === 'bug') { bugs.push({ step, ...args }); await shot(`bug-${step}`); answer('Written down. Go on with the job.'); continue }
        const note = await doIt(name, args)
        const last = i === calls.length - 1
        answer(`${note}${last && turn >= STEPS - 1 ? 'Almost out of answers: report what is left and call done.\n' : ''}${last ? seen.text : seen.text.slice(seen.text.indexOf('STATE')).slice(0, 2500)}`)
      }
    }
    await shot('end')
    if (people[1]) await people[1].page.screenshot({ path: path.join(out, `${mission.name}-end-B.png`) })
    const end = people[1] ? {} : await after(who, mission, found)
    Object.assign(log, { end })
    if (mission.movie) summary += ` [movie ${JSON.stringify(end)}]`
  } catch (e) {
    summary = `STOPPED: ${e.message.split('\n').slice(0, 3).join(' ')}`
  }
  for (const p of people) await p.context.close().catch(() => {})
  const report = { mission: mission.name, seconds: Math.round((Date.now() - began) / 1000), actions: log.length, summary, rules: found, bugs, log }
  fs.writeFileSync(path.join(out, `${mission.name}.json`), JSON.stringify(report, null, 1))
  console.log(`\n== ${mission.name}: ${report.actions} actions, ${report.seconds} s. ${summary}`)
  for (const f of found) console.log(`  RULE ${f.step ? `step ${f.step}: ${f.what}  <- ${f.did}` : f}`)
  for (const b of bugs) console.log(`  BUG  step ${b.step} [${b.severity}] ${b.title} | did: ${b.did} | expected: ${b.expected} | got: ${b.got}`)
}

const names = process.argv.slice(2)
// "monkey-7" is a tester without a model: random actions from the number 7.
const monkeys = names.filter(n => /^monkey-\d+$/.test(n)).map(name => { const n = +name.slice(7); return { ...MISSIONS.find(m => m.name === 'mess'), name, monkey: n, size: [[1440, 900], [820, 1180], [390, 844]][n % 5 === 3 ? 1 : n % 5 === 4 ? 2 : 0] } })
const todo = [...MISSIONS.filter(m => !names.length || names.includes(m.name)), ...monkeys]

// A look file that turns red and blue around: easy to see in the picture average.
const cube = path.join(temp, 'swap.cube')
fs.writeFileSync(cube, `LUT_3D_SIZE 2\n${[0, 1].flatMap(b => [0, 1].flatMap(g => [0, 1].map(r => `${b} ${g} ${r}`))).join('\n')}\n`)
let server
if (todo.some(m => m.room)) {
  const port = await new Promise(done => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
  relay = process.env.SEENDER_RELAY = `http://127.0.0.1:${port}`
  server = spawn('npm', ['start', '--silent'], { cwd: path.join(root, 'server'), detached: true, stdio: 'ignore', env: { ...process.env, SEENDER_PORT: String(port), SEENDER_DATA: path.join(temp, 'rooms'), SEENDER_GAME_CHECK: '' } })
}
const dev = await createServer({ root, server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' })
await dev.listen()
web = `http://127.0.0.1:${dev.httpServer.address().port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })
try {
  await Promise.all(Array.from({ length: Number(process.env.SEENDER_QA_AT_ONCE ?? 1) }, async () => { for (let m; (m = todo.shift());) await run(browser, m) }))
} finally {
  await browser.close()
  await dev.close()
  if (server) try { process.kill(-server.pid) } catch { /* it has stopped */ }
  fs.rmSync(temp, { recursive: true, force: true })
}
process.exit(0)
