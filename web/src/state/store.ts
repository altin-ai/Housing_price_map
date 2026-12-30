import { create } from 'zustand'
import type { Manifest } from '../data/manifest'
import { DEFAULT_METRIC } from '../lib/metrics'
import { ANY_FACET, type Facet } from '../lib/keys'
import { decodeHash, encodeHash, MAX_PINS, type MapView, type PinState, type RangeValue, type ShareState } from '../lib/url'
import type { AreaUnit } from '../lib/units'
import type { Palette } from '../map/colors'
import type { Plan } from '../map/plan'
import type { HoverState, Selection, TopItem, ViewInfo } from '../map/types'
import { track } from '../lib/analytics'

export type ScaleMode = 'global' | 'local'
/** `null` = detect, `'local'` = currency of the country in view, otherwise an ISO 4217 code. */
export type CurrencySetting = string | null

export interface Settings {
  currency: CurrencySetting
  areaUnit: AreaUnit | null
  lang: string | null
  opacity: number
  palette: Palette
}

const SETTINGS_KEY = 'hm.settings.v1'

export const DEFAULT_SETTINGS: Settings = { currency: null, areaUnit: null, lang: null, opacity: 0.85, palette: 'standard' }

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const s = JSON.parse(raw) as Partial<Settings>
    return {
      currency: typeof s.currency === 'string' ? s.currency : null,
      areaUnit: s.areaUnit === 'm2' || s.areaUnit === 'ft2' ? s.areaUnit : null,
      lang: typeof s.lang === 'string' ? s.lang : null,
      opacity: typeof s.opacity === 'number' ? Math.min(1, Math.max(0.2, s.opacity)) : DEFAULT_SETTINGS.opacity,
      palette: s.palette === 'colorblind' ? 'colorblind' : 'standard',
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    /* private mode / quota: settings just won't persist */
  }
}

export interface LocalScale {
  min: number
  max: number
}

export type Panel = 'explore' | 'compare' | 'top'

export interface AppState {
  manifest: Manifest | null
  manifestError: string | null
  rates: Record<string, number> | null

  metric: string
  type: string
  beds: number | null
  ranges: Record<string, RangeValue>
  scaleMode: ScaleMode
  pins: PinState[]
  /** Map position to apply (from a link or a search result); the map clears it once applied. */
  initialView: MapView | null

  settings: Settings
  /** Settings supplied by a shared link, applied on top of the saved ones without being saved. */
  linkSettings: Partial<Pick<Settings, 'currency' | 'areaUnit' | 'lang'>>

  view: ViewInfo | null
  /** What the map is drawing for the current metric and filters (set by the map component). */
  plan: Plan | null
  /** ISO 3166 code of the dataset country under the map centre (for the "local currency" setting). */
  viewCountry: string | null
  localScale: LocalScale | null
  loading: boolean
  top: TopItem[]
  hover: HoverState | null
  selected: Selection | null

  panel: Panel
  drawerOpen: boolean
  settingsOpen: boolean
  aboutOpen: boolean

  setManifest: (m: Manifest) => void
  setManifestError: (e: string) => void
  setRates: (r: Record<string, number>) => void

  setMetric: (m: string) => void
  setType: (t: string) => void
  setBeds: (b: number | null) => void
  setRange: (metric: string, lo: number | null, hi: number | null) => void
  removeRange: (metric: string) => void
  clearFilters: () => void
  setScaleMode: (m: ScaleMode) => void
  addPin: (p: PinState) => void
  removePin: (i: number) => void
  clearPins: () => void
  applyShare: (s: Partial<ShareState>) => void

  setSettings: (s: Partial<Settings>) => void
  setView: (v: ViewInfo) => void
  setPlan: (p: Plan | null) => void
  setViewCountry: (c: string | null) => void
  setLocalScale: (s: LocalScale | null) => void
  setLoading: (b: boolean) => void
  setTop: (t: TopItem[]) => void
  setHover: (h: HoverState | null) => void
  setSelected: (s: Selection | null) => void
  clearInitialView: () => void

  setPanel: (p: Panel) => void
  setDrawerOpen: (b: boolean) => void
  setSettingsOpen: (b: boolean) => void
  setAboutOpen: (b: boolean) => void
}

const fromLink = decodeHash(typeof location === 'undefined' ? '' : location.hash)

export const useStore = create<AppState>()((set, get) => ({
  manifest: null,
  manifestError: null,
  rates: null,

  metric: fromLink.metric ?? DEFAULT_METRIC,
  type: fromLink.type ?? '',
  beds: fromLink.beds ?? null,
  ranges: fromLink.ranges ?? {},
  scaleMode: fromLink.scaleMode ?? 'global',
  pins: fromLink.pins ?? [],
  initialView: fromLink.view ?? null,

  settings: loadSettings(),
  linkSettings: {
    ...(fromLink.currency ? { currency: fromLink.currency } : {}),
    ...(fromLink.areaUnit ? { areaUnit: fromLink.areaUnit } : {}),
    ...(fromLink.lang ? { lang: fromLink.lang } : {}),
  },

  view: null,
  plan: null,
  viewCountry: null,
  localScale: null,
  loading: false,
  top: [],
  hover: null,
  selected: null,

  panel: 'explore',
  drawerOpen: false,
  settingsOpen: false,
  aboutOpen: false,

  setManifest: (manifest) => set({ manifest }),
  setManifestError: (manifestError) => set({ manifestError }),
  setRates: (rates) => set({ rates }),

  setMetric: (metric) => {
    if (metric === get().metric) return
    track(`metric:${metric}`)
    set({ metric, localScale: null })
  },
  setType: (type) => {
    track(`type:${type || 'any'}`)
    set({ type })
  },
  setBeds: (beds) => {
    track(`beds:${beds ?? 'any'}`)
    set({ beds })
  },
  setRange: (metric, lo, hi) => {
    track(`filter:${metric}`)
    set((s) => {
      const ranges = { ...s.ranges }
      if (lo === null && hi === null) delete ranges[metric]
      else ranges[metric] = [lo, hi]
      return { ranges }
    })
  },
  removeRange: (metric) =>
    set((s) => {
      const ranges = { ...s.ranges }
      delete ranges[metric]
      return { ranges }
    }),
  clearFilters: () => set({ ranges: {}, type: '', beds: null }),
  setScaleMode: (scaleMode) => set({ scaleMode, localScale: null }),
  addPin: (p) => {
    track('pin')
    set((s) => ({ pins: [...s.pins.filter((x) => Math.hypot(x.lat - p.lat, x.lng - p.lng) > 1e-4), p].slice(-MAX_PINS) }))
  },
  removePin: (i) => set((s) => ({ pins: s.pins.filter((_, k) => k !== i) })),
  clearPins: () => set({ pins: [] }),
  applyShare: (s) =>
    set({
      metric: s.metric ?? DEFAULT_METRIC,
      type: s.type ?? '',
      beds: s.beds ?? null,
      ranges: s.ranges ?? {},
      scaleMode: s.scaleMode ?? 'global',
      pins: s.pins ?? [],
      localScale: null,
      ...(s.view ? { initialView: s.view } : {}),
    }),

  setSettings: (patch) => {
    const settings = { ...get().settings, ...patch }
    saveSettings(settings)
    // An explicit choice replaces what a link carried.
    const linkSettings = { ...get().linkSettings }
    for (const k of Object.keys(patch) as (keyof Settings)[]) delete linkSettings[k as keyof typeof linkSettings]
    set({ settings, linkSettings })
    for (const k of ['currency', 'areaUnit', 'lang'] as const) if (k in patch) track(`${k}:${patch[k] ?? 'auto'}`)
  },
  setView: (view) => set({ view }),
  setPlan: (plan) => set({ plan }),
  setViewCountry: (viewCountry) => {
    if (viewCountry !== get().viewCountry) set({ viewCountry })
  },
  setLocalScale: (localScale) => set({ localScale }),
  setLoading: (loading) => {
    if (loading !== get().loading) set({ loading })
  },
  setTop: (top) => set({ top }),
  setHover: (hover) => set({ hover }),
  setSelected: (selected) => {
    if (selected) track('place-details')
    set({ selected })
  },
  clearInitialView: () => set({ initialView: null }),

  setPanel: (panel) => {
    track(`panel:${panel}`)
    set({ panel })
  },
  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setAboutOpen: (aboutOpen) => set({ aboutOpen }),
}))

/** Settings as the app sees them: saved settings, overridden by what a shared link carried. */
export const effectiveSettings = (s: Pick<AppState, 'settings' | 'linkSettings'>): Settings => ({ ...s.settings, ...s.linkSettings })

export const wantedFacet = (s: Pick<AppState, 'type' | 'beds'>): Facet => (s.type === '' && s.beds === null ? ANY_FACET : { type: s.type, beds: s.beds })

/** The part of the state that goes into a link. */
export function shareState(s: AppState, view: MapView | null): ShareState {
  const eff = effectiveSettings(s)
  return {
    metric: s.metric,
    type: s.type,
    beds: s.beds,
    ranges: s.ranges,
    currency: eff.currency && eff.currency !== 'local' ? eff.currency : null,
    areaUnit: eff.areaUnit,
    lang: eff.lang,
    scaleMode: s.scaleMode,
    view,
    pins: s.pins,
  }
}

export const hashFor = (s: AppState, view: MapView | null): string => encodeHash(shareState(s, view), { metric: DEFAULT_METRIC })
