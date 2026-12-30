import { LANGUAGES, useI18n, useT } from '../i18n'
import { analyticsConfigured, analyticsOptedOut, setAnalyticsOptOut } from '../lib/analytics'
import { currencyCodes } from '../lib/fx'
import { currencyName, detectCurrency } from '../lib/locale'
import { effectiveSettings, useStore, type Settings as SettingsState } from '../state/store'
import { Modal } from './Modal'
import { useDisplay } from './hooks'
import { useMemo, useState } from 'react'

export function SettingsDialog() {
  const t = useT()
  const lang = useI18n((s) => s.lang)
  const open = useStore((s) => s.settingsOpen)
  const close = useStore((s) => s.setSettingsOpen)
  const setSettings = useStore((s) => s.setSettings)
  const rates = useStore((s) => s.rates)
  const settings = useStore((s) => s.settings)
  const linkSettings = useStore((s) => s.linkSettings)
  const eff = useMemo(() => effectiveSettings({ settings, linkSettings }), [settings, linkSettings])
  const { currency } = useDisplay()
  const [optOut, setOptOut] = useState(analyticsOptedOut())

  if (!open) return null
  const codes = rates ? currencyCodes(rates) : ['USD']

  return (
    <Modal title={t('settings.title')} onClose={() => close(false)}>
      <div className="hm-form">
        <label>
          <span>{t('settings.currency')}</span>
          <select
            value={eff.currency ?? ''}
            onChange={(e) => setSettings({ currency: e.target.value === '' ? null : e.target.value })}
          >
            <option value="">{t('settings.currency.auto', { cur: detectCurrency() })}</option>
            <option value="local">{t('settings.currency.local')}</option>
            {codes.map((c) => (
              <option key={c} value={c}>{c} — {currencyName(c, lang)}</option>
            ))}
          </select>
          <small>{t('settings.currency.now', { cur: currency })}</small>
        </label>

        <label>
          <span>{t('settings.area')}</span>
          <select
            value={eff.areaUnit ?? ''}
            onChange={(e) => setSettings({ areaUnit: e.target.value === '' ? null : (e.target.value as SettingsState['areaUnit']) })}
          >
            <option value="">{t('settings.auto')}</option>
            <option value="m2">m² (km², ha)</option>
            <option value="ft2">ft² (mi², acres)</option>
          </select>
        </label>

        <label>
          <span>{t('settings.language')}</span>
          <select value={eff.lang ?? ''} onChange={(e) => setSettings({ lang: e.target.value === '' ? null : e.target.value })}>
            <option value="">{t('settings.auto')}</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>{l.name}</option>
            ))}
          </select>
        </label>

        <label>
          <span>{t('settings.palette')}</span>
          <select value={eff.palette} onChange={(e) => setSettings({ palette: e.target.value as SettingsState['palette'] })}>
            <option value="standard">{t('settings.palette.standard')}</option>
            <option value="colorblind">{t('settings.palette.colorblind')}</option>
          </select>
        </label>

        <label>
          <span>{t('settings.opacity')} ({Math.round(eff.opacity * 100)}%)</span>
          <input
            type="range" min={20} max={100} step={5} value={Math.round(eff.opacity * 100)}
            onChange={(e) => setSettings({ opacity: Number(e.target.value) / 100 })}
          />
        </label>

        {analyticsConfigured() && (
          <label className="hm-check">
            <input
              type="checkbox" checked={optOut}
              onChange={(e) => {
                setAnalyticsOptOut(e.target.checked)
                setOptOut(e.target.checked)
              }}
            />
            <span>{t('settings.analytics')}</span>
          </label>
        )}
      </div>
    </Modal>
  )
}
