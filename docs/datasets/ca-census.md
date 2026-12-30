# ca-census - Canada, 2021 Census of Population (Statistics Canada)

| | |
|---|---|
| id / kind / quality | `ca-census` / `area` (polygons) / `survey` (owner-estimated dwelling values from the census questionnaire; not transactions) |
| coverage | all of Canada: 13 provinces / territories, 152 CMAs / CAs, 4,831 census subdivisions (municipalities), 6,211 census tracts, 56,254 dissemination areas |
| period | census day 2021-05-11; household incomes are calendar year 2020 (2020 dollars). **Stale vintage** - see limitations |
| metrics | `p` (median owner-estimated dwelling value, USD) `n` (owner households behind it) `rent` (median monthly shelter cost of renters, USD) `inc` (median household total income, USD/yr) `p2i` (= p / inc) `own` (% owner households) `vac` (% dwellings not occupied by usual residents) `pop` `den` (per km2) |
| facets | types `D S T H A` x bedrooms `0-4` (4 = 4 or more) x cross, for `p` and `n` only (provinces, CMA/CAs, municipalities of 5,000+ people). Everything else is base ("all homes") only |
| output | `build/tiles/ca-census.pmtiles` z2-12 (over-zoomed by the client above): **65.2 MB** (budget 90 MB), 6 layers, 68,196 features |
| module / tests | `pipeline/housemap/datasets/ca_census.py`, `pipeline/tests/test_ca_census.py` (14 tests, offline, < 1 s) |

Not provided (and why): `m`, `ar`, `lot` (not in the census), `g1`/`g5` (no open, cleanly joinable growth series, see below),
`yb`, `yld`. No 2021 -> recent price indexing is applied: the default and only value is the raw 2021 census figure.

## Sources and licences

All census tables are the full-table CSV zips on `www150.statcan.gc.ca` (`https://www150.statcan.gc.ca/n1/tbl/csv/<pid>-eng.zip`,
UTF-8 with BOM, geographies keyed by `DGUID`, blank trailing lines, suppressed cells marked with symbols in the next column).
Statistics Canada Open Licence.

| table | geography | used for |
|---|---|---|
| 98-10-0257 | Canada, provinces, 737 CSDs of 5,000+ people | owner-estimated value: 13 value classes + median, by structural type and bedrooms |
| 98-10-0256 | 152 CMAs / CAs | same |
| 98-10-0253 | provinces, CMAs / CAs | shelter cost by tenure -> `rent` (renter median) |
| 98-10-0240 / -0239 | PR, CD, CSD / CMA, CA | tenure -> `own` |
| 98-10-0057 / -0058 | PR, CD, CSD / CMA, CA, CT | median household total income -> `inc` |
| 98-10-0015 / -0014 | PR, CD, CSD, DA / CMA, CA, CT | population, dwellings, dwellings occupied by usual residents, land area, density |

* **Boundaries**: 2021 Cartographic Boundary Files, ArcGIS REST service
  `https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer` (layers 0 PR, 6 CMA/CA, 9 CSD,
  11 CT, 12 DA; native CRS EPSG:3347). The service metadata states *Open Government Licence - Canada*. Requests use
  `outSR=3347&f=geojson` with `resultOffset` paging (`orderByFields=OBJECTID`), `maxAllowableOffset` for the big layers.
  No key or login.
* **FX**: CAD -> USD with `fetch_fx()` (build-date rate: 1 USD = 1.4367 CAD in the reference build), applied to every value.

Attribution (manifest `source.attribution`; tile metadata carries the short form "Adapted from Statistics Canada, 2021 Census of
Population (Open Licence)"):

> Adapted from Statistics Canada, 2021 Census of Population (tables 98-10-0014, -0015, -0057, -0058, -0239, -0240, -0253,
> -0256, -0257), used under the Statistics Canada Open Licence (https://www.statcan.gc.ca/en/terms-conditions/open-licence),
> and from Statistics Canada, 2021 Cartographic Boundary Files, used under the Open Government Licence - Canada
> (https://open.canada.ca/en/open-government-licence-canada). This does not constitute an endorsement by Statistics Canada
> of this product.

### What was tried and is not used

* **Census Profile (98-401-X2021006)** has dwelling value, rent and tenure down to **CT and DA**, but is served from
  `www12.statcan.gc.ca`, which answers every non-browser request with a Cloudflare bot challenge (HTTP 403); `data.statcan.gc.ca`
  is blocked by the proxy of the development machine. The challenge was not bypassed. Whether a CI runner with unrestricted egress
  passes it is untested (likely not for plain `curl`/`requests`); if it does, the Census Profile CSVs by CT / DA would add `p`,
  `rent`, `own` (and, from the construction-period counts, `yb`) at neighbourhood level - the layer plan below was made so that
  such columns can be added to `ct` / `da` without changing zooms.
* open.canada.ca, ArcGIS Online / Hub, Zenodo and GitHub mirrors: no CT / DA level dwelling-value table found.
* **Recent prices** (no `g1` / `g5`): New Housing Price Index (18-10-0205) is a new-homes index only; CMHC rental tables
  (34-10-0133), the Canadian Housing Statistics Program assessment values (46-10-0101) and the experimental rents (46-10-0092)
  measure different things and have no census-comparable keys. Mixing them with owner-estimated 2021 values would be
  misleading, so none is joined. 46-10-0091 (housing + transportation cost index by ADA) has no matching metric key.
* No web-search tool and no source needing a key / account / login was used.

## What the module does

1. **Download** the 9 CSV zips (375 MB, cached in `data/raw/ca-census/`, skipped when present) and the boundary pages
   (`raw/ca-census/geo/<level>_<md5 of query+settings>_<offset>.json.gz`, resumable; changed settings never reuse stale pages).
2. **Parse** the large CSVs by streaming; only lines containing the needed category strings are parsed (cached as pickles in
   `raw/ca-census/parsed/`, 17 MB). Cells are keyed by the DGUID type code (`dguid[4:9]`): `A0002` PR, `A0005` CSD, `S0503` CMA,
   `S0504` CA (tracted or not; shares the `cma` layer), `S0507` CT, `S0512` DA.
3. **Properties** per geography (`build_properties`): money in USD with 3 significant figures, percentages and `p2i` with one
   decimal, `den` an integer from 10 / one decimal from 1 / two significant figures below 1 (the published figure has one decimal,
   remote areas are recomputed from population / land area), `pop` omitted when 0. Cells with fewer than 20 households (or
   dwellings) are omitted; **missing values are omitted, never written as null or 0** (a real 0 - e.g. 0 % owners in some Inuit
   villages and First Nations reserves with public / band housing, or 0 % vacant - stays).
4. **Geometry**: server-side generalised boundaries are repaired (`make_valid`, parts / holes under 1 m2 dropped), multi-province
   CMAs (156 features -> 152) dissolved, the whole level simplified as one coverage (`shapely.coverage_simplify`, shared borders stay
   shared) in EPSG:3347, then reprojected to lon/lat with 5 decimals, RFC 7946 winding.
5. **Tiles + manifest** through `common.areadataset.build_area_dataset` / `area_entry`; every feature is tagged with its layer
   and zoom range. The manifest lists `facets = {types: [D,S,T,H,A], beds: [0..4], cross: true}`; each layer states which metrics
   and facets it really carries.

### Layers (tile zooms; the web client draws a band from `minzoom` to `maxzoom + extend`, coarse to fine)

| layer | geography | tile zooms | features | metrics | facets | simplify |
|---|---|---|---|---|---|---|
| `pr` | provinces / territories | 2-6 | 13 | p n rent inc p2i own vac pop den | all | 750 m |
| `cma` | 152 CMAs / CAs (multi-province ones dissolved) | 5-10 | 152 | p n rent inc p2i own vac pop den | all | 40 m |
| `csd` | census subdivisions | 6-10 | 4,831 (735 priced) | p n inc p2i own vac pop den | all | 30 m |
| `csdp` | the 735 priced CSDs again, finer boundaries, **price metrics only** | 11-12 | 735 | p n p2i own | all | 3 m |
| `ct` | census tracts | 9-11 | 6,211 | inc vac pop den | base | 8 m |
| `da` | dissemination areas (<= 1,000 km2, populated) | 11-12 | 56,254 (of 57,462) | vac pop den | base | 5 m |

Manifest bands (`minzoom / maxzoom / extend`; the tile zooms above are `minzoom .. maxzoom + extend`): pr 2/5/1, cma 5/8/2, csd 6/9/1,
csdp 11/11/1, ct 9/10/1, da 11/11/1. Manifest layer order is `pr, cma, csd, csdp, ct, da`; `da` is last, so the app's "finest layer"
is the DA layer.

Why this shape (derived from `web/src/map/plan.ts`): the client keeps, per metric, only the bands that carry it, draws them in
`minzoom` order (higher on top) and over-zooms **only the last band** (the one reaching the highest tile zoom; ties go to the coarser
one) up to z24. So `csdp` carries none of the metrics of `ct` / `da` (otherwise its polygons, drawn later, would hide them):

* `p n p2i own`: `pr` -> `cma` -> `csd` -> **`csdp`** (over-zoomed from z12);
* `inc`: `pr` -> `cma` -> `csd` -> **`ct`** (z11+, census tracts exist in metros only);
* `vac pop den`: `pr` -> `cma` -> `csd` -> `ct` -> **`da`** (z12 over-zoomed);
* `rent`: `pr` -> **`cma`** (over-zoomed from z10, so z11+ shows CMA-level rent).

The client therefore shows its "no finer detail than this" notice for `p` from z12, for `inc` from z11 and for `rent` from z9.
Tile zooms stop at 12; the client over-zooms the last band (`csdp`, `da`, ...) from there. DAs are kept exact (5 m tolerance).

Measured size (unique tile bytes, MB): z2 0.1, z3 0.1, z4 0.2, z5 0.5, z6 2.0, z7 1.8, z8 3.0, z9 5.5, z10 8.5, z11 16.3, z12 27.0
= 65.0 (file 65.2 MB; 84,266 tile entries, 57,622 distinct tile contents). A first plan (csdp as a full duplicate of csd with all
metrics, DAs to z14) was 159.5 MB; the per-feature facet properties (~66 keys per priced CSD) are the expensive part, hence price
facets exist only at CSD / CMA / PR level and CT / DA are base-only.

### Facets of `p` / `n`

* `p` for the base ("all homes"), `D` (single-detached), `S` (semi-detached), `T` (row house) = the **published median** of
  table 98-10-0256 / -0257, per bedroom group `0..4` (`p_D2` = detached, 2 bedrooms; `p_3` = 3 bedrooms, all types).
* `H` (= D + S + T) and `A` (apartments of any height + flats in duplexes) are **interpolated** from the summed 13 value classes
  (the census publishes no median for sums): within the class holding the middle household the position is
  `fraction ** 2` (homes are right-skewed inside a class). The exponent was fitted on the 12,896 published medians that can be
  reproduced this way (all levels, types and bedroom groups): bias **+0.5 %** (linear interpolation: +4.4 %), median absolute error
  **2.0 %** (linear 4.6 %), 90th percentile 7.4 %. `H` / `A` are therefore a little rougher than the published facets.
* Medians falling in the open top class (>= CAD 1.5 M) are omitted; cells under 20 households are omitted. `n_*` = owner
  households behind the median. Bedroom `4` means four or more.
* `rent` has no type / bedroom split in the reachable table, so under a type or bedroom filter the client shows no `rent`
  (it works for "all homes" only); same for `inc`, `own`, `vac`, `pop`, `den`, `p2i` (base facet only).

## Commands

```bash
cd pipeline
python -m housemap.datasets.ca_census                 # download -> properties -> boundaries -> PMTiles + manifest
python -m housemap.datasets.ca_census --clean-raw     # same, then delete data/raw/ca-census (CI without a cache)
python -m housemap.datasets.ca_census --skip-tiles    # stop after the GeoJSONL layers (data/stage/ca-census/)
python -m housemap.datasets.ca_census --levels pr,cma # partial build (partial manifest) for experiments
```

CI: the census tables never change for 2021, so cache `data/raw/ca-census` with a constant key (zips + `parsed/` + `geo/`, ~0.55 GB).
Needs outbound HTTPS to `www150.statcan.gc.ca`, `geo.statcan.gc.ca`, the FX hosts of `fetch_fx()`, and `tippecanoe` on `PATH`.

Measured (Apple M3 Pro, 12 cores, 38 GB):

| | |
|---|---|
| runtime | **342 s** cold (375 MB of CSVs + ~130 MB of boundary pages, about 3 min of it the paged boundary download); **160-168 s** with the raw cache (parsed tables and boundary pages cached; geometry repair, coverage simplification and tippecanoe remain) |
| RAM | peak RSS ~4.5 GB (about 3 GB while loading tables and boundaries); fits an 8 GB runner, fewer vCPUs only slow tippecanoe and the geometry work |
| disk | raw 0.52 GB (zips 375 MB, boundary pages 132 MB, pickles 17 MB) + stage 0.25 GB (GeoJSONL: DA 151 MB, CSD 41, csdp 22, pr 18, ct 11, cma 3) + tippecanoe temp + output 65 MB; stage is deleted at the end |

## Real-data results (reference build, USD at 1.4367 CAD per USD)

* **Canada**: median dwelling value CAD 472,000 (USD 329k; the average is CAD 618,500 - the "500-600 k" quoted for Canada is closer
  to the average), renter shelter cost CAD 1,070 / month, median household income CAD 84,000, 66.5 % owner households.
* Share with `p`: `pr` 13 / 13, `cma` 152 / 152, `csd` 735 / 4,831 (15 %: the municipalities of 5,000+ people with a usable median),
  `csdp` 735 / 735, `ct` 0 / 6,211 and `da` 0 / 56,254. `inc` exists for 3,660 CSDs and 6,100 CTs; 102 of the 152 CMA / CA layer
  features (the census agglomerations without census tracts) have no `inc` / `pop` / `den` / `vac` / `p2i` (CSD polygons, drawn
  from z6, carry those metrics there). Features written: 5,161 CSD polygons of which 4,831 carry data, 6,247 CTs of which 6,211,
  57,462 DAs of which 56,254 (the rest are unpopulated or over 1,000 km2).
* CSD `p` top (USD): West Vancouver 1.74 M, Westmount QC 1.25 M, North Vancouver (district) 1.11 M, King ON 1.11 M, Hampstead QC
  1.05 M, Vancouver 1.01 M, Oak Bay 974 k, Mont-Royal 968 k. Bottom: Cumberland Subd. B NS 69.6 k, Campbellton NB 87 k, Beresford NB
  87 k, Amherst NS 96.8 k, Digby NS / Bathurst / Tracadie / Edmundston 104 k.
* CMA / CA `p` top: Vancouver 731 k, Squamish 696 k, Toronto 682 k, Victoria / Abbotsford-Mission / Canmore 592 k; bottom: Campbellton 87 k,
  Bathurst 97 k, Thetford Mines / Baie-Comeau / Matane / Edmundston 104 k.
* CT `inc` top (USD): Montreal CT 0356.00 (Westmount) 251 k, Montreal CT 0354.00 206 k, Toronto CT 0140.00 199 k, Toronto CT 0086.00
  194 k, Montreal CT 0360.00 191 k, Calgary CT 0050.22 184 k; bottom: Montreal CT 0060.00 16.3 k, Trois-Rivieres CT 0009.00 19.1 k,
  Regina CT 0013.00 19.4 k, Saint John CT 0006.00 20.2 k. CT / DA have no price, so "most expensive CT / DA" can only be told from
  `inc` and from the municipality value drawn underneath. CSD `inc` top: Wood Buffalo AB 128 k, Fermont QC 120 k; bottom: North Spirit
  Lake ON 17.7 k.
* DA `den` top: Toronto DAs 35212306 and 35212318 at 4.07 M and 3.98 M per km2 (tiny land areas); bottom ~0.005 per km2 (remote DAs).
* Tiles: every money value has <= 3 significant figures, no `null`s, all names present (`nm`: "Westmount, QC", "Toronto CT 0302.01",
  "DA 35200001"); z11 tiles 70 KB (West Vancouver: 5 csdp, 86 CT, 552 DA) to 220 KB (central Montreal: 10 csdp, 376 CT, 1,973 DA),
  z12 tiles mostly under 75 KB; polygons in sampled tiles are valid with < 0.1 % overlap.

## Limitations the UI should state

* **2021 vintage, owner-estimated**: the census asks owners what their home would sell for if it were on the market on census
  day. It is neither a transaction price nor current; several metros (e.g. Toronto, Vancouver, Ottawa, Halifax) have moved a lot
  since, and others fell back after 2022. No price-index adjustment is applied. Incomes are 2020 (pandemic benefits included).
* **Price below municipality level does not exist** in the reachable data: no `p`, `rent` or `own` for CTs / DAs (Census Profile
  blocked, see above). The neighbourhood zoom shows the municipality's value with income per census tract and population,
  density and vacancy per dissemination area. Municipalities under 5,000 people are blank for price from z7 (inside a CMA / CA the CMA
  value shows z5-10 and disappears at z11+); census values are only published down to 5,000 people.
* `inc` is drawn from census tracts at z11+, so outside CT-covered metros it is blank at neighbourhood zoom; `rent` is
  province / CMA level only (CMA polygons are over-zoomed from z10) and for "all homes" only.
* `H` / `A` price facets are interpolated (2 % typical error, see above); bedroom `4` = 4+.
* `vac` = share of private dwellings **not occupied by usual residents** (vacant + seasonal + second / foreign-owned homes). It is
  not a rental vacancy rate and is high in cottage and resort areas.
* `own` can be 0 for Inuit villages and First Nations reserves (public / band housing is neither owner nor renter).
* DAs over 1,000 km2 (remote north, 99.5 % of the population is kept) and unpopulated DAs are not tiled; the CSD layer shows them to z10.
* Money is converted with one build-date rate; dollars of 2020 (income) and 2021 (values) are not inflated.

## Tests

`cd pipeline && python -m pytest -q tests/test_ca_census.py` (14 tests, offline): DGUID level codes, median interpolation, facet
cells (published vs interpolated), property building (USD, `p2i`, `own`, `vac`, `den`, omitted cells), the five table readers on
hand-made zips in the real layout (BOM, blank lines, suppressed cells), coverage simplification keeping shared borders, geometry
repair, duplicate-CMA dissolve, feature names, DA area cap / empty-feature drop, and the per-layer metric filter.
