/** The fine loudness of every sound in the project, for the panel. Measured in the background, once. */
import { useEffect, useMemo, useState } from 'react'
import { everyClip } from '../core/craft'
import type { Id, Project } from '../core/types'
import { getPeaks } from '../media'
import { measured } from '../retention/live'
import { ear, trackOfAnalysis, trackOfPeaks, type Ear, type Ears } from './ears'

const heard = new Map<Id, Ear | null>()
const asked = new Set<Id>()
/** Every open panel, told when a file has been heard. Not only the one that asked: it may be closed by then. */
const panels = new Set<() => void>()

export function useEars(project: Project, measuring: number): { ears: Ears; waiting: number } {
  const [round, setRound] = useState(0)
  const ids = useMemo(() => [...new Set(everyClip(project).flatMap(c => (c.assetId && project.assets[c.assetId]?.hasAudio ? [c.assetId] : [])))].sort().join(' '), [project])

  useEffect(() => {
    const tell = () => setRound(r => r + 1)
    panels.add(tell)
    for (const id of ids.split(' ').filter(Boolean)) {
      const asset = project.assets[id]
      if (!asset || asked.has(id)) continue
      asked.add(id)
      void getPeaks(asset).then(
        peaks => { heard.set(id, peaks ? ear(trackOfPeaks(peaks)) : null); if (!peaks) asked.delete(id) },
        () => { heard.set(id, null); asked.delete(id) },
      ).finally(() => panels.forEach(f => f()))
    }
    return () => { panels.delete(tell) }
    // The media too: a file that was missing may be here now.
  }, [ids, project.assets])

  return useMemo(() => {
    const ears: Ears = {}
    let waiting = 0
    for (const id of ids.split(' ').filter(Boolean)) {
      const fine = heard.get(id), coarse = measured()[id]
      if (fine) ears[id] = fine
      else if (coarse?.loudness.length) ears[id] = ear(trackOfAnalysis(coarse))
      if (!fine && fine !== null) waiting++
    }
    return { ears, waiting }
  }, [ids, round, measuring])
}
