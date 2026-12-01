import type { CustomQualityConfig, PresetId } from './types'

export interface QualityPreset {
  id: PresetId
  maxSize: number
  maxFps: number
  videoBitRate: number
}

export const DEFAULT_CUSTOM_QUALITY: CustomQualityConfig = {
  maxSize: 1920,
  maxFps: 60,
  videoBitRate: 8_000_000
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
  },
  custom: {
    id: 'custom',
    ...DEFAULT_CUSTOM_QUALITY
  }
}

export const PRESET_ORDER: PresetId[] = ['low_latency', 'balanced', 'high_quality', 'custom']

export function getPreset(id?: string, custom?: CustomQualityConfig): QualityPreset {
  if (id === 'custom') {
    const c = custom ?? DEFAULT_CUSTOM_QUALITY
    return {
      id: 'custom',
      maxSize: c.maxSize === 0 ? 0 : Math.max(640, Math.min(4096, Math.round(c.maxSize))),
      maxFps: Math.max(15, Math.min(144, Math.round(c.maxFps))),
      videoBitRate: Math.max(1_000_000, Math.min(40_000_000, Math.round(c.videoBitRate)))
    }
  }
  if (id === 'low_latency' || id === 'balanced' || id === 'high_quality') {
    return QUALITY_PRESETS[id]
  }
  return QUALITY_PRESETS.balanced
}
