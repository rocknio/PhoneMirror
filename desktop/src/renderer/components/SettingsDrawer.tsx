import React, { useEffect, useId, useRef, useState } from 'react'
import { Check, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react'
import type {
  GeneralConfig,
  LanguagePreference,
  ScreenshotMode,
  ThemePreference,
  UpdateCheckResult
} from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { useAccessibleDialog } from './useDialog'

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
  const [justSaved, setJustSaved] = useState(false)
  const [appVersion, setAppVersion] = useState('')
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idPrefix = useId()

  useEffect(() => {
    if (open) {
      setCustomAdb(general.customAdbPath)
      setFileDir(general.filePushTargetDir)
      setShotDir(general.screenshotDir)
      void window.phoneMirror
        .getEnv()
        .then((env) => setAppVersion(env.version))
        .catch(() => {})
    }
  }, [open, general.customAdbPath, general.filePushTargetDir, general.screenshotDir])

  useEffect(() => {
    return () => {
      if (savedTimer.current) clearTimeout(savedTimer.current)
    }
  }, [])

  const flashSaved = () => {
    setJustSaved(true)
    if (savedTimer.current) clearTimeout(savedTimer.current)
    savedTimer.current = setTimeout(() => {
      savedTimer.current = null
      setJustSaved(false)
    }, 1800)
  }

  const commitPatch = async (patch: Partial<GeneralConfig>) => {
    await onUpdate(patch)
    flashSaved()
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
      await commitPatch(patch)
    }
  }

  const handleClose = () => {
    void flushDirtyTextInputs().finally(onClose)
  }

  const dialogRef = useAccessibleDialog(open, handleClose)
  if (!open) return null
  const t = (key: I18nKey) => translate(locale, key)

  const toggle = (key: keyof GeneralConfig) => {
    void commitPatch({ [key]: !general[key] } as Partial<GeneralConfig>)
  }

  const selectClass =
    'pm-focus-ring cursor-pointer w-full rounded-lg border border-pm-border bg-pm-bg px-2.5 py-1.5 text-xs text-pm-text'
  const inputClass =
    'pm-focus-ring w-full rounded-lg border border-pm-border bg-pm-bg px-2.5 py-1.5 text-xs text-pm-text placeholder:text-pm-text-muted/70'

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
        tabIndex={-1}
        className="flex h-full w-full max-w-md flex-col border-l border-pm-border bg-pm-surface text-pm-text shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-pm-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <h3 id={`${idPrefix}-title`} className="text-sm font-semibold">
              {t('settings.title')}
            </h3>
            {justSaved && (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300"
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                {t('settings.saved')}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label={t('nav.dismiss')}
            title={t('nav.dismiss')}
            onClick={handleClose}
            className="pm-focus-ring rounded-lg p-1.5 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-5 text-sm">
          {/* Section 1: Appearance & Language */}
          <section className="space-y-3">
            <h4 className="text-xs font-semibold text-pm-text-muted">{t('settings.section.appearance')}</h4>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${idPrefix}-lang`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                  {t('settings.language')}
                </label>
                <select
                  id={`${idPrefix}-lang`}
                  value={general.language}
                  onChange={(e) => void commitPatch({ language: e.target.value as LanguagePreference })}
                  className={selectClass}
                >
                  <option value="system">{t('settings.language.system')}</option>
                  <option value="zh-CN">简体中文</option>
                  <option value="en-US">English</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${idPrefix}-theme`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                  {t('settings.theme')}
                </label>
                <select
                  id={`${idPrefix}-theme`}
                  value={general.theme}
                  onChange={(e) => void commitPatch({ theme: e.target.value as ThemePreference })}
                  className={selectClass}
                >
                  <option value="system">{t('settings.theme.system')}</option>
                  <option value="light">{t('settings.theme.light')}</option>
                  <option value="dark">{t('settings.theme.dark')}</option>
                </select>
              </div>
            </div>
          </section>

          {/* Section 2: Window & Audio behavior */}
          <section className="space-y-3 border-t border-pm-border pt-5">
            <h4 className="text-xs font-semibold text-pm-text-muted">{t('settings.section.behavior')}</h4>
            <div className="space-y-2.5">
              {(
                [
                  ['closeToTray', 'settings.closeToTray'],
                  ['autoOpenOnSingleDevice', 'settings.autoOpenSingle'],
                  ['muteUnfocusedAudio', 'settings.muteUnfocused'],
                  ['preferHevcOnWifi', 'settings.preferHevcWifi']
                ] as const
              ).map(([field, labelKey]) => {
                const checked = Boolean(general[field])
                return (
                  <div key={field} className="flex items-center justify-between gap-3 py-0.5">
                    <span id={`${idPrefix}-${field}`} className="text-xs text-pm-text-secondary">
                      {t(labelKey)}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-labelledby={`${idPrefix}-${field}`}
                      onClick={() => toggle(field)}
                      className={`pm-focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        checked ? 'bg-pm-accent' : 'bg-pm-border-strong'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                  </div>
                )
              })}
            </div>
          </section>

          {/* Section 3: Screenshots & Files */}
          <section className="space-y-3 border-t border-pm-border pt-5">
            <h4 className="text-xs font-semibold text-pm-text-muted">{t('settings.section.media')}</h4>
            <div>
              <label htmlFor={`${idPrefix}-shot-mode`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                {t('settings.screenshotMode')}
              </label>
              <select
                id={`${idPrefix}-shot-mode`}
                value={general.screenshotMode}
                onChange={(e) => void commitPatch({ screenshotMode: e.target.value as ScreenshotMode })}
                className={selectClass}
              >
                <option value="both">{t('settings.screenshotMode.both')}</option>
                <option value="clipboard">{t('settings.screenshotMode.clipboard')}</option>
                <option value="file">{t('settings.screenshotMode.file')}</option>
              </select>
            </div>

            <div>
              <label htmlFor={`${idPrefix}-shot-dir`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                {t('settings.screenshotDir')}
              </label>
              <div className="flex gap-2">
                <input
                  id={`${idPrefix}-shot-dir`}
                  value={shotDir}
                  onChange={(e) => setShotDir(e.target.value)}
                  onBlur={() => void flushDirtyTextInputs()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void flushDirtyTextInputs()
                  }}
                  placeholder={t('settings.screenshotDirPlaceholder')}
                  className={`${inputClass} flex-1`}
                />
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.phoneMirror.pickDirectory(t('settings.screenshotDir'))
                    if (picked) {
                      setShotDir(picked)
                      await commitPatch({ screenshotDir: picked })
                    }
                  }}
                  className="pm-focus-ring shrink-0 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted active:scale-[0.98]"
                >
                  {t('settings.browse')}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor={`${idPrefix}-file-dir`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                {t('settings.filePushDir')}
              </label>
              <input
                id={`${idPrefix}-file-dir`}
                value={fileDir}
                onChange={(e) => setFileDir(e.target.value)}
                onBlur={() => void flushDirtyTextInputs()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void flushDirtyTextInputs()
                }}
                className={`${inputClass} font-mono`}
              />
            </div>
          </section>

          {/* Section 4: Advanced ADB */}
          <section className="space-y-3 border-t border-pm-border pt-5">
            <h4 className="text-xs font-semibold text-pm-text-muted">{t('settings.section.advanced')}</h4>
            <div>
              <label htmlFor={`${idPrefix}-adb-path`} className="mb-1.5 block text-xs font-medium text-pm-text-secondary">
                {t('settings.customAdbPath')}
              </label>
              <div className="flex gap-2">
                <input
                  id={`${idPrefix}-adb-path`}
                  value={customAdb}
                  onChange={(e) => setCustomAdb(e.target.value)}
                  onBlur={() => void flushDirtyTextInputs()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void flushDirtyTextInputs()
                  }}
                  placeholder="/path/to/adb"
                  className={`${inputClass} flex-1 font-mono`}
                />
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await window.phoneMirror.pickFile(t('settings.customAdbPath'))
                    if (picked) {
                      setCustomAdb(picked)
                      await commitPatch({ customAdbPath: picked })
                    }
                  }}
                  className="pm-focus-ring shrink-0 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted active:scale-[0.98]"
                >
                  {t('settings.browse')}
                </button>
              </div>
            </div>

            {/* In-app GitHub Releases update checker */}
            <div className="rounded-xl border border-pm-border bg-pm-bg/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs text-pm-text-secondary">
                  {t('settings.currentVersion')}:{' '}
                  <span className="font-mono font-semibold text-pm-text">v{appVersion || '0.1.0'}</span>
                </div>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={async () => {
                    setCheckingUpdate(true)
                    setUpdateError(null)
                    try {
                      const res = await window.phoneMirror.checkUpdate()
                      setUpdateResult(res)
                    } catch (err) {
                      setUpdateError((err as Error).message)
                    } finally {
                      setCheckingUpdate(false)
                    }
                  }}
                  className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-2.5 py-1 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text disabled:opacity-50"
                >
                  {checkingUpdate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {checkingUpdate ? t('settings.checkingUpdate') : t('settings.checkUpdate')}
                </button>
              </div>

              {updateResult && (
                <div role="status" className="mt-2.5 flex items-center justify-between gap-2 border-t border-pm-border pt-2 text-xs">
                  {updateResult.hasUpdate ? (
                    <>
                      <span className="font-medium text-emerald-600 dark:text-emerald-400">
                        {t('settings.updateAvailable')}: v{updateResult.latestVersion}
                      </span>
                      <button
                        type="button"
                        onClick={() => void window.phoneMirror.openExternalUrl(updateResult.releaseUrl)}
                        className="pm-focus-ring inline-flex items-center gap-1 rounded-md bg-pm-accent px-2.5 py-1 text-[11px] font-medium text-white hover:bg-pm-accent-hover"
                      >
                        {t('settings.downloadUpdate')}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </>
                  ) : (
                    <span className="text-pm-text-muted">
                      {t('settings.upToDate')} (v{updateResult.latestVersion})
                    </span>
                  )}
                </div>
              )}

              {updateError && (
                <p role="alert" className="select-text mt-2 text-[11px] text-rose-600 dark:text-rose-400">
                  {updateError}
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
