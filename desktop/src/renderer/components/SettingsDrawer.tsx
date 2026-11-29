import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type {
  GeneralConfig,
  LanguagePreference,
  ScreenshotMode,
  ThemePreference
} from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

interface SettingsDrawerProps {
  locale: LocaleCode
  open: boolean
  general: GeneralConfig
  onClose: () => void
  onUpdate: (patch: Partial<GeneralConfig>) => Promise<void>
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  locale,
  open,
  general,
  onClose,
  onUpdate
}) => {
  const [customAdb, setCustomAdb] = useState(general.customAdbPath)
  const [fileDir, setFileDir] = useState(general.filePushTargetDir)
  const [shotDir, setShotDir] = useState(general.screenshotDir)

  // Keep local inputs synchronized whenever the drawer opens or external config updates (R1DR-010).
  useEffect(() => {
    if (open) {
      setCustomAdb(general.customAdbPath)
      setFileDir(general.filePushTargetDir)
      setShotDir(general.screenshotDir)
    }
  }, [open, general.customAdbPath, general.filePushTargetDir, general.screenshotDir])

  if (!open) return null
  const t = (key: I18nKey) => translate(locale, key)

  const toggle = (key: keyof GeneralConfig) => {
    void onUpdate({ [key]: !general[key] } as Partial<GeneralConfig>)
  }

  const flushDirtyTextInputs = async (): Promise<void> => {
    const patch: Partial<GeneralConfig> = {}
    const nextAdb = customAdb.trim()
    const nextFileDir = fileDir.trim() || '/sdcard/Download'
    const nextShotDir = shotDir.trim()
    if (nextAdb !== general.customAdbPath) patch.customAdbPath = nextAdb
    if (nextFileDir !== general.filePushTargetDir) patch.filePushTargetDir = nextFileDir
    if (nextShotDir !== general.screenshotDir) patch.screenshotDir = nextShotDir
    if (Object.keys(patch).length > 0) {
      await onUpdate(patch)
    }
  }

  const handleClose = () => {
    void flushDirtyTextInputs().finally(onClose)
  }

  const selectClass =
    'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-sm">
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <h3 className="text-base font-semibold">{t('settings.title')}</h3>
          <button
            type="button"
            aria-label={t('nav.close')}
            title={t('nav.close')}
            onClick={handleClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.language')}</label>
              <select
                value={general.language}
                onChange={(e) => void onUpdate({ language: e.target.value as LanguagePreference })}
                className={selectClass}
              >
                <option value="system">{t('settings.language.system')}</option>
                <option value="zh-CN">简体中文</option>
                <option value="en-US">English</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.theme')}</label>
              <select
                value={general.theme}
                onChange={(e) => void onUpdate({ theme: e.target.value as ThemePreference })}
                className={selectClass}
              >
                <option value="system">{t('settings.theme.system')}</option>
                <option value="light">{t('settings.theme.light')}</option>
                <option value="dark">{t('settings.theme.dark')}</option>
              </select>
            </div>
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            {(
              [
                ['closeToTray', 'settings.closeToTray'],
                ['autoOpenOnSingleDevice', 'settings.autoOpenSingle'],
                ['muteUnfocusedAudio', 'settings.muteUnfocused'],
                ['preferHevcOnWifi', 'settings.preferHevcWifi']
              ] as const
            ).map(([field, labelKey]) => (
              <label key={field} className="flex cursor-pointer items-center justify-between gap-3">
                <span className="text-xs text-slate-700 dark:text-slate-200">{t(labelKey)}</span>
                <input
                  type="checkbox"
                  checked={Boolean(general[field])}
                  onChange={() => toggle(field)}
                  className="h-4 w-4 rounded accent-blue-600"
                />
              </label>
            ))}
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.screenshotMode')}</label>
              <select
                value={general.screenshotMode}
                onChange={(e) => void onUpdate({ screenshotMode: e.target.value as ScreenshotMode })}
                className={selectClass}
              >
                <option value="both">{t('settings.screenshotMode.both')}</option>
                <option value="clipboard">{t('settings.screenshotMode.clipboard')}</option>
                <option value="file">{t('settings.screenshotMode.file')}</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.screenshotDir')}</label>
              <div className="flex gap-2">
                <input
                  value={shotDir}
                  onChange={(e) => setShotDir(e.target.value)}
                  onBlur={() => void flushDirtyTextInputs()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void flushDirtyTextInputs()
                  }}
                  placeholder={t('settings.screenshotDirPlaceholder')}
                  className="flex-1 rounded-lg border border-slate-200 bg-transparent px-2.5 py-1.5 text-xs dark:border-slate-700"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.phoneMirror.pickDirectory(t('settings.screenshotDir'))
                    if (picked) {
                      setShotDir(picked)
                      await onUpdate({ screenshotDir: picked })
                    }
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {t('settings.browse')}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.filePushDir')}</label>
              <input
                value={fileDir}
                onChange={(e) => setFileDir(e.target.value)}
                onBlur={() => void flushDirtyTextInputs()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void flushDirtyTextInputs()
                }}
                className="w-full rounded-lg border border-slate-200 bg-transparent px-2.5 py-1.5 text-xs dark:border-slate-700"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('settings.customAdbPath')}</label>
              <div className="flex gap-2">
                <input
                  value={customAdb}
                  onChange={(e) => setCustomAdb(e.target.value)}
                  onBlur={() => void flushDirtyTextInputs()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void flushDirtyTextInputs()
                  }}
                  placeholder="/path/to/adb"
                  className="flex-1 rounded-lg border border-slate-200 bg-transparent px-2.5 py-1.5 text-xs dark:border-slate-700"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.phoneMirror.pickFile(t('settings.customAdbPath'))
                    if (picked) {
                      setCustomAdb(picked)
                      await onUpdate({ customAdbPath: picked })
                    }
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  {t('settings.browse')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
