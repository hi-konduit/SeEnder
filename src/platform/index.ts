import { isTauri } from '@tauri-apps/api/core'
import type { Platform } from '../core/contracts'
import { desktop } from './desktop'
import { web } from './web'

export const platform: Platform = isTauri() ? desktop : web
