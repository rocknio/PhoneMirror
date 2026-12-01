import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, Loader2, QrCode, RefreshCw, Wifi, X } from 'lucide-react'
import QRCode from 'qrcode'
import type { QRPairSession } from '../../shared/types'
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
  onQRPaired?: () => void
}

const HOST_PORT_RE = /^[^:\s]+:\d{1,5}$/

export const WirelessPairModal: React.FC<WirelessPairModalProps> = ({
  locale,
  open,
  initialPairAddress,
  onClose,
  onPair,
  onConnect,
  onQRPaired
}) => {
  const [tab, setTab] = useState<'qr' | 'pair' | 'direct'>('qr')
  const [pairAddress, setPairAddress] = useState('')
  const [pairCode, setPairCode] = useState('')
  const [connectAddress, setConnectAddress] = useState('')
  const [directAddress, setDirectAddress] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // QR Pairing state
  const [qrSession, setQrSession] = useState<QRPairSession | null>(null)
  const [qrDataUrl, setQrDataUrl] = useState<string>('')
  const [qrLoading, setQrLoading] = useState(false)
  const qrSessionRef = useRef<string | null>(null)
  const closeAfterQrTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const idPrefix = useId()
  const dialogRef = useAccessibleDialog(open, onClose)

  const stopQRSession = useCallback(() => {
    if (closeAfterQrTimer.current) {
      clearTimeout(closeAfterQrTimer.current)
      closeAfterQrTimer.current = null
    }
    const id = qrSessionRef.current
    qrSessionRef.current = null
    if (id) {
      void window.phoneMirror.cancelQRPair(id).catch(() => {})
    }
  }, [])

  const startFreshQR = useCallback(async () => {
    stopQRSession()
    setError(null)
    setQrLoading(true)
    try {
      const sess = await window.phoneMirror.startQRPair()
      qrSessionRef.current = sess.id
      setQrSession(sess)
      const dataUrl = await QRCode.toDataURL(sess.qrPayload, {
        width: 204,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' }
      })
      setQrDataUrl(dataUrl)
    } catch (err) {
      setError(formatFriendlyError((err as Error).message, locale))
    } finally {
      setQrLoading(false)
    }
  }, [locale, stopQRSession])

  useEffect(() => {
    if (open) {
      setError(null)
      if (initialPairAddress) {
        setTab('pair')
        setPairAddress(initialPairAddress)
      } else {
        setTab('qr')
      }
    } else {
      stopQRSession()
      setQrSession(null)
      setQrDataUrl('')
      setPairCode('')
      setError(null)
    }
  }, [open, initialPairAddress, stopQRSession])

  // Start/cancel QR session when switching tabs while modal is open
  useEffect(() => {
    if (!open) return
    if (tab === 'qr') {
      void startFreshQR()
      return () => {
        stopQRSession()
      }
    }
    stopQRSession()
    return undefined
  }, [open, tab, startFreshQR, stopQRSession])

  // Poll QR pairing status every 900ms while waiting/pairing
  useEffect(() => {
    if (!open || tab !== 'qr' || !qrSession) return
    if (qrSession.state !== 'waiting' && qrSession.state !== 'pairing') return
    const id = qrSession.id
    const timer = setInterval(async () => {
      try {
        const next = await window.phoneMirror.getQRPairStatus(id)
        setQrSession(next)
        if (next.state === 'paired') {
          clearInterval(timer)
          qrSessionRef.current = null
          onQRPaired?.()
          closeAfterQrTimer.current = setTimeout(() => {
            onClose()
          }, 1100)
        } else if (next.state === 'failed') {
          clearInterval(timer)
          setError(formatFriendlyError(next.error || 'QR pairing failed', locale))
        }
      } catch {
        // ignore transient poll errors
      }
    }, 900)
    return () => clearInterval(timer)
  }, [open, tab, qrSession, locale, onClose, onQRPaired])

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
    } else if (tab === 'direct') {
      const dAddr = directAddress.trim()
      if (!dAddr) {
        setError(t('wireless.validationAddress'))
        return
      }
    } else {
      return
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
          className="mt-4 grid grid-cols-3 gap-1 rounded-xl bg-pm-muted p-1 text-xs font-medium"
        >
          {(
            [
              ['qr', 'wireless.tabQr'],
              ['pair', 'wireless.tabPair'],
              ['direct', 'wireless.tabDirect']
            ] as const
          ).map(([key, labelKey]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => {
                setTab(key)
                setError(null)
              }}
              className={`pm-focus-ring rounded-lg py-1.5 transition ${
                tab === key
                  ? 'bg-pm-surface text-pm-text shadow-sm'
                  : 'text-pm-text-secondary hover:text-pm-text'
              }`}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        {tab === 'qr' ? (
          <div className="mt-4 flex flex-col items-center text-center">
            <p className="text-xs leading-relaxed text-pm-text-muted">{t('wireless.qrHint')}</p>

            <div className="mt-4 flex h-[220px] w-[220px] items-center justify-center rounded-2xl border border-pm-border bg-white p-2 shadow-inner">
              {qrLoading ? (
                <Loader2 className="h-6 w-6 animate-spin text-blue-600" aria-hidden="true" />
              ) : qrSession?.state === 'paired' ? (
                <div className="flex flex-col items-center gap-2 text-emerald-600">
                  <CheckCircle2 className="h-10 w-10" aria-hidden="true" />
                  <span className="text-xs font-semibold">{t('wireless.qrSuccess')}</span>
                </div>
              ) : qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="Android Wireless ADB Pairing QR Code"
                  className="h-[204px] w-[204px] rounded-lg"
                />
              ) : (
                <QrCode className="h-10 w-10 text-slate-400" aria-hidden="true" />
              )}
            </div>

            <div role="status" aria-live="polite" className="mt-3 flex items-center gap-1.5 text-xs text-pm-text-secondary">
              {qrSession?.state === 'pairing' ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-pm-accent" aria-hidden="true" />
                  <span>{t('wireless.qrPairing')}</span>
                </>
              ) : qrSession?.state === 'paired' ? (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  {t('wireless.qrSuccess')}
                </span>
              ) : (
                <>
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-pm-accent" aria-hidden="true" />
                  <span>{t('wireless.qrWaiting')}</span>
                </>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="select-text mt-3 w-full rounded-lg border border-rose-300/70 bg-rose-50 px-3 py-2 text-left text-xs leading-relaxed text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
              >
                {error}
              </div>
            )}

            <div className="mt-4 flex w-full items-center justify-between pt-1">
              <button
                type="button"
                disabled={qrLoading}
                onClick={() => void startFreshQR()}
                className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-3 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted active:scale-[0.98] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${qrLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                {t('wireless.qrRefresh')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="pm-focus-ring rounded-lg border border-pm-border px-3.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted active:scale-[0.98]"
              >
                {t('wireless.cancel')}
              </button>
            </div>
          </div>
        ) : (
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
        )}
      </div>
    </div>
  )
}
