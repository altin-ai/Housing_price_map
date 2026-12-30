import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Search, SearchState } from './createSearch'
import { SearchBox } from './SearchBox'
import { searchStrings } from './strings'
import type { SearchContext, Suggestion } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ctx: SearchContext = { center: [2.35, 48.85], zoom: 10, country: 'FR', lang: 'en' }

const place = (id: string, label: string, kind: Suggestion['kind'] = 'city', detail = 'France'): Suggestion => ({
  id,
  label,
  detail,
  kind,
  lat: 48.85,
  lon: 2.35,
  source: 'local',
})

const PARIS = place('l:1', 'Paris')
const PARIS_TX = place('l:2', 'Paris', 'city', 'Texas, United States')
const PARIS_ST = place('p:3', 'Rue de Paris', 'street', 'Lyon, France')

interface FakeOptions {
  results?: Suggestion[]
  didYouMean?: string
  online?: Suggestion[]
}

function fakeSearch({ results = [PARIS, PARIS_TX, PARIS_ST], didYouMean, online = [] }: FakeOptions = {}) {
  const queries: string[] = []
  const search: Search = {
    ready: true,
    warmup: vi.fn(async () => undefined),
    search(query, _ctx, onUpdate) {
      queries.push(query)
      const q = query.toLowerCase()
      const list = results.filter((r) => r.label.toLowerCase().includes(q))
      const state: SearchState = { query, results: list, didYouMean: list.length ? undefined : didYouMean, pending: false, photon: 'ok', local: 'ready', done: true }
      onUpdate(state)
      return { cancel: () => undefined, done: Promise.resolve(state) }
    },
    fallback: vi.fn(async () => online),
  }
  return { search, queries }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'geolocation')
})

function mount(search: Search, onSelect = vi.fn(), props: Partial<Parameters<typeof SearchBox>[0]> = {}) {
  act(() => root.render(<SearchBox getContext={() => ctx} onSelect={onSelect} search={search} {...props} />))
  const input = host.querySelector('input')!
  return { input, onSelect }
}

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
function type(input: HTMLInputElement, text: string) {
  act(() => {
    input.focus()
    setValue.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function press(input: HTMLInputElement, key: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}
const options = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')]
const status = () => host.querySelector('[role="status"]')!.textContent

describe('SearchBox ARIA', () => {
  it('is a combobox wired to its listbox', () => {
    const { input } = mount(fakeSearch().search)
    expect(input.getAttribute('role')).toBe('combobox')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.getAttribute('aria-label')).toBe(searchStrings.inputLabel)
    expect(input.maxLength).toBe(120)
    type(input, 'par')
    const list = host.querySelector('[role="listbox"]')!
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-controls')).toBe(list.id)
    expect(options()).toHaveLength(3)
    expect(options().every((o) => o.id && o.getAttribute('aria-selected') === 'false')).toBe(true)
    expect(status()).toBe('3 suggestions')
  })

  it('announces an empty result and highlights the matched text', () => {
    const { input } = mount(fakeSearch({ results: [PARIS] }).search)
    type(input, 'zzz')
    expect(status()).toBe('No places found for “zzz”')
    type(input, 'par')
    expect(host.querySelector('mark.hm-search-hit')?.textContent).toBe('Par')
    expect(status()).toBe('1 suggestion')
  })

  it('takes translated labels', () => {
    const { input } = mount(fakeSearch().search, vi.fn(), { labels: { inputLabel: 'Rechercher', placeholder: 'Ville ?' } })
    expect(input.getAttribute('aria-label')).toBe('Rechercher')
    expect(input.placeholder).toBe('Ville ?')
  })

  it('flags a postcode row that is only known to its wider area', () => {
    const area: Suggestion = { ...place('z:GB:SW1A', 'SW1A 1AA', 'postcode', 'Westminster, United Kingdom · SW1A'), approximate: true }
    const { input } = mount(fakeSearch({ results: [area] }).search, vi.fn(), { labels: { approximate: 'zone approx.' } })
    type(input, 'sw1a')
    expect(host.querySelector('.hm-search-detail')?.textContent).toBe('Westminster, United Kingdom · SW1A · zone approx.')
  })
})

describe('SearchBox keyboard', () => {
  it('moves through options with the arrows, wrapping, and Home / End', () => {
    const { input } = mount(fakeSearch().search)
    type(input, 'par')
    const active = () => options().findIndex((o) => o.id === input.getAttribute('aria-activedescendant'))
    expect(active()).toBe(-1)
    press(input, 'ArrowDown')
    expect(active()).toBe(0)
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true')
    press(input, 'ArrowDown')
    expect(active()).toBe(1)
    press(input, 'End')
    expect(active()).toBe(2)
    press(input, 'ArrowDown')
    expect(active()).toBe(0)
    press(input, 'ArrowUp')
    expect(active()).toBe(2)
    press(input, 'Home')
    expect(active()).toBe(0)
  })

  it('Enter picks the highlighted option', () => {
    const { input, onSelect } = mount(fakeSearch().search)
    type(input, 'par')
    press(input, 'ArrowDown')
    press(input, 'ArrowDown')
    press(input, 'Enter')
    expect(onSelect).toHaveBeenCalledWith(PARIS_TX)
    expect(input.value).toBe('Paris')
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('Enter without a highlighted option picks the first result', () => {
    const { input, onSelect } = mount(fakeSearch().search)
    type(input, 'par')
    press(input, 'Enter')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]![0]).toMatchObject({ id: 'l:1' })
  })

  it('Escape closes the list first, then clears the text; Tab closes it', () => {
    const { input } = mount(fakeSearch().search)
    type(input, 'par')
    press(input, 'Escape')
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(input.value).toBe('par')
    press(input, 'Escape')
    expect(input.value).toBe('')
    type(input, 'par')
    press(input, 'Tab')
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('ArrowDown reopens a closed list', () => {
    const { input } = mount(fakeSearch().search)
    type(input, 'par')
    press(input, 'Escape')
    press(input, 'ArrowDown')
    expect(input.getAttribute('aria-expanded')).toBe('true')
  })

  it('ignores keys while an IME composition is in progress', () => {
    const { search, queries } = fakeSearch()
    const { input, onSelect } = mount(search)
    act(() => {
      input.focus()
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      setValue.call(input, 'ぱ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(queries).toEqual([])
    press(input, 'Enter')
    expect(onSelect).not.toHaveBeenCalled()
    act(() => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    expect(queries).toEqual(['ぱ'])
  })
})

describe('SearchBox mouse', () => {
  it('selects on click, highlights on hover, and clears with the button', () => {
    const { input, onSelect } = mount(fakeSearch().search)
    type(input, 'par')
    act(() => {
      options()[2]!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    })
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[2]!.id)
    act(() => options()[2]!.click())
    expect(onSelect).toHaveBeenCalledWith(PARIS_ST)
    const clear = host.querySelector<HTMLButtonElement>('button.hm-search-clear')!
    expect(clear.getAttribute('aria-label')).toBe(searchStrings.clear)
    act(() => clear.click())
    expect(input.value).toBe('')
    expect(host.querySelector('button.hm-search-clear')).toBeNull()
  })
})

describe('SearchBox suggestions', () => {
  it('offers "Did you mean" and applies it', () => {
    const { search, queries } = fakeSearch({ results: [PARIS], didYouMean: 'Paris' })
    const { input } = mount(search)
    type(input, 'Pariss')
    const first = options()[0]!
    expect(first.textContent).toContain('Did you mean Paris?')
    press(input, 'Enter')
    expect(input.value).toBe('Paris')
    expect(queries.at(-1)).toBe('Paris')
    expect(options().some((o) => o.textContent?.includes('Paris'))).toBe(true)
  })

  it('"Search online" runs the Nominatim fallback on Enter and lists what it finds', async () => {
    const found = place('n:9', 'Zzyzx', 'city', 'California, United States')
    const fake = fakeSearch({ results: [], online: [found] })
    const { input, onSelect } = mount(fake.search)
    type(input, 'zzyzx')
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('Search online for “zzyzx”')])
    await act(async () => {
      press(input, 'Enter')
    })
    expect(fake.search.fallback).toHaveBeenCalledTimes(1)
    expect(options()[0]!.textContent).toContain('Zzyzx')
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[0]!.id)
    press(input, 'Enter')
    expect(onSelect).toHaveBeenCalledWith(found)
  })

  it('remembers chosen places and shows them for an empty box, with a way to clear', () => {
    const { input } = mount(fakeSearch().search)
    type(input, 'par')
    press(input, 'Enter')
    act(() => {
      input.focus()
      setValue.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.textContent).toContain(searchStrings.recent)
    expect(options()[0]!.textContent).toContain('Paris')
    const clear = options().find((o) => o.textContent === searchStrings.clearRecent)!
    act(() => clear.click())
    expect(options()).toHaveLength(0)
    expect(localStorage.getItem('hm.search.recent.v1')).toBeNull()
  })

  it('warms the index up on first focus', () => {
    const { search } = fakeSearch()
    const { input } = mount(search)
    act(() => input.focus())
    expect(search.warmup).toHaveBeenCalled()
  })
})

describe('SearchBox geolocation', () => {
  const stub = (impl: (ok: PositionCallback, fail: PositionErrorCallback) => void) =>
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: impl } })

  it('has no location row when the browser has no geolocation', () => {
    const { input } = mount(fakeSearch().search)
    act(() => input.focus())
    expect(options()).toHaveLength(0)
  })

  it('flies to the user position', () => {
    stub((ok) => ok({ coords: { latitude: 48.1, longitude: 11.5 } } as GeolocationPosition))
    const { input, onSelect } = mount(fakeSearch().search)
    act(() => input.focus())
    expect(options()[0]!.textContent).toContain(searchStrings.useMyLocation)
    act(() => options()[0]!.click())
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'here', lat: 48.1, lon: 11.5, source: 'geolocation' }))
    expect(localStorage.getItem('hm.search.recent.v1')).toBeNull()
  })

  it('explains a refused permission', () => {
    stub((_ok, fail) => fail({ code: 1 } as GeolocationPositionError))
    const { input, onSelect } = mount(fakeSearch().search)
    act(() => input.focus())
    act(() => options()[0]!.click())
    expect(onSelect).not.toHaveBeenCalled()
    expect(host.textContent).toContain(searchStrings.locationDenied)
    expect(status()).toBe(searchStrings.locationDenied)
  })
})
