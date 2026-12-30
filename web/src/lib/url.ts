import { METRIC_BY_ID } from './metrics'
import { TYPE_CODES } from './keys'
import type { AreaUnit } from './units'

export type Bound = number | null
export type RangeValue = [Bound, Bound]

export interface PinState {
  lat: number
  lng: number
  label: string
}

export interface MapView {
  zoom: number
  lat: number
  lng: number
}

/** Everything that is encoded into a shareable link. Ranges are in canonical units (USD, m2). */
export interface ShareState {
  metric: string
  type: string
  beds: number | null
  ranges: Record<string, RangeValue>
  currency: string | null
  areaUnit: AreaUnit | null
  lang: string | null
  scaleMode: 'global' | 'local'
  view: MapView | null
  pins: PinState[]
}

export const MAX_PINS = 3

const num = (v: number): string => String(Number(v.toPrecision(6)))
const coord = (v: number): string => String(Math.round(v * 1e5) / 1e5)

export function encodeHash(s: ShareState, defaults: { metric: string }): string {
  const parts: string[] = []
  if (s.metric !== defaults.metric) parts.push(`m=${s.metric}`)
  if (s.type) parts.push(`t=${s.type}`)
  if (s.beds !== null) parts.push(`b=${s.beds}`)
  const rs = Object.entries(s.ranges)
    .filter(([, [lo, hi]]) => lo !== null || hi !== null)
    .map(([m, [lo, hi]]) => `${m}:${lo === null ? '' : num(lo)}~${hi === null ? '' : num(hi)}`)
  if (rs.length) parts.push(`r=${rs.join(',')}`)
  if (s.currency) parts.push(`c=${s.currency}`)
  if (s.areaUnit) parts.push(`u=${s.areaUnit}`)
  if (s.lang) parts.push(`l=${s.lang}`)
  if (s.scaleMode === 'local') parts.push('sc=local')
  if (s.view) parts.push(`map=${Math.round(s.view.zoom * 100) / 100}/${coord(s.view.lat)}/${coord(s.view.lng)}`)
  if (s.pins.length) {
    parts.push(`pins=${s.pins.slice(0, MAX_PINS).map((p) => `${coord(p.lat)},${coord(p.lng)},${encodeURIComponent(p.label)}`).join(';')}`)
  }
  return parts.length ? `#${parts.join('&')}` : ''
}

const finite = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === '') return null
  const v = Number(s)
  return Number.isFinite(v) ? v : null
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

export function decodeHash(hash: string): Partial<ShareState> {
  const out: Partial<ShareState> = {}
  const raw = hash.replace(/^#/, '')
  if (!raw) return out
  const kv = new Map<string, string>()
  for (const part of raw.split('&')) {
    const i = part.indexOf('=')
    if (i > 0) kv.set(part.slice(0, i), part.slice(i + 1))
  }

  const m = kv.get('m')
  if (m && METRIC_BY_ID.has(m)) out.metric = m

  const t = kv.get('t')
  if (t && (TYPE_CODES as readonly string[]).includes(t)) out.type = t

  const b = finite(kv.get('b'))
  if (b !== null && Number.isInteger(b) && b >= 0 && b <= 5) out.beds = b

  const r = kv.get('r')
  if (r) {
    const ranges: Record<string, RangeValue> = {}
    for (const item of r.split(',')) {
      const [metric, rest] = item.split(':')
      if (!metric || rest === undefined || !METRIC_BY_ID.has(metric)) continue
      const [lo, hi] = rest.split('~')
      const range: RangeValue = [finite(lo), finite(hi)]
      if (range[0] !== null || range[1] !== null) ranges[metric] = range
    }
    out.ranges = ranges
  }

  const c = kv.get('c')
  if (c && /^[A-Za-z]{3}$/.test(c)) out.currency = c.toUpperCase()

  const u = kv.get('u')
  if (u === 'm2' || u === 'ft2') out.areaUnit = u

  const l = kv.get('l')
  if (l && /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(l)) out.lang = l

  if (kv.get('sc') === 'local') out.scaleMode = 'local'

  const map = kv.get('map')
  if (map) {
    const [z, lat, lng] = map.split('/').map(finite)
    if (z != null && lat != null && lng != null && z >= 0 && z <= 24 && Math.abs(lat) <= 85.06 && Math.abs(lng) <= 360) {
      out.view = { zoom: z, lat, lng }
    }
  }

  const pins = kv.get('pins')
  if (pins) {
    const list: PinState[] = []
    for (const item of pins.split(';')) {
      const [lat, lng, ...label] = item.split(',')
      const la = finite(lat)
      const ln = finite(lng)
      if (la === null || ln === null || Math.abs(la) > 90 || Math.abs(ln) > 360) continue
      list.push({ lat: la, lng: ln, label: safeDecode(label.join(',')).slice(0, 80) })
      if (list.length === MAX_PINS) break
    }
    out.pins = list
  }
  return out
}
