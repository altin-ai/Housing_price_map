import { useEffect, useState, type ReactNode } from 'react'
import { useT } from '../i18n'
import { track } from '../lib/analytics'
import { mapRef } from '../map/instance'
import { hashFor, useStore } from '../state/store'
import { IconInfo, IconLink, IconMenu, IconSettings } from './icons'

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function Header({ search }: { search: ReactNode }) {
  const t = useT()
  const drawerOpen = useStore((s) => s.drawerOpen)
  const setDrawerOpen = useStore((s) => s.setDrawerOpen)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const setAboutOpen = useStore((s) => s.setAboutOpen)
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)

  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(null), 2200)
    return () => window.clearTimeout(id)
  }, [copied])

  const share = async (): Promise<void> => {
    const state = useStore.getState()
    const url = `${location.origin}${location.pathname}${hashFor(state, mapRef.get()?.getView() ?? null)}`
    const ok = await copyText(url)
    track('share')
    setCopied(ok ? 'ok' : 'fail')
    if (!ok) window.prompt(t('header.shareManual'), url)
  }

  return (
    <header className="hm-header">
      <button
        type="button" className="hm-icon-btn hm-menu-btn" aria-label={t('header.menu')} aria-expanded={drawerOpen}
        aria-controls="hm-sidebar" onClick={() => setDrawerOpen(!drawerOpen)}
      >
        <IconMenu />
      </button>
      <h1 className="hm-brand">
        <img className="hm-logo" src="./favicon.svg" alt="" width={28} height={28} />
        <span className="hm-brand-text">{t('app.title')}</span>
      </h1>
      <div className="hm-search-slot">{search}</div>
      <div className="hm-header-actions">
        <button type="button" className="hm-icon-btn" onClick={share} aria-label={t('header.share')} title={t('header.share')}>
          <IconLink />
        </button>
        <button type="button" className="hm-icon-btn" onClick={() => setSettingsOpen(true)} aria-label={t('header.settings')} title={t('header.settings')}>
          <IconSettings />
        </button>
        <button type="button" className="hm-icon-btn" onClick={() => setAboutOpen(true)} aria-label={t('header.about')} title={t('header.about')}>
          <IconInfo />
        </button>
      </div>
      {copied === 'ok' && <div className="hm-toast" role="status">{t('header.copied')}</div>}
    </header>
  )
}
