import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createSearch } from './createSearch'
import { Gazetteer, type CoreData } from './gazetteer'
import type { Fetcher } from './postal'
import type { SearchContext } from './types'

// Runs against the data built by `python -m housemap.datasets.gazetteer`; skipped when it has not been built.
const dir = resolve(__dirname, '../../../build/public/gazetteer')
const have = existsSync(resolve(dir, 'core.json'))
const bench = (...a: unknown[]) => {
  if (process.env.SEARCH_BENCH) console.log(...a)
}

const fileFetch: Fetcher = async (url) => {
  const body = readFileSync(resolve(dir, url.replace('mem://', '')), 'utf8')
  return { ok: true, status: 200, json: async () => JSON.parse(body) }
}

const world: SearchContext = { center: [0, 30], zoom: 2, lang: 'en' }
const at = (country: string, lon: number, lat: number): SearchContext => ({ center: [lon, lat], zoom: 10, lang: 'en', country })

describe.skipIf(!have)('real gazetteer data', () => {
  it('stays inside the size and speed budget', () => {
    const raw = readFileSync(resolve(dir, 'core.json'))
    let t = performance.now()
    const core = JSON.parse(raw.toString()) as CoreData
    const parseMs = performance.now() - t
    t = performance.now()
    const gaz = new Gazetteer(core)
    gaz.buildNow()
    const buildMs = performance.now() - t

    const gz = gzipSync(raw).length
    bench(`core.json ${(raw.length / 1e6).toFixed(2)} MB raw, ${(gz / 1e6).toFixed(2)} MB gzip; parse ${parseMs.toFixed(0)} ms; index build ${buildMs.toFixed(0)} ms; ${gaz.places.length} places`)
    expect(raw.length).toBeLessThan(3_000_000)
    expect(gz).toBeLessThan(1_200_000)
    expect(gaz.places.length).toBeGreaterThan(30_000)

    // exact prefixes and one swapped-letters typo for 200 places spread over the whole list
    const queries: string[] = []
    for (let i = 0; i < core.cities.length; i += Math.floor(core.cities.length / 200)) {
      const name = core.cities[i]![0]
      queries.push(name.slice(0, Math.max(3, Math.ceil(name.length / 2))))
      if (name.length > 5) queries.push(name.slice(0, 2) + name[3] + name[2] + name.slice(4))
    }
    const times: number[] = []
    for (const q of queries) {
      const s = performance.now()
      gaz.search(q, world)
      times.push(performance.now() - s)
    }
    times.sort((a, b) => a - b)
    const p = (f: number) => times[Math.min(times.length - 1, Math.floor(times.length * f))]!
    bench(`local query latency over ${times.length} queries: p50 ${p(0.5).toFixed(1)} ms, p95 ${p(0.95).toFixed(1)} ms, max ${p(1).toFixed(1)} ms`)
    expect(p(0.95)).toBeLessThan(100)
  })

  it('keeps the postal shards within budget', () => {
    const files = readdirSync(resolve(dir, 'postal'))
    let raw = 0
    let gz = 0
    let largest = ['', 0] as [string, number]
    for (const f of files) {
      const path = resolve(dir, 'postal', f)
      const size = statSync(path).size
      raw += size
      gz += gzipSync(readFileSync(path)).length
      if (size > largest[1]) largest = [f, size]
    }
    bench(`postal: ${files.length} shards, ${(raw / 1e6).toFixed(1)} MB raw, ${(gz / 1e6).toFixed(1)} MB gzip, largest ${largest[0]} ${(largest[1] / 1e6).toFixed(2)} MB`)
    expect(raw).toBeLessThan(25_000_000)
    expect(statSync(resolve(dir, 'postal', 'US.json')).size).toBeLessThan(2_000_000)
  })

  const cases: Array<[string, SearchContext, string, string | undefined]> = [
    ['Pariss', world, 'Paris', 'FR'],
    ['San Fransisco', world, 'San Francisco', 'US'],
    ['Londn', world, 'London', 'GB'],
    ['Nwe York', world, 'New York City', 'US'],
    ['New Yrok', world, 'New York City', 'US'],
    ['Munchen', world, 'München', 'DE'],
    ['Sao Paulo', world, 'São Paulo', 'BR'],
    ['Zürich', world, 'Zürich', 'CH'],
    ['Köln', world, 'Köln', 'DE'],
    ['Shibuya', world, 'Shibuya', 'JP'],
    ['10001', at('US', -74, 40.7), '10001', 'US'],
    ['75008', at('FR', 2.3, 48.8), '75008', 'FR'],
    ['75008', { center: [2.3, 48.8], zoom: 10, lang: 'en' }, '75008', 'FR'],
    ['SW1A 1AA', world, 'SW1A 1AA', 'GB'],
    ['M5V', world, 'M5V', 'CA'],
    ['M5V 3L9', world, 'M5V 3L9', 'CA'],
    ['1011 AB', world, '1011 AB', 'NL'],
  ]

  it.each(cases)('finds %j (%#)', async (query, ctx, label, country) => {
    const search = createSearch({ base: 'mem://', fetch: fileFetch, photon: false })
    const t = performance.now()
    const { results, didYouMean } = await search.search(query, ctx, () => undefined).done
    bench(`${query.padEnd(16)} ${(performance.now() - t).toFixed(0).padStart(4)} ms | ${results.slice(0, 3).map((r) => `${r.label} [${r.kind} ${r.country ?? ''}]`).join(' | ')}${didYouMean ? ` ## did you mean ${didYouMean}` : ''}`)
    expect(results[0]).toMatchObject({ label, country })
  }, 20_000)
})
