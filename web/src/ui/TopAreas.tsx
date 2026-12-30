import { useEffect, useMemo, useState } from 'react'
import { useT, type Key } from '../i18n'
import { getMetric } from '../lib/metrics'
import { offsetFrom } from '../lib/offset'
import { colorAt } from '../map/colors'
import { mapRef } from '../map/instance'
import type { TopItem } from '../map/types'
import { useStore } from '../state/store'
import { useDisplay, useGazetteer } from './hooks'
import { coordLabel } from './Inspector'
import { qualityKey } from './quality'

const MIN_SALES = 3
const SHOWN = 15
/** Farther than this from any known place, a cell is labelled by its coordinates instead. */
const NAME_RADIUS_KM = 60
/** Closer than this to a place's centre, the cell is simply "in" that place. */
const IN_PLACE_KM = 1.5

export function TopAreas() {
  const t = useT()
  const top = useStore((s) => s.top)
  const metric = useStore((s) => s.metric)
  const manifest = useStore((s) => s.manifest)
  const palette = useStore((s) => s.settings.palette)
  const [dir, setDir] = useState<'hi' | 'lo'>('hi')
  const { fmt, ctx } = useDisplay()
  const gaz = useGazetteer()
  const def = getMetric(metric)

  useEffect(() => {
    mapRef.get()?.rescan()
  }, [metric])

  const items = useMemo(() => {
    const solid = top.filter((i) => i.n === null || i.n >= MIN_SALES)
    const sorted = [...solid].sort((a, b) => (dir === 'hi' ? b.value - a.value : a.value - b.value))
    return sorted.slice(0, SHOWN)
  }, [top, dir])

  // Hex cells carry no name; borrow the nearest known town or district.
  const names = useMemo(
    () =>
      items.map((it: TopItem) => {
        if (it.name) return it.name
        const hit = gaz?.nearest(it.lng, it.lat, NAME_RADIUS_KM)
        if (!hit) return coordLabel(it.lat, it.lng)
        const { km, dir: compass } = offsetFrom(hit, it.lat, it.lng)
        if (km < IN_PLACE_KM) return hit.name
        return t('top.offset', {
          km: km < 10 ? km.toFixed(1) : String(Math.round(km)),
          dir: t(`dir.${compass}` as Key),
          place: hit.name,
        })
      }),
    [items, gaz, t],
  )

  const heading = t(`top.${dir}.${def.top}` as Key)
  const quality = (id: string) => manifest?.datasets.find((d) => d.id === id)?.quality ?? 'observed'
  const count = new Intl.NumberFormat(ctx.locale)

  return (
    <section className="hm-section">
      <h3>{t('top.heading')}</h3>
      <div className="hm-seg hm-seg-wide" role="radiogroup" aria-label={t('top.heading')}>
        <button type="button" role="radio" aria-checked={dir === 'hi'} className={dir === 'hi' ? 'is-on' : ''} onClick={() => setDir('hi')}>
          {t(`top.hi.${def.top}` as Key)}
        </button>
        <button type="button" role="radio" aria-checked={dir === 'lo'} className={dir === 'lo' ? 'is-on' : ''} onClick={() => setDir('lo')}>
          {t(`top.lo.${def.top}` as Key)}
        </button>
      </div>
      <p className="hm-hint">{t('top.hint', { metric: t(`metric.${metric as 'p'}`) })}</p>
      {items.length === 0 ? (
        <p className="hm-hint">{t('top.empty')}</p>
      ) : (
        <ol className="hm-rank" aria-label={heading}>
          {items.map((it, i) => (
            <li key={it.key}>
              <button
                type="button"
                onClick={() => mapRef.get()?.focus(it.lng, it.lat, { zoom: Math.min(15, (useStore.getState().view?.zoom ?? 8) + 1.5) })}
              >
                <span className="hm-rank-n">{i + 1}</span>
                <span className="hm-rank-name">
                  {names[i]}
                  <small>
                    {it.n !== null ? `${t('info.sales', { n: count.format(Math.round(it.n)) })} · ` : ''}
                    {t(qualityKey(quality(it.datasetId), it.q))}
                  </small>
                </span>
                <span className="hm-rank-val">
                  <i className="hm-dot" style={{ background: colorAt(def, it.value, palette) }} aria-hidden />
                  {fmt(metric, it.value)}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {def.facetable && <p className="hm-hint hm-hint-sub">{t('top.minSales', { n: MIN_SALES })}</p>}
    </section>
  )
}
