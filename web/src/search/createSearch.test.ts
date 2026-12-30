import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BASE, ctxFR, ctxUS, fakeFetch } from './__fixtures__/data'
import { createSearch, type Search, type SearchOptions, type SearchState } from './createSearch'
import { resetNominatimThrottle } from './nominatim'
import type { SearchContext } from './types'

const photonFixture = (name: string): unknown => JSON.parse(readFileSync(resolve(__dirname, '__fixtures__', `photon-${name}.json`), 'utf8'))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isPhoton = (u: string) => u.startsWith('https://photon.komoot.io/')

function engine(routes: Parameters<typeof fakeFetch>[0] = {}, options: SearchOptions = {}) {
  const log: string[] = []
  const search = createSearch({ base: BASE, fetch: fakeFetch({ ...routes, log }), debounceMs: 5, ...options })
  return { search, log, photonCalls: () => log.filter(isPhoton) }
}

async function run(search: Search, query: string, ctx: SearchContext = ctxFR) {
  const updates: SearchState[] = []
  const handle = search.search(query, ctx, (u) => updates.push(u))
  const final = await handle.done
  return { updates, final }
}

describe('createSearch', () => {
  it('shows local results first and merges Photon results when they arrive', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') })
    const { updates, final } = await run(search, 'rue de rivoli')
    expect(updates[0]!.pending).toBe(true)
    expect(final.done).toBe(true)
    expect(final.photon).toBe('ok')
    expect(final.results[0]).toMatchObject({ label: 'Rue de Rivoli', kind: 'street', source: 'photon' })
    expect(final.results.length).toBeLessThanOrEqual(8)
    const url = new URL(photonCalls()[0]!)
    expect(url.searchParams.get('lang')).toBe('fr')
    expect(url.searchParams.get('lat')).toBe('48.8500')
  })

  it('puts local results in the very first update once the index is built', async () => {
    const { search } = engine({ photon: () => ({ features: [] }) })
    await search.warmup()
    expect(search.ready).toBe(true)
    const { updates } = await run(search, 'Paris')
    expect(updates[0]!.results[0]).toMatchObject({ label: 'Paris', source: 'local' })
  })

  it('recovers from typos locally, without the network', async () => {
    const { search, log } = engine({}, { photon: false })
    const { final } = await run(search, 'Pariss')
    expect(final.results[0]!.label).toBe('Paris')
    expect(final.didYouMean).toBe('Paris')
    expect(final.photon).toBe('skipped')
    expect(log.some(isPhoton)).toBe(false)
  })

  it('cancel() stops updates and never reaches Photon', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') })
    const updates: SearchState[] = []
    const handle = search.search('rue de rivoli', ctxFR, (u) => updates.push(u))
    handle.cancel()
    const seen = updates.length
    await handle.done
    await sleep(40)
    expect(updates).toHaveLength(seen)
    expect(photonCalls()).toHaveLength(0)
  })

  it('a superseded search does not ask Photon (debounce)', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') }, { debounceMs: 30 })
    const first = search.search('rue de riv', ctxFR, () => undefined)
    first.cancel()
    const { final } = await run(search, 'rue de rivoli')
    expect(final.photon).toBe('ok')
    expect(photonCalls()).toHaveLength(1)
  })

  it('does not call Photon for very short or short numeric queries', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') })
    expect((await run(search, 'pa')).final.photon).toBe('skipped')
    expect((await run(search, '750')).final.photon).toBe('skipped')
    expect(photonCalls()).toHaveLength(0)
  })

  it('answers a bare postal code from the local shard without Photon', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') })
    const { final } = await run(search, '10001', ctxUS)
    expect(final.results[0]).toMatchObject({ kind: 'postcode', label: '10001', country: 'US' })
    expect(final.photon).toBe('skipped')
    expect(photonCalls()).toHaveLength(0)
  })

  it('uses the country around the map centre when no hint is given', async () => {
    const { search } = engine({}, { photon: false })
    const { final } = await run(search, '75008', { center: [2.35, 48.85], zoom: 10, lang: 'en' })
    expect(final.results[0]).toMatchObject({ kind: 'postcode', country: 'FR' })
  })

  it('keeps local results when Photon fails', async () => {
    const { search } = engine({
      photon: () => {
        throw new Error('network down')
      },
    })
    const { final } = await run(search, 'paris')
    expect(final.photon).toBe('error')
    expect(final.done).toBe(true)
    expect(final.results[0]!.label).toBe('Paris')
  })

  it('works from Photon alone when the gazetteer cannot be loaded', async () => {
    const log: string[] = []
    const search = createSearch({ base: 'missing/', fetch: fakeFetch({ log, photon: () => photonFixture('shibuya') }), debounceMs: 5 })
    const { final } = await run(search, 'shibuya', { center: [139.7, 35.66], zoom: 11, lang: 'en' })
    expect(final.local).toBe('error')
    expect(final.results[0]).toMatchObject({ label: 'Shibuya', source: 'photon' })
  })

  it('remembers Photon answers per query and language', async () => {
    const { search, photonCalls } = engine({ photon: () => photonFixture('street') })
    await run(search, 'rue de rivoli')
    await run(search, 'rue de rivoli')
    expect(photonCalls()).toHaveLength(1)
  })

  it('looks a place up on Nominatim only through fallback()', async () => {
    resetNominatimThrottle()
    const sample = [{ osm_type: 'node', osm_id: 7, lat: '1.5', lon: '2.5', addresstype: 'city', name: 'Zzyzx', address: { country_code: 'us' } }]
    const { search, log } = engine({ nominatim: () => sample })
    await run(search, 'zzyzx')
    expect(log.some((u) => u.includes('nominatim'))).toBe(false)
    const found = await search.fallback('zzyzx', ctxUS)
    expect(found[0]).toMatchObject({ label: 'Zzyzx', kind: 'city', source: 'nominatim' })
    expect(await createSearch({ nominatim: false, fetch: fakeFetch() }).fallback('x', ctxUS)).toEqual([])
  })
})
