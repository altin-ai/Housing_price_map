# world - modelled home prices for every country (estimates)

| | |
|---|---|
| id / kind / quality | `world` / `area` (polygons) / `modeled` (estimates, **not** observed prices) |
| coverage | 238 places in the reference build, 237 with a value and 216 with a price: every country and territory Natural Earth draws as one, except Antarctica and the areas without an ISO code (Somaliland, Northern Cyprus, Siachen). The United Kingdom is three places: England and Wales (`GB`), Scotland (`GB-SCT`), Northern Ireland (`GB-NIR`) |
| period | income: the World Bank's latest value of the past 8 years (2018-2025 in the reference build); households: UN DESA 2022 table |
| metrics | `p` typical home price, `inc` typical household income, `den` population density, `saf` safety index. One value per place |
| facets | none: a home type or bedroom choice falls back to the all-homes value and the map says so |
| output | `build/tiles/world.pmtiles` z0-7 (over-zoomed by the client above): about **2 MB**, 1 layer |
| module / tests | `pipeline/housemap/datasets/world.py` (model, layer, CLI), `world_sources.py` (inputs), `pipeline/tests/test_world.py` (17 tests, offline, about 3 s; the end-to-end one needs tippecanoe) |

Not provided: type, bedroom, price per m2, lot size, change over time and rent splits (there is nothing to base them on).

## Layer

| layer | geography | shown at zoom | tile zooms |
|---|---|---|---|
| `wc` | countries (UK in three parts) | 0 and up, but hidden from zoom 6 for countries a detailed dataset covers (see below) | 0-7 |

Every feature carries `q = 2` (modelled) and `u = 50`. The client draws `q = 2` fainter than observed data, labels it
"Estimated" in the tooltip and the Inspector, and lists the dataset as "modelled home prices (estimates)". `u` is the
indicative +/- % of the estimate; the client does not use it.

## Sources and licences

| what | file | used for |
|---|---|---|
| Natural Earth 1:50m admin-0 countries and map units | `raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_{countries,map_units}.geojson` | polygons, names, ISO codes, UN sub-region, population; the map units split the UK |
| World Bank indicators API | `api.worldbank.org/v2/country/all/indicator/<id>?format=json&mrnev=1`, ids `NY.GNP.PCAP.CD` (GNI per capita, Atlas method), `NY.GDP.PCAP.CD` (GDP per capita), `EN.POP.DNST` (people per km2 of land), `VC.IHR.PSRC.P5` (intentional homicides per 100,000, UNODC); `v2/country` for the list of real countries | `p`, `inc`, `den`, `saf` |
| IMF World Economic Outlook, DataMapper | `www.imf.org/external/datamapper/api/v1/NGDPDPC` (GDP per capita, current US$) | income only where the World Bank has neither GNI nor GDP (Eritrea, South Sudan and Taiwan in the reference build) |
| UN DESA, Household size and composition 2022 | `www.un.org/development/desa/pd/.../undesa_pd_2022_hh-size-composition.xlsx` | persons per household |

No key, account or login is used, and the downloads are small (about 10 MB). The World Bank and IMF files are fetched
again once they are 30 days old, and their windows follow the calendar, so the monthly refresh picks up new releases.

Licences: World Bank Open Data is CC BY 4.0, the UN DESA table CC BY 3.0 IGO (the workbook states "Copyright © 2022 by
United Nations, made available under a Creative Commons license (CC BY 3.0 IGO)" and gives the citation below), Natural
Earth is public domain. IMF data is free to use with attribution under the IMF's terms
(<https://www.imf.org/en/About/copyright-and-terms>); only three values come from it.

Attribution (manifest `source.attribution`):

> Modelled estimates, not observed prices, from World Bank national income, population density and homicide data
> (UNODC); United Nations, Department of Economic and Social Affairs, Population Division (2022), Database on Household
> Size and Composition 2022; IMF World Economic Outlook GDP per capita; boundaries: Natural Earth.

## How the numbers are made

```
household income = 0.40 x GNI per person x persons per household
home price       = 2.3  x GNI per person x persons per household
```

* **GNI per person** is the World Bank's Atlas-method value. Where it has none the World Bank's GDP per capita is used, then the
  IMF's. A place with none of the three has no `p` or `inc` (22 in the reference build, mostly small territories and North
  Korea). In the reference build 205 places use GNI, 8 GDP and 3 the IMF.
* **Persons per household** is the UN DESA value (the latest survey or census of the country); else the median of the
  countries of the same UN sub-region; else the median of all countries. 179 places use their own value, 37 a sub-region
  median.
* **The factor 2.3** is the geometric mean, over the four countries with real data in this project, of the ratio
  between the national home price and GNI per household: United States 1.6, France 1.9, Canada about 3.0, England and
  Wales 3.1. With it the model lands within a factor of two of the national level in those countries (about +45 % in the
  US, +25 % in France, -26 % in England and Wales). It is a single global factor, so countries with unusual markets are
  further off.
* **`den`** is the World Bank's people per km2 of land; where it has none, and for the three UK parts, the Natural Earth
  population divided by the polygon's equal-area size.
* **`saf`** is `100 x (1 - ln(1 + h) / ln(1 + 50))` for `h` intentional homicides per 100,000 people (the latest value
  of the past 14 years), 0 from 50 up: 0.2 gives 95, 1 gives 82, 10 gives 39. It is a national average of violent deaths
  only and says nothing about a neighbourhood.
* **The United Kingdom** has UK-wide income and safety on all three parts, and its own density on each. England and Wales is
  one place on purpose: it is the area the detailed UK dataset covers (`uk-ppd`, `country: "GB"`).
* **Merged features.** Natural Earth features that share an ISO code (Australia and its islands) become one place named
  after the most populous one, with the populations added.

## How the client uses it

The `world` dataset is the fallback layer (`isFallbackDataset` in `web/src/map/plan.ts`):

* It is drawn first, under every other dataset, at all zooms.
* From zoom 6, or from the zoom a detailed dataset starts at if that is later, the features whose `id` equals the `country` of
  an **active** dataset are hidden: FR, GB (England and Wales only), CA and US. Scotland, Northern Ireland, Puerto Rico and
  the rest of the world stay estimated.
* A metric the detailed dataset does not have (`saf`) keeps the world value at every zoom, and the Inspector fills the
  metrics a place lacks from this layer, labelled "Estimated".

## Limits to know

* One value per country (three for the UK). Everything below the national level is flat: the map cannot say which
  neighbourhood is expensive until a country has a dataset of its own.
* These are **not prices**. The model is typically within a factor of two of the national median price; countries with
  unusual markets are further off.
* The UN household sizes come from surveys and censuses of different years, and 37 of the 216 priced places use a
  sub-region median, which can be too high for small states.
* `saf` counts homicides only and is national.
* The 1:50m borders are coarse: small islands and micro-states are tiny on the map.
* French overseas departments and Alsace-Moselle are inside the `FR` feature, so while the detailed France dataset is
  active they show no estimate from zoom 6 (the detailed data does not cover Alsace-Moselle).

## Rebuilding

```sh
cd pipeline
python -m housemap.datasets.world --clean-raw    # about 10 MB of downloads, a few seconds
python -m housemap.datasets.world --skip-tiles   # the GeoJSONL layer only (data/stage/world/wc.geojsonl)
```
