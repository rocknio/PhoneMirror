import React from 'react'
import { AlertTriangle, ShieldAlert, X } from 'lucide-react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { useAccessibleDialog } from './useDialog'

interface RomPermissionGuideProps {
  locale: LocaleCode
  mode: 'unauthorized' | 'rom'
  vendor?: string
  onClose: () => void
}

export const RomPermissionGuide: React.FC<RomPermissionGuideProps> = ({
  locale,
  mode,
  vendor,
  onClose
}) => {
  const dialogRef = useAccessibleDialog(true, onClose)
  const t = (key: I18nKey) => translate(locale, key)
  const vendorKey = ((): I18nKey => {
    switch (vendor) {
      case 'xiaomi':
        return 'guide.rom.xiaomi'
      case 'oppo':
        return 'guide.rom.oppo'
      case 'vivo':
        return 'guide.rom.vivo'
      case 'huawei':
        return 'guide.rom.huawei'
      default:
        return 'guide.rom.generic'
    }
  })()

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pm-guide-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-pm-border bg-pm-surface p-5 text-pm-text shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {mode === 'unauthorized' ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-5 w-5 shrink-0 text-rose-500" aria-hidden="true" />
            )}
            <h3 id="pm-guide-title" className="text-sm font-semibold">
              {mode === 'unauthorized' ? t('guide.unauthorized.title') : t('guide.rom.title')}
            </h3>
          </div>
          <button
            type="button"
            aria-label={t('nav.dismiss')}
            onClick={onClose}
            className="pm-focus-ring rounded-lg p-1.5 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 space-y-2.5 text-xs leading-relaxed text-pm-text-secondary">
          {mode === 'unauthorized' ? (
            <>
              <p>{t('guide.unauthorized.step1')}</p>
              <p>{t('guide.unauthorized.step2')}</p>
              <p>{t('guide.unauthorized.step3')}</p>
            </>
          ) : (
            <>
              <p>{t('guide.rom.subtitle')}</p>
              <div className="rounded-xl border border-amber-300/70 bg-amber-50 p-3 text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-100">
                {t(vendorKey)}
              </div>
              {vendorKey !== 'guide.rom.generic' && (
                <p className="text-pm-text-muted">{t('guide.rom.generic')}</p>
              )}
            </>
          )}
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="pm-focus-ring rounded-lg bg-pm-accent px-4 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98]"
          >
            {t('guide.close')}
          </button>
        </div>
      </div>
    </div>
  )
}
