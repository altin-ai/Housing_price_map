import { beforeAll, describe, expect, it } from 'vitest'
import { ctxWorld, core } from './__fixtures__/data'
import { Gazetteer } from './gazetteer'

let gaz: Gazetteer
beforeAll(() => {
  gaz = new Gazetteer(core)
  gaz.buildNow()
})

const labels = (q: string) => gaz.search(q, ctxWorld).candidates.map((c) => c.s.label)

describe('local gazetteer', () => {
  it('finds exact names first, the biggest place before smaller namesakes', () => {
    const r = gaz.search('Paris', ctxWorld).candidates
    expect(r[0]!.s).toMatchObject({ label: 'Paris', kind: 'city', country: 'FR', source: 'local' })
    expect(r.some((c) => c.s.country === 'US' && c.s.label === 'Paris')).toBe(true)
  })

  it('completes prefixes', () => {
    expect(labels('Berl')[0]).toBe('Berlin')
    expect(labels('san fran')[0]).toBe('San Francisco')
  })

  it('matches accent-less spellings and shows the real name', () => {
    expect(labels('Munchen')[0]).toBe('München')
    expect(labels('zurich')[0]).toBe('Zürich')
    expect(labels('NYC')[0]).toBe('New York City')
  })

  it('shows a typed alternate name with the main name in the detail', () => {
    const munich = gaz.search('Munich', ctxWorld).candidates[0]!.s
    expect(munich).toMatchObject({ label: 'Munich', kind: 'city', country: 'DE' })
    expect(munich.detail).toContain('München')
    expect(gaz.search('Londres', ctxWorld).candidates[0]!.s.detail).toContain('London')
    expect(gaz.search('渋谷', ctxWorld).candidates[0]!.s.detail).toContain('Shibuya')
  })

  it.each([
    ['Pariss', 'Paris'],
    ['Londn', 'London'],
    ['Nwe York', 'New York City'],
    ['New Yrok', 'New York City'],
    ['San Fransisco', 'San Francisco'],
  ])('recovers from the typo %s', (typo, expected) => {
    const r = gaz.search(typo, ctxWorld)
    expect(r.candidates[0]!.s.label).toBe(expected)
    expect(r.didYouMean?.text).toBe(expected)
  })

  it('offers no "did you mean" when the query already matches', () => {
    expect(gaz.search('Paris', ctxWorld).didYouMean).toBeUndefined()
    expect(gaz.search('Munchen', ctxWorld).didYouMean).toBeUndefined()
  })

  it('reads trailing words as a region or country', () => {
    expect(gaz.search('springfield il', ctxWorld).candidates[0]!.s).toMatchObject({ label: 'Springfield', detail: expect.stringContaining('Illinois') })
    expect(gaz.search('paris texas', ctxWorld).candidates[0]!.s).toMatchObject({ label: 'Paris', country: 'US' })
  })

  it('returns nothing for gibberish and empty input', () => {
    expect(gaz.search('', ctxWorld).candidates).toEqual([])
    expect(gaz.search('   ', ctxWorld).candidates).toEqual([])
    expect(gaz.search('qqqqqqqqqq', ctxWorld).candidates).toEqual([])
  })

  it('knows the country around a map position', () => {
    expect(gaz.countryAt([2.4, 48.9])).toBe('FR')
    expect(gaz.countryAt([-74.1, 40.7])).toBe('US')
    expect(gaz.countryAt([-30, 0])).toBeUndefined()
  })

  it('builds the index in idle slices as well', async () => {
    const g = new Gazetteer(core)
    expect(g.ready).toBe(false)
    await g.build(3)
    expect(g.ready).toBe(true)
    expect(g.search('Zurich', ctxWorld).candidates[0]!.s.label).toBe('Zürich')
  })
})
