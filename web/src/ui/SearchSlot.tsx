import { useCallback, useMemo } from 'react'
import { useI18n, useT, type Key } from '../i18n'
import { track } from '../lib/analytics'
import { mapRef } from '../map/instance'
import { SearchBox } from '../search/SearchBox'
import { searchStrings, type SearchLabels } from '../search/strings'
import type { PlaceKind, SearchContext, Suggestion } from '../search/types'
import { useStore } from '../state/store'

const KINDS = Object.keys(searchStrings.kind) as PlaceKind[]
const LABELS = (Object.keys(searchStrings) as (keyof SearchLabels)[]).filter((k): k is Exclude<keyof SearchLabels, 'kind'> => k !== 'kind')

/** Connects the search box to the map: current view as the ranking bias, and "go there" on selection. */
export function SearchSlot() {
  const t = useT()
  const lang = useI18n((s) => s.lang)

  const labels = useMemo<SearchLabels>(() => {
    const flat = Object.fromEntries(LABELS.map((k) => [k, t(`search.${k}` as Key)])) as Omit<SearchLabels, 'kind'>
    const kind = Object.fromEntries(KINDS.map((k) => [k, t(`search.kind.${k}` as Key)])) as SearchLabels['kind']
    return { ...flat, kind }
    // `lang` changes the dictionary, which is what `t` closes over.
  }, [t, lang])

  const getContext = useCallback((): SearchContext => {
    const s = useStore.getState()
    return {
      center: s.view ? [s.view.lng, s.view.lat] : [0, 20],
      zoom: s.view?.zoom ?? 2,
      ...(s.viewCountry ? { country: s.viewCountry } : {}),
      lang: useI18n.getState().lang,
    }
  }, [])

  const onSelect = useCallback((s: Suggestion) => {
    track('search')
    useStore.getState().setDrawerOpen(false)
    // A country or region is for looking around; anything smaller gets the inspector too.
    const broad = s.kind === 'country' || s.kind === 'region'
    mapRef.when((map) =>
      map.focus(s.lon, s.lat, {
        ...(s.bbox ? { bounds: s.bbox } : {}),
        ...(s.zoom !== undefined ? { zoom: s.zoom } : {}),
        select: !broad,
        place: { label: s.label, detail: s.detail ?? '' },
      }),
    )
  }, [])

  return <SearchBox getContext={getContext} onSelect={onSelect} labels={labels} />
}
