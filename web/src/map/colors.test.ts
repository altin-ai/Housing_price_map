import { describe, expect, it } from 'vitest'
import { getMetric } from '../lib/metrics'
import { colorAt, colorExpression, gradientCss, rampStops, scalePosition, valueAt } from './colors'

const price = getMetric('p')
const own = getMetric('own')
const walk = getMetric('walk')

describe('scalePosition and valueAt', () => {
  it('place values on the fixed global scale, logarithmically for prices', () => {
    expect(scalePosition(price, 25_000)).toBe(0)
    expect(scalePosition(price, 4_000_000)).toBe(1)
    expect(scalePosition(price, Math.sqrt(25_000 * 4_000_000))).toBeCloseTo(0.5, 10)
    expect(scalePosition(own, 25)).toBe(0.25)
  })

  it('clamp what lies outside the scale, including zero and negative prices', () => {
    expect(scalePosition(price, 1)).toBe(0)
    expect(scalePosition(price, 0)).toBe(0)
    expect(scalePosition(price, -5)).toBe(0)
    expect(scalePosition(price, 50_000_000)).toBe(1)
    expect(scalePosition(own, 150)).toBe(1)
  })

  it('can use another scale, such as the one of the current view', () => {
    const view = { min: 100_000, max: 1_000_000 }
    expect(scalePosition(price, 100_000, view)).toBe(0)
    expect(scalePosition(price, 1_000_000, view)).toBe(1)
    expect(scalePosition(price, 25_000, view)).toBe(0)
    expect(scalePosition(price, 300_000, { min: 5, max: 5 })).toBe(0)
  })

  it('are inverses', () => {
    for (const def of [price, own, walk, getMetric('p2i')]) {
      for (const t of [0, 0.1, 0.5, 0.9, 1]) {
        expect(scalePosition(def, valueAt(def, t)), `${def.id} ${t}`).toBeCloseTo(t, 9)
      }
    }
    expect(valueAt(price, 0)).toBeCloseTo(25_000, 3)
    expect(valueAt(price, 1)).toBeCloseTo(4_000_000, 3)
  })
})

describe('colorAt', () => {
  it('starts and ends on the end colours of the ramp', () => {
    expect(colorAt(price, 25_000, 'standard')).toBe('rgb(59,111,182)')
    expect(colorAt(price, 4_000_000, 'standard')).toBe('rgb(122,31,107)')
    expect(colorAt(walk, 0, 'standard')).toBe('rgb(215,48,39)')
    expect(colorAt(walk, 100, 'standard')).toBe('rgb(26,152,80)')
    expect(colorAt(price, 25_000, 'colorblind')).toBe('rgb(68,1,84)')
  })

  it('blends between the two stops around a value', () => {
    expect(colorAt(own, 50, 'standard')).toBe('rgb(249,218,122)')
  })

  it('uses the scale it is given', () => {
    expect(colorAt(price, 100_000, 'standard', { min: 100_000, max: 1_000_000 })).toBe('rgb(59,111,182)')
  })
})

describe('gradientCss', () => {
  it('spreads the stops of the ramp evenly, matching the map colours', () => {
    const css = gradientCss(price, 'standard')
    expect(css.startsWith('linear-gradient(to right, #3b6fb6 0.0%, ')).toBe(true)
    expect(css.endsWith(', #7a1f6b 100.0%)')).toBe(true)
    expect(css.match(/%/g)).toHaveLength(rampStops(price, 'standard').length)
    expect(gradientCss(price, 'colorblind', 'to top')).toContain('linear-gradient(to top, #440154')
  })
})

describe('colorExpression', () => {
  it('colours on the logarithm of the value for log scales, never taking the log of zero', () => {
    const e = colorExpression(price, 'p_A', 'standard') as unknown[]
    expect(e.slice(0, 3)).toEqual(['interpolate', ['linear'], ['ln', ['max', ['to-number', ['get', 'p_A']], 1e-3]]])
    expect(e).toHaveLength(3 + 2 * rampStops(price, 'standard').length)
    expect(e[3]).toBeCloseTo(Math.log(25_000), 10)
    expect(e[4]).toBe('#3b6fb6')
    expect(e.at(-2)).toBeCloseTo(Math.log(4_000_000), 10)
    expect(e.at(-1)).toBe('#7a1f6b')
  })

  it('colours linear metrics on the value itself, stops ascending', () => {
    const e = colorExpression(own, 'own', 'standard') as unknown[]
    expect(e[2]).toEqual(['to-number', ['get', 'own']])
    const stops = e.slice(3).filter((_, i) => i % 2 === 0) as number[]
    expect(stops[0]).toBe(0)
    expect(stops.at(-1)).toBe(100)
    expect(stops).toEqual([...stops].sort((a, b) => a - b))
  })

  it('can be recoloured for the scale of the current view', () => {
    const e = colorExpression(price, 'p', 'standard', { min: 100_000, max: 1_000_000 }) as unknown[]
    expect(e[3]).toBeCloseTo(Math.log(100_000), 10)
  })
})
