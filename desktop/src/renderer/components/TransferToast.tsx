import React from 'react'
import { CheckCircle2, FolderOpen, Slash, X, XCircle } from 'lucide-react'
import type { ScreenshotResult, TransferTask } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatFriendlyError } from '../utils/error-copy'

interface TransferToastProps {
  locale: LocaleCode
  tasks: TransferTask[]
  screenshotNotice: ScreenshotResult | null
  position?: 'top' | 'bottom'
  onCancelTask: (taskId: string) => void
  onDismissTask: (taskId: string) => void
  onOpenFolder: (filePath: string) => void
}

export const TransferToast: React.FC<TransferToastProps> = ({
  locale,
  tasks,
  screenshotNotice,
  position = 'bottom',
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
        return task.errorMessage ? formatFriendlyError(task.errorMessage, locale) : t('transfer.failed')
      case 'pending':
        return t('transfer.pending')
      default:
        if (task.stage === 'downloading') return t('transfer.downloading')
        if (task.stage === 'installing') return t('transfer.installing')
        if (task.stage === 'scanning_media') return t('transfer.scanning')
        return t('transfer.uploading')
    }
  }

  const posClass = position === 'top' ? 'top-9 items-center' : 'bottom-3 items-center'

  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed inset-x-3 z-40 flex flex-col gap-2 ${posClass}`}
    >
      {tasks.map((task) => {
        const canCancel = task.state === 'running' || task.state === 'pending'
        const isFailed = task.state === 'failed'
        return (
          <div
            key={task.taskId}
            role={isFailed ? 'alert' : 'status'}
            className="pointer-events-auto w-full max-w-xs rounded-xl border border-pm-border bg-pm-surface/95 px-3 py-2.5 text-xs text-pm-text shadow-xl backdrop-blur"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 font-medium">
                {task.state === 'completed' && (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
                )}
                {isFailed && <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" aria-hidden="true" />}
                {task.state === 'canceled' && (
                  <Slash className="h-3.5 w-3.5 shrink-0 text-pm-text-muted" aria-hidden="true" />
                )}
                <span className="truncate">{task.fileName || task.kind}</span>
              </div>
              {canCancel ? (
                <button
                  type="button"
                  onClick={() => onCancelTask(task.taskId)}
                  className="pm-focus-ring shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text"
                >
                  {t('transfer.cancel')}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={t('nav.dismiss')}
                  onClick={() => onDismissTask(task.taskId)}
                  className="pm-focus-ring shrink-0 rounded-md p-1 text-pm-text-muted hover:bg-pm-muted hover:text-pm-text"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="mt-1.5 flex items-start justify-between gap-2 text-[11px] text-pm-text-muted">
              <span className={isFailed ? 'select-text line-clamp-2 leading-snug text-rose-600 dark:text-rose-300' : 'truncate'}>
                {statusText(task)}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {task.state === 'completed' && task.kind === 'file_pull' && task.savedPaths?.[0] && (
                  <button
                    type="button"
                    onClick={() => onOpenFolder(task.savedPaths![0])}
                    className="pm-focus-ring inline-flex items-center gap-1 rounded-md bg-pm-muted px-1.5 py-0.5 text-[11px] font-medium text-pm-accent hover:bg-pm-border"
                  >
                    <FolderOpen className="h-3 w-3" aria-hidden="true" />
                    {t('mirror.openFolder')}
                  </button>
                )}
                <span className="tabular-nums">{task.progress}%</span>
              </div>
            </div>

            <div
              role="progressbar"
              aria-valuenow={task.progress}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-pm-muted"
            >
              <div
                className={`h-full transition-all duration-150 ${
                  isFailed
                    ? 'bg-rose-500'
                    : task.state === 'completed'
                      ? 'bg-emerald-500'
                      : task.state === 'canceled'
                        ? 'bg-slate-400 dark:bg-slate-500'
                        : 'bg-pm-accent'
                }`}
                style={{ width: `${Math.max(4, Math.min(100, task.progress))}%` }}
              />
            </div>
          </div>
        )
      })}

      {screenshotNotice && (
        <div
          role="status"
          className="pointer-events-auto flex items-center gap-2 rounded-xl border border-pm-border bg-pm-surface/95 px-3 py-2 text-xs text-pm-text shadow-xl backdrop-blur"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
          <span>
            {screenshotNotice.copiedToClipboard
              ? t('mirror.screenshotCopied')
              : t('mirror.screenshotSaved')}
          </span>
          {screenshotNotice.savedPath && (
            <button
              type="button"
              onClick={() => onOpenFolder(screenshotNotice.savedPath!)}
              className="pm-focus-ring ml-1 inline-flex items-center gap-1 rounded-md bg-pm-muted px-2 py-0.5 text-[11px] font-medium text-pm-accent hover:bg-pm-border"
            >
              <FolderOpen className="h-3 w-3" aria-hidden="true" />
              {t('mirror.openFolder')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
