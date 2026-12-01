import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowUpToLine, Loader2, RefreshCw, Usb, Wifi, X } from 'lucide-react'
import { formatMirrorTitle, getDeviceBrand, getDeviceModelText } from '../../shared/device-display'
import {
  ACTION_CMD_APP_SWITCH,
  ACTION_CMD_BACK,
  ACTION_CMD_HOME,
  ACTION_CMD_RESET_VIDEO,
  ACTION_CMD_ROTATE,
  ACTION_CMD_VOL_DOWN,
  ACTION_CMD_VOL_UP,
  decodeDownlinkFrame,
  encodeActionCmd,
  FRAME_AUDIO_CONFIG,
  FRAME_AUDIO_DATA,
  FRAME_SESSION_ALERT,
  FRAME_SESSION_STATS,
  FRAME_VIDEO_CONFIG,
  FRAME_VIDEO_DATA
} from '../../shared/protocol'
import type {
  AppConfig,
  InputMode,
  InstalledApp,
  MirrorBootstrap,
  ScreenshotResult,
  SessionState,
  TransferTask
} from '../../shared/types'
import { AppLauncherDrawer } from '../components/AppLauncherDrawer'
import { FileBrowserDrawer } from '../components/FileBrowserDrawer'
import { FloatingToolbar } from '../components/FloatingToolbar'
import { MediaGalleryModal } from '../components/MediaGalleryModal'
import { RomPermissionGuide } from '../components/RomPermissionGuide'
import { TransferToast } from '../components/TransferToast'
import type { I18nKey, LocaleCode } from '../i18n'
import { translate } from '../i18n'
import { MirrorInputController } from '../input/controller'
import { OpusAudioPlayer } from '../media/audio-player'
import { detectHevcHardwareSupport, VideoPipeline } from '../media/video-decoder'

interface MirrorWindowProps {
  sessionId: string
  locale: LocaleCode
  config: AppConfig
}

export const MirrorWindow: React.FC<MirrorWindowProps> = ({ sessionId, locale, config }) => {
  const [bootstrap, setBootstrap] = useState<MirrorBootstrap | null>(null)
  const [activeSessionId, setActiveSessionId] = useState<string>(sessionId)
  const [wsUrl, setWsUrl] = useState<string>('')
  const [sessionState, setSessionState] = useState<SessionState>('STARTING')
  const [sessionError, setSessionError] = useState<string>('')
  const [reconnectingManual, setReconnectingManual] = useState(false)
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [fps, setFps] = useState(0)
  const [audioSupported, setAudioSupported] = useState(true)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [screenOff, setScreenOff] = useState(false)
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  const [clipboardSync, setClipboardSync] = useState(true)
  const [inputMode, setInputMode] = useState<InputMode>('hybrid')
  const [dragKind, setDragKind] = useState<'none' | 'apk' | 'any'>('none')
  const [tasks, setTasks] = useState<TransferTask[]>([])
  const [screenshotNotice, setScreenshotNotice] = useState<ScreenshotResult | null>(null)
  const [romGuideVendor, setRomGuideVendor] = useState<string | null>(null)
  const [fileBrowserOpen, setFileBrowserOpen] = useState(false)
  const [mediaGalleryOpen, setMediaGalleryOpen] = useState(false)
  const [appLauncherOpen, setAppLauncherOpen] = useState(false)
  const [ghostMode, setGhostMode] = useState(false)
  const [ghostOpacity, setGhostOpacity] = useState(0.65)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imeProxyRef = useRef<HTMLTextAreaElement | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const wsAutoRetryPausedRef = useRef<boolean>(false)
  const videoRef = useRef<VideoPipeline | null>(null)
  const audioRef = useRef<OpusAudioPlayer | null>(null)
  const inputRef = useRef<MirrorInputController | null>(null)
  const activeSessionIdRef = useRef<string>(sessionId)
  const inputModeRef = useRef<InputMode>('hybrid')
  const lastNonZeroVolumeRef = useRef<number>(1)
  const audioStateRef = useRef({
    windowMuted: false,
    windowVolume: 1,
    muteUnfocusedAudio: config.general.muteUnfocusedAudio,
    windowFocused: true
  })
  const screenshotTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const taskCleanupTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const hevcFallbackTriggered = useRef(false)
  const overlayOpenRef = useRef(false)

  useEffect(() => {
    overlayOpenRef.current =
      fileBrowserOpen || mediaGalleryOpen || appLauncherOpen || Boolean(romGuideVendor)
    if (overlayOpenRef.current) {
      inputRef.current?.releaseAll()
    }
  }, [fileBrowserOpen, mediaGalleryOpen, appLauncherOpen, romGuideVendor])

  const t = (key: I18nKey) => translate(locale, key)

  // Always read live alias/preferences from reactive config prop (R2DR-004).
  const liveDevicePref = bootstrap ? config.devices[bootstrap.device.deviceKey] ?? bootstrap.devicePref : null
  const baseDeviceTitle = formatMirrorTitle(bootstrap?.device, liveDevicePref?.alias)
  const deviceTitle = bootstrap?.session.appName
    ? `${bootstrap.session.appName} · ${baseDeviceTitle}`
    : baseDeviceTitle
  const deviceBrand = getDeviceBrand(bootstrap?.device)
  const deviceModel = getDeviceModelText(bootstrap?.device)
  const deviceFullInfo = [
    deviceBrand ? `${t('devices.brand')}: ${deviceBrand}` : '',
    deviceModel ? `${t('devices.model')}: ${deviceModel}` : '',
    bootstrap?.serial ? bootstrap.serial : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const deviceTitleRef = useRef<string>(deviceTitle)
  useEffect(() => {
    deviceTitleRef.current = deviceTitle
    if (deviceTitle) {
      document.title = deviceTitle
    }
  }, [deviceTitle])

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId
  }, [activeSessionId])

  const sendBinary = useCallback((buf: ArrayBuffer) => {
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(buf)
    }
  }, [])

  const focusIMEProxy = useCallback(() => {
    imeProxyRef.current?.focus({ preventScroll: true })
  }, [])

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
      }, 3500)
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

  useEffect(() => {
    return () => {
      if (screenshotTimer.current) clearTimeout(screenshotTimer.current)
      for (const timer of taskCleanupTimers.current.values()) {
        clearTimeout(timer)
      }
      taskCleanupTimers.current.clear()
    }
  }, [])

  useEffect(() => {
    void window.phoneMirror.getMirrorBootstrap(sessionId).then((boot) => {
      if (!boot) return
      setBootstrap(boot)
      setActiveSessionId(boot.sessionId)
      activeSessionIdRef.current = boot.sessionId
      setWsUrl(boot.wsUrl)
      setSessionState(boot.session.state)
      setAudioSupported(boot.device.audioSupported)
      setMuted(boot.devicePref.muted)
      setVolume(boot.devicePref.volume)
      if (boot.devicePref.volume > 0) {
        lastNonZeroVolumeRef.current = boot.devicePref.volume
      }
      audioStateRef.current = {
        windowMuted: boot.devicePref.muted,
        windowVolume: boot.devicePref.volume,
        muteUnfocusedAudio: boot.general.muteUnfocusedAudio,
        windowFocused: document.hasFocus()
      }
      setScreenOff(boot.devicePref.screenOffOnMirror)
      setAlwaysOnTop(boot.devicePref.alwaysOnTop)
      setClipboardSync(boot.devicePref.clipboardSync)
      setInputMode(boot.devicePref.inputMode)
      setGhostOpacity(boot.devicePref.ghostOpacity ?? 0.65)
      inputModeRef.current = boot.devicePref.inputMode
    })
  }, [sessionId])

  useEffect(() => {
    return window.phoneMirror.onMirrorGhostChanged(({ enabled, opacity }) => {
      setGhostMode(enabled)
      setGhostOpacity(opacity)
    })
  }, [])

  useEffect(() => {
    audioStateRef.current = {
      ...audioStateRef.current,
      windowMuted: muted,
      windowVolume: volume,
      muteUnfocusedAudio: config.general.muteUnfocusedAudio
    }
    audioRef.current?.updateAudioState({
      windowMuted: muted,
      windowVolume: volume,
      muteUnfocusedAudio: config.general.muteUnfocusedAudio
    })
  }, [muted, volume, config.general.muteUnfocusedAudio])

  useEffect(() => {
    const onWindowBlur = () => {
      audioStateRef.current.windowFocused = false
      audioRef.current?.updateAudioState({ windowFocused: false })
      inputRef.current?.releaseAll()
    }
    const onWindowFocus = () => {
      audioStateRef.current.windowFocused = true
      audioRef.current?.updateAudioState({ windowFocused: true })
      if (!overlayOpenRef.current) {
        focusIMEProxy()
      }
    }
    // Global keyboard fallback: ONLY recapture IME focus when no dialog/drawer/toolbar control owns focus (P0 fix).
    const isInteractiveOverlayTarget = (target: EventTarget | null): boolean => {
      if (overlayOpenRef.current) return true
      if (!(target instanceof HTMLElement)) return false
      return Boolean(target.closest('[role="dialog"], [role="toolbar"], button, input, select, a'))
    }
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement === imeProxyRef.current) return
      if (isInteractiveOverlayTarget(e.target) || isInteractiveOverlayTarget(document.activeElement)) return
      focusIMEProxy()
      void inputRef.current?.handleKeyDown(e)
    }
    const onWindowKeyUp = (e: KeyboardEvent) => {
      if (document.activeElement === imeProxyRef.current) return
      if (isInteractiveOverlayTarget(e.target) || isInteractiveOverlayTarget(document.activeElement)) return
      inputRef.current?.handleKeyUp(e)
    }
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener('keydown', onWindowKeyDown)
    window.addEventListener('keyup', onWindowKeyUp)

    const unsubFocus = window.phoneMirror.onMirrorFocusChanged(({ focused }) => {
      audioStateRef.current.windowFocused = focused
      audioRef.current?.updateAudioState({ windowFocused: focused })
      if (focused) {
        if (!overlayOpenRef.current) {
          focusIMEProxy()
        }
      } else {
        inputRef.current?.releaseAll()
      }
    })

    const unsubRestart = window.phoneMirror.onCoreRestarted(({ sessionId: nextId, wsUrl: nextUrl }) => {
      if (nextId) {
        setActiveSessionId(nextId)
        activeSessionIdRef.current = nextId
      }
      hevcFallbackTriggered.current = false
      wsAutoRetryPausedRef.current = false
      setSessionError('')
      setSessionState('STARTING')
      setWsUrl(nextUrl)
    })

    const unsubTransfer = window.phoneMirror.onTransferProgress((task) => {
      if (!bootstrap || task.serial !== bootstrap.serial) return
      upsertTask(task)
    })

    const unsubState = window.phoneMirror.onSessionStateChanged((evt) => {
      if (evt.sessionId !== activeSessionIdRef.current) return
      if (evt.state) {
        setSessionState(evt.state)
      }
      if (evt.state === 'ERROR' || evt.state === 'CLOSED') {
        setSessionError(evt.reason || '')
      } else if (evt.state === 'STREAMING') {
        setSessionError('')
      }
    })

    const unsubWarn = window.phoneMirror.onSessionWarning((evt) => {
      if (evt.sessionId !== activeSessionIdRef.current) return
      if (evt.code === 'WARN_INPUT_PERMISSION_DENIED') {
        setRomGuideVendor(evt.vendor || bootstrap?.device.vendor || 'generic')
      } else if (evt.code === 'WARN_AUDIO_UNAVAILABLE') {
        setAudioSupported(false)
      }
    })

    return () => {
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      window.removeEventListener('keydown', onWindowKeyDown)
      window.removeEventListener('keyup', onWindowKeyUp)
      unsubFocus()
      unsubRestart()
      unsubTransfer()
      unsubState()
      unsubWarn()
    }
  }, [bootstrap, focusIMEProxy, upsertTask])

  const handleScreenshot = useCallback(async () => {
    if (!bootstrap) return
    try {
      const res = await window.phoneMirror.captureScreenshot(bootstrap.serial, deviceTitleRef.current)
      setScreenshotNotice(res)
      if (screenshotTimer.current) clearTimeout(screenshotTimer.current)
      screenshotTimer.current = setTimeout(() => {
        screenshotTimer.current = null
        setScreenshotNotice(null)
      }, 3200)
    } catch (err) {
      upsertTask({
        taskId: `shot_err_${Date.now()}`,
        kind: 'file_push',
        serial: bootstrap.serial,
        state: 'failed',
        progress: 100,
        fileName: 'Screenshot',
        errorMessage: (err as Error).message,
        updatedAtUnixMs: Date.now()
      })
    }
  }, [bootstrap, upsertTask])

  // Keep handleScreenshot behind a ref so updating screenshot/config logic never rebuilds the media pipeline (R2DR-004).
  const handleScreenshotRef = useRef(handleScreenshot)
  useEffect(() => {
    handleScreenshotRef.current = handleScreenshot
  }, [handleScreenshot])

  // Manual Reconnect handler: handles live reconnect AND seamlessly rebuilds deleted/404 sessions (R2DR-002 / R2DM-001).
  const handleManualReconnect = useCallback(async () => {
    if (!bootstrap || reconnectingManual) return
    setReconnectingManual(true)
    setSessionError('')
    setSessionState('STARTING')
    try {
      await window.phoneMirror.reconnectMirror(activeSessionIdRef.current)
    } catch (err) {
      try {
        const rebuilt = await window.phoneMirror.fallbackH264(activeSessionIdRef.current, bootstrap.device)
        setActiveSessionId(rebuilt.sessionId)
        activeSessionIdRef.current = rebuilt.sessionId
        hevcFallbackTriggered.current = false
        wsAutoRetryPausedRef.current = false
        setWsUrl(rebuilt.wsUrl)
      } catch (rebuildErr) {
        setSessionState('ERROR')
        setSessionError((rebuildErr as Error).message || (err as Error).message)
      }
    } finally {
      setReconnectingManual(false)
    }
  }, [bootstrap, reconnectingManual])

  // Initialize VideoPipeline, OpusAudioPlayer, MirrorInputController, and direct binary WebSocket
  useEffect(() => {
    if (!bootstrap || !wsUrl || !canvasRef.current) return

    wsAutoRetryPausedRef.current = false
    const canvas = canvasRef.current
    const video = new VideoPipeline(canvas, {
      onDimensionsChanged: (w, h) => {
        void window.phoneMirror.notifyVideoResized(activeSessionIdRef.current, w, h)
      },
      onKeyframeNeeded: () => {
        sendBinary(encodeActionCmd(ACTION_CMD_RESET_VIDEO))
      },
      onHevcFallbackNeeded: () => {
        if (hevcFallbackTriggered.current) return
        hevcFallbackTriggered.current = true
        // Pause stale WS reconnect spam immediately while H.264 session rebuild runs (R2DR-002).
        wsAutoRetryPausedRef.current = true
        try {
          wsRef.current?.close()
        } catch {
          // ignore
        }
        void window.phoneMirror
          .fallbackH264(activeSessionIdRef.current, bootstrap.device)
          .then(({ sessionId: nextId, wsUrl: nextUrl }) => {
            setActiveSessionId(nextId)
            activeSessionIdRef.current = nextId
            wsAutoRetryPausedRef.current = false
            setSessionError('')
            setWsUrl(nextUrl)
          })
          .catch((err) => {
            // Reset flag on failure so user can retry cleanly (R2DR-002).
            hevcFallbackTriggered.current = false
            wsAutoRetryPausedRef.current = false
            setSessionState('ERROR')
            setSessionError((err as Error).message)
          })
      }
    })
    videoRef.current = video

    const audio = new OpusAudioPlayer()
    audio.updateAudioState({ ...audioStateRef.current })
    audioRef.current = audio

    const inputCtrl = new MirrorInputController({
      isMac: bootstrap.platform === 'darwin',
      getVideoDimensions: () => {
        const d = video.getDimensions()
        if (d.width > 0 && d.height > 0) return d
        return {
          width: bootstrap.session.width || bootstrap.device.width || 1080,
          height: bootstrap.session.height || bootstrap.device.height || 2400
        }
      },
      getInputMode: () => inputModeRef.current,
      sendFrame: sendBinary,
      onPreflightPaste: async () => {
        await window.phoneMirror.preflightPaste(activeSessionIdRef.current)
      },
      onScreenshotShortcut: () => {
        void handleScreenshotRef.current()
      },
      onUserInteraction: () => {
        audio.resume()
      }
    })
    inputRef.current = inputCtrl

    let closed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let wsRetryDelay = 500

    const connectWS = () => {
      if (closed || wsAutoRetryPausedRef.current) return
      const ws = new WebSocket(wsUrl)
      ws.binaryType = 'arraybuffer'
      wsRef.current = ws

      ws.onopen = () => {
        wsRetryDelay = 500
      }

      ws.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return
        const frame = decodeDownlinkFrame(ev.data)
        if (!frame) return
        switch (frame.type) {
          case FRAME_VIDEO_CONFIG:
            video.configure(frame.codec, frame.width, frame.height, frame.codecString, frame.configAnnexB)
            break
          case FRAME_VIDEO_DATA:
            video.decodeFrame(frame.isKey, frame.ptsUs, frame.payload)
            break
          case FRAME_AUDIO_CONFIG:
            setAudioSupported(true)
            void audio.configure(frame.sampleRate, frame.channels)
            break
          case FRAME_AUDIO_DATA:
            audio.decodePacket(frame.ptsUs, frame.payload)
            break
          case FRAME_SESSION_STATS:
            setFps(frame.stats.fps)
            setSessionState(frame.stats.state)
            setReconnectAttempt(frame.stats.reconnectAttempt)
            setScreenOff(frame.stats.screenOff)
            if (frame.stats.state === 'STREAMING') {
              setSessionError('')
            }
            break
          case FRAME_SESSION_ALERT:
            if (frame.alert.code === 'WARN_INPUT_PERMISSION_DENIED') {
              setRomGuideVendor(frame.alert.vendor || bootstrap.device.vendor || 'generic')
            } else if (frame.alert.code === 'WARN_AUDIO_UNAVAILABLE') {
              setAudioSupported(false)
            }
            break
        }
      }

      ws.onerror = () => {
        // triggers onclose retry
      }

      ws.onclose = () => {
        if (closed || wsAutoRetryPausedRef.current) return
        audio.resetBuffer()
        video.resetForReconnect()
        reconnectTimer = setTimeout(connectWS, wsRetryDelay)
        wsRetryDelay = Math.min(4000, wsRetryDelay * 2)
      }
    }

    connectWS()
    focusIMEProxy()

    return () => {
      closed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      try {
        wsRef.current?.close()
      } catch {
        // ignore
      }
      wsRef.current = null
      inputCtrl.dispose()
      video.dispose()
      audio.dispose()
      inputRef.current = null
      videoRef.current = null
      audioRef.current = null
    }
  }, [bootstrap, wsUrl, sendBinary, focusIMEProxy])

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const fileItems = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file')
    if (fileItems.length === 0) return
    const allApkMime = fileItems.every((i) => i.type === 'application/vnd.android.package-archive')
    setDragKind(allApkMime ? 'apk' : 'any')
  }

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDragKind('none')
  }

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragKind('none')
    if (!bootstrap) return
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return

    const paths = files.map((f) => window.phoneMirror.getPathForFile(f)).filter(Boolean)
    if (paths.length === 0) {
      // Surface feedback instead of silently swallowing virtual/non-local drops (R2DR-005).
      upsertTask({
        taskId: `drop_err_${Date.now()}`,
        kind: 'file_push',
        serial: bootstrap.serial,
        state: 'failed',
        progress: 100,
        fileName: files[0]?.name || 'Drop',
        errorMessage: t('mirror.dropUnsupported'),
        updatedAtUnixMs: Date.now()
      })
      return
    }

    const apks = paths.filter((p) => p.toLowerCase().endsWith('.apk'))
    const regular = paths.filter((p) => !p.toLowerCase().endsWith('.apk'))

    for (const apk of apks) {
      try {
        const res = await window.phoneMirror.installAPK(bootstrap.serial, apk)
        upsertTask(res.task)
      } catch (err) {
        upsertTask({
          taskId: `apk_err_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
          kind: 'apk_install',
          serial: bootstrap.serial,
          state: 'failed',
          progress: 100,
          fileName: apk.split(/[\\/]/).pop() || 'APK',
          errorMessage: (err as Error).message,
          updatedAtUnixMs: Date.now()
        })
      }
    }
    if (regular.length > 0) {
      try {
        const res = await window.phoneMirror.pushFiles(bootstrap.serial, regular)
        upsertTask(res.task)
      } catch (err) {
        upsertTask({
          taskId: `push_err_${Date.now()}`,
          kind: 'file_push',
          serial: bootstrap.serial,
          state: 'failed',
          progress: 100,
          fileName: regular[0].split(/[\\/]/).pop() || 'Files',
          errorMessage: (err as Error).message,
          updatedAtUnixMs: Date.now()
        })
      }
    }
  }

  const toggleScreenOff = async () => {
    if (!bootstrap) return
    const prev = screenOff
    const next = !prev
    setScreenOff(next)
    try {
      await window.phoneMirror.patchMirror(activeSessionIdRef.current, bootstrap.device.deviceKey, {
        screenOff: next
      })
    } catch {
      setScreenOff(prev)
    }
  }

  const toggleClipboardSync = async () => {
    if (!bootstrap) return
    const prev = clipboardSync
    const next = !prev
    setClipboardSync(next)
    try {
      await window.phoneMirror.patchMirror(activeSessionIdRef.current, bootstrap.device.deviceKey, {
        clipboardSync: next
      })
    } catch {
      setClipboardSync(prev)
    }
  }

  const toggleInputMode = async () => {
    if (!bootstrap) return
    const prev = inputMode
    const next: InputMode = prev === 'hybrid' ? 'uhid' : 'hybrid'
    setInputMode(next)
    inputModeRef.current = next
    inputRef.current?.resetUHID()
    try {
      await window.phoneMirror.patchMirror(activeSessionIdRef.current, bootstrap.device.deviceKey, {
        inputMode: next
      })
    } catch {
      setInputMode(prev)
      inputModeRef.current = prev
    }
  }

  const toggleAlwaysOnTop = async () => {
    if (!bootstrap) return
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    await window.phoneMirror.setAlwaysOnTop(activeSessionIdRef.current, next)
  }

  const toggleGhostMode = async () => {
    if (!bootstrap) return
    const next = !ghostMode
    const res = await window.phoneMirror.setGhostMode(activeSessionIdRef.current, next, ghostOpacity)
    setGhostMode(res.enabled)
    setGhostOpacity(res.opacity)
  }

  const handleGhostOpacityChange = (val: number) => {
    setGhostOpacity(val)
    void window.phoneMirror.setGhostOpacity(activeSessionIdRef.current, val)
  }

  const handleLaunchApp = async (app: InstalledApp) => {
    if (!bootstrap) return
    const hevcSupported = await detectHevcHardwareSupport()
    await window.phoneMirror.openAppWindow(bootstrap.serial, app.package, app.name, hevcSupported)
  }

  const handleToggleMute = () => {
    if (!bootstrap) return
    if (muted || volume === 0) {
      const restoredVol = volume > 0 ? volume : lastNonZeroVolumeRef.current || 0.5
      setMuted(false)
      setVolume(restoredVol)
      void window.phoneMirror.updateDevicePref(bootstrap.device.deviceKey, {
        muted: false,
        volume: restoredVol
      })
    } else {
      lastNonZeroVolumeRef.current = volume
      setMuted(true)
      void window.phoneMirror.updateDevicePref(bootstrap.device.deviceKey, { muted: true })
    }
  }

  const handleVolumeChange = (v: number) => {
    if (!bootstrap) return
    const nextMuted = v === 0
    if (v > 0) {
      lastNonZeroVolumeRef.current = v
    }
    setVolume(v)
    setMuted(nextMuted)
    void window.phoneMirror.updateDevicePref(bootstrap.device.deviceKey, {
      volume: v,
      muted: nextMuted
    })
  }

  const isWifi = bootstrap?.device.connectionType === 'wifi'

  return (
    <div
      className="flex h-full w-full flex-col bg-black text-white"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={(e) => void handleDrop(e)}
    >
      {/* Ultra-slim 28px frameless title bar */}
      <div className="pm-drag-region flex h-[28px] shrink-0 items-center justify-between border-b border-white/10 bg-[#0d111a] px-2.5 text-[11px] text-slate-300">
        <div className="flex min-w-0 items-center gap-1.5">
          {isWifi ? (
            <Wifi className="h-3 w-3 shrink-0 text-violet-400" aria-hidden="true" />
          ) : (
            <Usb className="h-3 w-3 shrink-0 text-sky-400" aria-hidden="true" />
          )}
          <span className="truncate font-medium text-slate-100" title={deviceFullInfo || deviceTitle}>
            {deviceTitle}
          </span>
          {sessionState === 'STREAMING' && (
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 tabular-nums text-[10px] leading-none ${
                fps >= 24
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-white/10 text-slate-300'
              }`}
            >
              {fps} FPS
            </span>
          )}
        </div>

        <div className="pm-no-drag flex items-center gap-1">
          <button
            type="button"
            title={t('mirror.toolbar.alwaysOnTop')}
            aria-label={t('mirror.toolbar.alwaysOnTop')}
            aria-pressed={alwaysOnTop}
            onClick={() => void toggleAlwaysOnTop()}
            className={`pm-focus-ring rounded p-1 transition-colors hover:bg-white/10 ${
              alwaysOnTop ? 'bg-blue-500/20 text-blue-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            <ArrowUpToLine className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            title={t('nav.close')}
            aria-label={t('nav.close')}
            onClick={() => void window.phoneMirror.closeMirror(activeSessionIdRef.current)}
            className="pm-focus-ring rounded p-1 text-slate-400 transition-colors hover:bg-rose-600 hover:text-white"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main black-bar-free video stage + always-docked external right toolbar */}
      <div className="relative flex flex-1 overflow-hidden bg-black">
        <div className="relative flex-1 overflow-hidden bg-black">
          <canvas
            ref={canvasRef}
            className="block h-full w-full cursor-default"
            onContextMenu={(e) => e.preventDefault()}
            onMouseDown={(e) => {
              // Prevent Chromium's default mousedown focus-clear from blurring the hidden IME proxy textarea!
              e.preventDefault()
              focusIMEProxy()
            }}
            onPointerDown={(e) => {
              focusIMEProxy()
              if (canvasRef.current) inputRef.current?.handlePointerDown(e.nativeEvent, canvasRef.current)
            }}
            onPointerMove={(e) => {
              if (canvasRef.current) inputRef.current?.handlePointerMove(e.nativeEvent, canvasRef.current)
            }}
            onPointerUp={(e) => {
              if (canvasRef.current) inputRef.current?.handlePointerUp(e.nativeEvent, canvasRef.current)
              focusIMEProxy()
            }}
            onPointerCancel={(e) => {
              if (canvasRef.current) inputRef.current?.handlePointerCancel(e.nativeEvent, canvasRef.current)
            }}
            onWheel={(e) => {
              if (canvasRef.current) inputRef.current?.handleWheel(e.nativeEvent, canvasRef.current)
            }}
          />

          {/* Transparent always-focused IME proxy textarea for native Chinese/Japanese/Emoji IME */}
          <textarea
            ref={imeProxyRef}
            aria-label="IME Input Proxy"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            style={{
              position: 'fixed',
              left: 0,
              top: 28,
              width: 1,
              height: 1,
              opacity: 0,
              padding: 0,
              border: 0,
              outline: 'none',
              resize: 'none',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              pointerEvents: 'none'
            }}
            onCompositionStart={() => inputRef.current?.handleCompositionStart()}
            onCompositionEnd={(e) => {
              const text = e.data || e.currentTarget.value
              e.currentTarget.value = ''
              inputRef.current?.handleCompositionEnd(text)
            }}
            onInput={(e) => {
              const native = e.nativeEvent as InputEvent | undefined
              const val = e.currentTarget.value
              if (!native?.isComposing) {
                e.currentTarget.value = ''
                inputRef.current?.handleProxyTextInput(val, native?.inputType)
              }
            }}
            onKeyDown={(e) => {
              void inputRef.current?.handleKeyDown(e.nativeEvent)
            }}
            onKeyUp={(e) => {
              inputRef.current?.handleKeyUp(e.nativeEvent)
            }}
          />

          {/* Connecting / Reconnecting / Disconnected / Error overlay (preserves window position & size) */}
          {(sessionState === 'STARTING' ||
            sessionState === 'RECONNECTING' ||
            sessionState === 'DISCONNECTED_WAIT_MANUAL' ||
            sessionState === 'ERROR' ||
            sessionState === 'CLOSED') && (
            <div
              role={sessionState === 'ERROR' ? 'alert' : 'status'}
              aria-live="polite"
              className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/75 p-4 text-center backdrop-blur-sm"
            >
              {sessionState === 'DISCONNECTED_WAIT_MANUAL' || sessionState === 'ERROR' || sessionState === 'CLOSED' ? (
                <>
                  {sessionState === 'ERROR' && <AlertCircle className="mb-2 h-6 w-6 text-rose-400" aria-hidden="true" />}
                  <p className="text-sm font-medium text-slate-100">
                    {sessionState === 'ERROR'
                      ? t('mirror.sessionError')
                      : t('mirror.disconnectedManual')}
                  </p>
                  {sessionError && (
                    <p className="select-text mt-1 max-w-xs break-words text-xs text-slate-300">{sessionError}</p>
                  )}
                  <button
                    type="button"
                    disabled={reconnectingManual}
                    onClick={() => void handleManualReconnect()}
                    className="pm-focus-ring mt-3 inline-flex items-center gap-1.5 rounded-lg bg-pm-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pm-accent-hover active:scale-[0.98] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${reconnectingManual ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {t('mirror.reconnectNow')}
                  </button>
                </>
              ) : (
                <>
                  <Loader2 className="h-6 w-6 animate-spin text-blue-400" aria-hidden="true" />
                  <p className="mt-2.5 text-xs text-slate-200">
                    {sessionState === 'RECONNECTING'
                      ? `${t('mirror.reconnecting')} (#${reconnectAttempt})...`
                      : t('mirror.connecting')}
                  </p>
                </>
              )}
            </div>
          )}

          {/* Drag-and-drop overlay */}
          {dragKind !== 'none' && (
            <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-blue-400 bg-blue-950/70 backdrop-blur-sm">
              <span className="rounded-lg bg-slate-900/90 px-4 py-2 text-center text-sm font-medium text-blue-200">
                {dragKind === 'apk' ? t('mirror.dropApk') : t('mirror.dropAny')}
              </span>
            </div>
          )}
        </div>

        <FloatingToolbar
          locale={locale}
          audioSupported={audioSupported}
          muted={muted}
          volume={volume}
          screenOff={screenOff}
          clipboardSync={clipboardSync}
          inputMode={inputMode}
          ghostMode={ghostMode}
          ghostOpacity={ghostOpacity}
          onBack={() => sendBinary(encodeActionCmd(ACTION_CMD_BACK))}
          onHome={() => sendBinary(encodeActionCmd(ACTION_CMD_HOME))}
          onRecents={() => sendBinary(encodeActionCmd(ACTION_CMD_APP_SWITCH))}
          onVolUp={() => sendBinary(encodeActionCmd(ACTION_CMD_VOL_UP))}
          onVolDown={() => sendBinary(encodeActionCmd(ACTION_CMD_VOL_DOWN))}
          onToggleMute={handleToggleMute}
          onVolumeChange={handleVolumeChange}
          onToggleScreenOff={() => void toggleScreenOff()}
          onScreenshot={() => void handleScreenshot()}
          onRotate={() => sendBinary(encodeActionCmd(ACTION_CMD_ROTATE))}
          onToggleClipboardSync={() => void toggleClipboardSync()}
          onToggleInputMode={() => void toggleInputMode()}
          onOpenFiles={() => setFileBrowserOpen(true)}
          onOpenMedia={() => setMediaGalleryOpen(true)}
          onOpenApps={() => setAppLauncherOpen(true)}
          onToggleGhostMode={() => void toggleGhostMode()}
          onGhostOpacityChange={handleGhostOpacityChange}
        />
      </div>

      {ghostMode && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-2 z-40 flex justify-center px-3"
        >
          <span className="rounded-full border border-blue-400/40 bg-slate-950/90 px-3 py-1 text-[11px] font-medium text-blue-200 shadow-lg">
            {t('mirror.ghostBanner')}
          </span>
        </div>
      )}

      {/* Top-anchored Toasts inside MirrorWindow keep Android's bottom dock and gesture bar unobstructed */}
      <TransferToast
        locale={locale}
        tasks={tasks}
        screenshotNotice={screenshotNotice}
        position="top"
        onCancelTask={(id) => void window.phoneMirror.cancelTransfer(id)}
        onDismissTask={dismissTask}
        onOpenFolder={(p) => void window.phoneMirror.showInFolder(p)}
      />

      {romGuideVendor && (
        <RomPermissionGuide
          locale={locale}
          mode="rom"
          vendor={romGuideVendor}
          onClose={() => setRomGuideVendor(null)}
        />
      )}

      {bootstrap && (
        <MediaGalleryModal
          locale={locale}
          open={mediaGalleryOpen}
          serial={bootstrap.serial}
          deviceTitle={baseDeviceTitle}
          onClose={() => setMediaGalleryOpen(false)}
          onTaskStarted={upsertTask}
        />
      )}

      {bootstrap && (
        <AppLauncherDrawer
          locale={locale}
          open={appLauncherOpen}
          serial={bootstrap.serial}
          deviceTitle={baseDeviceTitle}
          onClose={() => setAppLauncherOpen(false)}
          onLaunchApp={handleLaunchApp}
        />
      )}

      {bootstrap && (
        <FileBrowserDrawer
          locale={locale}
          open={fileBrowserOpen}
          serial={bootstrap.serial}
          deviceTitle={deviceTitle}
          onClose={() => setFileBrowserOpen(false)}
          onTaskStarted={upsertTask}
        />
      )}
    </div>
  )
}
