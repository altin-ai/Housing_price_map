# us-homes - United States, Zillow home values + US Census (ACS 5-year)

| | |
|---|---|
| id / kind / quality | `us-homes` / `area` (polygons) / `index` (an index of typical values, not a set of sale prices) |
| coverage | the 50 states and DC (territories are left out): 51 states, 3,144 counties, 33,120 ZIP code areas (ZCTAs), 83,610 census tracts |
| period | Zillow: latest month in the files (monthly, smoothed, seasonally adjusted). ACS: the newest 5-year release on `www2.census.gov` (2020-2024 in the reference build) |
| metrics | `p` typical home value, `g1` / `g5` 12- and 60-month change, `rent`, `yld` (gross yield), `inc`, `p2i` (price / income), `own`, `vac`, `yb` (median year built), `pop`, `den`. Tracts carry all of them except `g1` / `g5` |
| facets | types `H` (single-family) and `A` (condo / co-op), bedrooms `1-5` (5 = five or more), for `p`; types only for `g1` / `g5`. No cross (type x bedrooms) and no split of rent. Tracts are all homes only |
| output | `build/tiles/us-homes.pmtiles` z2-12 (over-zoomed by the client above): about **189 MB**, 4 layers |
| module / tests | `pipeline/housemap/datasets/us_homes.py`, `pipeline/tests/test_us_homes.py` (26 tests, offline, about 3 s; the end-to-end ones need tippecanoe) |

Not provided: `m` (price per m2), `ar`, `lot` and `n` (no open source with them at this resolution).

## Layers

| layer | geography | shown at zoom | tile zooms |
|---|---|---|---|
| `st` | states + DC | 2-4 | 2-5 |
| `co` | counties | 5-7 | 5-8 |
| `zc` | ZIP code areas (ZCTA) | 8-10 | 8-11 |
| `tr` | census tracts | 11+ | 11-12 |

Choosing a home type or a bedroom count keeps the ZIP layer on screen at zoom 11 and above, because tracts carry all homes
only (`facets: "base"`). The client does that on its own from the manifest (`facetMetrics`, `bedMetrics`).

## Sources and licences

| what | file | used for |
|---|---|---|
| Zillow Home Value Index (ZHVI), mid-tier (35th-65th percentile), smoothed, seasonally adjusted | `files.zillowstatic.com/research/public_csvs/zhvi/{State,County,Zip}_zhvi_<stem>_tier_0.33_0.67_sm_sa_month.csv`, stems `uc_sfrcondo` (all homes), `uc_sfr`, `uc_condo`, `bdrmcnt_1..5_uc_sfrcondo` | `p`, `g1`, `g5` and their facets |
| Zillow Observed Rent Index (ZORI), all homes + multifamily, smoothed | `.../zori/{County,Zip}_zori_uc_sfrcondomfr_sm_month.csv` | `rent` for counties and ZIP codes (there is no state file and no type split) |
| American Community Survey 5-year, bulk table files | `www2.census.gov/programs-surveys/acs/summary_file/<Y>/table-based-SF/data/5YRData/acsdt5y<Y>-<table>.dat` for B25077 (value), B25064 (rent), B19013 (income), B01003 (population), B25003 (tenure), B25002 (occupancy), B25035 (year built) | tracts and any area without a Zillow value; `inc`, `own`, `vac`, `yb`, `pop` everywhere |
| TIGER / cartographic boundary files, 1:500k | `www2.census.gov/geo/tiger/GENZ<Y>/shp/cb_<Y>_us_{state,county,tract}_500k.zip`; ZCTAs only exist as `GENZ2020 ... cb_2020_us_zcta520_500k.zip` | polygons, land area (`den`) and names |

No key, account or login is used: the Census **API** needs a key, so the ACS comes from the bulk files instead. The newest
ACS vintage is the newest one whose seven tables **all** download: the Bureau publishes a vintage table by table (when
2025 came out, B25077 was online while B25064 still answered 401), so an incomplete vintage is skipped and the previous
one is used (`fetch_acs`; the tables of one vintage live in `raw/acs<Y>/`, never mixed). The TIGER vintage is the newest
one not newer than the ACS vintage (`tiger_file`). The monthly refresh therefore picks up new releases by itself.

Licences: Census Bureau data is a US Government work (public domain). **Zillow Research data is published with "© Zillow
Group" and no explicit open licence on the data page**, so the site attributes Zillow wherever the data is used and the
README asks anyone redistributing a copy of the tiles to check Zillow's terms of use first
(<https://www.zillow.com/z/corp/terms/>).

Attribution (manifest `source.attribution`):

> Home values and rents: Zillow Research (Zillow Home Value Index, Zillow Observed Rent Index),
> https://www.zillow.com/research/data/. Census statistics and boundaries: U.S. Census Bureau, American Community Survey
> 5-year estimates and cartographic boundary files. Not endorsed by Zillow or the Census Bureau.

## How the numbers are made

* **Zillow where it exists.** A state, county or ZIP code with a ZHVI value shows that value, in USD, unchanged. `g1` / `g5`
  are `(latest / a year ago - 1) x 100` (and five years ago), only for all homes, `H` and `A`, and are dropped when the
  change is 500 % or more (a series that starts from almost nothing).
* **ACS rescaled to Zillow elsewhere.** Tracts, and counties / ZIP codes Zillow does not cover (small rural areas), take the
  ACS owner-estimated median value multiplied by the ratio of Zillow's to the ACS value of their county. A county without
  both values uses the median of the factors of the counties in its state (at least 3 of them), then the national median.
  The factor is clipped to 0.5-3. This puts tracts and ZIP codes at one price level instead of mixing 2020-2024 owner
  opinions with a 2026 index.
* **Open classes.** ACS medians in the open top class (value $2,000,001, rent $3,501, income $250,001) are floors, not
  values: they are left out of the calibration and shown as the floor times the factor. Medians in the open bottom class
  (value under $10,000, rent under $100, income $2,500 or less) are not values and are omitted.
* **Rent.** ZORI where it is at least $250 a month; otherwise the ACS median gross rent times the same rescaling. ZORI is
  not split by type or bedrooms, so choosing a type changes the price but not the rent, and the map says so ("broader group
  is used").
* **Small counts.** `own`, `inc`, `p2i` and `yb` need at least 20 households, `vac` at least 20 housing units. `yld` is kept
  only between 0.5 % and 30 %, `p2i` only between 0.5 and 100.
* **Connecticut.** Zillow's county file uses the old counties, while the 2024 ACS and TIGER use the new planning regions, so
  those regions use the ACS value times the state ratio.
* **ZIP codes are ZCTAs.** ZIP code areas are the Census Bureau's approximation of postal ZIP codes; a ZIP code without a
  ZCTA, or one that lies in no county (offshore slivers), is not drawn. Each ZCTA is assigned the county that holds its
  point on surface, or the nearest county within 0.1 degrees.

## Limits to know

* `p` is an **index of typical (mid-tier) values**, smoothed over several months. It is not a median of sale prices, and a
  ZIP code of mostly luxury or mostly very cheap homes is described by its middle tier only.
* Tract values are 2020-2024 owner opinions moved to Zillow's current county level, so two tracts in one county differ in the
  way the survey says they do, but their absolute level rests on the county ratio.
* `g1` and `g5` exist for states, counties and ZIP codes only. Rural series can swing hard on little data; the colour scale
  clips them instead of the build.
* Bedroom splits are `p` only and cannot be combined with a home type. Detached, semi-detached and terraced all use the
  single-family series (`H`).
* Reference build: 51 states, 3,141 of 3,144 counties, 30,752 of 33,120 ZIP code areas and 81,248 of 83,610 tracts carry a
  price; the rest carry only the other metrics.

## Rebuilding

```sh
cd pipeline
python -m housemap.datasets.us_homes --clean-raw                       # everything, about 2-3 minutes with cached downloads
python -m housemap.datasets.us_homes --levels st,co --states 06 --skip-tiles   # a quick partial run, no tiles
```

The first run downloads about 750 MB of Zillow files plus the ACS and TIGER files. The build peaks at about 2.8 GB of memory.
`--acs-year` pins a release instead of looking for the newest complete one (it then fails if that release is not online).
