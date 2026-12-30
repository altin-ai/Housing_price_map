import { describe, expect, it } from 'vitest'
import { diff } from './compare'
import { getMetric } from './metrics'

describe('diff', () => {
  const price = getMetric('p')

  it('shows prices and other positive quantities as a ratio to the first pin', () => {
    expect(diff(price, 150, 100, 'en')).toBe('+50%')
    expect(diff(price, 80, 100, 'en')).toBe('-20%')
    expect(diff(getMetric('ar'), 75, 100, 'en')).toBe('-25%')
  })

  it('says nothing when the values are about equal or the base cannot be a ratio', () => {
    expect(diff(price, 100, 100, 'en')).toBeNull()
    expect(diff(price, 99.7, 100, 'en')).toBeNull()
    expect(diff(price, 100, 0, 'en')).toBeNull()
  })

  it('shows metrics that are already percentages in percentage points', () => {
    expect(diff(getMetric('g1'), 5.5, 3, 'en')).toBe('+2.5 pp')
    expect(diff(getMetric('own'), 40, 55, 'en')).toBe('-15 pp')
    expect(diff(getMetric('g1'), 3.02, 3, 'en')).toBeNull()
  })

  it('shows index scores as a plain difference', () => {
    expect(diff(getMetric('walk'), 80, 70, 'en')).toBe('+10')
  })
})
