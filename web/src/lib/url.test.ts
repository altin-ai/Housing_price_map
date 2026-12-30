import { describe, expect, it } from 'vitest'
import { decodeHash, encodeHash, MAX_PINS, type ShareState } from './url'

const base = (): ShareState => ({
  metric: 'p', type: '', beds: null, ranges: {}, currency: null, areaUnit: null, lang: null,
  scaleMode: 'global', view: null, pins: [],
})
const encode = (s: Partial<ShareState>): string => encodeHash({ ...base(), ...s }, { metric: 'p' })

describe('encodeHash', () => {
  it('writes nothing for the default state, so a plain visit keeps a clean address', () => {
    expect(encode({})).toBe('')
  })

  it('leaves out ranges that are open at both ends', () => {
    expect(encode({ ranges: { p: [null, null], ar: [50, null] } })).toBe('#r=ar:50~')
  })

  it('rounds what it writes so links stay short', () => {
    const hash = encode({
      ranges: { p: [1_234_567, null] },
      view: { zoom: 10.23456, lat: 48.8566123456, lng: 2.352212345 },
    })
    expect(hash).toBe('#r=p:1234570~&map=10.23/48.85661/2.35221')
  })

  it('keeps at most three pins', () => {
    const pins = [1, 2, 3, 4].map((i) => ({ lat: i, lng: i, label: `p${i}` }))
    expect(decodeHash(encode({ pins })).pins).toHaveLength(MAX_PINS)
  })
})

describe('decodeHash', () => {
  const full: ShareState = {
    metric: 'm', type: 'D', beds: 3,
    ranges: { p: [100_000, 450_000], ar: [null, 120.5] },
    currency: 'EUR', areaUnit: 'ft2', lang: 'fr', scaleMode: 'local',
    view: { zoom: 10.25, lat: 48.8566, lng: 2.3522 },
    pins: [
      { lat: 48.8566, lng: 2.3522, label: 'Paris, France' },
      { lat: 51.5, lng: -0.12, label: 'A;B & C=D — Montréal' },
    ],
  }

  it('restores everything that encodeHash wrote', () => {
    expect(decodeHash(encodeHash(full, { metric: 'p' }))).toEqual(full)
  })

  it('accepts the hash with or without the leading #, and nothing at all', () => {
    expect(decodeHash('m=walk')).toEqual({ metric: 'walk' })
    expect(decodeHash('#m=walk')).toEqual({ metric: 'walk' })
    expect(decodeHash('')).toEqual({})
    expect(decodeHash('#')).toEqual({})
  })

  it('ignores values that are not valid instead of failing', () => {
    const hash = '#m=nope&t=Z&b=9&c=EURO&u=km2&l=english&map=99/0/0&sc=global'
    expect(decodeHash(hash)).toEqual({})
    expect(decodeHash('#b=2.5')).toEqual({})
    expect(decodeHash('#map=10/86/0')).toEqual({})
    expect(decodeHash('#map=10/50')).toEqual({})
  })

  it('accepts zero bedrooms (a studio), normalises codes and takes regional language tags', () => {
    expect(decodeHash('#b=0&c=eur&l=pt-BR')).toEqual({ beds: 0, currency: 'EUR', lang: 'pt-BR' })
    expect(decodeHash('#l=EN')).toEqual({})
  })

  it('keeps only ranges for known metrics with at least one bound', () => {
    expect(decodeHash('#r=p:100000~,nope:1~2,ar:~,own:~60,bad').ranges).toEqual({ p: [100_000, null], own: [null, 60] })
    expect(decodeHash('#r=nope:1~2').ranges).toEqual({})
  })

  it('skips pins that are not coordinates and stops at the limit', () => {
    expect(decodeHash('#pins=abc,def,x;91,0,north;10,20,ok').pins).toEqual([{ lat: 10, lng: 20, label: 'ok' }])
    const many = '#pins=1,1,a;2,2,b;3,3,c;4,4,d'
    expect(decodeHash(many).pins!.map((p) => p.label)).toEqual(['a', 'b', 'c'])
  })

  it('survives broken escapes and overlong labels in pins', () => {
    expect(decodeHash('#pins=1,2,%E0%A4%A').pins).toEqual([{ lat: 1, lng: 2, label: '%E0%A4%A' }])
    expect(decodeHash(`#pins=1,2,${'x'.repeat(200)}`).pins![0]!.label).toHaveLength(80)
  })
})
