import type { CoreData } from '../gazetteer'
import type { Fetcher, PostalDescriptor } from '../postal'
import type { SearchContext } from '../types'

/** A miniature core.json (cities are sorted by population, like the real file). */
export const core: CoreData = {
  v: 1,
  countries: [
    ['US', 'United States', 'USA|États-Unis', 39.8, -98.6, 331000, 4],
    ['DE', 'Germany', 'Deutschland|Allemagne', 51.2, 10.4, 83000, 5],
    ['FR', 'France', 'République française', 46.2, 2.2, 67000, 5],
    ['GB', 'United Kingdom', 'UK|Britain', 54, -2, 67000, 5],
  ],
  regions: [
    ['Île-de-France', '', 'FR', 48.7, 2.5, 12000, 8],
    ['Texas', '', 'US', 31, -100, 29000, 6],
    ['Illinois', 'IL', 'US', 40, -89, 12000, 6],
    ['England', '', 'GB', 52.5, -1.5, 56000, 7],
    ['Berlin', '', 'DE', 52.5, 13.4, 3700, 9],
    ['New York', 'NY', 'US', 43, -75, 19000, 7],
    ['California', 'CA', 'US', 37, -120, 39000, 6],
  ],
  cities: [
    ['New York City', 'NYC|New York|Nueva York', 'US', 5, 40.7128, -74.006, 8804, 0],
    ['London', 'Londres|Londra', 'GB', 3, 51.5072, -0.1276, 8982, 2],
    ['Paris', '', 'FR', 0, 48.8566, 2.3522, 2165, 2],
    ['Berlin', '', 'DE', 4, 52.52, 13.405, 3645, 2],
    ['München', 'Munich', 'DE', -1, 48.1374, 11.5755, 1488, 0],
    ['Zürich', 'Zuerich', 'DE', -1, 47.3769, 8.5417, 402, 0],
    ['San Francisco', '', 'US', 6, 37.7749, -122.4194, 874, 0],
    ['Springfield', '', 'US', 2, 39.7817, -89.6501, 114, 0],
    ['Paris', '', 'US', 1, 33.6609, -95.5555, 25, 0],
    ['Shibuya', '渋谷', 'US', -1, 35.6618, 139.7041, 230, 1],
  ],
}

export const BASE = 'data/gazetteer/'

export const postalIndex: Record<string, PostalDescriptor> = {
  US: { url: 'postal/US.json', n: 2, bytes: 200, x: 9, s: ['99999'], f: ['99999', '999999999'] },
  GB: { url: 'postal/GB.json', n: 2, bytes: 200, x: 7, s: ['AA9A'], f: ['A99AA', 'A999AA', 'AA99AA', 'AA999AA', 'A9A9AA', 'AA9A9AA'] },
  CA: { url: 'postal/CA.json', n: 1, bytes: 100, x: 6, s: ['A9A'], f: ['A9A9A9'] },
  NL: { url: 'postal/NL.json', n: 1, bytes: 100, x: 6, s: ['9999'], f: ['9999AA'] },
  FR: { url: 'postal/FR.json', n: 2, bytes: 200, x: 5, s: ['99999'], f: ['99999'] },
  DE: { url: 'postal/DE.json', n: 1, bytes: 100, x: 5, s: ['99999'], f: ['99999'] },
}

/** Shard files in the on-disk format: {r: region names, p: [code, place, regionIndex, lat, lon] sorted by code}. */
export const postalShards: Record<string, unknown> = {
  'postal/US.json': { r: ['NY', 'DC'], p: [['10001', 'New York', 0, 40.7506, -73.9972], ['20500', 'Washington', 1, 38.8977, -77.0365]] },
  'postal/GB.json': { r: ['England'], p: [['EC1A', 'London', 0, 51.5202, -0.1008], ['SW1A', 'Westminster Abbey', 0, 51.4996, -0.1294]] },
  'postal/CA.json': { r: ['Ontario'], p: [['M5V', 'Downtown Toronto', 0, 43.6426, -79.3871]] },
  'postal/NL.json': { r: ['North Holland'], p: [['1011', 'Amsterdam', 0, 52.3702, 4.9]] },
  'postal/FR.json': { r: ['Île-de-France'], p: [['75008', 'Paris', 0, 48.8744, 2.3106], ['75116', 'Paris 16', 0, 48.8637, 2.2769]] },
  'postal/DE.json': { r: ['Berlin'], p: [['10115', 'Berlin', 0, 52.5323, 13.3846]] },
}

export const ctxWorld: SearchContext = { center: [0, 20], zoom: 2, lang: 'en' }
export const ctxFR: SearchContext = { center: [2.35, 48.85], zoom: 10, country: 'FR', lang: 'fr' }
export const ctxUS: SearchContext = { center: [-74, 40.7], zoom: 9, country: 'US', lang: 'en-US' }

interface Routes {
  /** Called with the full Photon URL; return the JSON body, or throw to simulate a failure. */
  photon?: (url: string) => unknown
  nominatim?: (url: string) => unknown
  /** Every requested URL is pushed here. */
  log?: string[]
}

/** A `fetch` that serves the fixture gazetteer from memory; anything unknown is a 404. */
export function fakeFetch(routes: Routes = {}): Fetcher {
  const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
  return async (url) => {
    routes.log?.push(url)
    if (url.startsWith(BASE)) {
      const file = url.slice(BASE.length)
      if (file === 'index.json') return reply({ version: 1, core: { url: 'core.json' }, postal: postalIndex })
      if (file === 'core.json') return reply(core)
      if (file in postalShards) return reply(postalShards[file])
    } else if (url.startsWith('https://photon.komoot.io/') && routes.photon) return reply(routes.photon(url))
    else if (url.startsWith('https://nominatim.openstreetmap.org/') && routes.nominatim) return reply(routes.nominatim(url))
    return { ok: false, status: 404, json: async () => ({}) }
  }
}
