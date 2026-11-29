import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Radio, RefreshCw, Settings, Smartphone, Wifi, X } from 'lucide-react'
import type {
  AppConfig,
  DaemonStatus,
  Device,
  GeneralConfig,
  MdnsDevice,
  PresetId
} from '../../shared/types'
import { DeviceCard } from '../components/DeviceCard'
import { RomPermissionGuide } from '../components/RomPermissionGuide'
import { SettingsDrawer } from '../components/SettingsDrawer'
import { WirelessPairModal } from '../components/WirelessPairModal'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { detectHevcHardwareSupport } from '../media/video-decoder'

interface DashboardProps {
  locale: LocaleCode
  platform: NodeJS.Platform
  config: AppConfig
  onUpdateGeneral: (patch: Partial<GeneralConfig>) => Promise<void>
}

export const Dashboard: React.FC<DashboardProps> = ({
  locale,
  platform,
  config,
  onUpdateGeneral
}) => {
  const [connected, setConnected] = useState<Device[]>([])
  const [discovered, setDiscovered] = useState<MdnsDevice[]>([])
  const [adbStatus, setAdbStatus] = useState<DaemonStatus | null>(null)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [pairModalOpen, setPairModalOpen] = useState(false)
  const [initialPairAddr, setInitialPairAddr] = useState<string | undefined>(undefined)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [unauthGuideOpen, setUnauthGuideOpen] = useState(false)

  const hevcPromiseRef = useRef<Promise<boolean> | null>(null)
  const mountedRef = useRef(true)

  const t = (key: I18nKey) => translate(locale, key)

  const setKeyBusy = useCallback((key: string, busy: boolean) => {
    if (!mountedRef.current) return
    setBusyKeys((prev) => {
      const next = new Set(prev)
      if (busy) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [devs, st] = await Promise.all([
        window.phoneMirror.listDevices(),
        window.phoneMirror.getAdbStatus()
      ])
      if (!mountedRef.current) return
      setConnected(devs.connected)
      setDiscovered(devs.discovered)
      setAdbStatus(st)
      setErrorBanner(null)
    } catch (err) {
      if (!mountedRef.current) return
      const msg = (err as Error).message || ''
      // Ignore transient startup race before Go Core emits core:status ready
      if (msg.includes('Go Core service is not running')) return
      setErrorBanner(msg)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    hevcPromiseRef.current = detectHevcHardwareSupport()
    void refresh()
    const unsubDevices = window.phoneMirror.onDevicesUpdated((data) => {
      setConnected(data.connected ?? [])
      setDiscovered(data.discovered ?? [])
    })
    const unsubCore = window.phoneMirror.onCoreStatus((st) => {
      if (st.ready) {
        void refresh()
      } else if (st.error) {
        setErrorBanner(st.error)
      }
    })
    return () => {
      mountedRef.current = false
      unsubDevices()
      unsubCore()
    }
  }, [refresh])

  const handleUpdateGeneral = async (patch: Partial<GeneralConfig>) => {
    await onUpdateGeneral(patch)
    if (patch.customAdbPath !== undefined) {
      await refresh()
    }
  }

  const getDevicePref = (deviceKey: string) =>
    config.devices[deviceKey] ?? {
      alias: '',
      preset: 'balanced' as PresetId,
      audioEnabled: true,
      volume: 1,
      muted: false,
      screenOffOnMirror: false,
      stayAwake: true,
      clipboardSync: true,
      inputMode: 'hybrid' as const,
      alwaysOnTop: false,
      toolbarPinned: false
    }

  const handleMirror = async (device: Device) => {
    setKeyBusy(device.serial, true)
    setErrorBanner(null)
    try {
      const hevcSupported = await (hevcPromiseRef.current ?? detectHevcHardwareSupport())
      await window.phoneMirror.openMirror(device.serial, hevcSupported)
    } catch (err) {
      if (mountedRef.current) setErrorBanner((err as Error).message)
    } finally {
      setKeyBusy(device.serial, false)
    }
  }

  const handleSwitchWifi = async (device: Device) => {
    setKeyBusy(device.serial, true)
    setErrorBanner(null)
    try {
      await window.phoneMirror.enableWireless(device.serial)
      await refresh()
    } catch (err) {
      if (mountedRef.current) setErrorBanner((err as Error).message)
    } finally {
      setKeyBusy(device.serial, false)
    }
  }

  const handleDisconnectWifi = async (device: Device) => {
    setKeyBusy(device.serial, true)
    setErrorBanner(null)
    try {
      const targets =
        device.wirelessSerials && device.wirelessSerials.length > 0
          ? device.wirelessSerials
          : [device.serial]
      let lastErr: Error | null = null
      let succeeded = 0
      for (const addr of targets) {
        try {
          await window.phoneMirror.disconnectWireless(addr)
          succeeded++
        } catch (err) {
          lastErr = err as Error
        }
      }
      if (succeeded === 0 && lastErr) {
        throw lastErr
      }
      await refresh()
    } catch (err) {
      if (mountedRef.current) setErrorBanner((err as Error).message)
    } finally {
      setKeyBusy(device.serial, false)
    }
  }

  const handlePresetChange = async (deviceKey: string, preset: PresetId) => {
    await window.phoneMirror.updateDevicePref(deviceKey, { preset })
  }

  const adbSourceLabel = (): string => {
    const src = adbStatus?.source
    if (src === 'existing') return t('adb.source.existing')
    if (src === 'system') return t('adb.source.system')
    if (src === 'bundled') return t('adb.source.bundled')
    if (src === 'custom') return t('adb.source.custom')
    return ''
  }

  return (
    <div className="flex h-full flex-col">
      <header
        className={`pm-drag-region flex items-center justify-between border-b border-slate-200 bg-white/80 px-5 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-900/80 ${
          platform === 'darwin' ? 'pl-20' : ''
        }`}
      >
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-base font-bold tracking-tight">{t('app.name')}</h1>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                adbStatus?.connected
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  adbStatus?.connected ? 'bg-emerald-500' : 'bg-rose-500'
                }`}
              />
              {adbStatus?.connected ? t('adb.connected') : t('adb.disconnected')}
              {adbStatus?.connected && adbSourceLabel() ? ` · ${adbSourceLabel()}` : ''}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">{t('app.subtitle')}</p>
        </div>

        <div className="pm-no-drag flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title={t('nav.refresh')}
            aria-label={t('nav.refresh')}
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setInitialPairAddr(undefined)
              setPairModalOpen(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Wifi className="h-3.5 w-3.5 text-blue-500" />
            {t('nav.wirelessPair')}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Settings className="h-3.5 w-3.5" />
            {t('nav.settings')}
          </button>
        </div>
      </header>

      <main className="flex-1 space-y-6 overflow-y-auto p-5">
        {errorBanner && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
            <span className="min-w-0 break-all">{errorBanner}</span>
            <button
              type="button"
              aria-label={t('nav.close')}
              onClick={() => setErrorBanner(null)}
              className="shrink-0 rounded p-0.5 text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-900/50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <section>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            {t('devices.connectedTitle')} ({connected.length})
          </h2>

          {connected.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900/40">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800">
                <Smartphone className="h-6 w-6" />
              </div>
              <h3 className="mt-4 text-sm font-semibold">{t('devices.emptyTitle')}</h3>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                {t('devices.emptyHint')}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {connected.map((dev) => (
                <DeviceCard
                  key={dev.serial}
                  locale={locale}
                  device={dev}
                  pref={getDevicePref(dev.deviceKey)}
                  busy={busyKeys.has(dev.serial)}
                  onMirror={handleMirror}
                  onSwitchWifi={handleSwitchWifi}
                  onDisconnectWifi={handleDisconnectWifi}
                  onPresetChange={handlePresetChange}
                  onShowUnauthorizedGuide={() => setUnauthGuideOpen(true)}
                />
              ))}
            </div>
          )}
        </section>

        {discovered.length > 0 && (
          <section>
            <h2 className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Radio className="h-3.5 w-3.5 text-blue-500" />
              {t('devices.discoveredTitle')} ({discovered.length})
            </h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {discovered.map((item) => {
                const mdnsKey = `mdns:${item.address}`
                return (
                  <div
                    key={`${item.serviceType}:${item.address}`}
                    className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900/80"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold">{item.instanceName}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{item.address}</div>
                    </div>
                    {item.serviceType === 'connect' ? (
                      <button
                        type="button"
                        disabled={busyKeys.has(mdnsKey)}
                        onClick={async () => {
                          setKeyBusy(mdnsKey, true)
                          try {
                            await window.phoneMirror.connectWireless(item.address)
                            await refresh()
                          } catch (err) {
                            if (mountedRef.current) setErrorBanner((err as Error).message)
                          } finally {
                            setKeyBusy(mdnsKey, false)
                          }
                        }}
                        className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        {t('devices.connect')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setInitialPairAddr(item.address)
                          setPairModalOpen(true)
                        }}
                        className="rounded-lg border border-blue-500 px-3 py-1 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
                      >
                        {t('devices.fillPair')}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )}
      </main>

      <WirelessPairModal
        locale={locale}
        open={pairModalOpen}
        initialPairAddress={initialPairAddr}
        onClose={() => setPairModalOpen(false)}
        onPair={async (pairAddr, code, connectAddr) => {
          await window.phoneMirror.pairWireless(pairAddr, code, connectAddr)
          await refresh()
        }}
        onConnect={async (addr) => {
          await window.phoneMirror.connectWireless(addr)
          await refresh()
        }}
      />

      <SettingsDrawer
        locale={locale}
        open={settingsOpen}
        general={config.general}
        onClose={() => setSettingsOpen(false)}
        onUpdate={handleUpdateGeneral}
      />

      {unauthGuideOpen && (
        <RomPermissionGuide
          locale={locale}
          mode="unauthorized"
          onClose={() => setUnauthGuideOpen(false)}
        />
      )}
    </div>
  )
}
