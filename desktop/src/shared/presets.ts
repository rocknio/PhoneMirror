import type { PresetId } from './types'

export interface QualityPreset {
  id: PresetId
  maxSize: number
  maxFps: number
  videoBitRate: number
}

export const QUALITY_PRESETS: Record<PresetId, QualityPreset> = {
  low_latency: {
    id: 'low_latency',
    maxSize: 1280,
    maxFps: 60,
    videoBitRate: 4_000_000
  },
  balanced: {
    id: 'balanced',
    maxSize: 1920,
    maxFps: 60,
    videoBitRate: 8_000_000
  },
  high_quality: {
    id: 'high_quality',
    maxSize: 0,
    maxFps: 120,
    videoBitRate: 16_000_000
  }
}

export const PRESET_ORDER: PresetId[] = ['low_latency', 'balanced', 'high_quality']

export function getPreset(id?: string): QualityPreset {
  if (id === 'low_latency' || id === 'balanced' || id === 'high_quality') {
    return QUALITY_PRESETS[id]
  }
  return QUALITY_PRESETS.balanced
}
