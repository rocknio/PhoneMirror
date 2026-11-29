import type { Device } from './types'

function normalizeBrandLabel(raw?: string): string {
  const s = (raw ?? '').trim()
  if (!s) return ''
  // Title-case purely lowercase/uppercase brand strings like "google" -> "Google", "SAMSUNG" -> "Samsung",
  // while preserving mixed-case branding like "Redmi", "OnePlus", "iQOO", "Xiaomi".
  if (s === s.toLowerCase() || s === s.toUpperCase()) {
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
  }
  return s
}

/**
 * Returns the primary human-readable brand label (e.g. "Redmi", "Xiaomi", "Samsung", "Google").
 */
export function getDeviceBrand(device?: Device | null): string {
  if (!device) return ''
  return normalizeBrandLabel(device.brand || device.manufacturer)
}

/**
 * Returns the human-readable model label, preferring marketName when available (e.g. "Redmi Note 14 Pro (24090RA29C)").
 */
export function getDeviceModelText(device?: Device | null): string {
  if (!device) return ''
  const market = (device.marketName ?? '').trim()
  const model = (device.model ?? '').trim()
  if (market && model && market.toLowerCase() !== model.toLowerCase()) {
    return `${market} (${model})`
  }
  return market || model
}

/**
 * Formats a clean, non-redundant display title combining Brand + Model (e.g. "Redmi Note 14 Pro · 24090RA29C" or "Google Pixel 8").
 * If user set a custom alias, alias takes precedence.
 */
export function formatDeviceDisplayName(device?: Device | null, alias?: string): string {
  const customAlias = (alias ?? '').trim()
  if (customAlias) return customAlias
  if (!device) return 'PhoneMirror'

  const brand = getDeviceBrand(device)
  const market = (device.marketName ?? '').trim()
  const model = (device.model ?? '').trim()

  if (market) {
    const marketHasBrand = brand && market.toLowerCase().startsWith(brand.toLowerCase())
    const base = marketHasBrand || !brand ? market : `${brand} ${market}`
    if (model && !base.toLowerCase().includes(model.toLowerCase())) {
      return `${base} (${model})`
    }
    return base
  }

  if (brand && model) {
    if (model.toLowerCase().startsWith(brand.toLowerCase())) {
      return model
    }
    return `${brand} ${model}`
  }

  return model || brand || device.serial
}

/**
 * Formats compact brand + model text for slim MirrorWindow title bar.
 */
export function formatMirrorTitle(device?: Device | null, alias?: string): string {
  const customAlias = (alias ?? '').trim()
  if (customAlias) return customAlias
  if (!device) return 'PhoneMirror'

  const brand = getDeviceBrand(device)
  const market = (device.marketName ?? '').trim()
  const model = (device.model ?? '').trim()

  if (market) {
    const marketHasBrand = brand && market.toLowerCase().startsWith(brand.toLowerCase())
    const base = marketHasBrand || !brand ? market : `${brand} ${market}`
    if (model && !base.toLowerCase().includes(model.toLowerCase())) {
      return `${base} · ${model}`
    }
    return base
  }

  if (brand && model) {
    return model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`
  }

  return model || brand || device.serial
}
