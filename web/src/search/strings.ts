import type { PlaceKind } from './types'

/** Every user-visible string of the search box. `{n}`, `{query}` and `{text}` are placeholders. */
export interface SearchLabels {
  placeholder: string
  /** Accessible name of the text field. */
  inputLabel: string
  listLabel: string
  clear: string
  searching: string
  preparing: string
  resultsMany: string
  resultsOne: string
  noResults: string
  searchAnyway: string
  searchingOnline: string
  didYouMean: string
  recent: string
  clearRecent: string
  useMyLocation: string
  locating: string
  locationDenied: string
  locationUnavailable: string
  myLocation: string
  /** Appended to a postcode row whose exact code is not in the data (see `Suggestion.approximate`). */
  approximate: string
  offlineHint: string
  kind: Record<PlaceKind, string>
}

export const searchStrings: SearchLabels = {
  placeholder: 'Search address, city, neighbourhood or postcode',
  inputLabel: 'Search places',
  listLabel: 'Suggestions',
  clear: 'Clear search',
  searching: 'Searching…',
  preparing: 'Preparing search…',
  resultsMany: '{n} suggestions',
  resultsOne: '1 suggestion',
  noResults: 'No places found for “{query}”',
  searchAnyway: 'Search online for “{query}”',
  searchingOnline: 'Searching online…',
  didYouMean: 'Did you mean {text}?',
  recent: 'Recent searches',
  clearRecent: 'Clear recent searches',
  useMyLocation: 'Use my location',
  locating: 'Finding your location…',
  locationDenied: 'Location permission was denied.',
  locationUnavailable: 'Your location is not available.',
  myLocation: 'My location',
  approximate: 'approximate area',
  offlineHint: 'Address search is unavailable right now; showing places from the built-in list.',
  kind: {
    country: 'Country',
    region: 'Region',
    city: 'City',
    postcode: 'Postcode',
    neighbourhood: 'Neighbourhood',
    street: 'Street',
    address: 'Address',
    poi: 'Place',
    here: 'Location',
  },
}

export function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
}

/** Merge translated labels over the English defaults (missing keys fall back to English). */
export function withLabels(labels?: Partial<SearchLabels>): SearchLabels {
  if (!labels) return searchStrings
  return { ...searchStrings, ...labels, kind: { ...searchStrings.kind, ...(labels.kind ?? {}) } }
}
