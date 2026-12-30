import { describe, expect, it } from 'vitest'
import { TYPE_CODES } from '../lib/keys'
import { GROUP_ORDER, METRICS } from '../lib/metrics'
import { DIRECTIONS } from '../lib/offset'
import { searchStrings } from '../search/strings'
import { en } from './en'
import { LANGUAGES, datasetName, translate, type Key, type TFn } from './index'

const absent = (keys: string[]): string[] => keys.filter((k) => !(k in en))

// The UI builds these keys from data (`t(`metric.${id}` as Key)`), so the compiler cannot tell if one is missing.
describe('keys built at run time', () => {
  it('exist for every metric, with a description', () => {
    expect(absent(METRICS.flatMap((m) => [`metric.${m.id}`, `metric.${m.id}.desc`]))).toEqual([])
  })

  it('exist for groups, home types, bedroom counts and data quality', () => {
    expect(absent(GROUP_ORDER.map((g) => `group.${g}`))).toEqual([])
    expect(absent([...TYPE_CODES, 'any'].map((c) => `type.${c}`))).toEqual([])
    expect(absent(['any', 0, 1, 2, 3, 4, 5].map((b) => `beds.${b}`))).toEqual([])
    expect(absent(['observed', 'survey', 'index', 'modeled'].map((q) => `quality.${q}`))).toEqual([])
  })

  it('exist for the search box and the place kinds it names', () => {
    const { kind, ...labels } = searchStrings
    expect(absent([...Object.keys(labels).map((k) => `search.${k}`), ...Object.keys(kind).map((k) => `search.kind.${k}`)])).toEqual([])
  })

  it('exist for the ranking headings of every kind of metric and the compass directions', () => {
    const kinds = [...new Set(METRICS.map((m) => m.top))]
    expect(absent(kinds.flatMap((k) => [`top.hi.${k}`, `top.lo.${k}`]))).toEqual([])
    expect(absent(DIRECTIONS.map((d) => `dir.${d}`))).toEqual([])
  })
})

describe('translate', () => {
  it('fills in placeholders, from numbers as well as text', () => {
    expect(translate({}, 'search.resultsMany', { n: 3 })).toBe('3 suggestions')
    expect(translate({}, 'search.noResults', { query: 'Pariss' })).toBe('No places found for “Pariss”')
  })

  it('leaves a placeholder alone when it is not given', () => {
    expect(translate({}, 'search.noResults', { other: 1 })).toBe('No places found for “{query}”')
    expect(translate({}, 'search.noResults')).toBe('No places found for “{query}”')
  })

  it('prefers the dictionary, falls back to English, and shows the key as a last resort', () => {
    expect(translate({ 'search.clear': 'Effacer' }, 'search.clear')).toBe('Effacer')
    expect(translate({}, 'search.clear')).toBe(en['search.clear'])
    expect(translate({}, 'no.such.key' as Key)).toBe('no.such.key')
  })

  it('also fills in placeholders of a translation', () => {
    expect(translate({ 'search.resultsMany': '{n} propositions' }, 'search.resultsMany', { n: 2 })).toBe('2 propositions')
  })
})

describe('datasetName', () => {
  const dataset = { id: 'fr-dvf', name: 'France - sales as the manifest words them' }
  const french: TFn = (key, params) => translate({ 'dataset.fr-dvf': 'France - ventes immobilières (DVF)' }, key, params)
  const english: TFn = (key, params) => translate({}, key, params)

  it('shows the translation when the language has one', () => {
    expect(datasetName(french, dataset)).toBe('France - ventes immobilières (DVF)')
  })

  it('shows the name the manifest gives in English, or in a language without a translation', () => {
    expect(datasetName(english, dataset)).toBe(dataset.name)
    expect(datasetName(english, { id: 'uk-ppd', name: 'Renamed in the pipeline' })).toBe('Renamed in the pipeline')
  })

  it('shows the manifest name for a dataset no dictionary knows', () => {
    expect(datasetName(french, { id: 'xx-new', name: 'Newland - sales' })).toBe('Newland - sales')
  })
})

const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

const dictionaries: Record<string, () => Promise<{ default: Partial<Record<Key, string>> }>> = {
  fr: () => import('./fr'),
  es: () => import('./es'),
  de: () => import('./de'),
  pt: () => import('./pt'),
  it: () => import('./it'),
}

describe.each(LANGUAGES.filter((l) => l.code !== 'en'))('$name dictionary', ({ code }) => {
  it('only has keys that exist in English and keeps every placeholder of the English text', async () => {
    const dict = (await dictionaries[code]!()).default as Record<string, string>
    const english = en as Record<string, string>
    for (const [key, text] of Object.entries(dict)) {
      expect(key in english, `${code}: unknown key ${key}`).toBe(true)
      expect(placeholders(text), `${code}: placeholders of ${key}`).toEqual(placeholders(english[key]!))
    }
  })
})
