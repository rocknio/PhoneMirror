import React from 'react'
import { AlertTriangle, ShieldAlert, X } from 'lucide-react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {mode === 'unauthorized' ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-500" />
            ) : (
              <ShieldAlert className="h-5 w-5 shrink-0 text-rose-500" />
            )}
            <h3 className="text-base font-semibold">
              {mode === 'unauthorized' ? t('guide.unauthorized.title') : t('guide.rom.title')}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          {mode === 'unauthorized' ? (
            <>
              <p>{t('guide.unauthorized.step1')}</p>
              <p>{t('guide.unauthorized.step2')}</p>
              <p>{t('guide.unauthorized.step3')}</p>
            </>
          ) : (
            <>
              <p>{t('guide.rom.subtitle')}</p>
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                {t(vendorKey)}
              </div>
              {vendorKey !== 'guide.rom.generic' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{t('guide.rom.generic')}</p>
              )}
            </>
          )}
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t('guide.close')}
          </button>
        </div>
      </div>
    </div>
  )
}
