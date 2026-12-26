/**
 * Ender in a real Chromium, with real footage and real narration. About a minute.
 *   node tests/e2e/ender.mjs
 * SEENDER_PACK   a folder with video/*.mp4, narration/*.wav and words.json (word times of the narration).
 * SEENDER_SHOTS  a folder for screenshots and the exported movie.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const pack = process.env.SEENDER_PACK ?? path.join(os.homedir(), 'projects/edit-style/footage-pack')
if (!fs.existsSync(path.join(pack, 'words.json'))) { console.log(`skipped: no footage pack at ${pack}`); process.exit(0) }
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-ender-'))
const out = process.env.SEENDER_SHOTS ?? path.join(temp, 'shots')
fs.mkdirSync(out, { recursive: true })

// Three real lines of narration, read one after another with long pauses, as a first take often is.
const words = JSON.parse(fs.readFileSync(path.join(pack, 'words.json'), 'utf8'))
const lines = ['01', '02', '03'].map(n => fs.readdirSync(path.join(pack, 'narration')).find(f => f.startsWith(`voice_${n}_`) && f.endsWith('take1.wav')))
const GAP = 1.6
const narration = path.join(temp, 'narration.wav')
execFileSync('ffmpeg', ['-v', 'error', '-y', ...lines.flatMap(f => ['-i', path.join(pack, 'narration', f)]), '-filter_complex',
  lines.map((_, i) => `[${i}]aresample=48000,aformat=channel_layouts=mono,apad=pad_dur=${i < 2 ? GAP : 0}[a${i}]`).join(';') + `;[a0][a1][a2]concat=n=3:v=0:a=1`, narration])
const length = f => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]))
const spoken = []
let offset = 0
lines.forEach((f, i) => {
  for (const [word, from, to] of words[f.replace('.wav', '')]) spoken.push({ word, from: offset + from, to: offset + to })
  offset += length(path.join(pack, 'narration', f)) + (i < 2 ? GAP : 0)
})
const videos = fs.readdirSync(path.join(pack, 'video')).filter(f => /^0[123]_.*_A_/.test(f)).sort().map(f => path.join(pack, 'video', f))

let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(name)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`)
}

// A model that lives on this computer: what SeEnder sends it is kept, and it answers with one command.
const sent = []
const fake = http.createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' }
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
  let body = ''
  req.on('data', d => { body += d })
  req.on('end', () => {
    sent.push({ url: req.url, key: req.headers.authorization, body })
    const content = JSON.stringify({ say: 'The first shot can be shorter.', commands: [{ name: 'trim', clip: 1, edge: 'end', seconds: 0.5 }, { name: 'format_disk' }] })
    res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
  })
})
await new Promise(r => fake.listen(0, '127.0.0.1', r))

const server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}/`
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] })

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  const problems = [], outside = []
  page.on('console', m => { if (m.type() === 'error') problems.push(m.text()) })
  page.on('pageerror', e => problems.push(`page error: ${e.message}`))
  context.on('request', r => { if (!r.url().startsWith(url) && !/^(data|blob):/.test(r.url())) outside.push(r.url()) })
  await page.addInitScript(() => { delete window.showSaveFilePicker })
  await page.goto(url)
  const shot = name => page.screenshot({ path: path.join(out, `${name}.png`) })

  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles([...videos, narration])
  await page.waitForFunction(() => Object.keys(window.editor.getState().project.assets).length === 4, null, { timeout: 60_000 })

  // A weak edit: three shots cut to fit the narration, and the last one then left frozen for eight silent seconds.
  await page.evaluate(async names => {
    const ops = await import('/src/core/ops.ts'), craft = await import('/src/core/craft.ts')
    window.editor.getState().edit(p => {
      const by = n => Object.values(p.assets).find(a => a.name === n)
      let q = ops.appendClips(p, names.videos.map(n => ops.clipFromAsset(p, by(n))))
      const [one, two, three] = q.storyline.map(c => c.id)
      const keep = (id, from, frames) => {
        q = ops.trimClip(q, id, 'start', from)
        q = ops.trimClip(q, id, 'end', frames - q.storyline.find(c => c.id === id).duration)
      }
      keep(one, 0, 90)
      keep(two, 0, 91)
      keep(three, 45, 90)
      q = craft.holdFrame(q, three, 88, 240)
      return ops.connectClip(q, ops.clipFromAsset(q, by(names.voice)), 0, -1)
    })
  }, { videos: videos.map(v => path.basename(v)), voice: 'narration.wav' })

  const ender = page.getByRole('dialog', { name: 'Ender' })
  await page.getByRole('button', { name: 'Ender, the assistant' }).click()
  const blunder = ender.locator('.ender-cards li.blunder').filter({ has: page.getByRole('button', { name: 'Fix' }) }).first()
  await blunder.waitFor()
  await ender.getByText('Trying edits…').waitFor({ state: 'detached' })
  const score = async () => Number((await ender.getByTestId('ender-score').innerText()).replace('Score ', ''))
  const marks = () => ender.locator('.ender-cards li.blunder').count()
  const before = await score(), blunders = await marks()
  const card = await blunder.innerText()
  await shot('ender-01-weak')
  check('a weak edit shows a ?? card with a fix', card.includes('??'), card.replace(/\n/g, ' '))

  const past = () => page.evaluate(() => window.editor.getState().past.length)
  const steps = await past()
  await blunder.getByRole('button', { name: 'Show me' }).click()
  check('Show me selects the clip and moves there', await page.evaluate(() => window.editor.getState().selection.length === 1 && window.editor.getState().playhead > 0))
  await blunder.getByRole('button', { name: 'Fix' }).click()
  await page.waitForFunction(b => Number(document.querySelector('.ender-score').textContent.replace('Score ', '')) > b, before)
  await ender.getByText('Trying edits…').waitFor({ state: 'detached' })
  await page.waitForTimeout(600)
  const after = await score()
  await shot('ender-02-fixed')
  check('Fix: the ?? is gone and the score is higher', await marks() < blunders && after > before, `${before} to ${after}, ?? ${blunders} to ${await marks()}`)
  check('Fix is one undo step', await past() === steps + 1)
  await ender.locator('.ender-done').getByRole('button', { name: 'Undo' }).click()
  await page.waitForFunction(b => Number(document.querySelector('.ender-score').textContent.replace('Score ', '')) === b, before)
  check('Undo brings it back', await past() === steps)

  // Dead air in the narration, with the pictures cut to the same length first.
  await page.evaluate(async () => {
    const ops = await import('/src/core/ops.ts')
    window.editor.getState().edit(p => {
      const voice = ops.placeAll(p).find(c => c.lane < 0).clip
      return ops.cutAfter(p, voice.duration)
    })
  })
  const film = () => page.evaluate(async () => {
    const ops = await import('/src/core/ops.ts')
    const p = window.editor.getState().project
    const fps = p.settings.fps.num / p.settings.fps.den
    return {
      seconds: ops.projectDuration(p) / fps,
      voice: ops.placeAll(p).filter(c => c.lane < 0).map(c => ({ at: c.at / fps, from: c.clip.start / fps, seconds: c.clip.duration / fps })),
      picture: p.storyline.reduce((n, c) => n + c.duration, 0) / fps,
    }
  })
  const long = await film()
  const cutAll = ender.getByRole('button', { name: /^Cut all dead air/ })
  await cutAll.waitFor()
  await ender.locator('.ender-spans li').first().hover()
  check('hovering a pause moves the playhead there', await page.evaluate(() => window.editor.getState().playhead > 30))
  await ender.getByRole('region', { name: 'Dead air' }).scrollIntoViewIfNeeded()
  await shot('ender-03-dead-air')
  await cutAll.click()
  const short = await film()
  check('dead air: the film got shorter, pictures and voice together', long.seconds - short.seconds > 2 && Math.abs(short.picture - short.seconds) < 0.05, `${long.seconds.toFixed(2)} s to ${short.seconds.toFixed(2)} s`)
  const clipped = spoken.filter(w => !short.voice.some(v => w.from >= v.from - 0.02 && w.to <= v.from + v.seconds + 0.02))
  check(`no word is cut into (${spoken.length} words)`, !clipped.length, clipped.map(w => w.word).join(' '))

  // Export and listen.
  await page.getByRole('button', { name: 'Share: export movie' }).click()
  const download = page.waitForEvent('download', { timeout: 120_000 })
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const movie = path.join(out, 'ender-dead-air.mp4')
  await (await download).saveAs(movie)
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  const pcm = f => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vn', '-af', 'pan=mono|c0=c0', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 }); return new Float32Array(b.buffer, b.byteOffset, b.length / 4) }
  const longestQuiet = samples => {
    let run = 0, worst = 0
    for (let i = 0; i + 480 <= samples.length; i += 480) {
      let top = 0
      for (let j = i; j < i + 480; j++) top = Math.max(top, Math.abs(samples[j]))
      run = top < 0.006 ? run + 0.01 : 0
      worst = Math.max(worst, run)
    }
    return worst
  }
  const source = pcm(narration), made = pcm(movie)
  check('measured: the long pauses are gone from the sound', longestQuiet(source) > 1.5 && longestQuiet(made) < 0.7, `longest quiet ${longestQuiet(source).toFixed(2)} s before, ${longestQuiet(made).toFixed(2)} s after`)
  const db = (s, from, to) => {
    let sum = 0
    const a = Math.round(from * 48000), b = Math.round(to * 48000)
    for (let i = a; i < b; i++) sum += (s[i] ?? 0) ** 2
    return 10 * Math.log10(sum / (b - a) + 1e-12)
  }
  const off = spoken.map(w => {
    const v = short.voice.find(v => w.from >= v.from - 0.02 && w.to <= v.from + v.seconds + 0.02)
    return { word: w.word, by: v ? Math.abs(db(made, v.at + w.from - v.from, v.at + w.to - v.from) - db(source, w.from, w.to)) : 99 }
  }).filter(x => x.by > 3)
  check('measured: every word sounds as loud in the movie as in the recording', !off.length, off.map(x => `${x.word} ${x.by.toFixed(1)} dB`).join(', '))

  // The ask box, offline.
  const ask = async text => {
    await ender.getByRole('textbox', { name: 'Ask Ender' }).fill(text)
    await ender.getByRole('button', { name: 'Ask', exact: true }).click()
    return ender.locator('.ender-said').innerText()
  }
  check('offline: it says what is wrong at a time', /at 00:0/.test(await ask('what is wrong at 0:02')))
  check('offline: it says honestly what it cannot do', /I only understand/.test(await ask('write me a song')))
  check('no network request at all without a key', !outside.length && !sent.length, outside.join(' '))

  // With the person's own key, at a server on this computer.
  await ender.getByText('Use your own AI model (optional)').click()
  await ender.getByLabel('Provider').selectOption('openai')
  await ender.getByLabel('Base URL').fill(`http://127.0.0.1:${fake.address().port}/v1`)
  await ender.getByLabel('Model name').fill('local-test')
  await ender.getByLabel('API key').fill('test-key-123')
  check('it says who gets what before the first send', /never video or sound/.test(await ender.innerText()) && !sent.length)
  const length0 = (await film()).seconds
  await ender.getByRole('button', { name: 'Ask OpenAI-compatible' }).click()
  await ender.getByText('The first shot can be shorter.').waitFor()
  check('the model is asked once, and nothing is applied by itself', sent.length === 1 && (await film()).seconds === length0)
  const request = JSON.parse(sent[0].body)
  check('only text is sent', sent[0].body.length < 20_000 && !/base64|data:/.test(sent[0].body) && request.messages.length === 2, `${sent[0].body.length} characters`)
  check('a command that is not on the list is left out', /1 suggestion did not pass/.test(await ender.innerText()))
  await ender.getByRole('region', { name: 'Ask Ender' }).scrollIntoViewIfNeeded()
  await shot('ender-04-model')

  await page.setViewportSize({ width: 820, height: 900 })
  await page.waitForTimeout(400)
  await shot('ender-07-tablet')
  check('820 wide: nothing sideways', await ender.evaluate(e => e.querySelector('.ender-body').scrollWidth <= e.querySelector('.ender-body').clientWidth && document.documentElement.scrollWidth <= innerWidth))

  // A phone.
  await page.setViewportSize({ width: 390, height: 844 })
  await ender.locator('.ender-body').evaluate(e => { e.scrollTop = 0 })
  await page.waitForTimeout(400)
  await shot('ender-05-phone')
  const box = await ender.boundingBox()
  const narrow = await ender.evaluate(e => ({
    wide: e.querySelector('.ender-body').scrollWidth > e.querySelector('.ender-body').clientWidth,
    small: [...e.querySelectorAll('button')].filter(b => b.offsetParent && b.getBoundingClientRect().height < 31.5).map(b => b.innerText),
    page: document.documentElement.scrollWidth > innerWidth,
  }))
  check('phone: a sheet the width of the screen, nothing sideways, buttons 32 px', box.x === 0 && box.width === 390 && box.y > 100 && !narrow.wide && !narrow.page && !narrow.small.length, JSON.stringify({ box, narrow }))
  await ender.getByRole('button', { name: 'Close Ender' }).click()
  await shot('ender-06-phone-closed')
  check('no errors in the console', !problems.length, problems.join(' | '))
} finally {
  await browser.close()
  await server.close()
  fake.close()
  if (!process.env.SEENDER_SHOTS) console.log(`screenshots in ${out}`)
  else fs.rmSync(temp, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? `: ${failures.join('; ')}` : ''}`)
process.exit(failures.length ? 1 : 0)
