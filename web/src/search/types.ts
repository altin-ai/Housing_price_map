export type PlaceKind =
  | 'country'
  | 'region'
  | 'city'
  | 'postcode'
  | 'neighbourhood'
  | 'street'
  | 'address'
  | 'poi'
  | 'here'

export type SuggestionSource = 'local' | 'photon' | 'nominatim' | 'recent' | 'geolocation'

export interface Suggestion {
  id: string
  label: string
  detail?: string
  kind: PlaceKind
  lat: number
  lon: number
  /** [west, south, east, north] */
  bbox?: [number, number, number, number]
  /** Suggested map zoom (512 px tiles) when there is no bbox. */
  zoom?: number
  /** ISO 3166-1 alpha-2, upper case. */
  country?: string
  /** Postcodes only: the typed code is finer than the data, so the point is the centre of its wider area (UK `SW1A 1AA` -> `SW1A`). */
  approximate?: boolean
  source: SuggestionSource
}

export interface SearchContext {
  /** Map centre as [lon, lat]. */
  center: [number, number]
  zoom: number
  /** ISO 3166-1 alpha-2 hint (the country on screen or the user's country). */
  country?: string
  /** BCP 47 language tag of the UI / browser ("fr", "pt-BR"). */
  lang: string
}

/** A ranked suggestion before the final merge (internal). */
export interface Candidate {
  s: Suggestion
  score: number
  /** 3 exact, 2 prefix, 1 all tokens, 0 fuzzy / not text-matched. */
  cls: MatchClass
  /** Normalised label used for de-duplication. */
  norm: string
  /** Edit distance of a fuzzy (cls 0) match to the whole name; lets the best spelling correction be picked. */
  dist?: number
}

export type MatchClass = 0 | 1 | 2 | 3
