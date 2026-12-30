import { describe, expect, it } from 'vitest'
import { getMetric } from '../lib/metrics'
import { nextLocalScale, quantile } from './localScale'

const own = getMetric('own')
const price = getMetric('p')
const growth = getMetric('g1')
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('quantile', () => {
  it('interpolates between the neighbouring values', () => {
    const v = [1, 2, 3, 4, 5]
    expect(quantile(v, 0)).toBe(1)
    expect(quantile(v, 0.25)).toBe(2)
    expect(quantile(v, 0.5)).toBe(3)
    expect(quantile(v, 0.1)).toBeCloseTo(1.4, 10)
    expect(quantile(v, 1)).toBe(5)
    expect(quantile([7], 0.9)).toBe(7)
  })

  it('has no answer for nothing', () => {
    expect(quantile([], 0.5)).toBeNaN()
  })
})

describe('nextLocalScale', () => {
  it('waits for enough values and keeps the current scale meanwhile', () => {
    const current = { min: 1, max: 2 }
    expect(nextLocalScale(own, [1, 2, 3, 4, 5, 6, 7], null)).toBeNull()
    expect(nextLocalScale(own, [1, 2, 3, 4, 5, 6, 7], current)).toBe(current)
    expect(nextLocalScale(own, [...range(1, 7), NaN, Infinity], null)).toBeNull()
  })

  it('spans the 5th to 95th percentile, so one outlier does not wash out the colours', () => {
    const s = nextLocalScale(own, range(1, 100), null)!
    expect(s.min).toBeCloseTo(5.95, 10)
    expect(s.max).toBeCloseTo(95.05, 10)
    const withOutlier = nextLocalScale(own, [...range(1, 100), 1e9], null)!
    expect(withOutlier.max).toBeLessThan(100)
  })

  it('keeps zero in the middle for changes', () => {
    const s = nextLocalScale(growth, range(-5, 15), null)!
    expect(s).toEqual({ min: -14, max: 14 })
    expect(nextLocalScale(growth, Array(10).fill(0), null)).toEqual({ min: -0.01, max: 0.01 })
  })

  it('gives a constant series a band of ±10 %', () => {
    const s = nextLocalScale(price, Array(10).fill(300_000), null)!
    expect(s.min).toBeCloseTo(270_000, 6)
    expect(s.max).toBeCloseTo(330_000, 6)
  })

  it('keeps the current scale for small moves and takes the new one for large moves', () => {
    const current = { min: 5.95, max: 95.05 }
    expect(nextLocalScale(own, range(4, 103), current)).toBe(current)
    expect(nextLocalScale(own, range(11, 110), current)).toEqual({ min: expect.closeTo(15.95, 10), max: expect.closeTo(105.05, 10) })
  })

  it('judges moves of log scales by their ratio, not their difference', () => {
    // 5th and 95th percentile are exactly the 2nd and 20th of 21 sorted values.
    const values = Array.from({ length: 21 }, (_, i) => (i === 0 ? 1e4 : i === 20 ? 9e6 : 150_000 + ((i - 1) * 850_000) / 18))
    const current = { min: 100_000, max: 1_000_000 }
    const next = nextLocalScale(price, values, current)!
    expect(next).not.toBe(current)
    expect(next.min).toBeCloseTo(150_000, 3)
    expect(next.max).toBeCloseTo(1_000_000, 3)
  })
})
