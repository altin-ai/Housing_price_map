import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { fetchNominatim, nominatimKind, nominatimUrl, parseNominatim, resetNominatimThrottle } from './nominatim'
import { fetchPhoton, parsePhoton, photonKind, photonLang, photonUrl } from './photon'
import type { SearchContext } from './types'

const fixture = (name: string): unknown => JSON.parse(readFileSync(resolve(__dirname, '__fixtures__', `photon-${name}.json`), 'utf8'))

const ctx: SearchContext = { center: [2.35, 48.85], zoom: 11, lang: 'fr-FR' }

describe('Photon request', () => {
  it('maps the browser language to the five Photon supports', () => {
    expect(photonLang('en-GB')).toBe('en')
    expect(photonLang('DE')).toBe('de')
    expect(photonLang('fr_CA')).toBe('fr')
    expect(photonLang('it')).toBe('it')
    expect(photonLang('pt-BR')).toBe('default')
    expect(photonLang(undefined)).toBe('default')
  })

  it('builds the URL with language and location bias', () => {
    const u = new URL(photonUrl(' 10 rue de Rivoli ', ctx))
    expect(u.origin + u.pathname).toBe('https://photon.komoot.io/api/')
    expect(u.searchParams.get('q')).toBe('10 rue de Rivoli')
    expect(u.searchParams.get('lang')).toBe('fr')
    expect(u.searchParams.get('lat')).toBe('48.8500')
    expect(u.searchParams.get('lon')).toBe('2.3500')
    expect(u.searchParams.get('location_bias_scale')).toBe('0.3')
    expect(u.searchParams.get('limit')).toBe('10')
  })

  it('sends no bias for a world view and no lang for unsupported languages', () => {
    const u = new URL(photonUrl('paris', { center: [0, 20], zoom: 2, lang: 'ja' }))
    expect(u.searchParams.has('lat')).toBe(false)
    expect(u.searchParams.has('lang')).toBe(false)
  })

  it('throws on HTTP errors so the caller can fall back to local results', async () => {
    const bad = async () => ({ ok: false, status: 503, json: async () => ({}) })
    await expect(fetchPhoton(bad, 'paris', ctx, new AbortController().signal)).rejects.toThrow('503')
  })
})

describe('Photon response mapping (real captured payloads)', () => {
  it('maps a district: [w,n,e,s] extent becomes [w,s,e,n]', () => {
    const [s] = parsePhoton(fixture('shibuya'))
    expect(s).toMatchObject({ label: 'Shibuya', kind: 'neighbourhood', country: 'JP', source: 'photon', detail: 'Tokyo, Japan' })
    expect(s!.bbox).toEqual([139.6613778, 35.641485, 139.7239259, 35.6921567])
    expect(s!.id).toMatch(/^p:R\d+$/)
  })

  it('maps streets with their quarter and postcode', () => {
    const [s] = parsePhoton(fixture('street'))
    expect(s).toMatchObject({ label: 'Rue de Rivoli', kind: 'street', country: 'FR' })
    expect(s!.detail).toContain('75001 Paris')
    expect(s!.zoom).toBe(16)
  })

  it('maps postcodes', () => {
    const [s] = parsePhoton(fixture('postcode'))
    expect(s).toMatchObject({ label: 'SW1A 1AA', kind: 'postcode', country: 'GB' })
  })

  it('maps cities, with the same name in several countries kept apart by their detail', () => {
    const list = parsePhoton(fixture('berlin'))
    expect(list.every((s) => s.kind === 'city')).toBe(true)
    expect(new Set(list.map((s) => s.detail)).size).toBe(list.length)
  })

  it('tells a plain address from a named place at the same address', () => {
    const kinds = Object.fromEntries(parsePhoton(fixture('house')).map((s) => [s.id, s.kind]))
    expect(kinds['p:W176312585']).toBe('address')
    expect(kinds['p:N3916613190']).toBe('poi')
    const white = parsePhoton(fixture('address'))
    expect(white[0]).toMatchObject({ label: 'White House', kind: 'poi' })
    expect(white[1]!.kind).toBe('address')
  })

  it('classifies by OSM tags', () => {
    expect(photonKind({ osm_value: 'postcode' })).toBe('postcode')
    expect(photonKind({ type: 'country' })).toBe('country')
    expect(photonKind({ type: 'state' })).toBe('region')
    expect(photonKind({ type: 'locality' })).toBe('neighbourhood')
    expect(photonKind({ type: 'street' })).toBe('street')
  })

  it('survives junk', () => {
    expect(parsePhoton(null)).toEqual([])
    expect(parsePhoton({ features: [{ geometry: { coordinates: ['x', 'y'] }, properties: {} }] })).toEqual([])
  })
})

describe('Nominatim', () => {
  beforeEach(() => resetNominatimThrottle())

  const sample = [
    {
      place_id: 1,
      osm_type: 'way',
      osm_id: 42,
      lat: '48.8566',
      lon: '2.3522',
      category: 'highway',
      type: 'residential',
      addresstype: 'road',
      name: 'Rue de Rivoli',
      display_name: 'Rue de Rivoli, Paris, France',
      boundingbox: ['48.85', '48.87', '2.33', '2.36'],
      address: { road: 'Rue de Rivoli', city: 'Paris', country: 'France', country_code: 'fr' },
    },
  ]

  it('builds a jsonv2 request', () => {
    const u = new URL(nominatimUrl('rue de rivoli', ctx))
    expect(u.searchParams.get('format')).toBe('jsonv2')
    expect(u.searchParams.get('q')).toBe('rue de rivoli')
    expect(u.searchParams.get('accept-language')).toBe('fr-FR')
  })

  it('maps results, converting [s,n,w,e] boxes', () => {
    const [s] = parseNominatim(sample)
    expect(s).toMatchObject({ label: 'Rue de Rivoli', kind: 'street', country: 'FR', source: 'nominatim', detail: 'Paris, France' })
    expect(s!.bbox).toEqual([2.33, 48.85, 2.36, 48.87])
    expect(nominatimKind({ addresstype: 'city' })).toBe('city')
    expect(parseNominatim({})).toEqual([])
  })

  it('spaces consecutive requests by more than a second', async () => {
    const times: number[] = []
    const fetcher = async () => {
      times.push(Date.now())
      return { ok: true, status: 200, json: async () => sample }
    }
    const signal = new AbortController().signal
    await fetchNominatim(fetcher, 'a', ctx, signal)
    await fetchNominatim(fetcher, 'b', ctx, signal)
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(1050)
  })
})
