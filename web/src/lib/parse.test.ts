import { describe, expect, it } from 'vitest'
import { parseAmount, snapDisplay } from './parse'

describe('parseAmount', () => {
  it.each([
    ['250000', 250_000],
    ['250,000', 250_000],
    ['250 000', 250_000],
    ['1,234,567', 1_234_567],
    ['1,234.56', 1234.56],
    ['1.234,56', 1234.56],
    ['1.2m', 1_200_000],
    ['1,5m', 1_500_000],
    ['450k', 450_000],
    ['2B', 2e9],
    ['€ 1 200 000', 1_200_000],
  ])('reads "%s" as %d', (text, value) => {
    expect(parseAmount(text)).toBeCloseTo(value, 6)
  })

  it('reads a lone separator by the locale: three digits after "." are thousands in German, not in English', () => {
    expect(parseAmount('250.000', 'de')).toBe(250_000)
    expect(parseAmount('250.000', 'en')).toBe(250)
    expect(parseAmount('250,000', 'en')).toBe(250_000)
    expect(parseAmount('1,5', 'de')).toBe(1.5)
    expect(parseAmount('1.5m', 'de')).toBe(1_500_000)
  })

  it('treats a separator that repeats as grouping in every locale', () => {
    expect(parseAmount('1.234.567', 'en')).toBe(1_234_567)
    expect(parseAmount('1.234.567', 'de')).toBe(1_234_567)
  })

  it('returns null when there is no number', () => {
    for (const text of ['', '  ', 'abc', 'k', '€']) expect(parseAmount(text)).toBeNull()
  })
})

describe('snapDisplay', () => {
  it('keeps two significant digits from 1,000 up and three below', () => {
    expect(snapDisplay(123_456)).toBe(120_000)
    expect(snapDisplay(987.654)).toBe(988)
    expect(snapDisplay(0.123456)).toBe(0.123)
    expect(snapDisplay(0)).toBe(0)
  })

  it('rounds to whole numbers for integer metrics', () => {
    expect(snapDisplay(1975.4, true)).toBe(1975)
  })
})
