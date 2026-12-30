import type { MetricDef } from '../lib/metrics'
import type { Scale } from './colors'

export const LOCAL_LOW = 0.05
export const LOCAL_HIGH = 0.95

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  const a = sorted[lo]!
  const b = sorted[hi]!
  return a + (b - a) * (pos - lo)
}

const to = (def: MetricDef, v: number): number => (def.log ? Math.log(Math.max(v, 1e-3)) : v)

/**
 * "Relative to this view" colour scale: the 5th-95th percentile of what is on screen, so one outlier does not wash
 * out the rest. Returns `current` while the change is small so the colours do not flicker as the map is nudged.
 */
export function nextLocalScale(def: MetricDef, values: number[], current: Scale | null): Scale | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b)
  if (v.length < 8) return current
  let lo = quantile(v, LOCAL_LOW)
  let hi = quantile(v, LOCAL_HIGH)
  if (def.ramp === 'change') {
    // Diverging ramp: keep zero in the middle.
    const m = Math.max(Math.abs(lo), Math.abs(hi), 0.01)
    lo = -m
    hi = m
  } else if (!(hi > lo)) {
    const mid = lo || 1
    lo = mid * 0.9
    hi = mid * 1.1
  }
  const next: Scale = { min: lo, max: hi }
  if (!current) return next
  const span = Math.abs(to(def, current.max) - to(def, current.min)) || 1
  const dLo = Math.abs(to(def, next.min) - to(def, current.min)) / span
  const dHi = Math.abs(to(def, next.max) - to(def, current.max)) / span
  return Math.max(dLo, dHi) < 0.08 ? current : next
}
