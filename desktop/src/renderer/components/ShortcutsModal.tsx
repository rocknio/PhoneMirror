import React from 'react'
import { Keyboard, MousePointerClick, FolderSync } from 'lucide-react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { DialogCloseButton, PlatformDialog } from './PlatformDialog'
import { useAccessibleDialog } from './useDialog'

interface ShortcutsModalProps {
  locale: LocaleCode
  platform: NodeJS.Platform
  open: boolean
  onClose: () => void
}

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ locale, platform, open, onClose }) => {
  const dialogRef = useAccessibleDialog(open, onClose)
  if (!open) return null
  const t = (key: I18nKey) => translate(locale, key)

  const sections: Array<{
    titleKey: I18nKey
    icon: React.ReactNode
    rows: Array<{ labelKey: I18nKey; descKey: I18nKey }>
  }> = [
    {
      titleKey: 'help.section.mouse',
      icon: <MousePointerClick className="h-3.5 w-3.5 text-pm-accent" aria-hidden="true" />,
      rows: [
        { labelKey: 'help.item.leftClick', descKey: 'help.item.leftClickDesc' },
        { labelKey: 'help.item.rightClick', descKey: 'help.item.rightClickDesc' },
        { labelKey: 'help.item.middleClick', descKey: 'help.item.middleClickDesc' },
        { labelKey: 'help.item.pinch', descKey: 'help.item.pinchDesc' }
      ]
    },
    {
      titleKey: 'help.section.shortcuts',
      icon: <Keyboard className="h-3.5 w-3.5 text-pm-accent" aria-hidden="true" />,
      rows: [
        { labelKey: 'help.item.copyPaste', descKey: 'help.item.copyPasteDesc' },
        { labelKey: 'help.item.screenshot', descKey: 'help.item.screenshotDesc' },
        { labelKey: 'help.item.ghost', descKey: 'help.item.ghostDesc' },
        { labelKey: 'help.item.dashboardRefresh', descKey: 'help.item.dashboardRefreshDesc' }
      ]
    },
    {
      titleKey: 'help.section.tips',
      icon: <FolderSync className="h-3.5 w-3.5 text-pm-accent" aria-hidden="true" />,
      rows: [
        { labelKey: 'help.item.dragDrop', descKey: 'help.item.dragDropDesc' },
        { labelKey: 'help.item.pullFiles', descKey: 'help.item.pullFilesDesc' }
      ]
    }
  ]

  return (
    <PlatformDialog
      platform={platform}
      variant="dialog"
      sizeClassName="max-w-lg"
      boxClassName="p-5"
      dialogRef={dialogRef}
      titleId="pm-help-title"
      onClose={onClose}
    >
      <div className="flex items-center justify-between border-b border-pm-border pb-3">
        <h3 id="pm-help-title" className="text-sm font-semibold">
          {t('help.title')}
        </h3>
        <DialogCloseButton platform={platform} locale={locale} onClose={onClose} />
      </div>

      <div className="mt-4 max-h-[68vh] space-y-4 overflow-y-auto pr-1">
        {sections.map((sec) => (
          <div key={sec.titleKey}>
            <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-pm-text-secondary">
              {sec.icon}
              {t(sec.titleKey)}
            </h4>
            <div className="divide-y divide-pm-border rounded-xl border border-pm-border bg-pm-bg/50">
              {sec.rows.map((r) => (
                <div key={r.labelKey} className="flex items-center justify-between gap-4 px-3 py-2 text-xs">
                  <span className="shrink-0 font-medium text-pm-text">{t(r.labelKey)}</span>
                  <span className="text-right text-pm-text-muted">{t(r.descKey)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="pm-focus-ring rounded-lg bg-pm-accent px-4 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98]"
        >
          {t('guide.close')}
        </button>
      </div>
    </PlatformDialog>
  )
}
