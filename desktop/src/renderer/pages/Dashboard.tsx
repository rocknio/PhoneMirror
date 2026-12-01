import React, { useCallback, useEffect, useRef, useState } from 'react'
import { HelpCircle, Radio, RefreshCw, Settings, Smartphone, Wifi, X } from 'lucide-react'
import type {
  AppConfig,
  AudioRoute,
  CustomQualityConfig,
  DaemonStatus,
  Device,
  GeneralConfig,
  InstalledApp,
  MdnsDevice,
  PresetId,
  TransferTask
} from '../../shared/types'
import { formatDeviceDisplayName } from '../../shared/device-display'
import { AppLauncherDrawer } from '../components/AppLauncherDrawer'
import { DeviceCard } from '../components/DeviceCard'
import { FileBrowserDrawer } from '../components/FileBrowserDrawer'
import { MediaGalleryModal } from '../components/MediaGalleryModal'
import { RomPermissionGuide } from '../components/RomPermissionGuide'
import { SettingsDrawer } from '../components/SettingsDrawer'
import { ShortcutsModal } from '../components/ShortcutsModal'
import { TransferToast } from '../components/TransferToast'
import { WirelessPairModal } from '../components/WirelessPairModal'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { detectHevcHardwareSupport } from '../media/video-decoder'
import { formatFriendlyError } from '../utils/error-copy'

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
  const [refreshing, setRefreshing] = useState(false)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [pairModalOpen, setPairModalOpen] = useState(false)
  const [initialPairAddr, setInitialPairAddr] = useState<string | undefined>(undefined)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [unauthGuideOpen, setUnauthGuideOpen] = useState(false)
  const [fileBrowserDevice, setFileBrowserDevice] = useState<Device | null>(null)
  const [appLauncherDevice, setAppLauncherDevice] = useState<Device | null>(null)
  const [mediaGalleryDevice, setMediaGalleryDevice] = useState<Device | null>(null)
  const [tasks, setTasks] = useState<TransferTask[]>([])

  const hevcPromiseRef = useRef<Promise<boolean> | null>(null)
  const mountedRef = useRef(true)
  const taskCleanupTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const upsertTask = useCallback((task: TransferTask) => {
    setTasks((prev) => {
      const idx = prev.findIndex((x) => x.taskId === task.taskId)
      if (idx >= 0) {
        const copy = prev.slice()
        copy[idx] = task
        return copy
      }
      return [...prev.slice(-3), task]
    })
    if (task.state === 'completed' || task.state === 'canceled') {
      const prevTimer = taskCleanupTimers.current.get(task.taskId)
      if (prevTimer) clearTimeout(prevTimer)
      const timer = setTimeout(() => {
        taskCleanupTimers.current.delete(task.taskId)
        setTasks((curr) => curr.filter((x) => x.taskId !== task.taskId))
      }, 4500)
      taskCleanupTimers.current.set(task.taskId, timer)
    }
  }, [])

  const dismissTask = useCallback((taskId: string) => {
    const prevTimer = taskCleanupTimers.current.get(taskId)
    if (prevTimer) {
      clearTimeout(prevTimer)
      taskCleanupTimers.current.delete(taskId)
    }
    setTasks((curr) => curr.filter((x) => x.taskId !== taskId))
  }, [])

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

  const refresh = useCallback(
    async (withVisualSpin = false) => {
      if (withVisualSpin) setRefreshing(true)
      const started = Date.now()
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
        if (msg.includes('Go Core service is not running')) return
        setErrorBanner(formatFriendlyError(msg, locale))
      } finally {
        if (withVisualSpin && mountedRef.current) {
          const remain = Math.max(0, 320 - (Date.now() - started))
          setTimeout(() => {
            if (mountedRef.current) setRefreshing(false)
          }, remain)
        }
      }
    },
    [locale]
  )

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
        setErrorBanner(formatFriendlyError(st.error, locale))
      }
    })
    const unsubTransfer = window.phoneMirror.onTransferProgress((task) => {
      upsertTask(task)
    })
    return () => {
      mountedRef.current = false
      for (const timer of taskCleanupTimers.current.values()) {
        clearTimeout(timer)
      }
      taskCleanupTimers.current.clear()
      unsubDevices()
      unsubCore()
      unsubTransfer()
    }
  }, [refresh, upsertTask, locale])

  // Power-user Dashboard keyboard accelerators: Cmd/Ctrl+R refresh, Cmd/Ctrl+, settings, ? help
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = platform === 'darwin' ? e.metaKey : e.ctrlKey
      const anyOverlay =
        pairModalOpen ||
        settingsOpen ||
        helpOpen ||
        unauthGuideOpen ||
        Boolean(fileBrowserDevice) ||
        Boolean(appLauncherDevice) ||
        Boolean(mediaGalleryDevice)
      if (anyOverlay) return

      const tag = (e.target as HTMLElement | null)?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'

      if (mod && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        void refresh(true)
      } else if (mod && e.key === ',') {
        e.preventDefault()
        setSettingsOpen(true)
      } else if (!inInput && !mod && e.key === '?') {
        e.preventDefault()
        setHelpOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [platform, pairModalOpen, settingsOpen, helpOpen, unauthGuideOpen, fileBrowserDevice, appLauncherDevice, mediaGalleryDevice, refresh])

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
      customQuality: { maxSize: 1920, maxFps: 60, videoBitRate: 8_000_000 },
      audioEnabled: true,
      audioRoute: 'pc' as AudioRoute,
      volume: 1,
      muted: false,
      screenOffOnMirror: false,
      stayAwake: true,
      clipboardSync: true,
      inputMode: 'hybrid' as const,
      alwaysOnTop: false,
      toolbarPinned: true,
      ghostOpacity: 0.65
    }

  const handleMirror = async (device: Device) => {
    setKeyBusy(device.serial, true)
    setErrorBanner(null)
    try {
      const hevcSupported = await (hevcPromiseRef.current ?? detectHevcHardwareSupport())
      await window.phoneMirror.openMirror(device.serial, hevcSupported)
    } catch (err) {
      if (mountedRef.current) setErrorBanner(formatFriendlyError((err as Error).message, locale))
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
      if (mountedRef.current) setErrorBanner(formatFriendlyError((err as Error).message, locale))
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
      if (mountedRef.current) setErrorBanner(formatFriendlyError((err as Error).message, locale))
    } finally {
      setKeyBusy(device.serial, false)
    }
  }

  const handlePresetChange = async (deviceKey: string, preset: PresetId) => {
    await window.phoneMirror.updateDevicePref(deviceKey, { preset })
  }

  const handleCustomQualityChange = async (deviceKey: string, customQuality: CustomQualityConfig) => {
    await window.phoneMirror.updateDevicePref(deviceKey, { customQuality })
  }

  const handleAudioRouteChange = async (deviceKey: string, audioRoute: AudioRoute) => {
    await window.phoneMirror.updateDevicePref(deviceKey, {
      audioRoute,
      audioEnabled: audioRoute !== 'device'
    })
  }

  const handleAliasChange = async (deviceKey: string, alias: string) => {
    await window.phoneMirror.updateDevicePref(deviceKey, { alias })
  }

  const handleLaunchApp = async (device: Device, app: InstalledApp) => {
    const hevcSupported = await (hevcPromiseRef.current ?? detectHevcHardwareSupport())
    await window.phoneMirror.openAppWindow(device.serial, app.package, app.name, hevcSupported)
  }

  const adbSourceTooltip = (): string => {
    const src = adbStatus?.source
    if (src === 'existing') return t('adb.source.existing')
    if (src === 'system') return t('adb.source.system')
    if (src === 'bundled') return t('adb.source.bundled')
    if (src === 'custom') return t('adb.source.custom')
    return ''
  }

  return (
    <div className="flex h-full flex-col bg-pm-bg text-pm-text">
      {/* Precision single-row desktop titlebar aligned with macOS traffic lights */}
      <header
        className={`pm-drag-region flex h-12 shrink-0 items-center justify-between border-b border-pm-border bg-pm-surface/90 px-4 backdrop-blur ${
          platform === 'darwin' ? 'pl-20' : ''
        }`}
      >
        <div className="flex items-center gap-2.5">
          <h1 className="text-sm font-semibold tracking-tight text-pm-text">{t('app.name')}</h1>
          <span
            role="status"
            aria-live="polite"
            title={adbSourceTooltip()}
            className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              adbStatus?.connected
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                adbStatus?.connected ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
              aria-hidden="true"
            />
            {adbStatus?.connected ? t('adb.connected') : t('adb.disconnected')}
          </span>
        </div>

        <div className="pm-no-drag flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void refresh(true)}
            className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-95"
            title={`${t('nav.refresh')} (${platform === 'darwin' ? '⌘R' : 'Ctrl+R'})`}
            aria-label={t('nav.refresh')}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              setInitialPairAddr(undefined)
              setPairModalOpen(true)
            }}
            className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-[0.98]"
          >
            <Wifi className="h-3.5 w-3.5 text-pm-accent" aria-hidden="true" />
            {t('nav.wirelessPair')}
          </button>
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="pm-focus-ring rounded-lg border border-pm-border p-1.5 text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-95"
            title={`${t('nav.help')} (?)`}
            aria-label={t('nav.help')}
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-2.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-[0.98]"
            title={`${t('nav.settings')} (${platform === 'darwin' ? '⌘,' : 'Ctrl+,'})`}
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            {t('nav.settings')}
          </button>
        </div>
      </header>

      <main className="flex flex-1 flex-col overflow-y-auto p-5">
        <div className="flex-1 space-y-6">
          {errorBanner && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-xl border border-rose-300/70 bg-rose-50 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <span className="select-text min-w-0 break-words">{errorBanner}</span>
              <button
                type="button"
                aria-label={t('nav.dismiss')}
                onClick={() => setErrorBanner(null)}
                className="pm-focus-ring shrink-0 rounded-md p-1 text-rose-500 hover:bg-rose-100 dark:hover:bg-rose-900/50"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xs font-semibold text-pm-text-muted">
                {t('devices.connectedTitle')}{' '}
                <span className="tabular-nums">({connected.length})</span>
              </h2>
            </div>

            {connected.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-pm-border-strong bg-pm-surface/60 px-6 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-pm-muted text-pm-text-muted">
                  <Smartphone className="h-6 w-6" aria-hidden="true" />
                </div>
                <h3 className="mt-4 text-sm font-semibold text-pm-text">{t('devices.emptyTitle')}</h3>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-pm-text-muted">
                  {t('devices.emptyHint')}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setInitialPairAddr(undefined)
                      setPairModalOpen(true)
                    }}
                    className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98]"
                  >
                    <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('nav.wirelessPair')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setUnauthGuideOpen(true)}
                    className="pm-focus-ring inline-flex items-center gap-1.5 rounded-lg border border-pm-border px-3.5 py-1.5 text-xs font-medium text-pm-text-secondary hover:bg-pm-muted hover:text-pm-text active:scale-[0.98]"
                  >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('devices.emptyGuideBtn')}
                  </button>
                </div>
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
                    onOpenMedia={(d) => setMediaGalleryDevice(d)}
                    onOpenApps={(d) => setAppLauncherDevice(d)}
                    onOpenFiles={(d) => setFileBrowserDevice(d)}
                    onSwitchWifi={handleSwitchWifi}
                    onDisconnectWifi={handleDisconnectWifi}
                    onPresetChange={handlePresetChange}
                    onCustomQualityChange={handleCustomQualityChange}
                    onAudioRouteChange={handleAudioRouteChange}
                    onAliasChange={handleAliasChange}
                    onShowUnauthorizedGuide={() => setUnauthGuideOpen(true)}
                  />
                ))}
              </div>
            )}
          </section>

          {discovered.length > 0 && (
            <section>
              <h2 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-pm-text-muted">
                <Radio className="h-3.5 w-3.5 text-pm-accent" aria-hidden="true" />
                {t('devices.discoveredTitle')}{' '}
                <span className="tabular-nums">({discovered.length})</span>
              </h2>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {discovered.map((item) => {
                  const mdnsKey = `mdns:${item.address}`
                  return (
                    <div
                      key={`${item.serviceType}:${item.address}`}
                      className="flex items-center justify-between gap-3 rounded-xl border border-pm-border bg-pm-surface px-4 py-3"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-pm-text">
                          {item.instanceName}
                        </div>
                        <div className="select-text font-mono text-[11px] text-pm-text-muted">
                          {item.address}
                        </div>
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
                              if (mountedRef.current)
                                setErrorBanner(formatFriendlyError((err as Error).message, locale))
                            } finally {
                              setKeyBusy(mdnsKey, false)
                            }
                          }}
                          className="pm-focus-ring shrink-0 rounded-lg bg-pm-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:opacity-50"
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
                          className="pm-focus-ring shrink-0 rounded-lg border border-pm-accent/70 px-3 py-1.5 text-xs font-medium text-pm-accent hover:bg-pm-accent/10 active:scale-[0.98]"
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
        </div>

        {/* Quiet utility footer hint */}
        <footer className="mt-6 flex items-center justify-between border-t border-pm-border pt-3 text-[11px] text-pm-text-muted">
          <span>{t('devices.dragTip')}</span>
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="pm-focus-ring shrink-0 rounded px-1.5 py-0.5 font-medium text-pm-accent hover:bg-pm-muted"
          >
            {t('nav.help')}
          </button>
        </footer>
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
        onQRPaired={() => void refresh()}
      />

      <SettingsDrawer
        locale={locale}
        open={settingsOpen}
        general={config.general}
        onClose={() => setSettingsOpen(false)}
        onUpdate={handleUpdateGeneral}
      />

      <ShortcutsModal locale={locale} open={helpOpen} onClose={() => setHelpOpen(false)} />

      {unauthGuideOpen && (
        <RomPermissionGuide
          locale={locale}
          mode="unauthorized"
          onClose={() => setUnauthGuideOpen(false)}
        />
      )}

      <MediaGalleryModal
        locale={locale}
        open={Boolean(mediaGalleryDevice)}
        serial={mediaGalleryDevice?.serial ?? ''}
        deviceTitle={
          mediaGalleryDevice
            ? formatDeviceDisplayName(
                mediaGalleryDevice,
                getDevicePref(mediaGalleryDevice.deviceKey).alias
              )
            : ''
        }
        onClose={() => setMediaGalleryDevice(null)}
        onTaskStarted={upsertTask}
      />

      <AppLauncherDrawer
        locale={locale}
        open={Boolean(appLauncherDevice)}
        serial={appLauncherDevice?.serial ?? ''}
        deviceTitle={
          appLauncherDevice
            ? formatDeviceDisplayName(
                appLauncherDevice,
                getDevicePref(appLauncherDevice.deviceKey).alias
              )
            : ''
        }
        onClose={() => setAppLauncherDevice(null)}
        onLaunchApp={async (app) => {
          if (appLauncherDevice) {
            await handleLaunchApp(appLauncherDevice, app)
          }
        }}
      />

      <FileBrowserDrawer
        locale={locale}
        open={Boolean(fileBrowserDevice)}
        serial={fileBrowserDevice?.serial ?? ''}
        deviceTitle={
          fileBrowserDevice
            ? formatDeviceDisplayName(
                fileBrowserDevice,
                getDevicePref(fileBrowserDevice.deviceKey).alias
              )
            : ''
        }
        onClose={() => setFileBrowserDevice(null)}
        onTaskStarted={upsertTask}
      />

      <TransferToast
        locale={locale}
        tasks={tasks}
        screenshotNotice={null}
        position="bottom"
        onCancelTask={(id) => void window.phoneMirror.cancelTransfer(id)}
        onDismissTask={dismissTask}
        onOpenFolder={(p) => void window.phoneMirror.showInFolder(p)}
      />
    </div>
  )
}
