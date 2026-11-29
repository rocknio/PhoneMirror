import React, { useEffect, useId, useState } from 'react'
import { Loader2, Wifi, X } from 'lucide-react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { formatFriendlyError } from '../utils/error-copy'
import { useAccessibleDialog } from './useDialog'

interface WirelessPairModalProps {
  locale: LocaleCode
  open: boolean
  initialPairAddress?: string
  onClose: () => void
  onPair: (pairAddr: string, code: string, connectAddr?: string) => Promise<void>
  onConnect: (address: string) => Promise<void>
}

const HOST_PORT_RE = /^[^:\s]+:\d{1,5}$/

export const WirelessPairModal: React.FC<WirelessPairModalProps> = ({
  locale,
  open,
  initialPairAddress,
  onClose,
  onPair,
  onConnect
}) => {
  const [tab, setTab] = useState<'pair' | 'direct'>('pair')
  const [pairAddress, setPairAddress] = useState('')
  const [pairCode, setPairCode] = useState('')
  const [connectAddress, setConnectAddress] = useState('')
  const [directAddress, setDirectAddress] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const idPrefix = useId()
  const dialogRef = useAccessibleDialog(open, onClose)

  useEffect(() => {
    if (open) {
      setError(null)
      if (initialPairAddress) {
        setTab('pair')
        setPairAddress(initialPairAddress)
      }
    } else {
      // Clear stale transient form state when modal closes so next open starts clean
      setPairCode('')
      setError(null)
    }
  }, [open, initialPairAddress])

  if (!open) return null
  const t = (key: I18nKey) => translate(locale, key)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (tab === 'pair') {
      const pAddr = pairAddress.trim()
      const pCode = pairCode.trim()
      const cAddr = connectAddress.trim()
      if (!HOST_PORT_RE.test(pAddr)) {
        setError(t('wireless.validationAddress'))
        return
      }
      if (!/^\d{6}$/.test(pCode)) {
        setError(t('wireless.validationCode'))
        return
      }
      if (cAddr && !HOST_PORT_RE.test(cAddr)) {
        setError(t('wireless.validationAddress'))
        return
      }
    } else {
      const dAddr = directAddress.trim()
      if (!dAddr) {
        setError(t('wireless.validationAddress'))
        return
      }
    }

    setSubmitting(true)
    try {
      if (tab === 'pair') {
        await onPair(pairAddress.trim(), pairCode.trim(), connectAddress.trim() || undefined)
      } else {
        await onConnect(directAddress.trim())
      }
      onClose()
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setSubmitting(false)
    }
  }

  const inputClass =
    'pm-focus-ring w-full rounded-lg border border-pm-border bg-pm-bg/70 px-3 py-2 text-xs text-pm-text placeholder:text-pm-text-muted/70'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
        tabIndex={-1}
        className="w-full max-w-md rounded-2xl border border-pm-border bg-pm-surface p-5 text-pm-text shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-pm-accent" aria-hidden="true" />
            <h3 id={`${idPrefix}-title`} className="text-sm font-semibold">
              {t('wireless.title')}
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

        <div
          role="tablist"
          aria-label={t('wireless.title')}
          className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-pm-muted p-1 text-xs font-medium"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'pair'}
            onClick={() => {
              setTab('pair')
              setError(null)
            }}
            className={`pm-focus-ring rounded-lg py-1.5 transition ${
              tab === 'pair'
                ? 'bg-pm-surface text-pm-text shadow-sm'
                : 'text-pm-text-secondary hover:text-pm-text'
            }`}
          >
            {t('wireless.tabPair')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'direct'}
            onClick={() => {
              setTab('direct')
              setError(null)
            }}
            className={`pm-focus-ring rounded-lg py-1.5 transition ${
              tab === 'direct'
                ? 'bg-pm-surface text-pm-text shadow-sm'
                : 'text-pm-text-secondary hover:text-pm-text'
            }`}
          >
            {t('wireless.tabDirect')}
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-3">
          {tab === 'pair' ? (
            <>
              <p className="text-xs leading-relaxed text-pm-text-muted">{t('wireless.pairHint')}</p>
              <div>
                <label htmlFor={`${idPrefix}-pair-addr`} className="mb-1 block text-xs font-medium text-pm-text-secondary">
                  {t('wireless.pairAddress')}
                </label>
                <input
                  id={`${idPrefix}-pair-addr`}
                  required
                  value={pairAddress}
                  onChange={(e) => setPairAddress(e.target.value)}
                  placeholder="192.168.1.20:37421"
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor={`${idPrefix}-pair-code`} className="mb-1 block text-xs font-medium text-pm-text-secondary">
                  {t('wireless.pairCode')}
                </label>
                <input
                  id={`${idPrefix}-pair-code`}
                  required
                  inputMode="numeric"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  maxLength={6}
                  className={`${inputClass} font-mono tracking-[0.25em]`}
                />
              </div>
              <div>
                <label htmlFor={`${idPrefix}-conn-addr`} className="mb-1 block text-xs font-medium text-pm-text-secondary">
                  {t('wireless.connectAddress')}
                </label>
                <input
                  id={`${idPrefix}-conn-addr`}
                  value={connectAddress}
                  onChange={(e) => setConnectAddress(e.target.value)}
                  placeholder="192.168.1.20:41235"
                  className={inputClass}
                />
              </div>
            </>
          ) : (
            <div>
              <label htmlFor={`${idPrefix}-direct-addr`} className="mb-1 block text-xs font-medium text-pm-text-secondary">
                {t('wireless.directAddress')}
              </label>
              <input
                id={`${idPrefix}-direct-addr`}
                required
                value={directAddress}
                onChange={(e) => setDirectAddress(e.target.value)}
                placeholder="192.168.1.20:5555"
                className={inputClass}
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="select-text rounded-lg border border-rose-300/70 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
            >
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="pm-focus-ring rounded-lg border border-pm-border px-3.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted active:scale-[0.98]"
            >
              {t('wireless.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-4 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {tab === 'pair' ? t('wireless.submitPair') : t('wireless.submitConnect')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
