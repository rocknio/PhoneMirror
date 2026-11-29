import zhCN from './zh-CN.json'
import enUS from './en-US.json'
import type { LanguagePreference } from '../../shared/types'

export type LocaleCode = 'zh-CN' | 'en-US'
export type I18nKey = keyof typeof zhCN

const DICTIONARIES: Record<LocaleCode, Record<I18nKey, string>> = {
  'zh-CN': zhCN,
  'en-US': enUS
}

export function resolveLocale(pref: LanguagePreference, systemLocale: string): LocaleCode {
  if (pref === 'zh-CN' || pref === 'en-US') return pref
  return systemLocale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

export function translate(locale: LocaleCode, key: I18nKey): string {
  return DICTIONARIES[locale][key] ?? DICTIONARIES['en-US'][key] ?? key
}

export function getDictionaryKeys(locale: LocaleCode): string[] {
  return Object.keys(DICTIONARIES[locale]).sort()
}
