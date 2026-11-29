import React, { useCallback, useEffect, useMemo, useState } from 'react'
import ReactDOM from 'react-dom/client'
import type { AppConfig, GeneralConfig } from '../shared/types'
import { resolveLocale, translate } from './i18n'
import { Dashboard } from './pages/Dashboard'
import { MirrorWindow } from './pages/MirrorWindow'
import './theme/styles.css'

const App: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [initError, setInitError] = useState<string | null>(null)
  const [systemLocale, setSystemLocale] = useState(() => navigator.language || 'en-US')
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
  )
  const [platform, setPlatform] = useState<NodeJS.Platform>('darwin')
  const [hash, setHash] = useState(() => window.location.hash || '#/dashboard')

  const loadInitialState = useCallback(() => {
    setInitError(null)
    void Promise.all([window.phoneMirror.getEnv(), window.phoneMirror.getConfig()])
      .then(([env, cfg]) => {
        setSystemLocale(env.locale)
        setSystemDark(env.systemDark)
        setPlatform(env.platform)
        setConfig(cfg)
      })
      .catch((err) => {
        setInitError((err as Error)?.message || 'Unknown error')
      })
  }, [])

  useEffect(() => {
    const onHash = () => setHash(window.location.hash || '#/dashboard')
    window.addEventListener('hashchange', onHash)
    loadInitialState()

    const unsubCfg = window.phoneMirror.onConfigUpdated((nextCfg) => setConfig(nextCfg))
    const unsubTheme = window.phoneMirror.onSystemThemeUpdated(({ systemDark: dark }) => {
      setSystemDark(dark)
    })

    return () => {
      window.removeEventListener('hashchange', onHash)
      unsubCfg()
      unsubTheme()
    }
  }, [loadInitialState])

  const isDark = useMemo(() => {
    const pref = config?.general.theme ?? 'system'
    if (pref === 'dark') return true
    if (pref === 'light') return false
    return systemDark
  }, [config?.general.theme, systemDark])

  const locale = useMemo(
    () => resolveLocale(config?.general.language ?? 'system', systemLocale),
    [config?.general.language, systemLocale]
  )

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark)
  }, [isDark])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const handleUpdateGeneral = async (patch: Partial<GeneralConfig>) => {
    await window.phoneMirror.updateGeneralConfig(patch)
  }

  if (initError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm font-medium text-rose-500">{translate(locale, 'app.initFailed')}</p>
        <p className="max-w-sm break-words text-xs text-slate-500 dark:text-slate-400">{initError}</p>
        <button
          type="button"
          onClick={loadInitialState}
          className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
        >
          {translate(locale, 'nav.retry')}
        </button>
      </div>
    )
  }

  if (!config) {
    return (
      <div className="flex h-full items-center justify-center bg-[var(--pm-bg)] text-xs text-slate-500 dark:text-slate-400">
        PhoneMirror...
      </div>
    )
  }

  const mirrorMatch = /^#\/mirror\/(.+)$/.exec(hash)
  if (mirrorMatch) {
    const sessionId = decodeURIComponent(mirrorMatch[1])
    return <MirrorWindow sessionId={sessionId} locale={locale} config={config} />
  }

  return (
    <Dashboard
      locale={locale}
      platform={platform}
      config={config}
      onUpdateGeneral={handleUpdateGeneral}
    />
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
