# Data contract

This document is the contract between the data pipeline (`pipeline/`) and the web app (`web/`).
Every dataset adapter must produce exactly this, and the web app must not depend on anything else.

## Units (the "universal calibration")

* **Money is always stored in USD** converted at the FX snapshot recorded in the manifest (`fx`).
  The browser converts to the user's currency with live rates (bundled snapshot as fallback).
* **Area is always square metres**, lengths in metres. The browser converts to ft² on request.
* Prices are rounded to 3 significant figures in tiles (smaller tiles, less false precision).
* All colour scales are fixed global scales per metric (log scale for money), so the same colour
  means the same value everywhere in the world. A "local" scale (viewport quantiles) is optional.

## Property keys

A tile property key is `metric` or `metric_facet`.

| metric | meaning | unit |
|---|---|---|
| `p` | typical home price: median sale price, or estimated typical value (see dataset `measure`) | USD |
| `m` | typical price per m² | USD/m² |
| `n` | number of observations (sales, or surveyed homes) | count |
| `ar` | median floor area | m² |
| `lot` | median lot (land) size | m² |
| `g1` / `g5` | price change over 1 / 5 years | % |
| `rent` | median monthly rent | USD |
| `yld` | gross rental yield | % |
| `inc` | median household income | USD / year |
| `p2i` | price-to-income ratio | ratio |
| `own` / `vac` | owner-occupied share / vacancy rate | % |
| `yb` | median year built | year |
| `den` / `pop` | population density / population | per km² / people |
| `walk` `bike` `trn` | open-data walkability / bikeability / transit access indexes (not Walk Score®) | 0-100 |
| `saf` | safety index (higher is safer) | 0-100 |
| `crm` | recorded crime rate | per 1,000 residents / year |

Metrics `p m n ar lot g1 g5 rent` may carry a **facet** (a sub-population). A facet code is
`<type><beds>` where either part may be empty:

* type: `D` detached · `S` semi-detached · `T` terraced / row / townhouse · `H` all houses (D+S+T and
  sources that do not split them) · `A` apartment / condo / flat · `O` other
* beds: `0` studio, `1`..`4`, `5` = five or more

Examples: `p` (all homes), `p_A` (apartments), `p_H` (houses), `p_2` (2 bedrooms), `p_A2` (2-bed apartments),
`m_D`, `n_H3`. The facets a dataset actually has are listed in its manifest entry; a property is
**omitted** (not null, not 0) when a cell has no data for that facet.

Bedrooms for sources that only record rooms (France) are `rooms - 1` and flagged in `notes`.

## Hex datasets (`kind: "hex"`)

Transaction-level data aggregated into H3 cells. One PMTiles file per dataset, one vector layer per
H3 resolution. Polygons are the H3 cell boundaries (no id property).

| layer | H3 res | tile zooms | ~cell area |
|---|---|---|---|
| `h4` | 4 | 4-5 | 1,770 km² |
| `h5` | 5 | 6-7 | 253 km² |
| `h6` | 6 | 8-9 | 36 km² |
| `h7` | 7 | 10-11 | 5.2 km² |
| `h8` | 8 | 12-13 | 0.74 km² |
| `h9` | 9 | 14 (over-zoomed above) | 0.105 km² |

Each layer also contains tiles for `extend` extra zoom level(s) (default 1) so it shows through gaps of
the finer layer above it. The style layer range is `minzoom .. maxzoom + extend + 1` (exclusive upper bound),
drawn coarse to fine. The finest layer (`h9`) lives in a second archive (`file: "fine"`) so that the
`main` archive (max zoom 13) is simply over-zoomed by MapLibre above zoom 13 and keeps every facet visible.

Coarse layers carry every facet; fine layers carry fewer (`facets: "types"` = no bedroom facets,
`"base"` = only the all-homes value) and fewer metrics, and need more observations per cell (see
`min_n`). A property is omitted when its layer does not publish it, so the client styles with
`["has", key]` filters and lets coarser layers show through.

Small cells are **empirically smoothed** toward their parent cell: `x_eff = exp((n·ln x + k·ln x_parent) / (n + k))`,
`k = 3`, applied to `p m ar lot` per facet and resolution. `n` is always the raw count of observations in the
cell. Cells need at least one observation; a cell/facet with none is omitted.

## Area datasets (`kind: "area"`)

Pre-aggregated statistics keyed by an administrative area (ZIP/ZCTA, county, tract, commune, country, ...).
One PMTiles file (more only if size demands it) with one **polygon layer per level**; build with
`housemap.common.areadataset` (`AreaLayer`, `build_area_dataset`, `area_entry`).

* Feature properties: `id` (area code, string), `nm` (display name) and metric keys from the table above
  (facets allowed). Omit a property when there is no data - never null/0 placeholders.
* Optional `q` (0 = observed, 1 = survey / index, 2 = modeled estimate) and `u` (uncertainty, +/- %) let one layer mix
  qualities (the world layer does). The client draws `q = 2` translucent and labels it "Estimated".
* **The fallback dataset.** The dataset with id `world` (`country: "ZZ"`, `quality: "modeled"`, see
  [datasets/world.md](datasets/world.md)) holds one low-confidence feature per country, `id` = ISO 3166-1 alpha-2 (the UK
  is split into `GB` = England and Wales, `GB-SCT` and `GB-NIR`). The client draws it first, under every other dataset, and
  from zoom 6 (or from where a detailed dataset starts, if that is later) hides the features whose `id` equals the
  `country` of an active dataset. A national dataset's `country` must therefore be the `id` of the world feature it
  replaces (`uk-ppd` uses `GB`, which leaves Scotland and Northern Ireland estimated). A metric the detailed dataset does not
  carry (`saf`) keeps the world value at every zoom.
* Every layer declares `minzoom`/`maxzoom` (and optionally `extend`); finer levels are drawn on top of coarser ones
  and polygons without the active key are hidden by the `["has", key]` filter so the coarser level shows through.
  Ranges of consecutive levels should touch or overlap (e.g. county 5-8, ZIP 8-11, tract 11-14) so there is no zoom
  without data; the client over-zooms above the last tile zoom.
* Value formats: money and areas as integers rounded to 3 significant figures (`sig3`), percentages with one
  decimal, ratios (`p2i`) one decimal, indexes (`walk`, `saf`, ...) integers 0-100, years as integers.
* Layers are tiled with `--detect-shared-borders` and no feature dropping; keep polygon detail appropriate for
  the zoom range (simplify the source geometry first if a layer is large).

## Manifest

`web/public/data/manifest.json`:

```jsonc
{
  "schema": 1,
  "generated": "2026-01-01T00:00:00Z",
  "fx": { "base": "USD", "date": "2026-01-01", "rates": { "EUR": 0.92, "GBP": 0.78 } },
  "datasets": [{
    "id": "fr-dvf",
    "name": "France - property sales (DVF)",
    "country": "FR",                       // ISO 3166-1 alpha-2
    "kind": "hex",                         // "hex" | "area"
    "quality": "observed",                 // "observed" | "survey" | "index" | "modeled"
    "files": [{ "id": "main", "url": "data/fr-dvf.pmtiles", "minzoom": 4, "maxzoom": 13 },
              { "id": "fine", "url": "data/fr-dvf-fine.pmtiles", "minzoom": 14, "maxzoom": 14 }],
    "bounds": [-5.2, 41.3, 9.7, 51.2],     // extent of the data, [west, south, east, north]: nothing lies outside it
    "parts": [[-5.4, 41.0, -4.2, 42.3]],   // optional coarse mask of where the data is: boxes (about 0.5-1 degree
                                           // tall) that together cover it, inside `bounds`. A view only counts as
                                           // having this dataset when it overlaps a box, so the sea between two
                                           // countries or distant territories do not. Omit when one box covers it
                                           // (see `bounds.coverage`, which writes both)
    "period": "2022-01 .. 2024-12",
    "measure": "median sale price (small cells smoothed)",
    "layers": [{ "id": "h6", "kind": "hex", "file": "main", "res": 6, "minzoom": 8, "maxzoom": 9, "extend": 1,
                 // `core` = detail published at minzoom..maxzoom, `ext` = detail in the `extend` extra zoom(s)
                 "core": { "facets": "all", "metrics": ["p", "n", "m", "ar", "lot", "g1"], "bedMetrics": ["p", "n"] },
                 "ext":  { "facets": "types", "metrics": ["p", "n", "m"], "bedMetrics": ["p", "n"] } }],
    "metrics": ["p", "m", "n", "ar", "lot", "g1"],
    "facets": { "types": ["A", "H"], "beds": [0, 1, 2, 3, 4, 5], "cross": true },
    "source": { "name": "DGFiP via Etalab", "url": "https://...", "license": "Licence Ouverte 2.0", "attribution": "..." },
    "notes": "Bedrooms approximated as main rooms - 1."
  }]
}
```

`facets` in a layer detail is `"all"` (every type x bedroom facet allowed by the dataset-level `facets`),
`"types"` (type facets only), `"base"` (all-homes value only) or an explicit list of facet codes where `""` is the
all-homes value, e.g. `["", "A", "H", "1", "2"]`. `bedMetrics` restricts the metrics published for facets that contain
a bedroom part (default: every metric of the detail), and `facetMetrics` the metrics published for any facet at all
(default: every metric the transaction statistics `p m n ar lot g1 g5 rent` allow). A metric left out of
`facetMetrics` (e.g. `rent`, which exists for all homes only) is served by its all-homes value when a type or
bedroom choice is active, and the app says that a broader group is used. `u`, `q` and `nm`/`id` are feature
properties, not metrics.

Each adapter writes `build/manifest/<id>.json` (one dataset entry) and `build/tiles/<id>*.pmtiles`;
`python -m housemap.assemble` merges them into `web/public/data/`.
