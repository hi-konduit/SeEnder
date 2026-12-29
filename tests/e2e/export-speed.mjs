/**
 * How fast the web export is, and where the time goes: a real film through the real export in a real Chromium.
 *   node tests/e2e/export-speed.mjs [name]
 * SEENDER_MEDIA  comma-separated videos (default: ffmpeg makes 1080p test patterns).
 * SEENDER_SIZE   the size of the film, "1080x1920" (default 1920x1080).
 * SEENDER_ROUNDS how often to export (default 3); the middle one counts.
 * SEENDER_GPU=1  use the graphics card, as a person's own browser does. Without it Chromium draws on the processor.
 * SEENDER_OUT    a folder to keep the last film in, as <name>.mp4.
 * CHROMIUM       the browser to run (default /usr/bin/chromium).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'seender-export-'))
const name = process.argv[2] ?? 'export'
const [width, height] = (process.env.SEENDER_SIZE ?? '1920x1080').split('x').map(Number)
const make = (file, source) => {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `${source}=size=1920x1080:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=330:duration=6',
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '6', path.join(temp, file)])
  return path.join(temp, file)
}
const media = process.env.SEENDER_MEDIA?.split(',') ?? [make('one.mp4', 'testsrc2'), make('two.mp4', 'testsrc')]

const server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true,
  args: process.env.SEENDER_GPU ? ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'] : [] })
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('pageerror', e => console.log('page error:', e.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`)
  await page.waitForFunction(() => window.editor && document.querySelector('.toolbar'))
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles(media)
  await page.waitForFunction(n => Object.keys(window.editor.getState().project.assets).length === n, media.length, { timeout: 60_000 })
  // Each clip once as it is, once with a colour, a title above and a dissolve: what a real film asks of the export.
  const frames = await page.evaluate(async ([width, height]) => {
    const ops = await import('/src/core/ops.ts')
    const { projectDuration } = ops
    window.editor.getState().edit(p => {
      const q = { ...p, settings: { ...p.settings, width, height, fps: { num: 30, den: 1 } } }
      const cut = (a, start, more = {}) => ({ ...ops.clipFromAsset(q, a, start, Math.min(75, Math.floor(a.seconds * 30) - start - 16)), ...more })
      const films = Object.values(q.assets)
      const list = films.flatMap(a => [cut(a, 15), cut(a, 30, { color: { exposure: 0.3, contrast: 0.2, saturation: 0.1, temperature: 0, tint: 0, lookAmount: 1 } })])
      let made = ops.appendClips(q, list)
      made = { ...made, storyline: made.storyline.map((c, i) => i % 2 ? c : { ...c, transition: { kind: 'cross-dissolve', duration: 20 }, connected: [{ ...ops.titleClip(made, 'A title'), lane: 1, offset: 5, duration: 50 }] }) }
      return made
    })
    return projectDuration(window.editor.getState().project)
  }, [width, height])
  await page.waitForTimeout(6000) // Light copies, pictures and measurements are made first.
  const rounds = []
  for (let i = 0; i < +(process.env.SEENDER_ROUNDS ?? 3); i++) {
    const made = await page.evaluate(async ([width, height]) => {
      const { exportMovie } = await import('/src/media/export.ts')
      const p = window.editor.getState().project
      const began = performance.now()
      const r = await exportMovie(p, { format: 'mp4', width, height, fps: p.settings.fps, videoBitrate: 6e6, audioBitrate: 160e3 }, () => {}, new AbortController().signal)
      window.made = r.blob
      return { ms: performance.now() - began, bytes: r.bytes, encoder: r.encoder }
    }, [width, height])
    rounds.push(made)
    console.log(`${name} ${i + 1}: ${frames} frames in ${(made.ms / 1000).toFixed(1)} s, ${(frames / made.ms * 1000).toFixed(1)} a second, ${(made.bytes / 1e6).toFixed(1)} MB, ${made.encoder}, load ${os.loadavg()[0].toFixed(1)}`)
  }
  const middle = rounds.map(r => r.ms).sort((a, b) => a - b)[rounds.length >> 1]
  console.log(`${name}: ${(frames / middle * 1000).toFixed(1)} frames a second (middle of ${rounds.length})`)
  if (process.env.SEENDER_OUT) {
    const wait = page.waitForEvent('download')
    await page.evaluate(() => Object.assign(document.createElement('a'), { href: URL.createObjectURL(window.made), download: 'film.mp4' }).click())
    await (await wait).saveAs(path.join(process.env.SEENDER_OUT, `${name}.mp4`))
  }
} finally {
  await browser.close()
  await server.close()
  fs.rmSync(temp, { recursive: true, force: true })
}
