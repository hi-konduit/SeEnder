/**
 * The viewer's mix and FFmpeg's of one timeline, loudness every 0.1 s. It builds the Rust tests, so it only runs when asked:
 *   SEENDER_CARGO="/home/angelo/.cache/seender-build/run.sh cargo" npx vitest run tests/sound-paths.test.ts
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { groupClips, setKeys, setSpeed, speedRamp } from '../src/core/craft'
import * as ops from '../src/core/ops'
import type { Asset, Project } from '../src/core/types'
import { hermite, mix, soundsOf, type Sound, type SoundReader } from '../src/media/sound'
import { renderPlan } from '../src/platform/render-plan'

const RATE = 48000, SECONDS = 20
const cargo = process.env.SEENDER_CARGO?.split(' ')

/**
 * Two tones that swell and ebb, so that a wrong place or a wrong speed shows in the loudness. One is a whole multiple of
 * the other, as in a voice: the wave repeats every 5 ms, and a stretcher can line it up. Tones that do not line up lose
 * level to their phases, differently in each stretcher.
 */
const loud = Float32Array.from({ length: SECONDS * RATE }, (_, i) => {
  const t = i / RATE
  return (0.3 * Math.sin(2 * Math.PI * 200 * t) + 0.2 * Math.sin(2 * Math.PI * 1200 * t)) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.45 * t))
})

/** A mono 32-bit float WAV. */
function wav(data: Float32Array) {
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.byteLength, 4); head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(3, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(32, 34)
  head.write('data', 36); head.writeUInt32LE(data.byteLength, 40)
  return Buffer.concat([head, Buffer.from(data.buffer)])
}

/** For underneath: another pitch, so that how the two add up does not hang on their phases. */
const under = Float32Array.from({ length: SECONDS * RATE }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 730 * i) / RATE))

/** The same files, read the way FileSound reads one. */
const reader = (assetId: string): SoundReader => {
  const samples = assetId === 'a' ? loud : under
  return {
    async read(seconds, rate, [l, r]) {
      for (let n = 0; n < l.length; n++) {
        const p = (seconds + n / rate) * RATE, i = Math.floor(p)
        l[n] = r[n] = hermite(samples[i - 1] ?? 0, samples[i] ?? 0, samples[i + 1] ?? 0, samples[i + 2] ?? 0, p - i)
      }
    },
    dispose() {},
  }
}

/** Clips of two or three seconds, one for each thing the mix can do. */
function film(file: string, file2: string): Project {
  const asset: Asset = { id: 'a', kind: 'audio', name: 'a.wav', path: file, seconds: SECONDS, hasVideo: false, hasAudio: true, size: 1 }
  let p = ops.addAsset(ops.addAsset(ops.createProject(), asset), { ...asset, id: 'b', name: 'b.wav', path: file2 })
  const clip = (from: number, seconds: number) => ops.clipFromAsset(p, p.assets.a, from * 30, seconds * 30)
  p = ops.appendClips(p, [
    { ...clip(1, 3), volumeDb: -3, fadeIn: 30 }, clip(2, 8), clip(1, 6), clip(3, 3), clip(2, 6), { ...clip(4, 2), eq: 'phone' as const },
    { ...clip(5, 2), eq: 'bass' as const }, clip(6, 3), clip(8, 3), clip(10, 3),
  ])
  const id = (i: number) => p.storyline[i].id
  p = setSpeed(p, id(1), 2, true)
  p = setSpeed(p, id(2), 2, false)
  p = setSpeed(p, id(3), -1)
  p = speedRamp(p, id(4), 0.5, 3)
  p = setKeys(p, id(5), 'volumeDb', [{ frame: 0, value: 0 }, { frame: 20, value: -18, ease: 'smooth' }, { frame: 50, value: 4, ease: 'hold' }])
  p = setSpeed(p, id(6), 0.4, true)
  const group = groupClips(p, [id(7)])
  p = ops.updateClip(group.project, group.id!, { volumeDb: -8, eq: 'warm', fadeOut: 20 })
  p = ops.setTransition(p, id(8), 30)
  // And something hung underneath, so that stretches overlap, 20 s in: past one stretch of FFmpeg's.
  return ops.connectClip(p, { ...ops.clipFromAsset(p, p.assets.b, 0, 18 * 30), volumeDb: -14 }, 90, -1)
}

describe.skipIf(!cargo)('the viewer and FFmpeg', () => {
  it('are equally loud every tenth of a second', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'seender-paths-'))
    try {
      const file = path.join(dir, 'a.wav')
      const file2 = path.join(dir, 'b.wav')
      writeFileSync(file, wav(loud))
      writeFileSync(file2, wav(under))
      const p = film(file, file2)
      const frames = ops.projectDuration(p)
      const plan = renderPlan(p, { format: 'mp4', width: 64, height: 36, fps: p.settings.fps, videoBitrate: 1e6, audioBitrate: 128e3 })
      writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan))
      execFileSync(cargo![0], [...cargo!.slice(1), 'test', '-j4', 'mixes_a_plan_file', '--', '--ignored'], {
        cwd: 'src-tauri', env: { ...process.env, SEENDER_SOUND_PLAN: path.join(dir, 'plan.json') }, stdio: 'pipe',
      })
      const raw = readFileSync(path.join(dir, 'sound.raw'))
      const theirs = Float32Array.from({ length: raw.length / 8 }, (_, i) => raw.readFloatLE(i * 8))

      const sounds = soundsOf(p), readers = new Map<string, SoundReader>()
      const get = async (s: Sound) => readers.get(s.key) ?? readers.set(s.key, reader(s.assetId)).get(s.key)!
      const ours = new Float32Array(Math.round((frames * RATE) / 30))
      for (let at = 0; at < ours.length; at += RATE / 4) ours.set((await mix(sounds, get, at, Math.min(RATE / 4, ours.length - at), RATE))[0], at)
      expect(theirs.length).toBe(ours.length)

      const db = (x: Float32Array, k: number) => {
        const part = x.subarray(k * 4800, (k + 1) * 4800)
        return 10 * Math.log10(part.reduce((n, v) => n + v * v, 0) / part.length + 1e-12)
      }
      let most = 0, where = 0, counted = 0
      for (let k = 0; k < Math.floor(ours.length / 4800); k++) {
        const [a, b] = [db(ours, k), db(theirs, k)]
        if (Math.max(a, b) < -50) continue
        counted++
        if (Math.abs(a - b) > most) { most = Math.abs(a - b); where = k }
      }
      console.log(`${counted} tenths compared, ${(frames / 30).toFixed(1)} s, largest difference ${most.toFixed(2)} dB at ${where / 10} s`)
      expect(most).toBeLessThan(1)
      expect(counted).toBeGreaterThan(200)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 600_000)
})
