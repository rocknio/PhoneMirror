import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  FolderOpen,
  Loader2,
  MonitorPlay,
  Pencil,
  Smartphone,
  Usb,
  Wifi,
  WifiOff,
  X
} from 'lucide-react'
import { formatDeviceDisplayName, getDeviceBrand } from '../../shared/device-display'
import { PRESET_ORDER } from '../../shared/presets'
import type { Device, DevicePreference, PresetId } from '../../shared/types'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'

interface DeviceCardProps {
  locale: LocaleCode
  device: Device
  pref: DevicePreference
  busy: boolean
  onMirror: (device: Device) => void
  onOpenFiles: (device: Device) => void
  onSwitchWifi: (device: Device) => void
  onDisconnectWifi: (device: Device) => void
  onPresetChange: (deviceKey: string, preset: PresetId) => void
  onAliasChange: (deviceKey: string, alias: string) => void
  onShowUnauthorizedGuide: () => void
}

export const DeviceCard: React.FC<DeviceCardProps> = ({
  locale,
  device,
  pref,
  busy,
  onMirror,
  onOpenFiles,
  onSwitchWifi,
  onDisconnectWifi,
  onPresetChange,
  onAliasChange,
  onShowUnauthorizedGuide
}) => {
  const [editingAlias, setEditingAlias] = useState(false)
  const [aliasDraft, setAliasDraft] = useState(pref.alias)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setAliasDraft(pref.alias)
  }, [pref.alias])

  useEffect(() => {
    return () => {
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
    }
  }, [])

  const t = (key: I18nKey) => translate(locale, key)
  const isReady = device.state === 'device'
  const isUnauth = device.state === 'unauthorized'
  const connTypes =
    device.connectionTypes && device.connectionTypes.length > 0
      ? device.connectionTypes
      : [device.connectionType]
  const hasUsb = connTypes.includes('usb')
  const hasWifi = connTypes.includes('wifi')
  const isWifi = device.connectionType === 'wifi'
  const displayName = formatDeviceDisplayName(device, pref.alias)
  const brandLabel = getDeviceBrand(device)

  const saveAlias = () => {
    setEditingAlias(false)
    const trimmed = aliasDraft.trim()
    if (trimmed !== pref.alias) {
      onAliasChange(device.deviceKey, trimmed)
    }
  }

  const handleDisconnectClick = () => {
    if (!confirmDisconnect) {
      setConfirmDisconnect(true)
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
      confirmTimer.current = setTimeout(() => {
        confirmTimer.current = null
        setConfirmDisconnect(false)
      }, 3000)
      return
    }
    if (confirmTimer.current) {
      clearTimeout(confirmTimer.current)
      confirmTimer.current = null
    }
    setConfirmDisconnect(false)
    onDisconnectWifi(device)
  }

  return (
    <div className="rounded-xl border border-pm-border bg-pm-surface p-4 transition-colors hover:border-pm-border-strong">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-pm-muted text-pm-accent">
            <Smartphone className="h-5 w-5" aria-hidden="true" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {editingAlias ? (
                <div className="flex items-center gap-1">
                  <input
                    autoFocus
                    value={aliasDraft}
                    onChange={(e) => setAliasDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveAlias()
                      if (e.key === 'Escape') {
                        setAliasDraft(pref.alias)
                        setEditingAlias(false)
                      }
                    }}
                    placeholder={t('devices.aliasPlaceholder')}
                    aria-label={t('devices.editAlias')}
                    className="pm-focus-ring w-48 rounded-md border border-pm-accent bg-pm-bg px-2 py-0.5 text-xs text-pm-text"
                  />
                  <button
                    type="button"
                    aria-label={t('settings.save')}
                    onClick={saveAlias}
                    className="pm-focus-ring rounded p-1 text-emerald-500 hover:bg-pm-muted"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('wireless.cancel')}
                    onClick={() => {
                      setAliasDraft(pref.alias)
                      setEditingAlias(false)
                    }}
                    className="pm-focus-ring rounded p-1 text-pm-text-muted hover:bg-pm-muted"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="group/title flex min-w-0 items-center gap-1">
                  <h3 className="truncate text-sm font-semibold text-pm-text">{displayName}</h3>
                  <button
                    type="button"
                    aria-label={t('devices.editAlias')}
                    title={t('devices.editAlias')}
                    onClick={() => setEditingAlias(true)}
                    className="pm-focus-ring rounded p-1 text-pm-text-muted opacity-0 transition-opacity hover:bg-pm-muted hover:text-pm-text focus-visible:opacity-100 group-hover/title:opacity-100"
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              )}

              {hasUsb && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                  <Usb className="h-3 w-3" aria-hidden="true" />
                  USB
                </span>
              )}
              {hasWifi && (
                <span className="inline-flex items-center gap-1 rounded-full bg-violet-500/15 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:text-violet-300">
                  <Wifi className="h-3 w-3" aria-hidden="true" />
                  Wi-Fi
                </span>
              )}
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  isReady
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : isUnauth
                      ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                      : 'bg-pm-muted text-pm-text-muted'
                }`}
              >
                {isReady
                  ? t('devices.state.device')
                  : isUnauth
                    ? t('devices.state.unauthorized')
                    : t('devices.state.offline')}
              </span>
            </div>

            {/* Single compact non-redundant spec row (brand + hardware serial + OS + resolution) */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-pm-text-muted">
              {brandLabel && (
                <span className="font-medium text-pm-text-secondary">
                  {t('devices.brand')} {brandLabel}
                </span>
              )}
              {pref.alias && (device.marketName || device.model) && (
                <span className="text-pm-text-secondary">
                  {device.marketName || device.model}
                </span>
              )}
              <span className="select-text font-mono text-[11px]">{device.serial}</span>
              {device.androidVersion && <span>Android {device.androidVersion}</span>}
              {device.width && device.height ? (
                <span className="tabular-nums">
                  {device.width}×{device.height}
                </span>
              ) : null}
            </div>

            {isReady && !device.supported && (
              <div className="mt-1.5 flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('devices.unsupported')}</span>
              </div>
            )}
            {isReady && device.supported && !device.audioSupported && (
              <div className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">
                {t('devices.audioAndroid10')}
              </div>
            )}
          </div>
        </div>

        {/* Action cluster */}
        <div className="flex shrink-0 items-center gap-2">
          {isUnauth ? (
            <button
              type="button"
              onClick={onShowUnauthorizedGuide}
              className="pm-focus-ring rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300 active:scale-[0.98]"
            >
              {t('devices.viewGuide')}
            </button>
          ) : (
            <>
              {isReady && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenFiles(device)}
                  className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-[0.98] disabled:opacity-50"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('devices.files')}
                </button>
              )}
              {isReady && !hasWifi && !isWifi && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSwitchWifi(device)}
                  className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-[0.98] disabled:opacity-50"
                >
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('devices.switchWifi')}
                </button>
              )}
              {hasWifi && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisconnectClick}
                  className={`pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium active:scale-[0.98] disabled:opacity-50 ${
                    confirmDisconnect
                      ? 'border-rose-500 bg-rose-500/15 text-rose-600 dark:text-rose-300'
                      : 'border-pm-border text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text'
                  }`}
                >
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                  {confirmDisconnect ? t('devices.disconnectConfirm') : t('devices.disconnectWifi')}
                </button>
              )}
              <button
                type="button"
                disabled={!isReady || !device.supported || busy}
                onClick={() => onMirror(device)}
                className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <MonitorPlay className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {t('devices.mirror')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Compact 3-segment quality selector (replaces wide native select bar) */}
      {isReady && device.supported && (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-pm-border pt-2.5">
          <span className="text-xs text-pm-text-muted">{t('devices.preset')}</span>
          <div
            role="radiogroup"
            aria-label={t('devices.preset')}
            className="inline-flex items-center gap-0.5 rounded-lg bg-pm-muted p-0.5"
          >
            {PRESET_ORDER.map((pid) => {
              const active = pref.preset === pid
              return (
                <button
                  key={pid}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  title={t(`preset.${pid}` as I18nKey)}
                  onClick={() => onPresetChange(device.deviceKey, pid)}
                  className={`pm-focus-ring rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-pm-surface text-pm-text shadow-sm'
                      : 'text-pm-text-secondary hover:text-pm-text'
                  }`}
                >
                  {t(`preset.short.${pid}` as I18nKey)}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
