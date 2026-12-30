import type { Quality } from '../data/manifest'

/** A hex cell or area polygon under the pointer, with the data that was rendered for it. */
export interface FeatureInfo {
  /** Stable key (cell id or layer + area id). */
  key: string
  bandId: string
  datasetId: string
  layerId: string
  kind: 'hex' | 'area'
  res?: number
  /** Where the pointer was. */
  lng: number
  lat: number
  /** Centre of the cell or area. */
  center: [number, number]
  /** Vector-tile feature id (areas only): what feature-state is keyed on. */
  fid?: string | number
  name: string | null
  props: Record<string, number | string | boolean>
  valueKey: string
  value: number | null
  /** Number of observations behind the value (transaction-based metrics), when known. */
  n: number | null
  q: number | null
  quality: Quality
}

export interface HoverState {
  x: number
  y: number
  info: FeatureInfo
}

/** The thing the user clicked: a feature (maybe), always a location. */
export interface Selection {
  lng: number
  lat: number
  info: FeatureInfo | null
  /** A name we already know (a search result), so the inspector need not guess one from the coordinates. */
  place?: { label: string; detail: string }
}

export interface TopItem {
  key: string
  name: string | null
  value: number
  lng: number
  lat: number
  n: number | null
  datasetId: string
  layerId: string
  kind: 'hex' | 'area'
  q: number | null
}

export interface ViewInfo {
  zoom: number
  lat: number
  lng: number
  bounds: [number, number, number, number]
}
