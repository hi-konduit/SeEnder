/**
 * The real Linux app: import a 4K video, the light copy, the switch, backup to a folder standing in for gdrive:, conflict,
 * restore on an "other computer", removing unused media. Also times scrubbing.
 *   SEENDER_MEDIA=video.mp4 ... node tests/desktop/light-and-backup.mjs      (the same setting up as run.mjs)
 * It writes its own rclone config, so the real gdrive: remote cannot be reached.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { start } from './driver.mjs'

const source = process.env.SEENDER_MEDIA?.split(',')[0]
if (!source || !process.env.XDG_DATA_HOME) throw new Error('Set SEENDER_MEDIA and XDG_DATA_HOME')
const out = process.env.SEENDER_SHOTS ?? process.env.XDG_DATA_HOME
mkdirSync(out, { recursive: true })
const work = mkdtempSync(path.join(process.env.XDG_DATA_HOME, 'backup-test-'))
const drive = path.join(work, 'drive')
mkdirSync(drive)
process.env.RCLONE_CONFIG = path.join(work, 'rclone.conf')
writeFileSync(process.env.RCLONE_CONFIG, `[gdrive]\ntype = alias\nremote = ${drive}\n`)
process.env.SEENDER_BACKUP_REMOTE = 'gdrive:SeEnder'
if (execFileSync('rclone', ['listremotes']).toString().trim() !== 'gdrive:') throw new Error('the test rclone config is not in use')

let game = '1'
const server = createServer((_, res) => res.end(game)).listen(0, '127.0.0.1')
await new Promise(r => server.once('listening', r))
const gameUrl = `http://127.0.0.1:${server.address().port}/mc`

const big = path.join(work, 'big-4k.mp4')
execFileSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '3', '-i', source, '-t', '12', '-vf', 'scale=2160:3840,fps=30', '-c:v', 'libx264', '-preset', 'veryfast',
  '-crf', '20', '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', big])

let passed = 0, failed = 0
const check = (name, ok, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `  (${detail})`}`) }
const wait = ms => new Promise(r => setTimeout(r, ms))
const binary = new URL('../../src-tauri/target/debug/seender', import.meta.url).pathname
const READY = `for (let i = 0; i < 100 && !(window.editor && document.querySelector('.toolbar')); i++) await new Promise(r => setTimeout(r, 100));`

let app = await start(binary)
const shot = name => app.shot(path.join(out, `backup-${name}.png`))
const until = async (what, body, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await app.run(body)) return
  throw new Error(`waited too long for: ${what}`)
}
/** Waits for the button, as a person would, then presses it. */
const click = name => until(`the button “${name}”`, `const on = [...document.querySelectorAll('button')].filter(b => b.offsetParent && !b.disabled), of = b => b.getAttribute('aria-label') ?? b.innerText.trim()
  const b = on.find(b => of(b) === ${JSON.stringify(name)}) ?? on.find(b => of(b).startsWith(${JSON.stringify(name)})); b?.click(); return !!b`)
const has = name => `return [...document.querySelectorAll('button')].some(b => b.offsetParent && !b.disabled && b.innerText.trim().startsWith(${JSON.stringify(name)}))`
const tick = label => app.run(`[...document.querySelectorAll('.backup-check')].find(l => l.innerText.trim().startsWith(args[0])).querySelector('input').click()`, label)
const status = () => app.run(`return document.querySelector('[data-testid=backup-status]')?.innerText ?? ''`)
const statusIs = (text, ms) => until(`the status “${text}”`, `return (document.querySelector('[data-testid=backup-status]')?.innerText ?? '').startsWith(${JSON.stringify(text)})`, ms)
const files = () => readdirSync(drive, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.relative(drive, path.join(e.parentPath, e.name)))
const colours = `const c = document.querySelector('[data-testid=viewer-canvas]'), t = new OffscreenCanvas(32, 32), g = t.getContext('2d'); g.drawImage(c, 0, 0, 32, 32);
  const seen = new Set(), d = g.getImageData(0, 0, 32, 32).data; for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); return seen.size > 5`

/** Milliseconds from asking for a frame until the viewer has drawn it, over 30 frames picked by a fixed rule. */
const scrub = () => app.run(`const c = document.querySelector('[data-testid=viewer-canvas]'), s = window.editor.getState()
  const total = s.project.storyline.reduce((n, k) => n + k.duration, 0), times = []
  let x = 7
  for (let i = 0; i < 30; i++) {
    x = (x * 1103515245 + 12345) % 2147483648
    let frame = Math.floor((x / 2147483648) * total)
    if (String(frame) === c.dataset.frame) frame = (frame + 37) % total
    const t = performance.now()
    s.seek(frame)
    while (c.dataset.frame !== String(frame)) {
      if (performance.now() - t > 30000) throw new Error('the frame never came')
      await new Promise(r => setTimeout(r, 2))
    }
    times.push(performance.now() - t)
  }
  times.sort((a, b) => a - b)
  return { median: Math.round(times[15]), mean: Math.round(times.reduce((a, b) => a + b) / 30), worst: Math.round(times[29]) }`)

try {
  await app.run(`${READY}
    const { invoke } = window.__TAURI_INTERNALS__, real = window.fetch
    const answers = { pick_media: [await invoke('open_media', { path: args[0] })] }
    window.fetch = (url, o) => { const cmd = String(url).split('/').pop(); return String(url).startsWith('ipc:') && cmd in answers
      ? Promise.resolve(new Response(JSON.stringify(answers[cmd]), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })) : real.call(window, url, o) }`, big)
  const t0 = Date.now()
  await click('Import media')
  await until('the tile', `return document.querySelectorAll('.tile').length === 1`)
  await until('the light copy being made', `return /Light copy \\d+%/.test(document.querySelector('.copy-badge')?.innerText ?? '')`, 60_000)
  await shot('1-making')
  await until('the light copy', `return !!document.querySelector('.copy-badge.ready')`, 300_000)
  check('a light copy of the 4K video is made by itself', true, `${((Date.now() - t0) / 1000).toFixed(1)} s after import`)
  const id = await app.run(`return Object.keys(window.editor.getState().project.assets)[0]`)
  const data = () => readdirSync(process.env.XDG_DATA_HOME, { recursive: true }).map(String)
  const copy = path.join(process.env.XDG_DATA_HOME, data().find(f => f.endsWith(`proxies/${id}.mp4`)))
  const probed = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_streams', '-of', 'json', copy])).streams[0]
  check('the light copy is 720 on its short side', probed.width === 720 && probed.height === 1280, `${probed.width}x${probed.height}`)

  await app.run(`document.querySelector('.tile').click(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))`)
  await until('a picture', colours)
  await wait(3000)
  await shot('2-light')
  const light = await scrub()
  await click('Light copies')
  await wait(1500)
  await until('the original in the viewer', colours)
  await shot('3-original')
  const original = await scrub()
  await click('Light copies')
  check('the switch goes both ways and scrubbing is timed', await app.run(`return document.querySelector('.viewer-light').innerText === 'Light'`),
    `30 seeks, original: median ${original.median} ms, mean ${original.mean}, worst ${original.worst}; light: median ${light.median} ms, mean ${light.mean}, worst ${light.worst}`)

  // Backup: off, then a dry run, then nothing until the click.
  await click('Backup')
  await until('the backup part', `return !!document.querySelector('[data-testid=backup-status]')`)
  check('backup is off at first', (await status()) === 'Backup is off.')
  await app.run(`const i = document.getElementById('backup-Game check'); i.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, args[0]); i.dispatchEvent(new Event('input', { bubbles: true })); i.blur()`, gameUrl)
  await wait(500)
  await tick('Back up my projects')
  await until('the dry run', has('Upload'))
  await wait(500)
  await tick('Also back up')
  await until('the dry run with originals', `return /This would upload \\d+ files?, \\d\\d+/.test(document.querySelector('.backup-box')?.innerText ?? '')`)
  const plan = await app.run(`return document.querySelector('.backup-box').innerText`)
  await shot('4-dry-run')
  check('a dry run says what would go up, and nothing has', /This would upload \d+ files, [\d.]+ MB/.test(plan) && !files().length, plan.replace(/\s+/g, ' '))
  await click('Upload')
  await statusIs('Uploading', 20_000)
  await until('the slow note', `return /a game is running/.test(document.querySelector('[data-testid=backup-status]').innerText)`, 20_000)
  // What really arrives on the disk, not what the status says.
  const arrived = () => files().reduce((n, f) => n + (statSync(path.join(drive, f), { throwIfNoEntry: false })?.size ?? 0), 0)
  await wait(1000)
  const from = arrived(), at = Date.now()
  await wait(6000)
  const rate = (arrived() - from) / ((Date.now() - at) / 1000)
  await shot('5-slow')
  const slow = await status()
  check('while a game runs the upload is slow and says so', /Slow upload: a game is running/.test(slow) && rate > 0 && rate <= 1.56e6, `${(rate / 1e6).toFixed(2)} MB/s on disk; ${slow}`)
  game = '0'
  await statusIs('Up to date.', 120_000)
  await shot('6-up-to-date')
  const there = files()
  check('project, FCPXML, light copy and original are in the folder',
    [/^SeEnder\/[^/]+\/project\.json$/, /^SeEnder\/[^/]+\/.+\.fcpxml$/, new RegExp(`^SeEnder/proxies/${id}\\.mp4$`), new RegExp(`^SeEnder/originals/${id}/big-4k\\.mp4$`)].every(re => there.some(f => re.test(f))), there.join(' '))

  // Another computer changes the project there, then this one is edited.
  const project = await app.run(`return window.editor.getState().project.id`)
  const remote = path.join(drive, 'SeEnder', project, 'project.json')
  writeFileSync(remote, JSON.stringify({ ...JSON.parse(readFileSync(remote, 'utf8')), name: 'From the laptop' }))
  await app.run(`window.editor.getState().edit(p => ({ ...p, name: 'My edit' }))`)
  await statusIs('Conflict', 30_000)
  await shot('7-conflict')
  check('a conflict is shown and theirs is not overwritten', JSON.parse(readFileSync(remote, 'utf8')).name === 'From the laptop')
  await click('Keep both')
  await statusIs('Up to date.', 60_000)
  const names = await app.run(`const { platform } = await import('/src/platform/index.ts'); return (await platform.listProjects()).map(p => p.name)`)
  const open = await app.run(`return window.editor.getState().project.name`)
  check('keep both: mine as a new project, theirs under the old one', open === 'My edit (this computer)' && names.includes('From the laptop') && files().filter(f => f.endsWith('project.json') && !f.includes('history')).length === 2, `${names.join(' | ')}; open: ${open}`)
  // A second conflict, this time taking theirs: what was here is kept in the history first.
  const mineId = await app.run(`return window.editor.getState().project.id`)
  const second = path.join(drive, 'SeEnder', mineId, 'project.json')
  writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(second, 'utf8')), name: 'Laptop again' }))
  await app.run(`window.editor.getState().edit(p => ({ ...p, name: 'Lost words' }))`)
  await statusIs('Conflict', 30_000)
  await click('Take theirs')
  await statusIs('Up to date.', 60_000)
  const kept = files().filter(f => /history\/\d+\.json$/.test(f)).map(f => JSON.parse(readFileSync(path.join(drive, f), 'utf8')).name)
  check('take theirs: theirs is on screen and mine is in the history', (await app.run(`return window.editor.getState().project.name`)) === 'Laptop again' && kept.includes('Lost words'), kept.join(' | '))
  await app.stop()

  // The other computer: an empty app, and the original is not on its disk.
  renameSync(big, `${big}.away`)
  process.env.XDG_DATA_HOME = path.join(work, 'other-computer')
  mkdirSync(process.env.XDG_DATA_HOME)
  app = await start(binary)
  await app.run(READY)
  await click('Backup')
  await until('the backup part', has('Show projects'))
  await click('Show projects')
  await until('the list', `return document.querySelectorAll('.backup-list li').length === 2`)
  await shot('8-list')
  await click('Open From the laptop')
  await until('the restored project', `return window.editor.getState().project.name === 'From the laptop'`)
  await until('the originals offer', has('Get originals'))
  await shot('9-restored')
  await click('Close')
  await until('its light copy in the viewer', colours)
  await wait(1500)
  await shot('10-light-only')
  check('restored: the missing original shows its light copy', await app.run(colours))
  await click('Share: export movie')
  await click('Export')
  await until('the question', `return /Export with the light copy\\?/.test(document.querySelector('[role=dialog]')?.innerText ?? '')`)
  await shot('11-export-asks')
  check('export asks before using a light copy', true)
  await click('Close')
  await click('Backup')
  await click('Show projects')
  await until('the list', `return document.querySelectorAll('.backup-list li').length === 2`)
  await click('Open From the laptop')
  await until('the originals offer', has('Get originals'))
  await click('Get originals')
  await until('the originals', `return Object.values(window.editor.getState().project.assets)[0].path.includes('/media/')`)
  const fetched = await app.run(`return Object.values(window.editor.getState().project.assets)[0].path`)
  check('the original is fetched when it was backed up', existsSync(fetched))
  await click('Close')

  // Removing unused media deletes the app's own copies, and never a file the user picked.
  renameSync(`${big}.away`, big)
  await app.run(`const s = window.editor.getState(); s.edit(p => ({ ...p, storyline: [] }))`)
  await click('Remove unused media')
  await shot('12-unused-asks')
  await click('Remove')
  await until('the space', `return /came free/.test(document.querySelector('.notice')?.innerText ?? '')`)
  await shot('13-freed')
  const said = await app.run(`return document.querySelector('.notice').innerText.trim()`)
  check('unused: the fetched original and the light copy are deleted, the picked file stays', !existsSync(fetched) && !data().some(f => f.endsWith(`proxies/${id}.mp4`)) && existsSync(big), said)
} catch (e) {
  check('ran to the end', false, e.message)
  await shot('failed').catch(() => {})
} finally {
  await app.stop()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
console.log(`${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
