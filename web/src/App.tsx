import { useEffect } from 'react'
import { loadManifest } from './data/manifest'
import { setLanguage, SUPPORTED_LANGS, useI18n, useT } from './i18n'
import { startAnalytics } from './lib/analytics'
import { loadRates } from './lib/fx'
import { detectLang } from './lib/locale'
import { decodeHash } from './lib/url'
import { mapRef } from './map/instance'
import { effectiveSettings, hashFor, useStore } from './state/store'
import { AboutDialog } from './ui/AboutDialog'
import { Header } from './ui/Header'
import { Inspector } from './ui/Inspector'
import { Legend } from './ui/Legend'
import { MapView } from './ui/MapView'
import { SearchSlot } from './ui/SearchSlot'
import { SettingsDialog } from './ui/SettingsDialog'
import { Sidebar } from './ui/Sidebar'
import { Tooltip } from './ui/Tooltip'

function useBootstrap(): void {
  const lang = useStore((s) => effectiveSettings(s).lang)

  useEffect(() => {
    void setLanguage(lang ?? detectLang(SUPPORTED_LANGS))
  }, [lang])

  useEffect(() => {
    const st = useStore.getState()
    let cancelled = false
    loadManifest().then(
      async (m) => {
        if (cancelled) return
        st.setManifest(m)
        st.setRates({ ...m.fx.rates, USD: 1 })
        const live = await loadRates(m.fx)
        if (!cancelled) st.setRates(live.rates)
      },
      (e: unknown) => st.setManifestError(e instanceof Error ? e.message : String(e)),
    )
    startAnalytics()
    return () => {
      cancelled = true
    }
  }, [])

  // Keep the address bar in sync with the state so any view can be shared by copying the URL.
  useEffect(() => {
    let timer = 0
    const write = (): void => {
      const s = useStore.getState()
      const view = s.view ? { zoom: s.view.zoom, lat: s.view.lat, lng: s.view.lng } : null
      const hash = hashFor(s, view)
      if (hash !== location.hash && (hash || location.hash)) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
    }
    const unsub = useStore.subscribe(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(write, 400)
    })
    const onHash = (): void => useStore.getState().applyShare(decodeHash(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => {
      unsub()
      window.clearTimeout(timer)
      window.removeEventListener('hashchange', onHash)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const s = useStore.getState()
      if (s.settingsOpen || s.aboutOpen) return
      if (s.selected) {
        s.setSelected(null)
        mapRef.get()?.clearSelection()
      } else if (s.drawerOpen) s.setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

export function App() {
  useBootstrap()
  const t = useT()
  const lang = useI18n((s) => s.lang)
  const manifest = useStore((s) => s.manifest)
  const error = useStore((s) => s.manifestError)

  useEffect(() => {
    document.title = `${t('app.title')} — ${t('app.tagline')}`
  }, [t, lang])

  if (error) {
    return (
      <div className="hm-splash" role="alert">
        <h1>{t('app.title')}</h1>
        <p>{t('app.manifestFailed')}</p>
        <small>{error}</small>
        <button type="button" className="hm-btn hm-btn-primary" onClick={() => location.reload()}>{t('app.retry')}</button>
      </div>
    )
  }
  if (!manifest) {
    return (
      <div className="hm-splash" role="status">
        <span className="hm-spinner" aria-hidden />
        <p>{t('app.loading')}</p>
      </div>
    )
  }

  return (
    <div className="hm-app">
      <Header search={<SearchSlot />} />
      <div className="hm-main">
        <Sidebar />
        <main className="hm-stage">
          <MapView />
          <Inspector />
          <Legend />
          <Tooltip />
        </main>
      </div>
      <SettingsDialog />
      <AboutDialog />
    </div>
  )
}
