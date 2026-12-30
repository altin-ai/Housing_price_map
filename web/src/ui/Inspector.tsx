import { useEffect, useMemo, useState } from 'react'
import { queryPoint, type PointResult } from '../data/pointQuery'
import { datasetName, useI18n, useT } from '../i18n'
import { METRICS, getMetric } from '../lib/metrics'
import { reverseGeocode } from '../lib/reverse'
import { scalePosition, colorAt } from '../map/colors'
import { mapRef } from '../map/instance'
import type { Suggestion } from '../search/types'
import { useStore, wantedFacet } from '../state/store'
import { useDisplay } from './hooks'
import { IconClose, IconPin, IconPlus } from './icons'
import { qualityKey } from './quality'

export const coordLabel = (lat: number, lng: number): string =>
  `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(4)}°${lng >= 0 ? 'E' : 'W'}`

export function useLocationData(lng: number | null, lat: number | null) {
  const manifest = useStore((s) => s.manifest)
  const type = useStore((s) => s.type)
  const beds = useStore((s) => s.beds)
  const [data, setData] = useState<PointResult | null>(null)
  useEffect(() => {
    if (!manifest || lng === null || lat === null) {
      setData(null)
      return
    }
    const ac = new AbortController()
    setData(null)
    queryPoint(manifest, lng, lat, wantedFacet({ type, beds }), ac.signal).then(setData, () => {})
    return () => ac.abort()
  }, [manifest, lng, lat, type, beds])
  return data
}

export function Inspector() {
  const t = useT()
  const lang = useI18n((s) => s.lang)
  const selected = useStore((s) => s.selected)
  const setSelected = useStore((s) => s.setSelected)
  const addPin = useStore((s) => s.addPin)
  const pins = useStore((s) => s.pins)
  const manifest = useStore((s) => s.manifest)
  const metric = useStore((s) => s.metric)
  const palette = useStore((s) => s.settings.palette)
  const { fmt } = useDisplay()
  const [place, setPlace] = useState<Suggestion | null>(null)

  const lng = selected?.lng ?? null
  const lat = selected?.lat ?? null
  const data = useLocationData(lng, lat)

  const known = selected?.place ?? null
  useEffect(() => {
    setPlace(null)
    if (lng === null || lat === null || known) return
    const ac = new AbortController()
    reverseGeocode(lat, lng, lang, ac.signal).then(setPlace, () => {})
    return () => ac.abort()
  }, [lng, lat, lang, known])

  const rows = useMemo(() => {
    if (!data) return []
    const ids = METRICS.filter((m) => data.metrics[m.id] && m.id !== 'n').map((m) => m.id)
    const first = ids.filter((id) => id === metric)
    const rest = ids.filter((id) => id !== metric)
    return [...first, ...rest]
  }, [data, metric])

  if (!selected) return null

  const named = known ?? (place ? { label: place.label, detail: place.detail ?? '' } : null)
  const title = known?.label ?? data?.name ?? selected.info?.name ?? named?.label ?? t('inspector.selected')
  const subtitle = named && title !== named.label ? [named.label, named.detail].filter(Boolean).join(' · ') : named?.detail ?? ''
  const pinned = pins.some((p) => Math.hypot(p.lat - selected.lat, p.lng - selected.lng) <= 1e-4)
  const sources = (data?.datasets ?? [])
    .map((id) => manifest?.datasets.find((d) => d.id === id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d))

  const close = (): void => {
    setSelected(null)
    mapRef.get()?.clearSelection()
  }

  return (
    <aside className="hm-inspector" aria-label={t('inspector.aria')}>
      <header>
        <div>
          <h2>{title}</h2>
          <p className="hm-sub">{subtitle || coordLabel(selected.lat, selected.lng)}</p>
        </div>
        <button type="button" className="hm-icon-btn" onClick={close} aria-label={t('common.close')}>
          <IconClose />
        </button>
      </header>

      {!data && <p className="hm-hint">{t('inspector.loading')}</p>}
      {data && rows.length === 0 && <p className="hm-hint">{t('inspector.none')}</p>}
      {rows.length > 0 && (
        <table className="hm-table">
          <tbody>
            {rows.map((id) => {
              const hit = data!.metrics[id]!
              const def = getMetric(id)
              return (
                <tr key={id} className={id === metric ? 'is-current' : ''}>
                  <th scope="row">{t(`metric.${id}`)}</th>
                  <td>
                    <span className="hm-dot" style={{ background: colorAt(def, hit.value, palette) }} aria-hidden />
                    <strong>{fmt(id, hit.value)}</strong>
                    <span className="hm-meter" aria-hidden>
                      <i style={{ width: `${scalePosition(def, hit.value) * 100}%` }} />
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {data?.facetFallback && <p className="hm-hint">{t('inspector.facetFallback')}</p>}

      <div className="hm-actions">
        <button
          type="button" className="hm-btn hm-btn-primary" disabled={pinned}
          onClick={() => addPin({ lat: selected.lat, lng: selected.lng, label: title })}
        >
          {pinned ? <IconPin /> : <IconPlus />} {pinned ? t('inspector.pinned') : t('inspector.pin')}
        </button>
        <button
          type="button" className="hm-btn"
          onClick={() => mapRef.get()?.flyTo(selected.lng, selected.lat, Math.min(15, (useStore.getState().view?.zoom ?? 8) + 3))}
        >
          {t('inspector.zoom')}
        </button>
      </div>

      {sources.length > 0 && (
        <p className="hm-source">
          {sources.map((d) => (
            <span key={d.id}>
              {datasetName(t, d)} · {d.period} · {t(qualityKey(d.quality, null))}
            </span>
          ))}
        </p>
      )}
    </aside>
  )
}
