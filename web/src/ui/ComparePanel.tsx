import { useEffect, useMemo, useState } from 'react'
import { queryPoint, type PointResult } from '../data/pointQuery'
import { useT } from '../i18n'
import { diff } from '../lib/compare'
import { getMetric } from '../lib/metrics'
import type { PinState } from '../lib/url'
import { colorAt, scalePosition } from '../map/colors'
import { mapRef } from '../map/instance'
import { useStore, wantedFacet } from '../state/store'
import { useDisplay } from './hooks'
import { IconClose, IconTrash } from './icons'

const ROWS = ['p', 'm', 'rent', 'yld', 'p2i', 'g1', 'g5', 'ar', 'lot', 'inc', 'own', 'den', 'walk', 'bike', 'trn', 'saf', 'crm']

function usePinsData(pins: PinState[]): (PointResult | null)[] {
  const manifest = useStore((s) => s.manifest)
  const type = useStore((s) => s.type)
  const beds = useStore((s) => s.beds)
  const [data, setData] = useState<(PointResult | null)[]>([])
  const key = JSON.stringify(pins.map((p) => [p.lat, p.lng]))
  useEffect(() => {
    if (!manifest || !pins.length) {
      setData([])
      return
    }
    const ac = new AbortController()
    const want = wantedFacet({ type, beds })
    Promise.all(pins.map((p) => queryPoint(manifest, p.lng, p.lat, want, ac.signal).catch(() => null))).then((r) => {
      if (!ac.signal.aborted) setData(r)
    })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manifest, key, type, beds])
  return data
}

export function ComparePanel() {
  const t = useT()
  const pins = useStore((s) => s.pins)
  const removePin = useStore((s) => s.removePin)
  const clearPins = useStore((s) => s.clearPins)
  const metric = useStore((s) => s.metric)
  const palette = useStore((s) => s.settings.palette)
  const { fmt, ctx } = useDisplay()
  const data = usePinsData(pins)

  const rows = useMemo(() => {
    const ids = [metric, ...ROWS.filter((r) => r !== metric)]
    return ids.filter((id) => data.some((d) => d?.metrics[id]))
  }, [data, metric])

  if (!pins.length) {
    return (
      <section className="hm-section">
        <h3>{t('compare.title')}</h3>
        <p className="hm-hint">{t('compare.empty')}</p>
      </section>
    )
  }

  return (
    <section className="hm-section">
      <h3>{t('compare.title')}</h3>
      <div className="hm-compare-scroll">
        <table className="hm-table hm-compare">
          <thead>
            <tr>
              <th />
              {pins.map((p, i) => (
                <th key={`${p.lat},${p.lng}`} scope="col">
                  <div className="hm-pin-head">
                    <button
                      type="button" className={`hm-pin-badge hm-pin-${i + 1}`} title={t('compare.show')}
                      onClick={() => mapRef.get()?.flyTo(p.lng, p.lat, Math.max(10, useStore.getState().view?.zoom ?? 10))}
                    >
                      {i + 1}
                    </button>
                    <span className="hm-pin-label" title={p.label}>{p.label}</span>
                    <button type="button" className="hm-icon-btn hm-icon-sm" onClick={() => removePin(i)} aria-label={`${t('compare.remove')}: ${p.label}`}>
                      <IconClose width={14} height={14} />
                    </button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((id) => {
              const def = getMetric(id)
              const base = data[0]?.metrics[id]?.value
              return (
                <tr key={id} className={id === metric ? 'is-current' : ''}>
                  <th scope="row">{t(`metric.${id as 'p'}`)}</th>
                  {pins.map((p, i) => {
                    const hit = data[i]?.metrics[id]
                    if (!hit) return <td key={`${p.lat},${p.lng}`} className="hm-na">–</td>
                    const d = i > 0 && base !== undefined ? diff(def, hit.value, base, ctx.locale) : null
                    return (
                      <td key={`${p.lat},${p.lng}`}>
                        <strong>{fmt(id, hit.value)}</strong>
                        {d && <small className="hm-diff">{d}</small>}
                        <span className="hm-meter" aria-hidden>
                          <i style={{ width: `${scalePosition(def, hit.value) * 100}%`, background: colorAt(def, hit.value, palette) }} />
                        </span>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="hm-hint">{t('compare.note')}</p>
      <button type="button" className="hm-btn" onClick={clearPins}><IconTrash /> {t('compare.clear')}</button>
    </section>
  )
}
