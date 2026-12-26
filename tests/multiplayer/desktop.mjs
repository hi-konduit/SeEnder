/**
 * The real Linux app joins a room that a Chromium browser shared; each gets the other's video.
 *   SEENDER_MEDIA=a.mp4,b.mp4 desktop.sh node tests/multiplayer/desktop.mjs
 * Needs what tests/desktop/run.mjs needs: `npm run dev` on 5199, a debug build, a hidden screen.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../..', import.meta.url))
const { chromium } = await import(`${root}/node_modules/playwright-core/index.mjs`)
const { startServer } = await import(`${root}/server/index.mjs`)
const { start } = await import(`${root}/tests/desktop/driver.mjs`)
const out = process.env.SEENDER_SHOTS ?? fs.mkdtempSync(path.join(os.tmpdir(), 'seender-join-')); fs.mkdirSync(out, { recursive: true })
const [one, two] = process.env.SEENDER_MEDIA.split(',')
const relay = await startServer({ port: 0, data: fs.mkdtempSync(`${out}/rooms-`), gameCheck: '' })
const server = `http://127.0.0.1:${relay.port}`
const browser = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
let app, bad = 0
const check = (n, ok, d = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', n, d) }
const wait = ms => new Promise(r => setTimeout(r, ms))
const until = async (name, test, ms = 30000) => { let last = ''; for (const end = Date.now() + ms; Date.now() < end; await wait(250)) { try { if (await test()) return check(name, true) } catch (e) { last = e.message } } check(name, false, last) }
try {
  await page.goto('http://localhost:5199/')
  const chooser = page.waitForEvent('filechooser')
  await page.locator('.toolbar').getByRole('button', { name: 'Import media' }).click()
  await (await chooser).setFiles([one])
  await page.locator('.tile').first().click(); await page.keyboard.press('e')
  await page.getByRole('button', { name: 'Share: work together' }).click()
  await page.getByLabel('Server address').fill(server)
  await page.getByRole('button', { name: 'Share this project' }).click()
  const link = await page.getByLabel('Invite link', { exact: true }).inputValue()
  await page.getByRole('button', { name: 'Close' }).click()

  app = await start(`${root}/src-tauri/target/debug/seender`)
  await app.run(`for (let i = 0; i < 100 && !(window.editor && document.querySelector('.toolbar')); i++) await new Promise(r => setTimeout(r, 100))`)
  await app.run(`const find = l => [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.innerText.trim()) === l)
    find('Share: work together').click(); await new Promise(r => setTimeout(r, 300))
    const input = document.querySelector('[aria-label="Invite link to join"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, args[0]); input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 100)); find('Join').click()`, link)
  await until('the Linux app joins and has the clip', () => app.run(`return window.editor.getState().project.storyline.length === 1`))
  await until('the Linux app gets the video and draws it', () => app.run(`const c = document.querySelector('.tl-clip canvas.tl-film'); return !!c && c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[3] > 0 && !document.querySelector('.co-waiting')`))
  // The app sends a file of its own.
  await app.run(`const { invoke } = window.__TAURI_INTERNALS__, real = window.fetch
    const files = [await invoke('open_media', { path: args[0] })]
    window.fetch = (url, o) => String(url).startsWith('ipc:') && String(url).endsWith('/pick_media')
      ? Promise.resolve(new Response(JSON.stringify(files), { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })) : real.call(window, url, o)
    ;[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Import media').click()`, two)
  await until('Chromium gets the file the app imported', async () => await page.locator('.tile').count() === 2 && await page.locator('.tile canvas').nth(1).isVisible() && await page.getByText(/on the way/).count() === 0, 60000)
  await until('Chromium shows the app user', async () => await page.locator('button.co-avatar').count() === 1)
  await wait(3000)
  await app.shot(`${out}/app.png`); await page.screenshot({ path: `${out}/web.png` })
} catch (e) { check('the run finishes', false, e.stack) }
finally { await app?.stop(); await browser.close(); await relay.stop() }
process.exit(bad ? 1 : 0)
