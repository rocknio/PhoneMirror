import React from 'react'
import { CheckCircle2, FolderOpen, Slash, X, XCircle } from 'lucide-react'
import type { ScreenshotResult, TransferTask } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

interface TransferToastProps {
  locale: LocaleCode
  tasks: TransferTask[]
  screenshotNotice: ScreenshotResult | null
  onCancelTask: (taskId: string) => void
  onDismissTask: (taskId: string) => void
  onOpenFolder: (filePath: string) => void
}

export const TransferToast: React.FC<TransferToastProps> = ({
  locale,
  tasks,
  screenshotNotice,
  onCancelTask,
  onDismissTask,
  onOpenFolder
}) => {
  const t = (key: I18nKey) => translate(locale, key)

  const statusText = (task: TransferTask): string => {
    switch (task.state) {
      case 'completed':
        return t('transfer.completed')
      case 'canceled':
        return t('transfer.canceled')
      case 'failed':
        return task.errorMessage || t('transfer.failed')
      case 'pending':
        return t('transfer.pending')
      default:
        if (task.stage === 'installing') return t('transfer.installing')
        if (task.stage === 'scanning_media') return t('transfer.scanning')
        return t('transfer.uploading')
    }
  }

  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-40 flex flex-col items-center gap-2">
      {tasks.map((task) => {
        const canCancel = task.state === 'running' || task.state === 'pending'
        return (
          <div
            key={task.taskId}
            className="pointer-events-auto w-full max-w-xs rounded-lg border border-slate-700/80 bg-slate-900/95 px-3 py-2.5 text-xs text-slate-100 shadow-xl backdrop-blur"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 truncate font-medium">
                {task.state === 'completed' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                {task.state === 'failed' && <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />}
                {task.state === 'canceled' && <Slash className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                <span className="truncate">{task.fileName || task.kind}</span>
              </div>
              {canCancel ? (
                <button
                  type="button"
                  onClick={() => onCancelTask(task.taskId)}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  {t('transfer.cancel')}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={t('nav.close')}
                  onClick={() => onDismissTask(task.taskId)}
                  className="shrink-0 text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="truncate">{statusText(task)}</span>
              <span className="shrink-0">{task.progress}%</span>
            </div>

            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-all duration-150 ${
                  task.state === 'failed'
                    ? 'bg-rose-500'
                    : task.state === 'completed'
                      ? 'bg-emerald-500'
                      : task.state === 'canceled'
                        ? 'bg-slate-500'
                        : 'bg-blue-500'
                }`}
                style={{ width: `${Math.max(4, Math.min(100, task.progress))}%` }}
              />
            </div>
          </div>
        )
      })}

      {screenshotNotice && (
        <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-900/95 px-3 py-2 text-xs text-slate-100 shadow-xl backdrop-blur">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            {screenshotNotice.copiedToClipboard
              ? t('mirror.screenshotCopied')
              : t('mirror.screenshotSaved')}
          </span>
          {screenshotNotice.savedPath && (
            <button
              type="button"
              onClick={() => onOpenFolder(screenshotNotice.savedPath!)}
              className="ml-1 flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-blue-300 hover:bg-slate-700"
            >
              <FolderOpen className="h-3 w-3" />
              {t('mirror.openFolder')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
