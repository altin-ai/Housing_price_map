import { useState } from 'react'
import { useT } from '../i18n'
import { FILTERABLE, getMetric, type MetricId } from '../lib/metrics'
import { parseAmount, snapDisplay } from '../lib/parse'
import { factor } from '../lib/units'
import { scalePosition, valueAt } from '../map/colors'
import { useStore } from '../state/store'
import { useAvailableMetrics, useDisplay } from './hooks'
import { IconClose } from './icons'

const STEPS = 1000

function RangeRow({ metric, onRemove }: { metric: MetricId; onRemove: () => void }) {
  const t = useT()
  const def = getMetric(metric)
  const { ctx, unit } = useDisplay()
  const range = useStore((s) => s.ranges[metric]) ?? [null, null]
  const setRange = useStore((s) => s.setRange)
  const k = factor(def.unit, ctx)
  const integer = def.unit === 'year' || def.unit === 'index' || def.unit === 'count'
  const [lo, hi] = range

  const toPos = (v: number | null, end: number): number => (v === null ? end : Math.round(scalePosition(def, v) * STEPS))
  const fromPos = (p: number): number => snapDisplay(valueAt(def, p / STEPS) * k, integer) / k
  const loPos = toPos(lo, 0)
  const hiPos = toPos(hi, STEPS)

  const commit = (nlo: number | null, nhi: number | null): void => {
    if (nlo !== null && nhi !== null && nlo > nhi) [nlo, nhi] = [nhi, nlo]
    setRange(metric, nlo, nhi)
  }

  const fmtInput = (v: number | null): string => (v === null ? '' : String(snapDisplay(v * k, integer)))
  const parseInput = (s: string): number | null => {
    const d = parseAmount(s, ctx.locale)
    return d === null ? null : d / k
  }

  const label = t(`metric.${metric}`)
  const caption = unit(metric)

  return (
    <div className="hm-range">
      <div className="hm-range-head">
        <span className="hm-range-title">{label}{caption && <small> ({caption})</small>}</span>
        <button type="button" className="hm-icon-btn hm-icon-sm" onClick={onRemove} aria-label={`${t('filters.remove')}: ${label}`}>
          <IconClose width={14} height={14} />
        </button>
      </div>
      <div className="hm-dual">
        <input
          type="range" min={0} max={STEPS} step={1} value={loPos} aria-label={`${label} ${t('filters.min')}`}
          onChange={(e) => {
            const p = Math.min(Number(e.target.value), hiPos)
            commit(p <= 0 ? null : fromPos(p), hi)
          }}
        />
        <input
          type="range" min={0} max={STEPS} step={1} value={hiPos} aria-label={`${label} ${t('filters.max')}`}
          onChange={(e) => {
            const p = Math.max(Number(e.target.value), loPos)
            commit(lo, p >= STEPS ? null : fromPos(p))
          }}
        />
        <div className="hm-dual-track" aria-hidden>
          <div className="hm-dual-fill" style={{ left: `${(loPos / STEPS) * 100}%`, right: `${100 - (hiPos / STEPS) * 100}%` }} />
        </div>
      </div>
      <div className="hm-range-inputs">
        <label>
          <span className="hm-sr">{t('filters.min')}</span>
          <input
            key={`lo-${lo}`} type="text" inputMode="decimal" placeholder={t('filters.noMin')} defaultValue={fmtInput(lo)}
            onBlur={(e) => commit(parseInput(e.target.value), hi)}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        </label>
        <span aria-hidden>–</span>
        <label>
          <span className="hm-sr">{t('filters.max')}</span>
          <input
            key={`hi-${hi}`} type="text" inputMode="decimal" placeholder={t('filters.noMax')} defaultValue={fmtInput(hi)}
            onBlur={(e) => commit(lo, parseInput(e.target.value))}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        </label>
      </div>
    </div>
  )
}

export function RangeFilters() {
  const t = useT()
  const ranges = useStore((s) => s.ranges)
  const removeRange = useStore((s) => s.removeRange)
  const available = useAvailableMetrics()
  const [pending, setPending] = useState<MetricId[]>([])

  const active = Object.keys(ranges) as MetricId[]
  const rows = [...active, ...pending.filter((m) => !active.includes(m))]
  const addable = FILTERABLE.filter((m) => available.has(m) && !rows.includes(m))

  return (
    <div>
      {rows.map((m) => (
        <RangeRow
          key={m}
          metric={m}
          onRemove={() => {
            removeRange(m)
            setPending((p) => p.filter((x) => x !== m))
          }}
        />
      ))}
      {addable.length > 0 && (
        <label className="hm-add-filter">
          <span className="hm-sr">{t('filters.add')}</span>
          <select
            value=""
            onChange={(e) => {
              const m = e.target.value as MetricId
              if (m) setPending((p) => [...p, m])
            }}
          >
            <option value="">+ {t('filters.add')}</option>
            {addable.map((m) => (
              <option key={m} value={m}>{t(`metric.${m}`)}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}
