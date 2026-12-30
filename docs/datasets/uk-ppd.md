# uk-ppd - England & Wales property sales (HM Land Registry Price Paid Data)

| | |
|---|---|
| id / kind / quality | `uk-ppd` / `hex` (same pipeline as `fr-dvf`) / `observed` (actual registered sale prices) |
| coverage | England and Wales. Scotland and Northern Ireland are **not** in Price Paid Data (and not in Code-Point Open GB) |
| period | the newest four years of sales that Land Registry has published, the current year included (`--years` overrides; 2023-01 .. 2026-11 at the time of writing); nominal prices, one value per cell for the whole period |
| metrics | `p` median sale price (USD), `n` sales, `g1` 12-month price change (%) - no `m`, `ar`, `lot` |
| facets | types only: `A` flat/maisonette, `D` detached, `S` semi-detached, `T` terraced, `H` = D+S+T (derived). No bedrooms, no cross facets |
| output | `build/tiles/uk-ppd.pmtiles` (z4-13) + `uk-ppd-fine.pmtiles` (z14): 22.7 + 14.7 = **37.4 MB** (budget 160 MB) |
| module / tests | `pipeline/housemap/datasets/uk_ppd.py`, `pipeline/tests/test_uk_ppd.py` |

## Sources and licences

* **Price Paid Data** (HM Land Registry), Open Government Licence v3.0 -
  <https://www.gov.uk/government/statistical-data-sets/price-paid-data-downloads>. Yearly files `pp-<year>.csv`, no header,
  16 quoted columns: transaction id, price, date of transfer, postcode, property type (D/S/T/F/O), new build, tenure, PAON,
  SAON, street, locality, town, district, county, PPD category (A/B), record status (A/C/D). Updated on the 20th working
  day of every month.
  Download URL used (first that works): `https://s3-eu-west-1.amazonaws.com/prod1.publicdata.landregistry.gov.uk/pp-<year>.csv`
  - the path-style HTTPS endpoint of the official bucket. The GOV.UK links (`http://prod.publicdata.landregistry.gov.uk.s3-website-eu-west-1.amazonaws.com/...`)
  are the fallbacks; they are blocked behind some proxies (this development machine), the path-style URL is not.
* **Code-Point Open** (Ordnance Survey), OS OpenData licence (contains Royal Mail data) -
  `https://api.os.uk/downloads/v1/products/CodePointOpen/downloads?area=GB&format=CSV&redirect`. One 14 MB zip,
  `Data/CSV/<area>.csv` (no header, CRLF; header names in `Doc/Code-Point_Open_Column_Headers.csv`: `PC,PQ,EA,NO,CY,...`),
  1.75 M GB postcode units with OSGB36 easting/northing (EPSG:27700). No API key or login is needed.
* **FX**: GBP -> USD with `fetch_fx()` (build-date rate, applied to every year).

Attribution written to the manifest and into the tiles (`source.attribution`), year = build year:

> Contains HM Land Registry data © Crown copyright and database right 2026. This data is licensed under the Open
> Government Licence v3.0. Contains OS data © Crown copyright and database right 2026. Contains Royal Mail data ©
> Royal Mail copyright and database right 2026.

Notes: the GOV.UK page still prints "database right 2021" for the HM Land Registry line; the build year is used instead.
The Code-Point Open `licence.txt` additionally lists "Contains National Statistics data"; we use none of the
administrative / NHS codes, so that line is left out. GOV.UK states that the address data in PPD may be used "to display
for the purpose of providing residential property price information services"; only aggregated H3 cells (no addresses)
are published.

## What the module does

1. **Download** (`data/raw/uk-ppd/`, cached; up to 3 attempts per mirror; a file that is not a PPD CSV / zip is deleted and
   reported). `--refresh` forces a new download.
2. **Postcode lookup** `data/stage/uk-ppd/postcodes.parquet`: canonical `SW1A 1AA`, Code-Point Open positional quality
   <= 50 (unit-level; 60 = sector mean and 90 = no coordinates are dropped), OSGB36 -> WGS84 with pyproj (PROJ's Helmert
   fallback, stated accuracy 2 m, when the OSTN15 grid is not installed - irrelevant at postcode-centroid precision).
3. **Standardise** `data/stage/uk-ppd/tx.parquet` (contract schema `lat, lon, price_usd, date, ptype, beds, area_m2,
   lot_m2`; DuckDB over the CSVs with explicit columns and `memory_limit`):
   * transactions are de-duplicated by id - later files win, within a file status D > C > A; status D rows delete the sale,
     so an update file (e.g. `pp-monthly-update-new-version.csv`) can be listed last with `--ppd-csv`; the yearly files
     already carry only status A rows, so the default build does not need it;
   * kept: category A, types D/S/T/F (flats -> `A`; `O` dropped), price GBP 10,000 - 25,000,000 (inclusive), valid date,
     optional `--years` filter, postcode found in Code-Point Open with country England or Wales;
   * outliers: a sale below 1/10 or above 10x the median of its postcode district and type is dropped when the district
     has >= 20 sales of that type;
   * `beds`, `area_m2`, `lot_m2` are typed NULLs (PPD has none); `price_usd = price_gbp / gbp_per_usd`.
   * the run **fails** when fewer than 90% of the standard sales match a postcode (stale/truncated Code-Point Open file or a
     layout change), instead of publishing a thin map.
4. **Hex pyramid + PMTiles + manifest** with a UK-specific `HexLayer` set (`UK_LAYERS`): type facets only, metrics
   `p, n, g1`, thresholds tuned for sparse data (all sales of a postcode share one centroid):

   | layer | core zooms (+ extension) | min sales / cell | min sales / facet | metrics | file |
   |---|---|---|---|---|---|
   | h4 | 4-5 (+6) | 1 | 1 | p n g1 | main |
   | h5 | 6-7 (+8) | 1 | 1 | p n g1 | main |
   | h6 | 8-9 (+10) | 1 | 3 | p n g1 | main |
   | h7 | 10-11 (+12) | 1 | 3 | p n g1 | main |
   | h8 | 12-13 | 2 | 4 | p n g1 | main |
   | h9 | 14 | 3 | 5 | p n | fine |

   Coarse cells are smoothed toward their parent by the shared `hexagg` shrinkage. The manifest lists exactly
   `metrics = [p, n, g1]` and `facets = {types: [A, D, H, S, T], beds: [], cross: false}`; the module refuses to write a
   manifest that claims anything else.

## Commands

Local and CI use the identical command (everything is cached in `data/raw/uk-ppd`):

```bash
cd pipeline
python -m housemap.datasets.uk_ppd            # download -> cleaning -> hex pyramid -> PMTiles + manifest
python -m housemap.datasets.uk_ppd --clean-raw   # same, then delete the raw downloads (CI without a cache)
python -m housemap.datasets.uk_ppd --years 2022 2023 2024 2025   # fixed sale years instead of the newest four published
python -m housemap.datasets.uk_ppd --skip-tiles  # stop after tx.parquet
python -m housemap.datasets.uk_ppd --ppd-csv a.csv b.csv --codepoint-zip codepo_gb.zip --gbp-per-usd 0.78   # offline
```

GitHub Actions: cache `data/raw/uk-ppd` with a key per month (PPD changes on the 20th working day; the Code-Point Open
zip then is at most a month old), run the first command in `pipeline/`. Needs outbound HTTPS to
`s3-eu-west-1.amazonaws.com` (PPD), `api.os.uk` and the CDN it redirects to (Code-Point Open), the FX hosts used by
`fetch_fx()`, the DuckDB community-extension host (`h3` extension) and `tippecanoe` on `PATH`.

Measured on the real 2022-2025 data (Apple M3 Pro, 12 cores, 36 GB, `/usr/bin/time -l`):

| | |
|---|---|
| download | PPD 188 + 150 + 163 + 175 = 676 MB (150-190 MB per year; `pp-complete.csv` is 5.6 GB and is **not** used) + 14 MB Code-Point Open; 99 s here (~7 MB/s, the files are fetched one after the other) |
| runtime | **127 s** from scratch including the download; **26 s** with the raw files and the postcode stage cached (postcode lookup 2 s, hex pyramid ~4 s, the rest is cleaning and tippecanoe); 96 CPU-seconds in total, so estimate 4-8 min on a 2-vCPU runner |
| RAM | peak RSS 3.0-3.3 GB (peak footprint 2.0-2.3 GB); the DuckDB `memory_limit` (`--memory-limit`, default 4GB) caps the cleaning step - use a runner with >= 4 GB |
| disk | raw 0.69 GB + stage 0.08 GB (postcodes 30 MB, `tx.parquet` 51 MB) + transient hex GeoJSONL 0.1 GB; outputs 37 MB. `--clean-raw` removes the raw files |

## Real-data results (2022-2025)

* Funnel: 3,876,997 PPD records -> 3,214,993 standard sales (category A, houses and flats, GBP 10k-25M) -> 3,214,275
  located (99.98%) -> **3,213,961 kept** (314 outliers removed). ~0.27% of PPD rows have no postcode.
* Cells: h4 137, h5 783, h6 4,780, h7 25,494, h8 64,196, h9 167,864. Tiles: 22,083 in the main file (z4-13), 35,505 in the
  fine file (z14).
* Plausibility (median sale price in GBP, nominal, 2022-2025; lat/lon boxes over the cleaned parquet):
  Kensington & Chelsea flats 940k / houses 3.1M; Mayfair-Westminster flats 1.3M; Hampstead flats 840k; Greater London all
  520k, flats 430k, houses 614k; Oxford 465k; Cambridge 499k; Manchester centre 243k; Birmingham 225k; Leeds 225k;
  Cardiff 252k; Hull 135k; Burnley 134k; Middlesbrough 131k; Hartlepool 147k; Merthyr Tydfil 142k; Rhondda valleys 115k.
  Tiles carry only `p`, `n`, `g1` and the `_A/_D/_H/_S/_T` facet variants (values: 3 significant figures, `g1` in %).

## Limitations the UI should state

* England and Wales only; no Scotland, no Northern Ireland.
* A sale is placed at the centre of its postcode unit (about 15 addresses), so z14 cells show postcode clusters, not
  parcels. Cells with fewer than 3 sales (5 per facet) are not drawn at z14.
* Prices are nominal over four years (not inflation-adjusted) and converted to USD at one rate; new builds are
  included; category B (repossessions, buy-to-let portfolios, ...) and type `other` are excluded.
* No bedrooms and no floor area: there is no price per m2 and no bedroom filter (`facets.beds` is empty).
* `g1` = median of the last 12 months vs the 12 months before (relative to the newest sale in the data), published only
  with >= 8 sales in both windows (the pipeline-wide `GROWTH_MIN_N`). With UK cell sizes this is noisy: across h7 cells
  the 10-90% range of `g1` is -13% .. +19% with >= 8 sales per window, but -7% .. +13% with >= 40 (national median
  +2.4%), and it is worse for the type facets. Show it only where `n` is large, or with a caveat.
* HM Land Registry registers sales with a lag; the latest ~2 months of the newest year are incomplete. The default window
  ends with the newest published file, normally the current year's, so those months are thin (fewer sales, not
  different ones); medians do not mind, and `g1` is measured back from the newest sale in the data. Which years are
  built is decided at run time by probing `pp-<year>.csv` (`default_years`), so the monthly rebuild moves the window on
  when a new year's file appears.
* Postcodes are those at the time of sale; the 0.02% of standard sales (718) with no postcode, or one that is not in
  Code-Point Open any more, are dropped.

## Tests

`cd pipeline && python -m pytest -q tests/test_uk_ppd.py` (9 tests, ~3 s, offline): postcode normalisation, Code-Point
Open zip in the real layout, every PPD cleaning rule on a hand-made 16-column file (categories, types, price bounds,
status D/C updates, unknown / Scottish / blank postcodes, year filter, outliers), a 4,800-sale synthetic fixture (16 real-
looking districts) through the UK pyramid, and the CLI end to end to PMTiles + manifest (needs `tippecanoe`; the tile
decoding needs `pmtiles` and `mapbox-vector-tile`, otherwise that part is skipped). The tests create scratch data under the
git-ignored `tmp/` and remove it.
