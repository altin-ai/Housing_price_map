import type { UnitKind } from './metrics'

export type AreaUnit = 'm2' | 'ft2'

export const M2_TO_FT2 = 10.7639104167
export const KM2_TO_MI2 = 0.386102159
export const M2_PER_ACRE = 4046.8564224

/** Display settings used by every formatter. `rate` = display currency units per 1 USD. */
export interface UnitCtx {
  currency: string
  rate: number
  areaUnit: AreaUnit
  locale: string
  /** Translated suffixes: per month / per year / per 1,000 residents. */
  sfx: { mo: string; yr: string; per1000: string }
}

/** display = canonical * factor (every conversion we use is a pure scale). */
export function factor(unit: UnitKind, ctx: UnitCtx): number {
  const ft2 = ctx.areaUnit === 'ft2'
  switch (unit) {
    case 'money':
    case 'moneyPerMonth':
    case 'moneyPerYear':
      return ctx.rate
    case 'moneyPerArea':
      return ft2 ? ctx.rate / M2_TO_FT2 : ctx.rate
    case 'area':
    case 'lot':
      return ft2 ? M2_TO_FT2 : 1
    case 'density':
      return ft2 ? 1 / KM2_TO_MI2 : 1
    default:
      return 1
  }
}

export const toDisplay = (unit: UnitKind, v: number, ctx: UnitCtx): number => v * factor(unit, ctx)
export const fromDisplay = (unit: UnitKind, d: number, ctx: UnitCtx): number => d / factor(unit, ctx)

const nfCache = new Map<string, Intl.NumberFormat>()
function nf(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(opts)}`
  let f = nfCache.get(key)
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, opts)
    } catch {
      f = new Intl.NumberFormat('en', { ...opts, currency: opts.currency && opts.currency.length === 3 ? opts.currency : undefined })
    }
    nfCache.set(key, f)
  }
  return f
}

export const areaLabel = (ctx: UnitCtx): string => (ctx.areaUnit === 'ft2' ? 'ft²' : 'm²')
export const distLabel = (ctx: UnitCtx): string => (ctx.areaUnit === 'ft2' ? 'mi²' : 'km²')

export function fmtMoney(d: number, ctx: UnitCtx, opts: { compact?: boolean } = {}): string {
  const compact = opts.compact ?? Math.abs(d) >= 10_000
  return nf(ctx.locale, {
    style: 'currency',
    currency: ctx.currency,
    notation: compact ? 'compact' : 'standard',
    maximumFractionDigits: compact ? 1 : Math.abs(d) < 100 ? 2 : 0,
    minimumFractionDigits: 0,
  }).format(d)
}

const fmtNum = (d: number, ctx: UnitCtx, digits = 0, compact = false): string => {
  const short = compact && Math.abs(d) >= 10_000
  return nf(ctx.locale, {
    // Compact units keep one decimal, otherwise 1.5M would print as "2M".
    maximumFractionDigits: short ? Math.max(digits, 1) : digits,
    minimumFractionDigits: 0,
    notation: short ? 'compact' : 'standard',
  }).format(d)
}

/** Short, unit-aware text for a canonical value. */
export function formatValue(unit: UnitKind, v: number, ctx: UnitCtx, opts: { compact?: boolean } = {}): string {
  const d = toDisplay(unit, v, ctx)
  switch (unit) {
    case 'money':
      return fmtMoney(d, ctx, opts)
    case 'moneyPerArea':
      return `${fmtMoney(d, ctx, { compact: opts.compact ?? d >= 100_000 })}/${areaLabel(ctx)}`
    case 'moneyPerMonth':
      return `${fmtMoney(d, ctx, { compact: opts.compact ?? d >= 100_000 })}${ctx.sfx.mo}`
    case 'moneyPerYear':
      return `${fmtMoney(d, ctx, opts)}${ctx.sfx.yr}`
    case 'area':
      return `${fmtNum(d, ctx)} ${areaLabel(ctx)}`
    case 'lot':
      if (ctx.areaUnit === 'ft2') {
        return v >= M2_PER_ACRE ? `${fmtNum(v / M2_PER_ACRE, ctx, 1)} ac` : `${fmtNum(d, ctx)} ft²`
      }
      return v >= 10_000 ? `${fmtNum(v / 10_000, ctx, 1)} ha` : `${fmtNum(d, ctx)} m²`
    case 'percent':
      return `${fmtNum(d, ctx, 1)}%`
    case 'change':
      return `${nf(ctx.locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(d)}%`
    case 'count':
      return fmtNum(d, ctx, 0, true)
    case 'ratio':
      return `${fmtNum(d, ctx, 1)}×`
    case 'index':
      return fmtNum(d, ctx)
    case 'year':
      return String(Math.round(d))
    case 'density':
      return `${fmtNum(d, ctx, 0, true)}/${distLabel(ctx)}`
    case 'perThousand':
      return `${fmtNum(d, ctx, d < 10 ? 1 : 0)} ${ctx.sfx.per1000}`
  }
}

/** Unit caption for axes and legends. */
export function unitLabel(unit: UnitKind, ctx: UnitCtx): string {
  switch (unit) {
    case 'money':
      return ctx.currency
    case 'moneyPerArea':
      return `${ctx.currency}/${areaLabel(ctx)}`
    case 'moneyPerMonth':
      return `${ctx.currency}${ctx.sfx.mo}`
    case 'moneyPerYear':
      return `${ctx.currency}${ctx.sfx.yr}`
    case 'area':
    case 'lot':
      return areaLabel(ctx)
    case 'percent':
    case 'change':
      return '%'
    case 'ratio':
      return '×'
    case 'index':
      return '0–100'
    case 'density':
      return `/${distLabel(ctx)}`
    case 'perThousand':
      return ctx.sfx.per1000
    default:
      return ''
  }
}

export interface Tick {
  /** Canonical value. */
  value: number
  label: string
}

const NICE_LOG: number[][] = [[1, 2, 5], [1, 3], [1]]

/** "Nice" tick values inside [lo, hi] (display units). */
export function niceTicks(lo: number, hi: number, log: boolean, maxCount = 7): number[] {
  if (!(hi > lo)) return []
  if (log && lo > 0) {
    const e0 = Math.floor(Math.log10(lo))
    const e1 = Math.ceil(Math.log10(hi))
    let best: number[] = []
    for (const mant of NICE_LOG) {
      const out: number[] = []
      for (let e = e0; e <= e1; e++) {
        for (const m of mant) {
          const v = m * 10 ** e
          if (v >= lo * 0.9999 && v <= hi * 1.0001) out.push(v)
        }
      }
      best = out
      if (out.length <= maxCount && out.length >= 3) break
    }
    return best
  }
  const span = hi - lo
  for (const base of [1, 2, 2.5, 5, 10]) {
    const mag = 10 ** Math.floor(Math.log10(span / 8))
    const step = base * mag
    if (span / step <= maxCount) {
      const out: number[] = []
      for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)))
      return out
    }
  }
  return [lo, hi]
}

/** Legend ticks for a metric on a (canonical) scale, labelled in display units. */
export function legendTicks(
  unit: UnitKind, log: boolean, scale: { min: number; max: number }, ctx: UnitCtx, maxCount = 7,
): Tick[] {
  const k = factor(unit, ctx)
  return niceTicks(scale.min * k, scale.max * k, log, maxCount).map((d) => {
    const value = d / k
    return { value, label: formatValue(unit, value, ctx) }
  })
}
