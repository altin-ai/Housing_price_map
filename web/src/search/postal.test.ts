import { describe, expect, it } from 'vitest'
import { BASE, ctxFR, ctxUS, ctxWorld, core, fakeFetch, postalIndex } from './__fixtures__/data'
import { Gazetteer } from './gazetteer'
import { PostalStore, canonCode, postalReadings, searchPostal, shapeOf, type PostalEnv } from './postal'
import type { SearchContext } from './types'

const gaz = new Gazetteer(core)

function env(log: string[] = []): PostalEnv {
  const store = new PostalStore(BASE, fakeFetch({ log }), postalIndex)
  return { store, countryName: (cc) => gaz.countryName(cc), countryPop: (cc) => gaz.countryPop(cc) }
}

const find = async (q: string, ctx: SearchContext = ctxWorld, e = env()) => (await searchPostal(e, q, ctx)).candidates.map((c) => c.s)

describe('postal code reading', () => {
  it('canonicalises and shapes codes', () => {
    expect(canonCode('sw1a 1aa')).toBe('SW1A1AA')
    expect(canonCode('100-0001')).toBe('1000001')
    expect(shapeOf('SW1A1AA')).toBe('AA9A9AA')
  })

  it('reads the whole query, or a code plus place text', () => {
    expect(postalReadings('SW1A 1AA')).toContainEqual({ code: 'SW1A1AA', rest: '' })
    expect(postalReadings('75008 Paris')).toContainEqual({ code: '75008', rest: 'Paris' })
    expect(postalReadings('Paris 75008')).toContainEqual({ code: '75008', rest: 'Paris' })
    expect(postalReadings('London')).toEqual([])
    expect(postalReadings('a')).toEqual([])
  })
})

describe('postal lookup per country', () => {
  it('US ZIP and ZIP+4', async () => {
    const [zip] = await find('10001', ctxUS)
    expect(zip).toMatchObject({ kind: 'postcode', label: '10001', country: 'US', source: 'local' })
    expect(zip!.detail).toContain('New York')
    const [plus4] = await find('20500-0003', ctxUS)
    expect(plus4).toMatchObject({ label: '20500-0003', country: 'US' })
  })

  it('French and German 5-digit codes follow the context country', async () => {
    expect((await find('75008', ctxFR))[0]).toMatchObject({ country: 'FR', label: '75008' })
    expect((await find('75008 Paris', ctxFR))[0]).toMatchObject({ country: 'FR' })
    expect((await find('10115', ctxWorld)).map((s) => s.country)).toContain('DE')
  })

  it('UK full postcodes resolve to their outward area', async () => {
    const [hit] = await find('sw1a 1aa')
    expect(hit).toMatchObject({ country: 'GB', label: 'SW1A 1AA', approximate: true })
    expect(hit!.detail).toContain('SW1A')
    expect((await find('75008', ctxFR))[0]!.approximate).toBeUndefined()
  })

  it('Canadian FSA and full code give one hit only (no UK false positive)', async () => {
    expect((await find('M5V')).map((s) => s.country)).toEqual(['CA'])
    expect((await find('M5V 3L9')).map((s) => s.country)).toEqual(['CA'])
  })

  it('Dutch 4 digits + 2 letters', async () => {
    expect((await find('1011 AB')).map((s) => s.country)).toEqual(['NL'])
  })

  it('partial codes list a few places in the context country only', async () => {
    expect((await find('100', ctxUS)).map((s) => s.label)).toEqual(['10001'])
    expect((await find('751', ctxFR)).map((s) => s.label)).toEqual(['75116'])
    expect(await find('100', ctxWorld)).toEqual([])
  })

  it('ignores plain words and unknown codes', async () => {
    expect(await find('London')).toEqual([])
    expect(await find('99999', ctxUS)).toEqual([])
  })

  it('downloads each shard once and reports a bare full-length code as answered', async () => {
    const log: string[] = []
    const e = env(log)
    const first = await searchPostal(e, '10001', ctxUS)
    expect(first.answered).toBe(true)
    await searchPostal(e, '10001', ctxUS)
    expect(log.filter((u) => u.endsWith('US.json'))).toHaveLength(1)
    expect((await searchPostal(e, 'SW1A 1AA', ctxWorld)).answered).toBe(false)
  })

  it('does nothing when the shard cannot be loaded', async () => {
    const store = new PostalStore('elsewhere/', fakeFetch(), postalIndex)
    const r = await searchPostal({ store, countryName: () => '', countryPop: () => 0 }, '10001', ctxUS)
    expect(r.candidates).toEqual([])
  })
})
