import { describe, expect, it } from 'vitest'
import { fr, uk, world } from '../test/datasets'
import { datasetsInView } from './hooks'

const ids = (ds: { id: string }[]) => ds.map((d) => d.id)

describe('datasetsInView', () => {
  const all = () => [world(), fr(), uk()]

  it('is everything while the view is not known yet', () => {
    expect(ids(datasetsInView(all(), null))).toEqual(['world', 'fr-dvf', 'uk-ppd'])
  })

  it('keeps only the datasets that overlap the view', () => {
    const paris: [number, number, number, number] = [2.2, 48.8, 2.5, 48.95]
    expect(ids(datasetsInView(all(), paris))).toEqual(['fr-dvf'])
  })

  it('lets national datasets replace the world estimates wherever they overlap', () => {
    const channel: [number, number, number, number] = [-3, 48, 3, 52]
    expect(ids(datasetsInView(all(), channel))).toEqual(['fr-dvf', 'uk-ppd'])
  })

  it('falls back to the world estimates where nothing national covers the view', () => {
    const tokyo: [number, number, number, number] = [139.5, 35.5, 140, 35.9]
    expect(ids(datasetsInView(all(), tokyo))).toEqual(['world'])
  })

  it('also lists the estimates next to national datasets while they are painted in the view', () => {
    const europe: [number, number, number, number] = [-20, 30, 40, 60]
    expect(ids(datasetsInView(all(), europe, true))).toEqual(['world', 'fr-dvf', 'uk-ppd'])
    expect(ids(datasetsInView(all(), europe, false))).toEqual(['fr-dvf', 'uk-ppd'])
  })
})
