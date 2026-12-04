import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Smartphone } from 'lucide-react'
import { formatDeviceDisplayName } from '../../shared/device-display'
import type { AppConfig, Device, InstalledApp, ToolKind } from '../../shared/types'
import { AppLauncherPanel } from '../components/AppLauncherPanel'
import { AppTitleBar } from '../components/AppTitleBar'
import { FileBrowserPanel } from '../components/FileBrowserPanel'
import { MediaGalleryPanel } from '../components/MediaGalleryPanel'
import { TransferToast } from '../components/TransferToast'
import { useTransferTasks } from '../components/useTransferTasks'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { detectHevcHardwareSupport } from '../media/video-decoder'

const TOOL_TITLE_KEYS: Record<ToolKind, I18nKey> = {
  files: 'files.title',
  apps: 'apps.title',
  media: 'media.title'
}

interface ToolWindowProps {
  kind: ToolKind
  serial: string
  locale: LocaleCode
  platform: NodeJS.Platform
  config: AppConfig
}

/**
 * Auxiliary per-device tool window (files / apps / media). It is a real OS window with native chrome —
 * traffic lights on macOS, system title bar on Windows — so it has no in-page close affordance.
 */
export const ToolWindow: React.FC<ToolWindowProps> = ({ kind, serial, locale, platform, config }) => {
  const [device, setDevice] = useState<Device | null>(null)
  const { tasks, upsertTask, dismissTask } = useTransferTasks()
  const t = (key: I18nKey) => translate(locale, key)

  useEffect(() => {
    let mounted = true
    const resolve = (list: Device[]) => {
      const found = list.find((d) => d.serial === serial) ?? null
      if (mounted) setDevice(found)
    }
    void window.phoneMirror
      .listDevices()
      .then((res) => resolve(res.connected))
      .catch(() => {})
    const unsub = window.phoneMirror.onDevicesUpdated((data) => resolve(data.connected ?? []))
    return () => {
      mounted = false
      unsub()
    }
  }, [serial])

  useEffect(() => {
    return window.phoneMirror.onTransferProgress((task) => {
      if (task.serial === serial) upsertTask(task)
    })
  }, [serial, upsertTask])

  const deviceTitle = useMemo(() => {
    // A tool window outliving its device (unplugged) falls back to the serial instead of the app name.
    if (!device) return serial
    return formatDeviceDisplayName(device, config.devices[device.deviceKey]?.alias)
  }, [device, config.devices, serial])

  useEffect(() => {
    document.title = `${t(TOOL_TITLE_KEYS[kind])} · ${deviceTitle}`
  }, [kind, deviceTitle, locale, t])

  const handleLaunchApp = useCallback(
    async (app: InstalledApp) => {
      const hevcSupported = await detectHevcHardwareSupport()
      await window.phoneMirror.openAppWindow(serial, app.package, app.name, hevcSupported)
    },
    [serial]
  )

  return (
    <div className="flex h-full w-full flex-col bg-pm-bg text-pm-text">
      {platform === 'darwin' && (
        <AppTitleBar
          platform={platform}
          leading={
            <>
              <Smartphone className="h-4 w-4 shrink-0 text-pm-accent" aria-hidden="true" />
              <h1 className="truncate text-sm font-semibold tracking-tight">{deviceTitle}</h1>
            </>
          }
        />
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {kind === 'files' && (
          <FileBrowserPanel locale={locale} serial={serial} deviceTitle={deviceTitle} onTaskStarted={upsertTask} />
        )}
        {kind === 'apps' && (
          <AppLauncherPanel
            locale={locale}
            serial={serial}
            deviceTitle={deviceTitle}
            onLaunchApp={handleLaunchApp}
          />
        )}
        {kind === 'media' && (
          <MediaGalleryPanel locale={locale} serial={serial} deviceTitle={deviceTitle} onTaskStarted={upsertTask} />
        )}
      </div>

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
