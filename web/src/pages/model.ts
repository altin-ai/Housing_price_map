import type { Dataset, LayerDef, Manifest } from '../data/manifest'
import { FALLBACK_DATASET_ID } from '../map/plan'
import { distanceKm, type LocalArea, type TileReader } from './tiles'

/** The parts of the gazetteer's core.json the pages use (rows are arrays, see pipeline/housemap/datasets/gazetteer.py). */
export interface GazetteerCore {
  /** code, name, other names, lat, lng, population (thousands), zoom */
  countries: [string, string, string, number, number, number, number][]
  /** name, other names, country, ... */
  regions: [string, string, string, ...unknown[]][]
  /** name, other names, country, region index, lat, lng, population (thousands), kind; largest first in a country */
  cities: [string, string, string, number, number, number, number, number][]
}

export interface PricedPlace {
  name: string
  lat: number
  lng: number
  price: number
}

export interface CityPage extends PricedPlace {
  slug: string
  region: string | null
  population: number
  /** Metric id -> middle value over the local areas, in canonical units. */
  metrics: Record<string, number>
  /** 10th and 90th percentile of the local areas' prices; null with too few areas. */
  range: [number, number] | null
  radiusKm: number
  areaCount: number
  places: PricedPlace[]
  /** 1 = most expensive of the country's city pages. */
  rank: number
}

export interface CountryPage {
  code: string
  name: string
  slug: string
  lat: number
  lng: number
  zoom: number
  dataset: Dataset
  /** National estimate; null for countries whose cities are listed instead. */
  estimate: Record<string, number> | null
  cities: CityPage[]
}

export interface LocalSource {
  dataset: string
  layer: string
  /** Property that says how much an area counts in the middle value; null = read the one area the city is in. */
  weight: 'n' | 'pop' | null
  /** Layer that carries the one-year change when `layer` does not. */
  growthLayer?: string
  /** Smallest search radius in km, for areas too wide to have several within the usual one. */
  minRadiusKm?: number
  /** What the local areas are called in the text. */
  noun: string
  /** Table rows: the areas themselves when they have names people know, else gazetteer places inside them. */
  rows: 'areas' | 'places'
}

/** Countries with real local data. Only these get city pages: elsewhere every city would show the national estimate. */
export const LOCAL_SOURCES: Record<string, LocalSource> = {
  US: { dataset: 'us-homes', layer: 'zc', weight: 'pop', minRadiusKm: 10, noun: 'ZIP code areas', rows: 'areas' },
  GB: { dataset: 'uk-ppd', layer: 'h7', weight: 'n', growthLayer: 'h6', noun: 'local areas', rows: 'places' },
  FR: { dataset: 'fr-dvf', layer: 'h7', weight: 'n', growthLayer: 'h6', noun: 'local areas', rows: 'places' },
  CA: { dataset: 'ca-census', layer: 'csd', weight: null, noun: 'municipalities', rows: 'places' },
}

export const MIN_CITY_POPULATION = 100
const NEARBY_MAX = 24
const MIN_AREAS_FOR_RANGE = 5
const MIN_SALES = 50
const CITY_METRICS = ['p', 'm', 'rent', 'yld', 'g5', 'ar', 'inc', 'p2i', 'own', 'yb'] as const
/** Gazetteer kind of a part of a city, which belongs in a city's table and not on a page of its own. */
const KIND_PART = 1
/** Closer than this to a larger city, a place's surroundings are that city's, so it gets no page of its own... */
const SAME_CITY_KM = 5
/** ...and neither does a place inside a larger city's radius with less than this share of its population. */
const DISTRICT_SHARE = 1 / 8

export const slugify = (s: string): string =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** The value below which a share `q` of the total weight lies. */
export function weightedQuantile(items: readonly { value: number; weight: number }[], q: number): number | null {
  const sorted = items.filter((i) => i.weight > 0).sort((a, b) => a.value - b.value)
  const total = sorted.reduce((s, i) => s + i.weight, 0)
  let run = 0
  for (const i of sorted) {
    run += i.weight
    if (run >= total * q) return i.value
  }
  return null
}

const radiusFor = (populationThousands: number): number =>
  populationThousands >= 2000 ? 10 : populationThousands >= 300 ? 8 : 5

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

function layerOf(ds: Dataset, id: string): LayerDef {
  const l = ds.layers.find((x) => x.id === id)
  if (!l) throw new Error(`dataset ${ds.id}: no layer "${id}"`)
  return l
}

function middle(areas: readonly LocalArea[], metric: string, weight: string, q = 0.5): number | null {
  const items = areas.flatMap((a) => {
    const value = num(a.props[metric])
    return value === null ? [] : [{ value, weight: num(a.props[weight]) ?? 0 }]
  })
  return weightedQuantile(items, q)
}

/** The nearest priced areas or places, one row per area, most expensive on top. */
function nearbyRows(
  src: LocalSource, areas: readonly LocalArea[], city: { name: string; lat: number; lng: number },
  places: GazetteerCore['cities'], radiusKm: number,
): PricedPlace[] {
  const rows: (PricedPlace & { km: number })[] = []
  const add = (name: string, lat: number, lng: number, price: number | null): void => {
    const km = distanceKm(city, { lat, lng })
    if (price !== null && km <= radiusKm) rows.push({ name, lat, lng, price, km })
  }
  if (src.rows === 'areas') {
    for (const a of areas) if (a.name) add(a.name, a.lat, a.lng, num(a.props.p))
  } else {
    const usedAreas = new Set<string>()
    const usedNames = new Set([city.name])
    for (const [name, , , , lat, lng] of places) {
      if (usedNames.has(name) || distanceKm(city, { lat, lng }) > radiusKm) continue
      const area = areas.find((a) => a.contains(lat, lng))
      if (!area || usedAreas.has(area.id)) continue
      usedAreas.add(area.id)
      usedNames.add(name)
      add(name, lat, lng, num(area.props.p))
    }
  }
  return rows
    .sort((a, b) => a.km - b.km)
    .slice(0, NEARBY_MAX)
    .sort((a, b) => b.price - a.price)
    .map(({ name, lat, lng, price }) => ({ name, lat, lng, price }))
}

async function cityPages(code: string, src: LocalSource, ds: Dataset, core: GazetteerCore, tiles: TileReader): Promise<CityPage[]> {
  const layer = layerOf(ds, src.layer)
  const inCountry = core.cities.filter((c) => c[2] === code)
  const out: CityPage[] = []
  const slugs = new Set<string>()
  const municipalities = new Set<string>()

  for (const [name, , , regionIndex, lat, lng, population, kind] of inCountry) {
    if (population < MIN_CITY_POPULATION || kind === KIND_PART) continue
    const partOf = (c: CityPage): boolean => {
      const km = distanceKm(c, { lat, lng })
      return km < SAME_CITY_KM || (km < c.radiusKm && population < c.population * DISTRICT_SHARE)
    }
    if (out.some(partOf)) continue
    // Two cities can share a name ("Columbus"): the larger comes first in the gazetteer and keeps the short address.
    const region = core.regions[regionIndex]?.[0] ?? null
    const slug = [slugify(name), slugify(`${name} ${region ?? ''}`)].find((s) => s && !slugs.has(s))
    if (!slug) continue

    const radiusKm = Math.max(src.minRadiusKm ?? 0, radiusFor(population))
    const reach = src.weight ? radiusKm : radiusKm * 3
    const near = (a: LocalArea): boolean => distanceKm(a, { lat, lng }) <= radiusKm
    const around = await tiles.areasNear(ds, layer, lat, lng, reach)
    const here = around.filter((a) => a.contains(lat, lng)).slice(0, 1)
    const areas = src.weight ? around.filter(near) : here
    // A former city inside a municipality that has a page already would only repeat its figures.
    if (!src.weight && here[0]) {
      if (municipalities.has(here[0].id)) continue
      municipalities.add(here[0].id)
    }

    const metrics: Record<string, number> = {}
    const put = (id: string, v: number | null): void => {
      if (v !== null) metrics[id] = v
    }
    for (const m of CITY_METRICS) put(m, src.weight ? middle(areas, m, src.weight) : num(here[0]?.props[m]))
    if (metrics.p === undefined) continue
    if (src.weight === 'n') {
      const sales = areas.reduce((s, a) => s + (num(a.props.n) ?? 0), 0)
      if (sales < MIN_SALES) continue
      metrics.n = sales
    }
    if (src.weight) {
      const growth = src.growthLayer
        ? (await tiles.areasNear(ds, layerOf(ds, src.growthLayer), lat, lng, radiusKm)).filter(near)
        : areas
      put('g1', middle(growth, 'g1', src.weight))
    }

    const areaCount = areas.filter((a) => num(a.props.p) !== null).length
    const lo = src.weight ? middle(areas, 'p', src.weight, 0.1) : null
    const hi = src.weight ? middle(areas, 'p', src.weight, 0.9) : null
    slugs.add(slug)
    out.push({
      name, slug, region, lat, lng, population, metrics, radiusKm, areaCount,
      price: metrics.p,
      range: areaCount >= MIN_AREAS_FOR_RANGE && lo !== null && hi !== null ? [lo, hi] : null,
      places: nearbyRows(src, around, { name, lat, lng }, inCountry, reach),
      rank: 0,
    })
  }
  ;[...out].sort((a, b) => b.price - a.price).forEach((c, i) => (c.rank = i + 1))
  return out
}

/** Everything the text pages say, read from the same tiles the map draws. */
export async function buildModel(manifest: Manifest, core: GazetteerCore, tiles: TileReader): Promise<CountryPage[]> {
  const world = manifest.datasets.find((d) => d.id === FALLBACK_DATASET_ID)
  const estimates = new Map<string, LocalArea>()
  if (world) {
    for (const a of await tiles.areasIn(world, layerOf(world, 'wc'), [-180, -85, 180, 85], 3)) estimates.set(a.id, a)
  }

  const out: CountryPage[] = []
  for (const [code, name, , lat, lng, , zoom] of core.countries) {
    const base = { code, name, slug: slugify(name), lat, lng, zoom }
    const src = LOCAL_SOURCES[code]
    const ds = src && manifest.datasets.find((d) => d.id === src.dataset)
    if (src && ds) {
      const cities = await cityPages(code, src, ds, core, tiles)
      if (cities.length) out.push({ ...base, dataset: ds, estimate: null, cities })
      continue
    }
    const props = estimates.get(code)?.props
    if (!world || !props || num(props.p) === null) continue
    const estimate = Object.fromEntries(Object.entries(props).filter((e): e is [string, number] => typeof e[1] === 'number'))
    out.push({ ...base, dataset: world, estimate, cities: [] })
  }
  return out
}
