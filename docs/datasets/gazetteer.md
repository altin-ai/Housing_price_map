# gazetteer - worldwide place search (GeoNames + Photon + Nominatim, no backend, no keys)

| | |
|---|---|
| id / kind | `gazetteer` / static lookup data, not a price dataset (no tiles, no manifest entry) |
| purpose | search by **address, postcode / ZIP, city, neighbourhood, region, country** with autocomplete, typo correction and "did you mean", anywhere in the world, in English or the browser language |
| output | `build/public/gazetteer/` -> `index.json` (13 KB), `core.json` (**2.19 MB raw / 0.95 MB gzip**), `postal/<CC>.json` (124 shards, **21.8 MB raw / 5.3 MB gzip** in total, loaded one at a time on demand) |
| served as | `data/gazetteer/**` (`python -m housemap.assemble` hard-links `build/public/**` into `web/public/data/`) |
| build module / tests | `pipeline/housemap/datasets/gazetteer.py`, `pipeline/tests/test_gazetteer.py` |
| client / tests | `web/src/search/**` (`SearchBox.tsx`, headless `createSearch.ts`, ...), `web/src/search/*.test.ts(x)` |

## How a query is answered

Three sources, fastest first. Everything except Photon and Nominatim works offline once `core.json` is cached.

1. **Local gazetteer** (instant, typo tolerant, offline): GeoNames countries, first-level regions and ~34 k cities /
   neighbourhoods (>= 15 000 inhabitants, plus capitals and administrative seats) in a MiniSearch index that is built lazily
   in idle time on the first focus of the box. Postal codes come from per-country shards fetched only when a query looks
   like a postal code.
2. **Photon** (<https://photon.komoot.io/api/>, OpenStreetMap data, typo tolerant, no key): streets, house numbers,
   neighbourhoods, POIs and everything the local list does not have. Debounced (280 ms), >= 3 characters, the previous
   request is aborted when the text changes, failures and timeouts (8 s) are silent: the local rows simply stay.
3. **Nominatim** (<https://nominatim.openstreetmap.org/search>, `format=jsonv2`) **only** as an explicit "Search online for ..."
   when the user presses Enter and nothing was found. Never for autocomplete (usage policy, below).

Local rows are shown immediately; Photon rows are merged in when they arrive (`merge.ts`).

## Sources, licences and attribution

* **GeoNames** (<https://www.geonames.org>), **CC BY 4.0**: `dump/cities15000.zip`, `dump/countryInfo.txt`,
  `dump/admin1CodesASCII.txt`, `dump/alternateNamesV2.zip` (205 MB, exonyms; one-off), `zip/allCountries.zip` (postal codes,
  20 MB). The dumps are cached in `data/raw/gazetteer/` (~224 MB incl. an unused `cities5000.zip`; `--clean-raw` deletes them).
  Attribution is written to `index.json` (`attribution`) and must be shown in the app's credits:
  > Place names and postal codes: GeoNames (https://www.geonames.org), CC BY 4.0. Address search: Photon (komoot) with
  > data (c) OpenStreetMap contributors, ODbL.
* **Photon** by komoot (<https://photon.komoot.io>): free public demo instance, no key. Data (c) OpenStreetMap contributors,
  **ODbL** (<https://www.openstreetmap.org/copyright>). The instance is for light use; there is no SLA. The hosted API
  shape is the same as self-hosted Photon, so `createSearch({ photon: { url } })` can point at your own server.
* **Nominatim** (OSM Foundation, <https://nominatim.openstreetmap.org>), data (c) OpenStreetMap contributors, ODbL. Usage policy
  (<https://operations.osmfoundation.org/policies/nominatim/>): max 1 request/second (the client enforces >= 1.1 s between
  calls), **no autocomplete / search-as-you-type** (we only call it on an explicit Enter with no suggestion), identify the
  application (browsers send the page `Referer` automatically), cache results (a picked place is stored in the recent
  searches, so repeating it does not call the API again).

**Privacy.** Text typed in the box is sent to `photon.komoot.io` once it reaches 3 characters (and at most 1 request per
pause in typing); a bare postal code that the local shard answers well is *not* sent. Nothing else leaves the browser:
recent searches live in `localStorage` (`hm.search.recent.v1`, last 5, "Clear recent searches" deletes them) and "Use my
location" calls `navigator.geolocation` locally (the coordinates are only used to move the map). The Photon request also
carries the map centre / zoom as a location bias and the UI language. `createSearch({ photon: false, nominatim: false })`
keeps everything local.

## Build

```
cd pipeline
.venv/bin/python -m housemap.datasets.gazetteer [--cities 15000|5000|1000|500] [--max-alts 4] [--postal-cap 45000]
                                                [--no-alt-names] [--out DIR] [--clean-raw]
```

* Defaults give the sizes above in **~18 s** after the downloads are cached (the first run downloads ~230 MB).
* `--cities 5000` -> 70 295 cities, `core.json` 4.09 MB raw / 1.74 MB gzip: over the 3 MB / 1.2 MB budget, hence 15000.
* `--no-alt-names` skips the 205 MB `alternateNamesV2.zip` and uses the untagged `alternatenames` column (fewer, less
  well chosen exonyms; a smaller, faster build for development).
* `--postal-cap` is the maximum number of distinct stored codes per country; above it codes are truncated (see below).
* Then `python -m housemap.assemble --only fr-dvf` (or any dataset) links `build/public/gazetteer/` to `web/public/data/gazetteer/`.

### Alternate spellings

Each city keeps up to 4 (`--max-alts`) alternate spellings, regions 4, countries 6, chosen from `alternateNamesV2` so that
people can type the name they know: the language weights are the country's first two official languages (10, 8; further
ones 2), English 7, French / German / Spanish 5, Italian / Portuguese 3, +3 for a preferred name, +1 for a short name.
Historic and colloquial names, identifier "languages" (`iata`, `icao`, `link`, `post`, `wkdt`, ...), names with digits or
brackets and names over 40 characters are dropped. Spellings are de-duplicated on their accent-folded form (never repeating the
primary name) and the spelling with diacritics wins ("München" over "Munchen"). Region abbreviations of US / CA / AU / BR
(`TX`, `ON`, `NSW`, `SP`) and country ISO3 codes (`DEU`) are always kept, first.

## File formats

All files are UTF-8 JSON without whitespace. Coordinates have at most 3 decimals (~100 m).

### `index.json`

```json
{
  "version": 1, "built": "2026-12-30T00:35:08Z", "attribution": "...",
  "core": {"url": "core.json", "n": 37320, "bytes": 2189778, "gz": 945213},
  "postal": {
    "US": {"url": "postal/US.json", "n": 41488, "bytes": 1623006, "gz": 486287, "x": 9, "s": ["99999"], "f": ["99999", "999999999"]},
    "JP": {"url": "postal/JP.json", "n": 29334, "bytes": 1324379, "gz": 330215, "x": 7, "s": ["999999"], "f": ["999999", "9999999"], "trunc": 6}
  }
}
```

URLs are relative to `data/gazetteer/`. `n` is the number of rows (core: countries + regions + cities), `bytes` the raw size and
`gz` the gzip size (what GitHub Pages sends). Postal descriptors:

| field | meaning |
|---|---|
| `x` | longest full code in this country (alphanumerics, from the GeoNames format, at least the longest stored key) |
| `s` | shapes of the stored keys, `9` = digit, `A` = letter (`["A9A", "A9A9A9"]`), at most 16 |
| `f` | shapes of all full codes the country allows (only present when the GeoNames format agrees with the stored keys; absent for AR, BM, IE, LT); lets the client tell "SW1A 1AA" (full) from "SW1A" (outward) |
| `trunc` | present when the shard stores only the first N characters of every code (JP 6, PT 6, SG 5) |

### `core.json`

```json
{"v": 1,
 "countries": [[iso2, name, "alt|alt", lat, lon, popK, zoom], ...],
 "regions":   [[name, "alt|alt", iso2, lat, lon, popK, zoom], ...],
 "cities":    [[name, "alt|alt", iso2, regionIdx, lat, lon, popK, flag], ...]}
```

* 244 countries (by population, descending), 2 757 first-level regions (states, provinces; only those with a city, by
  summed city population), 34 319 cities (by population, descending - the client relies on this order).
* `popK` population in thousands (a region's is the sum of its cities'); `zoom` the map zoom (512 px tiles, steps of 0.5)
  that frames the country (3 % trimmed extent of its cities) or the region; the client uses `zoomForCity` for cities.
* `regionIdx` indexes into `regions`, `-1` when GeoNames has no first-level name for it.
* `flag`: 0 city, 1 neighbourhood (`PPLX`, e.g. Brooklyn, a Zurich Kreis), 2 capital (`PPLC`).
* Names are the GeoNames `name` (English-leaning primary), alternates are joined with `|`.

### `postal/<CC>.json`

```json
{"r": ["NY", "CA", "MA"], "p": [["02110", "Boston", 2, 42.357, -71.054], ["10001", "New York", 0, 40.751, -73.997], ...]}
```

`p` is sorted by the canonical code (upper case, spaces and hyphens removed), so the client can binary-search it and
range-scan it for prefixes. Rows are `[code as displayed, place, regionIdx, lat, lon]`; `r` is the region dictionary (most
frequent first; the 2-letter code for US / CA / AU / BR, the GeoNames name elsewhere), which roughly halves big shards.
Rows sharing one code are merged (most common place, mean position). Notes per country:

* **GB, CA, NL, IE: outward / FSA / routing-key level only** (`SW1A`, `M5V`, `1011`, `D02`): GeoNames' free data has no
  full postcodes there. A full code typed by the user ("SW1A 1AA", "M5V 3L9", "1011 AB") is answered with the outward
  centroid, labelled as typed with the stored key in the detail (`· SW1A`): the suggestion carries `approximate: true` and the
  row ends with the translatable `approximate` label ("approximate area").
* **US**: 5-digit ZIPs; ZIP+4 falls back to the 5-digit key. **FR**: `CEDEX` suffixes are stripped. **BR**: major CEPs only
  (5 525). **AE** is excluded (GeoNames "codes" there are 10-digit Makani numbers; the UAE has no postcodes).
* **JP, PT, SG** exceed `--postal-cap` and keep only the first 6 / 6 / 5 characters (`trunc`): the client matches the longest
  stored prefix of what was typed and labels it approximate (same flag).
* Largest shards: RU 2.14 MB, US 1.62 MB, RO 1.53 MB, MX 1.48 MB, UA 1.44 MB, KR 1.37 MB; 516 968 codes in total.

## Client (`web/src/search/`)

| module | role |
|---|---|
| `normalize.ts` | accent / case / punctuation folding (NFKD plus ß, æ, œ, ø, đ, ł ...), tokens, optimal-string-alignment distance, highlight ranges |
| `gazetteer.ts` | `Gazetteer`: parses `core.json`, builds MiniSearch (`buildNow()` sync, `build()` in idle slices), `search()`, `didYouMean`, `countryAt()` |
| `postal.ts` | postal-code detection per country shape, lazy shard store, exact / prefix / partial lookups |
| `photon.ts`, `nominatim.ts` | request URLs, response -> `Suggestion` mapping |
| `merge.ts` | scoring, de-duplication, diversity quotas, spelling suggestion |
| `createSearch.ts` | orchestration (`search`, `fallback`, `warmup`), debounce, abort, caches |
| `SearchBox.tsx`, `icons.tsx`, `search.css` | the ARIA 1.2 combobox |
| `strings.ts`, `recents.ts`, `geo.ts`, `types.ts`, `index.ts` | English labels, recent searches, distance / zoom helpers, types, barrel |

### Local matching and "did you mean"

MiniSearch (v7) with the folded forms of name + alternates as the indexed text, **prefix on the last token, fuzzy 0.2**
(only for tokens >= 4 characters), AND across tokens, boosted by population (`log` scale) and by distance to the map centre
(`proximityBonus`, up to +1.5 log10-population units at the map centre, fading over a few hundred km; it is off for a world view).
Accent- and case-insensitive: "Sao Paulo" -> "São Paulo", "Munchen" -> "München", "Koln" -> "Köln",
"Zurich" -> "Zürich". Each hit is classified exact / prefix / all-tokens / fuzzy; when the user typed an alternate spelling
that spelling becomes the row label and the primary name leads the detail line (typing "Londres" gives the row "Londres"
with "London" in the detail).

Qualifiers are understood: "springfield il", "paris texas", "london uk" restrict to a region or country.

When **nothing matches exactly or by prefix**, a second, looser pass (edit distance up to 2 for queries <= 8 characters,
3 above; transpositions count once, tokens >= 3 characters) finds the best spelling correction, which is put first and
offered as a **"Did you mean X?"** row: "Pariss" -> Paris, "San Fransisco" -> San Francisco, "Londn" -> London, "Nwe York" /
"New Yrok" -> New York City. Photon results can supply the suggestion too (`suggestSpelling`: its top non-address result when the
edit distance to the query is <= 1 (queries <= 6 characters) or <= 2).

### Postal-code detection

`postalReadings` reads the whole query, or a leading / trailing one- or two-word code plus the remaining text
("75008 Paris", "SW1A 1AA", "100-0001", "M5V 3L9"); a code has a digit and 2-12 alphanumerics. Candidate countries are
ordered: the **context country** (`SearchContext.country`, else the country of the nearest city to the map centre via
`Gazetteer.countryAt` when zoom >= 3), then shape fit (stored shape, then longer-than-stored-key full code, then partial), then
population. At most 3 uncached shards are fetched per query (non-context shards <= 700 KB gzip), a 150 ms delay (cancelled
by the next keystroke) avoids loading shards while typing, and at most 3 hits are returned.
Partial codes ("100", "750", "EC1A") are range-scanned in the context country's shard only.

* No context, ambiguous 5-digit code: ranked by population ("10001" -> US; "10115" -> US, DE, KE; "20500" -> US, PK, MX). Pass
  `ctx.country` (or centre the map) for the right answer.
* Photon is **not** asked when the shard has an exact stored key and the typed code is complete (a bare "10001"); it is for
  every other query of >= 3 characters (and for numeric-only text of >= 5 digits that the shards could not answer).

### Photon mapping

Request: `GET https://photon.komoot.io/api/?q=<text>&limit=10[&lang=en|de|fr|it][&lat&lon&zoom&location_bias_scale=0.3]`.
`lang` is sent only for the four languages Photon supports (other UI languages get its default local names); the bias is
sent only when the map zoom is >= 4 (a world view has no meaningful centre). Response: GeoJSON `FeatureCollection`;
`geometry.coordinates` = `[lon, lat]`, `properties.extent` = `[west, north, east, south]` (converted to `[w, s, e, n]`;
dropped below ~0.0015 degrees, then the kind's zoom is used), `osm_key`, `osm_value`, `type`, `name`, `street`,
`housenumber`, `postcode`, `city`, `district`, `locality`, `county`, `state`, `country`, `countrycode`, `osm_type`, `osm_id`.

| Photon | kind |
|---|---|
| `osm_value=postcode` | `postcode` |
| `type=country` / `state`, `county` / `city` / `district`, `locality` / `street` | `country` / `region` / `city` / `neighbourhood` / `street` |
| `type=house` with a house number, plain address (or `osm_key` building / place) | `address` |
| anything else (shops, amenities, `house` without number ...) | `poi` |

Labels: addresses use the street line, the number first in the countries that write it that way (US, CA, GB, IE, AU, NZ, FR,
...: "1600 Pennsylvania Avenue Northwest", else "Unter den Linden 1"); the detail line has the city and region, with the
postcode attached to the city where it follows it. ids are `p:<osm_type><osm_id>`. Default zoom when there is no usable bbox
(`geo.ts`): country 4, region 6, city 11 (local cities: 9.5-11.5 by population), neighbourhood and postcode 13, street 16,
address / poi 17. Results are cached per (language, centre rounded to 0.1 degrees, lower-cased query) in a 40-entry LRU:
re-typing a query costs nothing.

### Merge (`merge.ts`)

1. Local + Photon + postal candidates get a score: match class (exact > prefix > all tokens > fuzzy), kind base weight
   (country 6.2 ... poi 3.6), Photon rank, population / importance, closeness to the map centre, +0.4 for the context country.
2. **De-duplication** by normalised name and proximity: same-name city / neighbourhood within 12 km, region <-> city within
   60 km, region <-> region within 150 km, postcode <-> postcode within 15 km, streets / addresses / POIs within 5 km; a country
   row absorbs a same-named city or region of that country.
3. **Diversity quotas** so a street address is not drowned by cities: country 2, region 2, city 4, postcode 2,
   neighbourhood 3, street / address / poi 3; remaining slots go in rank order; at most 8 rows.
4. Progressive: the final order is recomputed on every update, the highlighted row is tracked by id so it does not jump
   when Photon results arrive.

## Using it (`SearchBox`)

```tsx
import SearchBox, { searchStrings, type Suggestion, type SearchContext } from './search'

<SearchBox
  getContext={(): SearchContext => ({ center: [lon, lat], zoom, country: 'FR', lang: navigator.language })}
  onSelect={(s: Suggestion) => (s.bbox ? map.fitBounds(s.bbox, { padding: 40, maxZoom: 17 }) : map.flyTo({ center: [s.lon, s.lat], zoom: s.zoom ?? 12 }))}
  labels={translations}   // Partial<SearchLabels>, English fallback
/>
```

* `Suggestion { id, label, detail?, kind: 'country'|'region'|'city'|'postcode'|'neighbourhood'|'street'|'address'|'poi'|'here', lat, lon, bbox?: [w,s,e,n], zoom?, country?, approximate?: boolean, source: 'local'|'photon'|'nominatim'|'recent'|'geolocation' }`.
  `kind: 'here'` comes from "Use my location" (`zoom` 13); `approximate` is set on postcode rows whose exact code is not in the data.
* `SearchContext { center: [lon, lat], zoom, country?: ISO2, lang }` - read at the start of every search.
* `SearchBox` props: `getContext`, `onSelect`, `placeholder?`, `labels?`, `autoFocus?`, and optional `search` (share one engine),
  `searchOptions`, `className`, `inputRef`.
* `createSearch(options)` (headless, same engine, for "compare" pickers): `{ base = './data/gazetteer/', fetch, photon = true,
  nominatim = true, debounceMs = 280, minPhotonChars = 3, photonTimeoutMs = 8000, limit = 8 }` ->
  `search(query, ctx, onUpdate) -> { cancel(), done: Promise<SearchState> }`, `fallback(query, ctx, signal?)` (Nominatim),
  `warmup()`, `ready`. `SearchState = { query, results, didYouMean?, pending, photon, local, done }`. The gazetteer is
  shared per (fetch, base), so several boxes load it once.
* Translations: all user-visible strings are in `searchStrings` (`strings.ts`); `kind` labels included.
* Styling: `search.css` uses only the app's CSS variables (`--bg --panel --panel-2 --text --muted --border --accent --accent-text --shadow --radius`),
  class names are prefixed `hm-search-`, input font size is 16 px (no iOS zoom), reduced-motion and forced-colors are honoured.

Accessibility: ARIA 1.2 combobox (`role=combobox` input with `aria-expanded`, `aria-controls`, `aria-activedescendant`,
`aria-autocomplete=list`; `ul[role=listbox]` of `li[role=option]` with `aria-selected`; a polite `role=status` live region
announces counts, "Searching...", "No places found" and geolocation errors). Keyboard: Up / Down (wrap; Down reopens),
Home / End (when an option is active), Enter (active row, else the first place, else the "Did you mean" row, else
the Nominatim fallback), Escape (close, then clear), Tab (close). Typing is IME-safe (composition events), the clear
button and the popup keep the input focused, touch devices blur the input after a pick, `maxlength` is 120.
Rows: kind icons (inline SVG), highlighted matches, "Did you mean X?", an empty state and a spinner while Photon is pending;
an empty box offers "Use my location" (permission denied / unavailable are reported, 10 s timeout) and the recent searches
(last 5, with a "Clear recent searches" row).

## Measured quality (real data, Node 26, Apple silicon)

| what | value |
|---|---|
| `core.json` | 2.19 MB raw, 0.95 MB gzip (budget 3 MB / 1.2 MB); 244 countries, 2 757 regions, 34 319 cities |
| JSON parse / MiniSearch index build (37 320 documents) | 8 ms / 190-340 ms in Node (built in idle slices in the browser) |
| local query latency (369 queries: prefixes and transposition typos over the whole city list) | p50 1.2 ms, p95 9.7 ms, max 32 ms |
| postal shards | 124 files, 516 968 codes, 21.8 MB raw (budget 25 MB), 5.3 MB gzip; one shard is typically 0.1-0.5 MB gzip, the US 0.49 MB gzip |
| first postal query (shard fetch from disk + the deliberate 150 ms delay) | 150-210 ms; the next query in the same country 1-3 ms |

Real queries through the built data (no Photon; `ctx.country` shown when set):

| query | result |
|---|---|
| `Pariss` | **Paris** (FR), then Paris 15 / 20 / 18 ... - "Did you mean Paris?" |
| `San Fransisco` | **San Francisco, California, US**, San Francisco de Quito ... - "Did you mean San Francisco?" |
| `Londn` / `Nwe York` / `New Yrok` | **London** (GB) / **New York City** (US) then the state / **New York City** |
| `Munchen`, `Sao Paulo`, `Zürich`, `Köln` | München (DE), São Paulo (city + state, BR), Zürich (CH) and its Kreise, Köln (DE) |
| `Shibuya` | Shibuya (neighbourhood, Tokyo, JP) |
| `10001`, `10001` (US) | 10001 - New York, NY, United States |
| `75008` (FR, or map centred on Paris) | 75008 - Paris, Île-de-France, France |
| `75008` (world view, no country) | nothing locally (France is beyond the 3-shard limit); Photon answers it |
| `SW1A 1AA` | SW1A 1AA - Westminster Abbey, England, United Kingdom · SW1A (approximate, outward code) |
| `M5V`, `M5V 3L9` | Downtown Toronto, ON, Canada (the full code is approximate) |
| `1011 AB` | Amsterdam, North Holland, The Netherlands · 1011 |
| `100-0001` | Chiyoda Ku, Tokyo (JP · 100-000) and Lisboa (PT · 1000-00) |
| `D02 AF30` | Dublin 2, Leinster, Ireland · D02 |
| `10115` (no context) | US (New York), DE (Berlin), KE |
| `100` (US) / `750` (FR) | 10001 / 75000, 75003, 75005 (prefix scans in the context country) |

## Tests

```
cd web && npx vitest run src/search          # 113 tests, no network (fetch is mocked)
cd web && SEARCH_BENCH=1 npx vitest run src/search/real-data.test.ts --silent=false   # prints the table above
cd pipeline && .venv/bin/python -m pytest -q tests/test_gazetteer.py                   # 26 tests, tiny GeoNames-layout fixtures
```

`real-data.test.ts` runs against `build/public/gazetteer/` and is skipped when the data has not been built. The Photon
fixtures in `web/src/search/__fixtures__/photon-*.json` are real payloads captured from the live API.

## Limitations

* GB / CA / NL / IE postal data is outward-code level; JP / PT / SG are truncated; BR has major CEPs only; AE has none.
* A 5-digit code with no country hint is ambiguous: ranked by population, and only the 3 biggest shards are tried. Pass `ctx.country`.
* The local gazetteer lists places of >= 15 000 inhabitants (plus capitals and admin seats): smaller towns, villages and
  neighbourhoods come from Photon, which needs a connection.
* Photon's `lang` supports only default / en / de / fr / it; the demo server can be slow or rate-limited (the local rows stay).
* Nominatim is a last resort, rate-limited to 1 request/s by the client; do not wire it to autocomplete.
* Core names follow GeoNames (an English-leaning primary name); local-language names are alternates, matched but not always the label.
