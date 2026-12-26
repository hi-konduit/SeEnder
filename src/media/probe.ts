/** Reads the facts of a file and refuses, by name, anything this browser cannot decode. */
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, VideoSampleSink } from 'mediabunny'
import type { Asset, Id, Rational } from '../core/types'

const CODECS: Record<string, string> = {
  avc: 'H.264', hevc: 'HEVC (H.265)', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes',
  aac: 'AAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis', flac: 'FLAC', alac: 'Apple Lossless', ac3: 'Dolby AC-3', eac3: 'Dolby E-AC-3',
}

export function cannotDecode(name: string, codec: string | null, what: 'video' | 'sound'): string {
  const known = codec ? CODECS[codec] ?? codec.toUpperCase() : 'an unknown'
  const fix = what === 'video' ? 'an H.264 MP4' : 'a WAV or MP3 file'
  return `${name} uses ${known} ${what}, which this browser cannot decode. Convert it to ${fix} and import it again, or use a browser that can play it.`
}

const unreadable = (name: string) => `${name} is not a video, sound or picture file that SeEnder can read.`

export const isImage = (file: { name: string; type: string }) =>
  file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|svg)$/i.test(file.name)

/** A measured frame rate as a fraction: 29.97002 is 30000/1001, 30.0001 is 30/1. */
export function rationalFps(fps: number): Rational {
  const whole = Math.round(fps)
  if (Math.abs(fps - whole) < 0.005) return { num: whole, den: 1 }
  const ntsc = Math.round(fps * 1.001)
  if (Math.abs(fps - (ntsc * 1000) / 1001) < 0.005) return { num: ntsc * 1000, den: 1001 }
  return { num: Math.round(fps * 1000), den: 1000 }
}

export async function probe(file: File, id: Id): Promise<Asset> {
  const base = { id, name: file.name, size: file.size }
  if (isImage(file)) {
    const bitmap = await createImageBitmap(file).catch(() => {
      throw new Error(/\.hei[cf]$/i.test(file.name)
        ? `${file.name} is a HEIC picture, which this browser cannot open. Save it as JPEG or PNG first.`
        : unreadable(file.name))
    })
    const { width, height } = bitmap
    bitmap.close()
    return { ...base, kind: 'image', seconds: 0, width, height, hasVideo: true, hasAudio: false }
  }

  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    if (!(await input.canRead())) throw new Error(unreadable(file.name))
    const video = await input.getPrimaryVideoTrack()
    const audio = await input.getPrimaryAudioTrack()
    if (!video && !audio) throw new Error(unreadable(file.name))
    const origin = Math.max(0, await input.getFirstTimestamp())
    const seconds = (await input.computeDuration()) - origin
    const asset: Asset = { ...base, kind: video ? 'video' : 'audio', seconds, hasVideo: !!video, hasAudio: !!audio }

    if (video) {
      // Asking is not enough: some browsers say yes and then fail, so decode one frame for real.
      const fail = new Error(cannotDecode(file.name, await video.getCodec(), 'video'))
      if (!(await video.canDecode())) throw fail
      const sample = await new VideoSampleSink(video).getSample(await video.getFirstTimestamp()).catch(() => { throw fail })
      if (!sample) throw fail
      sample.close()
      asset.width = await video.getDisplayWidth()
      asset.height = await video.getDisplayHeight()
      const metrics = await video.computeFrameRateMetrics()
      asset.fps = rationalFps(metrics.bestGuessFrameRate)
    }
    if (audio) {
      const fail = new Error(cannotDecode(file.name, await audio.getCodec(), 'sound'))
      if (!(await audio.canDecode())) throw fail
      const sample = await new AudioSampleSink(audio).getSample(await audio.getFirstTimestamp()).catch(() => { throw fail })
      if (!sample) throw fail
      sample.close()
      asset.audioChannels = await audio.getNumberOfChannels()
      asset.audioRate = await audio.getSampleRate()
    }
    return asset
  } finally {
    input.dispose()
  }
}
