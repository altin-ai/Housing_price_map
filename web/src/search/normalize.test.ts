import { describe, expect, it } from 'vitest'
import { aliasTerms, fold, highlightRanges, norm, osa, prefixOsa, tokens, tokensMatch } from './normalize'

describe('normalisation', () => {
  it('folds case and accents, including letters that do not decompose', () => {
    expect(fold('Zürich')).toBe('zurich')
    expect(fold('São Paulo')).toBe('sao paulo')
    expect(fold('Łódź')).toBe('lodz')
    expect(fold('Straße')).toBe('strasse')
    expect(fold('Øresund')).toBe('oresund')
  })

  it('reduces to letters and digits', () => {
    expect(norm("Saint-Denis, 93 (L'Île)")).toBe('saint denis 93 lile')
    expect(tokens('  New   York ')).toEqual(['new', 'york'])
    expect(tokens('   ')).toEqual([])
  })

  it('keeps non-Latin scripts searchable', () => {
    expect(norm('東京')).toBe('東京')
    expect(norm('Москва')).toBe('москва')
  })

  it('treats St / Saint / Mt / Mount as the same word', () => {
    expect(aliasTerms('st')).toContain('saint')
    expect(aliasTerms('mount')).toContain('mt')
    expect(aliasTerms('paris')).toBe('paris')
  })

  it('matches query tokens against word starts', () => {
    expect(tokensMatch(['san', 'fran'], 'san francisco')).toBe(true)
    expect(tokensMatch(['fran', 'san'], 'san francisco')).toBe(true)
    expect(tokensMatch(['sanf'], 'san francisco')).toBe(false)
    expect(tokensMatch([], 'x')).toBe(false)
  })
})

describe('edit distance', () => {
  it('counts a transposition as one edit', () => {
    expect(osa('nwe', 'new')).toBe(1)
    expect(osa('pariss', 'paris')).toBe(1)
    expect(osa('londn', 'london')).toBe(1)
    expect(osa('kitten', 'sitting')).toBe(3)
  })

  it('gives up early once past the limit', () => {
    expect(osa('abcdef', 'uvwxyz', 2)).toBe(3)
    expect(osa('a', 'abcdef', 2)).toBe(3)
  })

  it('compares a partly typed query with the start of a name', () => {
    expect(prefixOsa('nwe yo', 'new york city')).toBeLessThanOrEqual(1)
    expect(prefixOsa('sanf', 'san francisco')).toBeGreaterThan(0)
    expect(prefixOsa('paris', 'paris')).toBe(0)
  })
})

describe('highlightRanges', () => {
  it('finds the matching word starts, ignoring accents and case', () => {
    expect(highlightRanges('San Francisco', 'fran')).toEqual([[4, 8]])
    expect(highlightRanges('Zürich', 'ZUR')).toEqual([[0, 3]])
    expect(highlightRanges('New York City', 'new york')).toEqual([[0, 3], [4, 8]])
  })

  it('returns nothing when there is no match', () => {
    expect(highlightRanges('Paris', 'zzz')).toEqual([])
    expect(highlightRanges('Paris', '')).toEqual([])
  })
})
