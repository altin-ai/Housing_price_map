# Housing price heat map

A free, worldwide heat map of housing prices and neighbourhood quality that runs entirely in the browser.
Search a place, pick what to colour, filter by home type, bedrooms and more, then zoom from countries down to
neighbourhoods and streets.

**Live site: <https://altin-ai.github.io/Housing_price_map/>**

## What it does

* **Heat map of any metric**, price by default: typical price, price per m², sales count, floor area, lot size,
  price change, rent, income, price-to-income, owner-occupied share, vacancy, population and density, and a
  country-level safety index.
  Metrics a dataset does not carry are shown disabled instead of being faked.
* **Search** by address, postcode / zip code, city and neighbourhood with autocomplete, typo correction
  ("did you mean…") and recent searches. Cities and postcodes come from a bundled gazetteer that works offline;
  streets and addresses come from the Photon geocoder (OpenStreetMap).
* **Filters**: home type (apartment / condo, detached, semi-detached, terraced, …), bedrooms, and a range filter on
  any metric (price, lot size, floor area, …).
* **One scale everywhere.** Colours use a fixed global scale per metric (logarithmic for money, in USD or per m²),
  so the same colour means the same value in Paris, Toronto, New York and Leeds. Switch to **This view** to stretch the colours
  over what is on screen instead.
* **Compare** up to three pinned places side by side, and **Rankings** of the most / least expensive areas in view.
* **Zoom-adaptive detail**: countries and regions first, then hexagonal cells and neighbourhoods, down to individual
  postcodes where the data allows. Only the tiles in view are fetched (PMTiles range requests), so it stays fast.
* **Currency, units and language** are detected from the browser and can be changed: any currency, m² or ft², and
  English, Français, Español, Deutsch, Português and Italiano.
* **Shareable links**: the metric, filters, scale, map position and pinned places live in the URL.

## Data coverage and what the numbers mean

Every area is drawn from the most detailed *open* data available for it, and the map says which kind it is.

| Area | What the numbers are | Kind | Licence |
|---|---|---|---|
| France | Median sale price of recorded sales (DVF), the latest three published years (2023–2025 now), by hexagonal cell; price per m², floor area, lot size, bedrooms | observed | Licence Ouverte 2.0 |
| England & Wales | Median sale price of recorded sales (HM Land Registry Price Paid Data), the latest four years including the current one (2023–2026 now), by hexagonal cell; types only (no bedrooms or floor area in the source) | observed | Open Government Licence v3.0, OS OpenData |
| Canada | Median owner-estimated dwelling value from the **2021 Census** by province, metro, municipality, tract and dissemination area; also rent, income, ownership and population | survey | Statistics Canada Open Licence, Open Government Licence – Canada |
| United States | Zillow Home Value Index (typical mid-tier home value, monthly) by state, county and ZIP code, split by single-family / condo and by bedrooms, with 1- and 5-year change and Zillow rents; census tracts use American Community Survey values rescaled to Zillow's level; also income, price-to-income, ownership, vacancy, year built, population | index | Zillow Research (see the note below), U.S. Census Bureau (public domain) |
| Every other country | A **model, not data**: typical home price and household income estimated from national income per person (World Bank, IMF) and household size (UN), plus population density and a homicide-based safety index. One value per country, drawn faded and labelled "Estimated"; the detailed data above replaces it from zoom 6. Scotland and Northern Ireland are estimated too | modeled | World Bank Open Data (CC BY 4.0), UN DESA (CC BY 3.0 IGO), IMF, Natural Earth |

Things worth knowing before you rely on a number:

* **Observed** means recorded sales. **Index** is a statistical estimate of a typical home's value (Zillow's index in the
  US), not a set of sale prices. **Survey** means what owners said their home was worth on census day, which is neither
  recent nor a sale price; the Canadian data is from 2021. **Estimated** (modelled) areas are drawn faded and labelled as
  low confidence: outside the countries above the map shows a model that is typically within a factor of two of a
  country's national median price, with the same value everywhere in the country, so it cannot tell neighbourhoods apart.
* **Zillow's data terms.** Zillow publishes its research data under "© Zillow Group" without an explicit open licence on
  the data page. The site credits Zillow wherever it uses the data. If you republish a copy of the tiles, check
  [Zillow's terms of use](https://www.zillow.com/z/corp/terms/) first; the US dataset can be left out of a fork by
  removing its entry from the workflow.
* In the US, census tracts and ZIP codes without a Zillow value show Census (ACS 2020–2024) owner-estimated values
  moved to Zillow's county level, and a home type or bedroom choice keeps the map on ZIP codes because tracts carry all
  homes only.
* Small cells are smoothed toward the surrounding area, and cells with too few sales are left blank instead of guessed.
* **Price change** (`g1`) compares the last 12 months with the 12 before and needs hundreds of sales per cell, so it
  exists for coarse cells only.
* Canada has prices down to the municipality only (province, metro area and municipality); the finer census-tract and
  dissemination-area layers carry income, vacancy, population and density instead.
* Walk, bike and transit indexes are **not** available yet: the buttons are disabled rather than showing
  proprietary Walk Score® numbers or invented ones. **Safety** exists at country level only, estimated from the
  homicide rate (it counts violent deaths and says nothing about a neighbourhood).
* Figures are indicative and are not valuations or advice.

Per-dataset notes are in [`docs/datasets`](docs/datasets) and the pipeline ↔ web contract is in
[`docs/DATA_CONTRACT.md`](docs/DATA_CONTRACT.md).

## How it works

```
open data ──► pipeline/ (Python, DuckDB, H3, tippecanoe) ──► PMTiles + manifest.json ──► web/ (static site)
```

* **`pipeline/`** turns each source into vector tiles. Sales are aggregated into H3 hexagons at several resolutions
  (one tile layer per resolution), area data keeps its official polygons. Money is stored in USD and areas in m², so
  the web app can convert and compare freely. Each adapter writes a manifest entry describing its layers, zoom ranges,
  metrics, facets, coverage and licence.
* **`web/`** is a React + TypeScript + Vite app with MapLibre GL. It reads the manifest, plans which layers to draw at
  each zoom for the chosen metric and filters, and fetches tiles straight from static files using HTTP range requests.
  There is no server and no database. The basemap is [OpenFreeMap](https://openfreemap.org).
* **Hosting** is GitHub Pages, free, from a GitHub Actions workflow that builds the data, assembles the site and
  publishes it. The data is rebuilt monthly, and the French and English sale windows move on by themselves when a new
  year's file appears.

## Run it locally

Requirements: Node 24+, Python 3.11+, and [tippecanoe](https://github.com/felt/tippecanoe) 2.79 to build tiles.

```sh
# 1. build a dataset (downloads open data; --clean-raw deletes the downloads afterwards)
cd pipeline
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"
python -m housemap.datasets.uk_ppd --clean-raw      # also: fr_dvf, ca_census, us_homes, world, gazetteer
python -m housemap.assemble                         # merges build/ into web/public/data

# 2. run the app
cd ../web
npm ci
npm run dev        # http://localhost:5173
npm test           # unit tests; `npm run typecheck` for the types
```

The pipeline tests run with `python -m pytest` in `pipeline/`.

## Deploying your own copy

1. Fork the repository and, in **Settings → Pages**, set the source to **GitHub Actions**.
2. Run the **Build data and deploy** workflow (it also runs on every push to `main` and monthly).
   Built data is cached per dataset, so ordinary pushes only rebuild the web app.
3. Optional usage statistics: create a free [GoatCounter](https://www.goatcounter.com) site and set the repository
   variable `GOATCOUNTER_CODE` to its code (or `CF_BEACON_TOKEN` for Cloudflare Web Analytics), then run the workflow.
   Nothing is collected unless one of them is set. Statistics are cookie-free, never include the search text or the map
   position, and respect Do Not Track and an opt-out in Settings. GoatCounter shows page views, countries, referring
   sites and, as `app/…` events, which features people use (metrics, filters, panels, search, pins, sharing).

## Search engines

The build adds a text page for every country with a price and for the larger cities with local data (`web/src/pages`),
plus `sitemap.xml`, because a map alone gives search engines nothing to read. The figures come from the same tiles as
the map. After each data rebuild the workflow announces the pages to Bing, Yandex and others through
[IndexNow](https://www.indexnow.org). Google has to be told once by hand:

1. In [Google Search Console](https://search.google.com/search-console) add the site as a **URL prefix** property and
   choose the **HTML tag** method.
2. Set the repository variable `GOOGLE_SITE_VERIFICATION` to the tag's `content` value and run the workflow.
3. Press **Verify**, then submit `sitemap.xml` under **Sitemaps**.

## A mirror on another host

`npm run build:mirror` makes `web/dist-mirror` from a finished build: the whole site without the map data, which it
reads from the main site. At about 8 MB it fits any free static host. It names the main site as canonical, so the copies
count as one site in search results. If the main site is down, the mirror opens but has no data.

The workflow publishes it to Cloudflare Pages when these are set under **Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `CLOUDFLARE_PROJECT` | a project name; the address becomes `<name>.pages.dev` |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | the account ID from the Cloudflare dashboard |
| Secret | `CLOUDFLARE_API_TOKEN` | an API token with the permission Account · Cloudflare Pages · Edit |

## Credits and licences

The code is MIT licensed ([LICENSE](LICENSE)). The data stays under the licences above. Map tiles, geocoding and place
names: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors via OpenFreeMap and Photon;
place names and postcodes also from [GeoNames](https://www.geonames.org) (CC BY 4.0). Contains HM Land Registry data ©
Crown copyright and database right; contains OS data © Crown copyright and database right; contains Royal Mail data ©
Royal Mail copyright and database right. Contains information licensed under the Open Government Licence v3.0.
US home values and rents: [Zillow Research](https://www.zillow.com/research/data/) (Zillow Home Value Index and
Observed Rent Index); US statistics and boundaries: U.S. Census Bureau (American Community Survey, TIGER). Canadian
data adapted from Statistics Canada. World estimates: [World Bank Open Data](https://data.worldbank.org) (GNI and GDP
per capita, population density, homicide rate from UNODC; CC BY 4.0), United Nations, Department of Economic and Social
Affairs, Population Division (2022), *Database on Household Size and Composition 2022* (CC BY 3.0 IGO), IMF World
Economic Outlook (GDP per capita) and [Natural Earth](https://www.naturalearthdata.com) boundaries (public domain).
The site is not endorsed by Zillow, the Census Bureau, Statistics Canada, the World Bank, the United Nations or the IMF.
