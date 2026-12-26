/**
 * Drives the real desktop app through WebKitWebDriver (from webkitgtk-6.0). No dependency.
 *   const app = await start('src-tauri/target/debug/seender'); await app.run('return document.title'); await app.shot('a.png'); await app.stop()
 * The app inherits the environment: set WAYLAND_DISPLAY to a hidden compositor and XDG_DATA_HOME to a scratch folder.
 */
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export async function start(binary, port = 4455) {
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], { stdio: 'inherit', env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true' } })
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body && { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
    const { value } = await r.json()
    if (value?.error) throw new Error(`${value.error}: ${value.message}`)
    return value
  }
  for (let i = 0; ; i++) {
    try { await call('GET', '/status'); break } catch (e) { if (i > 40) throw e; await new Promise(r => setTimeout(r, 100)) }
  }
  const { sessionId } = await call('POST', '/session', {
    capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: resolve(binary), args: [] } } },
  }).catch(e => { driver.kill(); throw e })
  const s = `/session/${sessionId}`
  await call('POST', `${s}/timeouts`, { script: 120_000 })
  return {
    /** Body of a function; may return a promise. */
    run: (body, ...args) => call('POST', `${s}/execute/async`, {
      script: `const done = arguments[arguments.length - 1], args = [...arguments].slice(0, -1);
        (async function () { ${body} }).apply(null, args).then(v => done({ v }), e => done({ e: String(e?.stack ?? e) }))`, args,
    }).then(r => { if (r.e) throw new Error(r.e); return r.v }),
    /** W3C actions: real mouse and keys. */
    actions: actions => call('POST', `${s}/actions`, { actions }),
    shot: async file => writeFileSync(file, Buffer.from(await call('GET', `${s}/screenshot`), 'base64')),
    stop: async () => { await call('DELETE', s).catch(() => {}); driver.kill() },
  }
}
