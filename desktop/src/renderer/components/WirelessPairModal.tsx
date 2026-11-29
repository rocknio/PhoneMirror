import React, { useEffect, useState } from 'react'
import { Wifi, X } from 'lucide-react'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

interface WirelessPairModalProps {
  locale: LocaleCode
  open: boolean
  initialPairAddress?: string
  onClose: () => void
  onPair: (pairAddr: string, code: string, connectAddr?: string) => Promise<void>
  onConnect: (address: string) => Promise<void>
}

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

  useEffect(() => {
    if (open) {
      setError(null)
      if (initialPairAddress) {
        setTab('pair')
        setPairAddress(initialPairAddress)
      }
    }
  }, [open, initialPairAddress])

  if (!open) return null
  const t = (key: I18nKey) => translate(locale, key)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      if (tab === 'pair') {
        await onPair(pairAddress.trim(), pairCode.trim(), connectAddress.trim() || undefined)
      } else {
        await onConnect(directAddress.trim())
      }
      onClose()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-blue-500" />
            <h3 className="text-base font-semibold">{t('wireless.title')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-xs font-medium dark:bg-slate-800">
          <button
            type="button"
            onClick={() => setTab('pair')}
            className={`rounded-md py-1.5 transition ${
              tab === 'pair'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                : 'text-slate-500'
            }`}
          >
            {t('wireless.tabPair')}
          </button>
          <button
            type="button"
            onClick={() => setTab('direct')}
            className={`rounded-md py-1.5 transition ${
              tab === 'direct'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                : 'text-slate-500'
            }`}
          >
            {t('wireless.tabDirect')}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {tab === 'pair' ? (
            <>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('wireless.pairHint')}</p>
              <div>
                <label className="mb-1 block text-xs font-medium">{t('wireless.pairAddress')}</label>
                <input
                  required
                  value={pairAddress}
                  onChange={(e) => setPairAddress(e.target.value)}
                  placeholder="192.168.1.20:37421"
                  className="w-full rounded-lg border border-slate-200 bg-transparent px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">{t('wireless.pairCode')}</label>
                <input
                  required
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  placeholder="123456"
                  maxLength={8}
                  className="w-full rounded-lg border border-slate-200 bg-transparent px-3 py-1.5 text-sm tracking-widest focus:border-blue-500 focus:outline-none dark:border-slate-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">{t('wireless.connectAddress')}</label>
                <input
                  value={connectAddress}
                  onChange={(e) => setConnectAddress(e.target.value)}
                  placeholder="192.168.1.20:41235"
                  className="w-full rounded-lg border border-slate-200 bg-transparent px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium">{t('wireless.directAddress')}</label>
              <input
                required
                value={directAddress}
                onChange={(e) => setDirectAddress(e.target.value)}
                placeholder="192.168.1.20:5555"
                className="w-full rounded-lg border border-slate-200 bg-transparent px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none dark:border-slate-700"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {t('wireless.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {tab === 'pair' ? t('wireless.submitPair') : t('wireless.submitConnect')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
