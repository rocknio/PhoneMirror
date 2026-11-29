import React from 'react'
import { AlertCircle, MonitorPlay, Smartphone, Usb, Wifi, WifiOff } from 'lucide-react'
import { formatDeviceDisplayName, getDeviceBrand, getDeviceModelText } from '../../shared/device-display'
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
  onSwitchWifi: (device: Device) => void
  onDisconnectWifi: (device: Device) => void
  onPresetChange: (deviceKey: string, preset: PresetId) => void
  onShowUnauthorizedGuide: () => void
}

export const DeviceCard: React.FC<DeviceCardProps> = ({
  locale,
  device,
  pref,
  busy,
  onMirror,
  onSwitchWifi,
  onDisconnectWifi,
  onPresetChange,
  onShowUnauthorizedGuide
}) => {
  const t = (key: I18nKey) => translate(locale, key)
  const isReady = device.state === 'device'
  const isUnauth = device.state === 'unauthorized'
  const connTypes = device.connectionTypes && device.connectionTypes.length > 0 ? device.connectionTypes : [device.connectionType]
  const hasUsb = connTypes.includes('usb')
  const hasWifi = connTypes.includes('wifi')
  const isWifi = device.connectionType === 'wifi'
  const displayName = formatDeviceDisplayName(device, pref.alias)
  const brandLabel = getDeviceBrand(device)
  const modelLabel = getDeviceModelText(device)

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md dark:border-slate-800 dark:bg-slate-900/90">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400">
            <Smartphone className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold">{displayName}</h3>
              {hasUsb && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                  <Usb className="h-3 w-3" />
                  USB
                </span>
              )}
              {hasWifi && (
                <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950/60 dark:text-violet-300">
                  <Wifi className="h-3 w-3" />
                  Wi-Fi
                </span>
              )}
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  isReady
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : isUnauth
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                      : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {isReady
                  ? t('devices.state.device')
                  : isUnauth
                    ? t('devices.state.unauthorized')
                    : t('devices.state.offline')}
              </span>
            </div>

            {(brandLabel || modelLabel) && (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600 dark:text-slate-300">
                {brandLabel && (
                  <span>
                    <span className="text-slate-400 dark:text-slate-500">{t('devices.brand')}: </span>
                    {brandLabel}
                  </span>
                )}
                {modelLabel && (
                  <span>
                    <span className="text-slate-400 dark:text-slate-500">{t('devices.model')}: </span>
                    {modelLabel}
                  </span>
                )}
              </div>
            )}

            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
              <span>{device.serial}</span>
              {device.androidVersion && <span>Android {device.androidVersion}</span>}
              {device.width && device.height ? (
                <span>
                  {device.width}×{device.height}
                </span>
              ) : null}
            </div>

            {isReady && !device.supported && (
              <div className="mt-1.5 flex items-center gap-1 text-xs text-rose-500">
                <AlertCircle className="h-3.5 w-3.5" />
                <span>{t('devices.unsupported')}</span>
              </div>
            )}
            {isReady && device.supported && !device.audioSupported && (
              <div className="mt-1.5 text-xs text-amber-600 dark:text-amber-400">
                {t('devices.audioAndroid10')}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isUnauth ? (
            <button
              type="button"
              onClick={onShowUnauthorizedGuide}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-600"
            >
              {t('devices.viewGuide')}
            </button>
          ) : (
            <>
              {isReady && !hasWifi && !isWifi && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSwitchWifi(device)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  {t('devices.switchWifi')}
                </button>
              )}
              {hasWifi && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onDisconnectWifi(device)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <WifiOff className="h-3.5 w-3.5" />
                  {t('devices.disconnectWifi')}
                </button>
              )}
              <button
                type="button"
                disabled={!isReady || !device.supported || busy}
                onClick={() => onMirror(device)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <MonitorPlay className="h-3.5 w-3.5" />
                {t('devices.mirror')}
              </button>
            </>
          )}
        </div>
      </div>

      {isReady && device.supported && (
        <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
          <span className="text-xs text-slate-500 dark:text-slate-400">{t('devices.preset')}</span>
          <select
            value={pref.preset}
            onChange={(e) => onPresetChange(device.deviceKey, e.target.value as PresetId)}
            className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {PRESET_ORDER.map((pid) => (
              <option key={pid} value={pid}>
                {t(`preset.${pid}` as I18nKey)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  )
}
