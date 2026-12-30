import type { MetricDef } from './metrics'

/** Units whose difference reads best as a ratio ("+25%"): positive quantities. */
const RELATIVE = new Set(['money', 'moneyPerArea', 'moneyPerMonth', 'moneyPerYear', 'area', 'lot', 'count', 'density', 'ratio', 'perThousand'])

/** Metrics that are already percentages: their difference is in percentage points, not a ratio. */
const POINTS = new Set<string>(['percent', 'change'])

/** How `v` differs from the first pin's value `base`, e.g. "+25%" or "-3.1 pp"; null when they are about equal. */
export function diff(def: MetricDef, v: number, base: number, locale: string): string | null {
  if (RELATIVE.has(def.unit)) {
    if (!(base > 0)) return null
    const r = v / base - 1
    if (Math.abs(r) < 0.005) return null
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(r)
  }
  const d = v - base
  if (Math.abs(d) < 0.05) return null
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(d)
  return POINTS.has(def.unit) ? `${n} pp` : n
}
