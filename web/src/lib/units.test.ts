import { describe, expect, it } from 'vitest'
import { METRICS, type UnitKind } from './metrics'
import { formatValue, fromDisplay, legendTicks, M2_TO_FT2, niceTicks, toDisplay, unitLabel, type UnitCtx } from './units'

const ctx = (o: Partial<UnitCtx> = {}): UnitCtx => ({
  currency: 'USD',
  rate: 1,
  areaUnit: 'm2',
  locale: 'en',
  sfx: { mo: '/mo', yr: '/yr', per1000: 'per 1,000' },
  ...o,
})

describe('conversion', () => {
  const eur = ctx({ currency: 'EUR', rate: 0.9, areaUnit: 'ft2' })

  it('scales canonical USD and m² into the display currency and area unit', () => {
    expect(toDisplay('money', 100_000, eur)).toBeCloseTo(90_000)
    expect(toDisplay('area', 100, eur)).toBeCloseTo(100 * M2_TO_FT2, 6)
    expect(toDisplay('moneyPerArea', 1000, eur)).toBeCloseTo(900 / M2_TO_FT2, 6)
    expect(toDisplay('density', 1000, eur)).toBeCloseTo(2590, 0)
    expect(toDisplay('percent', 12, eur)).toBe(12)
  })

  it('round-trips every unit kind, so range filters stored in canonical units survive a settings change', () => {
    const units = [...new Set(METRICS.map((m) => m.unit))] as UnitKind[]
    for (const c of [ctx(), eur, ctx({ rate: 151.2 })]) {
      for (const u of units) expect(fromDisplay(u, toDisplay(u, 123.456, c), c), u).toBeCloseTo(123.456, 8)
    }
  })
})

describe('formatValue', () => {
  const usd = ctx()
  const ft2 = ctx({ areaUnit: 'ft2' })

  it('writes money compactly from 10,000 up and in full below', () => {
    expect(formatValue('money', 450_000, usd)).toBe('$450K')
    expect(formatValue('money', 1_200_000, usd)).toBe('$1.2M')
    expect(formatValue('money', 8_500, usd)).toBe('$8,500')
    expect(formatValue('money', 450_000, ctx({ currency: 'JPY', rate: 150 }))).toBe('¥67.5M')
  })

  it('adds the area unit and period', () => {
    expect(formatValue('moneyPerArea', 5000, usd)).toBe('$5,000/m²')
    expect(formatValue('moneyPerArea', 5000, ft2)).toBe('$465/ft²')
    expect(formatValue('moneyPerMonth', 1800, usd)).toBe('$1,800/mo')
    expect(formatValue('moneyPerYear', 52_000, usd)).toBe('$52K/yr')
  })

  it('writes floor area and lot size in the chosen unit, with hectares and acres for big plots', () => {
    expect(formatValue('area', 100, ft2)).toBe('1,076 ft²')
    expect(formatValue('lot', 300, usd)).toBe('300 m²')
    expect(formatValue('lot', 20_000, usd)).toBe('2 ha')
    expect(formatValue('lot', 300, ft2)).toBe('3,229 ft²')
    expect(formatValue('lot', 20_000, ft2)).toBe('4.9 ac')
  })

  it('signs changes and keeps counts and densities readable', () => {
    expect(formatValue('change', 3.14, usd)).toBe('+3.1%')
    expect(formatValue('change', -2, usd)).toBe('-2%')
    expect(formatValue('change', 0, usd)).toBe('0%')
    expect(formatValue('percent', 61.234, usd)).toBe('61.2%')
    expect(formatValue('ratio', 8.46, usd)).toBe('8.5×')
    expect(formatValue('year', 1975.2, usd)).toBe('1975')
    expect(formatValue('count', 1_500_000, usd)).toBe('1.5M')
    expect(formatValue('count', 12_345, usd)).toBe('12.3K')
    expect(formatValue('count', 840, usd)).toBe('840')
    expect(formatValue('perThousand', 4.56, usd)).toBe('4.6 per 1,000')
    expect(formatValue('density', 1000, ft2)).toBe('2,590/mi²')
  })

  it('formats in the locale of the display context', () => {
    expect(formatValue('money', 1234, ctx({ locale: 'de', currency: 'EUR' }))).toMatch(/^1\.234\s€$/)
  })
})

describe('unitLabel', () => {
  it('captions axes with the currency and area unit in use', () => {
    expect(unitLabel('money', ctx({ currency: 'EUR' }))).toBe('EUR')
    expect(unitLabel('moneyPerArea', ctx({ areaUnit: 'ft2' }))).toBe('USD/ft²')
    expect(unitLabel('moneyPerMonth', ctx())).toBe('USD/mo')
    expect(unitLabel('density', ctx({ areaUnit: 'ft2' }))).toBe('/mi²')
    expect(unitLabel('change', ctx())).toBe('%')
  })
})

describe('niceTicks', () => {
  it('picks round steps on a linear axis', () => {
    expect(niceTicks(0, 1_000_000, false)).toEqual([0, 200_000, 400_000, 600_000, 800_000, 1_000_000])
    expect(niceTicks(-20, 20, false)).toEqual([-20, -10, 0, 10, 20])
  })

  it('picks 1-2-5 ticks on a log axis', () => {
    expect(niceTicks(25_000, 4_000_000, true)).toEqual([50_000, 100_000, 200_000, 500_000, 1_000_000, 2_000_000])
  })

  it('has no ticks for an empty range', () => {
    expect(niceTicks(5, 5, false)).toEqual([])
  })
})

describe('legendTicks', () => {
  it('labels the ticks in display units but reports canonical values for placing them on the scale', () => {
    const eur = ctx({ currency: 'EUR', rate: 0.9 })
    const ticks = legendTicks('money', true, { min: 25_000, max: 4_000_000 }, eur)
    expect(ticks.map((t) => t.label)).toEqual(['€50K', '€100K', '€200K', '€500K', '€1M', '€2M'])
    expect(ticks[0]!.value).toBeCloseTo(50_000 / 0.9, 6)
  })
})
