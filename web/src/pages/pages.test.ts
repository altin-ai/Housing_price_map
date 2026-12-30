import { describe, expect, it } from 'vitest'
import type { Dataset, Manifest } from '../data/manifest'
import { buildModel, slugify, weightedQuantile, type GazetteerCore } from './model'
import { renderPages, renderSitemap, type SiteInfo } from './render'
import { distanceKm, type LocalArea, type TileReader } from './tiles'

const dataset = (id: string, country: string, layers: string[]): Dataset => ({
  id, country, name: id, kind: 'area', quality: 'observed', files: [], bounds: [-180, -85, 180, 85], period: '2023-01 .. 2026-10',
  measure: '', metrics: ['p'], facets: { types: [], beds: [], cross: false },
  layers: layers.map((l) => ({ id: l, kind: 'area', file: 'main', minzoom: 0, maxzoom: 5, core: { facets: 'base', metrics: ['p'] } })),
  source: { name: 'Source <one>', url: 'https://example.org/', license: '', attribution: 'Credit' },
})

const manifest = {
  schema: 1, generated: '2026-12-30', fx: { base: 'USD', date: '', rates: {} },
  datasets: [dataset('uk-ppd', 'GB', ['h6', 'h7']), dataset('ca-census', 'CA', ['csd']), dataset('world', 'ZZ', ['wc'])],
} as Manifest

/** A square area about 2 km across. */
const area = (id: string, lat: number, lng: number, props: Record<string, unknown>, half = 0.01): LocalArea => ({
  id, name: null, lat, lng, props, contains: (a, b) => Math.abs(a - lat) < half && Math.abs(b - lng) < half,
})

const AREAS: Record<string, LocalArea[]> = {
  h7: [
    area('centre', 51.5, 0, { p: 900_000, n: 100 }),
    area('north', 51.53, 0, { p: 500_000, n: 300 }),
    area('far', 52.5, 0, { p: 100_000, n: 9000 }),
  ],
  h6: [area('big', 51.5, 0, { g1: -3 })],
  csd: [area('toronto', 43.6, -79.4, { p: 626_000 }, 0.2)],
  wc: [area('BR', -10, -55, { p: 80_500, inc: 14_000, q: 2 }), area('XX', 0, 0, { den: 3 })],
}
const tiles = {
  areasNear: (_d: Dataset, l: { id: string }, lat: number, lng: number, km: number) =>
    Promise.resolve(AREAS[l.id]!.filter((a) => distanceKm(a, { lat, lng }) < km + 20)),
  areasIn: (_d: Dataset, l: { id: string }) => Promise.resolve(AREAS[l.id]!),
} as unknown as TileReader

const core: GazetteerCore = {
  countries: [['GB', 'United Kingdom', '', 54, -2, 68000, 5], ['CA', 'Canada', '', 56, -106, 40000, 3], ['BR', 'Brazil', '', -10, -55, 210000, 3], ['XX', 'Nowhere', '', 0, 0, 1, 3]],
  regions: [['England', '', 'GB'], ['Ontario', '', 'CA']],
  cities: [
    ['London', '', 'GB', 0, 51.5, 0, 8962, 2],
    ['Archway', '', 'GB', 0, 51.56, 0, 230, 0],
    ['Hill & <Dale>', '', 'GB', 0, 51.53, 0.001, 20, 0],
    ['Glasgow', '', 'GB', 0, 55.86, -4.26, 626, 0],
    ['Toronto', '', 'CA', 1, 43.6, -79.4, 2794, 0],
    ['Etobicoke', '', 'CA', 1, 43.65, -79.55, 365, 0],
  ],
}

const site: SiteInfo = { url: 'https://example.org/map/', rates: { USD: 1, GBP: 0.783, CAD: 1.4367, BRL: 5.5 }, goatcounter: '' }

describe('weightedQuantile', () => {
  it('counts each value as often as its weight', () => {
    const items = [{ value: 9, weight: 1 }, { value: 1, weight: 3 }, { value: 5, weight: 0 }]
    expect(weightedQuantile(items, 0.5)).toBe(1)
    expect(weightedQuantile(items, 0.9)).toBe(9)
    expect(weightedQuantile([], 0.5)).toBeNull()
  })
})

describe('slugify', () => {
  it('drops accents and punctuation', () => {
    expect(slugify('Saint-Étienne')).toBe('saint-etienne')
    expect(slugify("Côte d'Ivoire")).toBe('cote-d-ivoire')
  })
})

describe('buildModel', () => {
  it('takes the middle price of the areas around a city, and skips districts and cities without data', async () => {
    const gb = (await buildModel(manifest, core, tiles)).find((c) => c.code === 'GB')!
    expect(gb.cities.map((c) => c.name)).toEqual(['London'])
    expect(gb.cities[0]).toMatchObject({ price: 500_000, areaCount: 2, range: null, metrics: { n: 400 } })
    expect(gb.cities[0]!.places.map((p) => p.name)).toEqual(['Hill & <Dale>'])
  })

  it('gives a municipality one page, however many former cities it holds', async () => {
    const ca = (await buildModel(manifest, core, tiles)).find((c) => c.code === 'CA')!
    expect(ca.cities.map((c) => c.name)).toEqual(['Toronto'])
  })

  it('gives other countries the national estimate and no cities, and leaves out those without a price', async () => {
    const all = await buildModel(manifest, core, tiles)
    expect(all.map((c) => c.code)).toEqual(['GB', 'CA', 'BR'])
    expect(all[2]).toMatchObject({ estimate: { p: 80_500 }, cities: [] })
  })
})

describe('renderPages', () => {
  const pages = async (s: SiteInfo = site): Promise<Map<string, string>> =>
    new Map(renderPages(s, await buildModel(manifest, core, tiles)).map((p) => [p.path, p.html]))

  it('names the main site as canonical and links back to the map', async () => {
    const html = (await pages()).get('prices/united-kingdom/london/')!
    expect(html).toContain('<link rel="canonical" href="https://example.org/map/prices/united-kingdom/london/">')
    expect(html).toContain('href="../../../#map=11/51.5/0"')
  })

  it('shows converted prices with three digits and says which part of the country is covered', async () => {
    const html = (await pages()).get('prices/united-kingdom/london/')!
    expect(html).toContain('£392K (US$500K)')
    expect(html).toContain('England &amp; Wales')
    expect(html).not.toContain('United Kingdom')
  })

  it('says plainly that a modelled price is an estimate', async () => {
    expect((await pages()).get('prices/brazil/')).toContain('This is a rough estimate, not a recorded price.')
  })

  it('escapes names from the data', async () => {
    const all = [...(await pages()).values()].join('')
    expect(all).not.toContain('<one>')
    expect(all).not.toContain('<Dale>')
  })

  it('counts visits only when a GoatCounter code is set', async () => {
    expect([...(await pages()).values()].join('')).not.toContain('goatcounter')
    expect((await pages({ ...site, goatcounter: 'mysite' })).get('prices/')).toContain('https://mysite.goatcounter.com/count')
  })
})

describe('renderSitemap', () => {
  it('lists full addresses', () => {
    expect(renderSitemap(site, ['', 'prices/'], '2026-12-30')).toContain(
      '<loc>https://example.org/map/prices/</loc><lastmod>2026-12-30</lastmod>',
    )
  })
})
