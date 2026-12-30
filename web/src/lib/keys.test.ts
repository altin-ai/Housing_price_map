import { describe, expect, it } from 'vitest'
import { areaCountry, dataset, detail, fr, uk } from '../test/datasets'
import {
  datasetSupportsFacet, detailHasKey, facetCode, metricFacets, resolveFacet, splitFacet, supportedFacets, tileKey, typeSupport,
} from './keys'

describe('facet codes', () => {
  it('join type and bedrooms, keeping studios (zero bedrooms)', () => {
    expect(facetCode({ type: 'A', beds: 2 })).toBe('A2')
    expect(facetCode({ type: '', beds: 0 })).toBe('0')
    expect(facetCode({ type: 'H', beds: null })).toBe('H')
    expect(facetCode({ type: '', beds: null })).toBe('')
  })

  it('split back into the two parts, and treat anything else as no facet', () => {
    expect(splitFacet('A2')).toEqual({ type: 'A', beds: '2' })
    expect(splitFacet('3')).toEqual({ type: '', beds: '3' })
    expect(splitFacet('D')).toEqual({ type: 'D', beds: '' })
    expect(splitFacet('')).toEqual({ type: '', beds: '' })
    expect(splitFacet('AB7')).toEqual({ type: '', beds: '' })
  })

  it('name tile properties', () => {
    expect(tileKey('p', '')).toBe('p')
    expect(tileKey('p', 'A2')).toBe('p_A2')
  })
})

describe('typeSupport', () => {
  it('serves detached, semi-detached and terraced homes through houses when that is all there is', () => {
    const houses = new Set(['A', 'H'])
    expect(typeSupport(houses, 'A')).toBe('exact')
    expect(typeSupport(houses, 'D')).toBe('approx')
    expect(typeSupport(houses, 'T')).toBe('approx')
    expect(typeSupport(houses, 'O')).toBe('none')
    expect(typeSupport(new Set(['A']), 'D')).toBe('none')
    expect(typeSupport(new Set(['D', 'H']), 'D')).toBe('exact')
  })
})

describe('datasetSupportsFacet', () => {
  it('needs the type, the bedroom count and, for both, the cross product', () => {
    expect(datasetSupportsFacet(fr(), 'A', '')).toBe(true)
    expect(datasetSupportsFacet(fr(), 'D', '')).toBe(false)
    expect(datasetSupportsFacet(fr(), '', '2')).toBe(true)
    expect(datasetSupportsFacet(fr(), 'A', '2')).toBe(true)
    expect(datasetSupportsFacet(uk(), '', '2')).toBe(false)
    const noCross = dataset({ id: 'x', facets: { types: ['A'], beds: [1, 2], cross: false } })
    expect(datasetSupportsFacet(noCross, 'A', '')).toBe(true)
    expect(datasetSupportsFacet(noCross, '', '2')).toBe(true)
    expect(datasetSupportsFacet(noCross, 'A', '2')).toBe(false)
  })
})

describe('detailHasKey', () => {
  const ds = fr()

  it('always offers the all-homes value of a published metric', () => {
    expect(detailHasKey(ds, detail(['p']), 'p', '')).toBe(true)
    expect(detailHasKey(ds, detail(['p']), 'm', '')).toBe(false)
  })

  it('never splits metrics that are not transaction statistics', () => {
    expect(detailHasKey(ds, detail(['inc'], { facets: 'all' }), 'inc', 'A')).toBe(false)
  })

  it('follows the facet spec of the layer', () => {
    expect(detailHasKey(ds, detail(['p'], { facets: 'base' }), 'p', 'A')).toBe(false)
    expect(detailHasKey(ds, detail(['p'], { facets: 'types' }), 'p', 'A')).toBe(true)
    expect(detailHasKey(ds, detail(['p'], { facets: 'types' }), 'p', 'A2')).toBe(false)
    expect(detailHasKey(ds, detail(['p'], { facets: 'types' }), 'p', '2')).toBe(false)
    expect(detailHasKey(ds, detail(['p'], { facets: 'all' }), 'p', 'A2')).toBe(true)
    expect(detailHasKey(ds, detail(['p'], { facets: ['A', 'H2'] }), 'p', 'A')).toBe(true)
    expect(detailHasKey(ds, detail(['p'], { facets: ['A', 'H2'] }), 'p', 'A2')).toBe(false)
  })

  it('only splits by bedrooms the metrics the layer says it does', () => {
    const d = detail(['p', 'm'], { facets: 'all', bedMetrics: ['p'] })
    expect(detailHasKey(ds, d, 'p', 'A2')).toBe(true)
    expect(detailHasKey(ds, d, 'm', 'A2')).toBe(false)
    expect(detailHasKey(ds, d, 'm', 'A')).toBe(true)
  })

  it('only splits the metrics the layer says it splits, by type or bedrooms', () => {
    const d = detail(['p', 'rent'], { facets: 'all', facetMetrics: ['p'] })
    expect(detailHasKey(ds, d, 'p', 'A')).toBe(true)
    expect(detailHasKey(ds, d, 'rent', 'A')).toBe(false)
    expect(detailHasKey(ds, d, 'rent', '2')).toBe(false)
    expect(detailHasKey(ds, d, 'rent', '')).toBe(true)
  })

  it('does not offer splits the dataset does not have at all', () => {
    expect(detailHasKey(uk(), detail(['p'], { facets: 'all' }), 'p', '2')).toBe(false)
  })
})

describe('resolveFacet', () => {
  it('keeps what the dataset can serve', () => {
    expect(resolveFacet(fr(), { type: 'A', beds: 2 })).toEqual({
      facet: { type: 'A', beds: 2 }, broaderType: false, droppedType: false, droppedBeds: false, exact: true,
    })
  })

  it('reads detached, semi-detached and terraced as houses where the dataset has only houses', () => {
    for (const type of ['D', 'S', 'T']) {
      expect(resolveFacet(fr(), { type, beds: null })).toMatchObject({ facet: { type: 'H', beds: null }, broaderType: true, exact: false })
    }
    expect(resolveFacet(uk(), { type: 'T', beds: null })).toMatchObject({ facet: { type: 'T' }, exact: true })
  })

  it('drops a type nothing in the dataset matches', () => {
    expect(resolveFacet(fr(), { type: 'O', beds: 1 })).toMatchObject({ facet: { type: '', beds: 1 }, droppedType: true, exact: false })
  })

  it('drops bedrooms the dataset lacks, or that it cannot combine with a type', () => {
    expect(resolveFacet(uk(), { type: '', beds: 2 })).toMatchObject({ facet: { type: '', beds: null }, droppedBeds: true })
    expect(resolveFacet(uk(), { type: 'A', beds: 2 })).toMatchObject({ facet: { type: 'A', beds: null }, droppedBeds: true })
    const noCross = dataset({ id: 'x', facets: { types: ['A'], beds: [2], cross: false } })
    expect(resolveFacet(noCross, { type: 'A', beds: 2 })).toMatchObject({ facet: { type: 'A', beds: null }, droppedBeds: true })
    expect(resolveFacet(noCross, { type: '', beds: 2 })).toMatchObject({ facet: { type: '', beds: 2 }, exact: true })
  })
})

describe('metricFacets', () => {
  it('goes from the wanted split to the same type with any bedroom count', () => {
    expect(metricFacets('p', 'A2')).toEqual(['A2', 'A'])
    expect(metricFacets('p', '2')).toEqual(['2', ''])
    expect(metricFacets('m', 'A')).toEqual(['A'])
  })

  it('does not split anything else, or when nothing is wanted', () => {
    expect(metricFacets('inc', 'A2')).toEqual([''])
    expect(metricFacets('p', '')).toEqual([''])
  })
})

describe('supportedFacets', () => {
  it('collects what the datasets offer, to grey out the rest', () => {
    const { types, beds } = supportedFacets([uk(), fr(), areaCountry('us', 'US')])
    expect([...types].sort()).toEqual(['A', 'D', 'H', 'S', 'T'])
    expect([...beds].sort()).toEqual([0, 1, 2, 3, 4, 5])
  })
})
