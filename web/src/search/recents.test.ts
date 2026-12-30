import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_RECENTS, addRecent, clearRecents, loadRecents } from './recents'
import type { Suggestion } from './types'

const place = (n: number, extra: Partial<Suggestion> = {}): Suggestion => ({
  id: `l:${n}`,
  label: `Place ${n}`,
  kind: 'city',
  lat: n,
  lon: n,
  source: 'local',
  ...extra,
})

describe('recent searches', () => {
  beforeEach(() => localStorage.clear())

  it('keeps the last five, newest first, one per id', () => {
    for (let i = 1; i <= 7; i++) addRecent(place(i))
    addRecent(place(5))
    const ids = loadRecents().map((s) => s.id)
    expect(ids).toEqual(['l:5', 'l:7', 'l:6', 'l:4', 'l:3'])
    expect(ids).toHaveLength(MAX_RECENTS)
    expect(loadRecents()[0]!.source).toBe('recent')
  })

  it('never stores "my location"', () => {
    addRecent(place(1, { id: 'here', kind: 'here', source: 'geolocation' }))
    expect(loadRecents()).toEqual([])
  })

  it('clears, and ignores corrupt storage', () => {
    addRecent(place(1))
    clearRecents()
    expect(loadRecents()).toEqual([])
    localStorage.setItem('hm.search.recent.v1', '{not json')
    expect(loadRecents()).toEqual([])
    localStorage.setItem('hm.search.recent.v1', JSON.stringify([{ id: 1 }, place(2)]))
    expect(loadRecents().map((s) => s.id)).toEqual(['l:2'])
  })
})
