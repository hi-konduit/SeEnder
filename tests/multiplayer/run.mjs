/**
 * Two people, two real browsers, one room: the real relay, real mouse and keys.
 *   node tests/multiplayer/run.mjs
 * SEENDER_MEDIA  comma-separated: two videos and one sound. Left out: ffmpeg makes test patterns.
 * SEENDER_SHOTS  a folder for screenshots.
 * CHROMIUM       the browser to run (default /usr/bin/chromium).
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-multiplayer-'))
const out = process.env.SEENDER_SHOTS ?? path.join(temp, 'shots')
fs.mkdirSync(out, { recursive: true })

function testPatterns() {
  const make = (name, ...args) => { const file = path.join(temp, name); execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file]); return file }
  const video = (name, source) => make(name, '-f', 'lavfi', '-i', `${source}=size=640x360:rate=30:duration=6`,
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac')
  return [video('one.mp4', 'testsrc2'), video('two.mp4', 'smptebars'), make('voice.wav', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5')]
}
const [one, two, voice] = process.env.SEENDER_MEDIA?.split(',') ?? testPatterns()

let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(name)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(name, test, ms = 15_000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { if ((last = await test()) === true || (last && typeof last !== 'string')) return check(name, true) } catch (e) { last = e.message }
    await sleep(100)
  }
  check(name, false, typeof last === 'string' ? last : '')
}

// The relay, started the way the README says.
const freePort = () => new Promise(done => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
const relayPort = await freePort()
const relay = spawn('npm', ['start', '--silent'], {
  cwd: path.join(root, 'server'), detached: true, stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, SEENDER_PORT: String(relayPort), SEENDER_DATA: path.join(temp, 'rooms'), SEENDER_GAME_CHECK: '' },
})

/** B reaches the relay through this, so that B's network can be cut. */
const open = new Set()
let cut = false
const proxy = net.createServer(client => {
  if (cut) return client.destroy()
  const server = net.connect(relayPort, '127.0.0.1')
  for (const s of [client, server]) { open.add(s); s.on('error', () => {}); s.on('close', () => { open.delete(s); client.destroy(); server.destroy() }) }
  client.pipe(server).pipe(client)
})
await new Promise(done => proxy.listen(0, '127.0.0.1', done))
const setCut = on => { cut = on; if (on) for (const s of open) s.destroy() }

process.env.SEENDER_RELAY = `http://127.0.0.1:${relayPort}`
const dev = await createServer({ root, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
await dev.listen()
const url = `http://127.0.0.1:${dev.httpServer.address().port}/`

const browsers = []
async function person(label, name) {
  // A browser of its own each: nothing is shared but the server.
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })
  browsers.push(browser)
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  const problems = []
  page.on('console', m => { if (m.type() === 'error' && !/WebSocket|ERR_|Failed to load resource/.test(m.text())) problems.push(m.text()) })
  page.on('pageerror', e => problems.push(`page error: ${e.message}`))
  await page.goto(url)
  await page.locator('.toolbar').waitFor()
  return { label, name, page, context, problems }
}

const project = p => p.page.evaluate(() => {
  const { path: _, ...project } = window.editor.getState().project
  project.assets = Object.fromEntries(Object.entries(project.assets).map(([id, a]) => [id, { ...a, path: undefined }]))
  return JSON.parse(JSON.stringify(project))
})
const clips = async p => (await project(p)).storyline.flatMap((c, i, all) => {
  const at = all.slice(0, i).reduce((n, x) => n + x.duration, 0)
  return [{ ...c, at, lane: 0 }, ...c.connected.map(k => ({ ...k, at: at + k.offset }))]
})
async function inStep(name, people, ms) {
  await until(name, async () => {
    const [first, ...others] = await Promise.all(people.map(project))
    return others.every(o => isDeepStrictEqual(o, first))
  }, ms)
}
const clipBox = (p, id) => p.page.locator(`.tl-clip[data-id="${id}"]`).boundingBox()
const ppf = p => p.page.evaluate(() => window.editor.getState().pxPerFrame)
/** Press on a clip and pull it sideways by a number of frames; `grip` picks the edge or the middle. */
async function drag(p, id, frames, grip = 'middle', release = true) {
  const box = await clipBox(p, id)
  const x = grip === 'end' ? box.x + box.width - 2 : grip === 'start' ? box.x + 2 : box.x + box.width / 2
  const y = box.y + box.height / 2
  await p.page.mouse.move(x, y)
  await p.page.mouse.down()
  await p.page.mouse.move(x + frames * await ppf(p), y, { steps: 8 })
  if (release) await p.page.mouse.up()
}
const importFiles = async (p, files) => {
  const chooser = p.page.waitForEvent('filechooser')
  await p.page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(files)
}
const append = async (p, file) => {
  await p.page.locator('.tile', { hasText: path.basename(file) }).click()
  await p.page.keyboard.press('e')
}
const shoot = async (name, ...people) => {
  const files = []
  for (const p of people) { const file = path.join(temp, `${name}-${p.label}.png`); await p.page.screenshot({ path: file }); files.push(file) }
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...files.flatMap(f => ['-i', f]), '-filter_complex', files.length > 1 ? `hstack=inputs=${files.length}` : 'null', path.join(out, `${name}.png`)])
}
/** How many clearly different colours a canvas or picture shows: 1 is blank. */
const tilePicture = (p, file) => p.page.locator('.tile', { hasText: path.basename(file) }).locator('canvas').first().evaluate(c => {
  const t = new OffscreenCanvas(32, 32), g = t.getContext('2d')
  g.drawImage(c, 0, 0, 32, 32)
  const d = g.getImageData(0, 0, 32, 32).data, seen = new Set()
  for (let i = 0; i < d.length; i += 4) seen.add(`${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`)
  return seen.size
})

try {
  await until('the relay answers', async () => (await fetch(`http://127.0.0.1:${relayPort}/`)).status > 0)
  const a = await person('A', 'Ada')
  const b = await person('B', 'Ben')

  // ---------------------------------------------------------------- share and join
  await importFiles(a, [one])
  await a.page.locator('.tile', { hasText: path.basename(one) }).waitFor()
  await append(a, one)
  await a.page.getByRole('button', { name: 'Share: work together' }).click()
  await a.page.getByLabel('Your name').fill('Ada')
  await a.page.getByLabel('Server address').fill(`http://127.0.0.1:${relayPort}`)
  await a.page.getByRole('button', { name: 'Share this project' }).click()
  const link = await a.page.getByLabel('Invite link', { exact: true }).inputValue()
  check('Share gives an invite link with the secret after #', /^http:\/\/127\.0\.0\.1:\d+\/#room=[\w-]{20,}\.[\w-]{30,}$/.test(link), link.replace(/\..*/, '.…'))
  check('the link is on the clipboard', await a.page.evaluate(() => navigator.clipboard.readText()) === link)
  await a.page.getByRole('button', { name: 'Close' }).click()

  await b.page.getByRole('button', { name: 'Share: work together' }).click()
  await b.page.getByLabel('Your name').fill('Ben')
  await b.page.getByLabel('Invite link to join').fill(link.replace(`:${relayPort}/`, `:${proxy.address().port}/`))
  await b.page.getByRole('button', { name: 'Join', exact: true }).click()
  await b.page.getByRole('button', { name: 'Go to Ada' }).waitFor()
  await inStep('B has A\'s project after joining', [a, b])

  // ---------------------------------------------------------------- media
  await importFiles(a, [two, voice])
  await until('a video imported by A shows in B at once', () => b.page.locator('.tile', { hasText: path.basename(two) }).isVisible())
  await until('B gets the file and shows its picture', async () => await tilePicture(b, two) > 3, 30_000)
  await until('the clip A had placed has its picture in B', async () => await tilePicture(b, one) > 3, 30_000)
  await append(a, two)
  await inStep('both have the same two clips', [a, b])

  // ---------------------------------------------------------------- at the same time
  let list = await clips(a)
  const [first, second] = list
  await Promise.all([
    drag(a, first.id, -30, 'end'),
    (async () => {
      // B moves the second clip up onto a lane and adds a title.
      const box = await clipBox(b, second.id)
      await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await b.page.mouse.down()
      await b.page.mouse.move(box.x + box.width / 2, box.y - 30, { steps: 8 })
      await b.page.mouse.up()
      await b.page.getByRole('button', { name: 'Titles', exact: true }).click()
      await b.page.locator('.titles button').first().click()
    })(),
  ])
  await inStep('trim in A with a move and a new title in B: both the same', [a, b])
  list = await clips(a)
  check('A\'s trim is there', list.find(c => c.id === first.id).duration < first.duration)
  check('B\'s move is there', list.find(c => c.id === second.id).lane > 0, list.find(c => c.id === second.id).lane)
  check('B\'s title is there', list.some(c => c.kind === 'title'))

  // ---------------------------------------------------------------- who is here
  await b.page.getByRole('button', { name: 'Media', exact: true }).click()
  const titleId = list.find(c => c.kind === 'title').id
  await b.page.locator(`.tl-clip[data-id="${titleId}"]`).click()
  const over = await clipBox(b, first.id)
  await b.page.mouse.move(over.x + over.width * 0.7, over.y + over.height * 0.5, { steps: 5 })
  await until('A sees B\'s avatar', () => a.page.getByRole('button', { name: 'Go to Ben' }).isVisible())
  await until('A sees B\'s cursor with a name', () => a.page.locator('.co-cursor[data-peer="Ben"]').isVisible())
  await until('the cursor is over the same clip and place in A', async () => {
    const at = await a.page.locator('.co-cursor[data-peer="Ben"]').boundingBox(), clip = await clipBox(a, first.id)
    return Math.abs(at.x - (clip.x + clip.width * 0.7)) < 8 && Math.abs(at.y - (clip.y + clip.height * 0.5)) < 8
  })
  await until('A sees an outline on the clip B selected', async () => {
    const o = await a.page.locator('.co-outline[data-peer="Ben"]').boundingBox(), c = await clipBox(a, titleId)
    return Math.abs(o.x - c.x) < 3 && Math.abs(o.y - c.y) < 3
  })
  const ruler = await a.page.getByTestId('ruler').boundingBox()
  await a.page.mouse.click(ruler.x + 12 + 45 * await ppf(a), ruler.y + 6)
  await until('B sees A\'s playhead', () => b.page.locator('.co-playhead[data-peer="Ada"]').isVisible())
  await a.page.mouse.move(over.x + 40, over.y + 200)
  await b.page.getByRole('button', { name: 'Go to Ada' }).click()
  check('clicking an avatar jumps to their playhead', await b.page.evaluate(() => window.editor.getState().playhead) === await a.page.evaluate(() => window.editor.getState().playhead))
  await b.page.mouse.move(over.x + over.width * 0.7, over.y + over.height * 0.5, { steps: 3 })
  await sleep(300)
  await shoot('1-together', a, b)

  // ---------------------------------------------------------------- blade and delete of the same clip
  const victim = (await clips(a)).find(c => c.id === first.id)
  await a.page.keyboard.press('b')
  const va = await clipBox(a, victim.id), vb = await clipBox(b, victim.id)
  await b.page.mouse.click(vb.x + vb.width / 2, vb.y + vb.height / 2)
  await Promise.all([a.page.mouse.click(va.x + va.width / 2, va.y + va.height / 2), b.page.keyboard.press('Delete')])
  await a.page.keyboard.press('a')
  await inStep('blade in A and delete in B of the same clip: both the same', [a, b])
  list = await clips(a)
  check('the deleted clip is gone, the piece the blade made is kept', !list.some(c => c.id === victim.id) && list.some(c => c.assetId === victim.assetId), list.map(c => c.name).join(' '))

  // ---------------------------------------------------------------- undo is your own
  const mine = list.find(c => c.assetId === victim.assetId)
  await drag(a, mine.id, -20, 'end')
  await inStep('A\'s second trim arrives', [a, b])
  const trimmed = (await clips(a)).find(c => c.id === mine.id).duration
  const theirs = (await clips(b)).find(c => c.lane > 0)
  await drag(b, theirs.id, 40)
  await inStep('B moves the connected clip', [a, b])
  const moved = (await clips(a)).find(c => c.id === theirs.id).offset
  await a.page.keyboard.press('Control+z')
  await inStep('after A\'s undo both are the same', [a, b])
  list = await clips(b)
  check('undo in A takes back A\'s trim', list.find(c => c.id === mine.id).duration > trimmed)
  check('and not B\'s move', list.find(c => c.id === theirs.id).offset === moved && moved !== theirs.offset, `${theirs.offset} then ${moved}`)

  // ---------------------------------------------------------------- offline and back
  setCut(true)
  await until('B says it is offline', () => b.page.getByText('Offline, will catch up').isVisible())
  await until('B disappears from A within a few seconds', async () => await a.page.locator('.co-cursor[data-peer="Ben"], .co-avatar[aria-label="Go to Ben"]').count() === 0, 8000)
  await append(b, two)
  await drag(a, mine.id, -15, 'end')
  const offlineClips = (await clips(b)).length
  await shoot('2-offline', a, b)
  // A reload while offline must keep what was done offline.
  await sleep(600)
  setCut(false)
  await until('B is back', async () => !(await b.page.getByText('Offline, will catch up').isVisible()))
  await inStep('what both did while B was away is merged', [a, b])
  check('B\'s offline clip is there', (await clips(a)).length === offlineClips)

  // ---------------------------------------------------------------- reload, and a third who joins late
  await b.page.reload()
  await b.page.locator('.co-people').waitFor()
  await inStep('B reloads and is back in the room', [a, b])
  await drag(b, (await clips(b)).find(c => c.lane > 0).id, -20)
  await inStep('and can still edit', [a, b])
  const fetched = await b.page.evaluate(() => performance.getEntriesByType('resource').filter(e => /\/rooms\/[^/]+\/media\//.test(e.name)).map(e => `${e.initiatorType} ${new URL(e.name).pathname.slice(-12)} ${e.transferSize}`))
  check('B did not fetch the files again', fetched.length === 0, fetched.join(', '))

  const c = await person('C', 'Cleo')
  await c.page.evaluate(() => localStorage.setItem('seender.who', JSON.stringify({ name: 'Cleo', color: '#8ec63f' })))
  // Opening the link itself joins, on a page load of its own.
  await c.page.goto('about:blank')
  await c.page.goto(link.replace(`http://127.0.0.1:${relayPort}/`, url))
  await c.page.locator('.co-people').waitFor()
  await inStep('a third person joins late by opening the link', [a, b, c])
  check('the secret is taken out of the address bar', !c.page.url().includes('room='))
  await until('and gets the pictures', async () => await tilePicture(c, two) > 3 && await tilePicture(c, one) > 3, 30_000)
  // Every clip with a picture has it drawn along the whole clip, on the joiner's timeline too.
  await until('and draws them on the timeline', () => c.page.evaluate(() => {
    const films = [...document.querySelectorAll('.tl-clip canvas.tl-film')]
    return films.length >= 3 && films.every(f => [0.1, 0.5, 0.9].every(at => f.getContext('2d').getImageData(f.width * at, f.height / 2, 1, 1).data[3] > 0))
  }), 20_000)
  await until('A sees two others', async () => await a.page.locator('button.co-avatar').count() === 2)
  await until('A sees the third by name', () => a.page.getByRole('button', { name: 'Go to Cleo' }).isVisible())
  await sleep(400)
  await shoot('3-three', a, b, c)

  // ---------------------------------------------------------------- Ender judges the same film the same for who joined
  for (const p of [a, c]) await p.page.getByRole('button', { name: 'Ender, the assistant' }).click()
  const score = p => p.page.getByTestId('ender-score').innerText()
  await until('the files that arrived are measured, and the joiner sees the same score', async () =>
    await c.page.getByText('could not be measured').count() === 0 && await c.page.getByText('Watching and listening').count() === 0 && await score(a) === await score(c) || `${await score(a)}, ${await score(c)}`, 60_000)
  for (const p of [a, c]) await p.page.getByRole('button', { name: 'Close Ender' }).click()
  await c.page.setViewportSize({ width: 390, height: 844 })
  await sleep(300)
  const edges = await c.page.locator('.toolbar button').evaluateAll(all => all.map(b => b.getBoundingClientRect()).filter(r => r.width && (r.right > 390.5 || r.left < 0)).length)
  check('on a phone every toolbar button is on screen with three people', edges === 0, edges)
  await shoot('5-phone', c)
  await c.page.setViewportSize({ width: 1280, height: 800 })

  // ---------------------------------------------------------------- a video above 720p travels as its light copy
  const big = path.join(temp, 'big.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=2560x1440:rate=30:duration=3', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', big])
  await importFiles(a, [big])
  // On the timeline at once: A measures the original, before there is a light copy.
  await append(a, big)
  await until('a big video reaches B', async () => await tilePicture(b, big) > 3, 120_000)
  /** The size of the files this person has of it: the original, and the light copy. */
  const held = p => p.page.evaluate(async name => {
    const asset = Object.values(window.editor.getState().project.assets).find(a => a.name === name)
    const root = await navigator.storage.getDirectory(), sizes = {}
    for (const folder of ['media', 'proxies']) {
      const dir = await root.getDirectoryHandle(folder).catch(() => null)
      if (dir) for await (const [file, handle] of dir.entries()) if (file.includes(asset.id) && handle.kind === 'file') sizes[folder] = (await handle.getFile()).size
    }
    return sizes
  }, path.basename(big))
  const [atA, atB] = [await held(a), await held(b)]
  check('B has the light copy A made, and it is not kept as the original', atA.proxies > 0 && atB.proxies === atA.proxies && !atB.media, JSON.stringify({ atA, atB }))
  await append(b, big)
  await inStep('and B edits with it', [a, b, c])
  /** What this person's grader knows about the big video. The light copy itself measures differently. */
  const known = p => p.page.evaluate(async name => {
    const { measured } = await import('/src/retention/live.ts')
    const asset = Object.values(window.editor.getState().project.assets).find(a => a.name === name)
    const m = measured()[asset.id]
    return m ? JSON.stringify([[...m.loudness], [...m.motion], [...m.brightness]]) : ''
  }, path.basename(big))
  await until('B grades the big video by what A measured', async () => {
    const [atA, atB] = [await known(a), await known(b)]
    return atA !== '' && atA === atB || `A ${atA.slice(0, 80)}, B ${atB.slice(0, 80)}`
  }, 30_000)
  await b.page.keyboard.press('End')
  await sleep(800)
  await shoot('4-light-copy', a, b)

  // ---------------------------------------------------------------- leaving
  await c.page.getByRole('button', { name: 'Share: work together' }).click()
  await c.page.getByRole('button', { name: 'Leave and keep a copy' }).click()
  await until('C leaves and keeps the project', async () => await c.page.locator('.co-people').count() === 0 && (await clips(c)).length === (await clips(a)).length)
  await until('C disappears from the others', async () => await a.page.locator('button.co-avatar').count() === 1, 8000)

  for (const p of [a, b, c]) check(`no errors in ${p.label}`, p.problems.length === 0, p.problems.slice(0, 3).join(' | '))
} catch (e) {
  check('the run finishes', false, e.stack)
} finally {
  for (const browser of browsers) await browser.close()
  await dev.close()
  proxy.close()
  setCut(true)
  const stopped = new Promise(done => relay.once('exit', done))
  process.kill(-relay.pid)
  await stopped
  await sleep(500)
  if (process.env.SEENDER_SHOTS) fs.rmSync(temp, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failures.length} failed. Screenshots: ${out}`)
process.exit(failures.length ? 1 : 0)
