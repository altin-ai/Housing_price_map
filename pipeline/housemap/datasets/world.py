"""World - modelled home prices for every country -> area dataset `world` (polygons, quality "modeled").

Open house-price data exists for a handful of countries only (France, England and Wales, Canada and the United States
are datasets of their own). So that no country on the map stays blank, this layer shows a clearly labelled *estimate*
for every other country: what a household earns follows from the national income per person and the household size,
and a typical home costs a fixed multiple of that::

    household income = 0.40 x GNI per person x persons per household
    home price       = 2.3  x GNI per person x persons per household

2.3 is the geometric mean of the ratio between the observed national median price and GNI per household in the four
countries with real data (US 1.6, France 1.9, Canada 3.0, UK 3.1), so the estimates are typically within a factor of
two of the national median price. Countries with unusual markets are further off. Every feature carries `q = 2`
("modeled"): the web client draws it fainter, labels it "Estimated", and hides it from zoom 6 wherever a real
national dataset takes over.

Inputs (all open, no account or key): Natural Earth boundaries, World Bank GNI / GDP per capita, population density and
homicide rate, IMF GDP per capita (only where the World Bank has none), UN DESA average household size. See
`world_sources.py`. The United Kingdom is split into England and Wales (`GB`, the area the `uk-ppd` dataset covers),
Scotland (`GB-SCT`) and Northern Ireland (`GB-NIR`): the detailed UK dataset hides only the first.

Layer (tile zooms 0-7, the client over-zooms above)::

    wc   countries   z0-5   p inc den saf  (no type, bedroom or other facets)

Run (from `pipeline/`): ``python -m housemap.datasets.world [--clean-raw] [--skip-tiles]``.
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import statistics
import time
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
import shapely
import shapely.geometry
from housemap.common.areadataset import AreaLayer, area_entry, build_area_dataset, clean_props, sig3
from housemap.common.config import DATA_STAGE, ensure_dirs
from housemap.common.manifest import validate_entry, write_dataset_manifest
from housemap.datasets import world_sources as src

DATASET_ID = "world"
PRICE_FACTOR = 2.3  # home price / (GNI per person x persons per household)
INCOME_SHARE = 0.40  # household income / (GNI per person x persons per household)
UNCERTAINTY = 50  # `u`, indicative +/- % of a modelled value (not a statistical interval)
HOMICIDE_CEILING = 50  # intentional homicides per 100,000 people from which the safety index is 0
EARTH_RADIUS_KM = 6371.0088
METRICS = ("p", "inc", "den", "saf")

SOURCE_URL = "https://data.worldbank.org/"
LICENSE = ("World Bank Open Data: CC BY 4.0; UN DESA household size and composition: CC BY 3.0 IGO; IMF World Economic "
           "Outlook: used with attribution; Natural Earth boundaries: public domain")
ATTRIBUTION = ("Modelled estimates, not observed prices, from World Bank national income, population density and homicide "
               "data (UNODC); United Nations, Department of Economic and Social Affairs, Population Division (2022), "
               "Database on Household Size and Composition 2022; IMF World Economic Outlook GDP per capita; "
               "boundaries: Natural Earth.")

SKIP = {"AQ"}  # Antarctica
ISO3_OVERRIDE = {"XK": "XKX"}  # Natural Earth has no alpha-3 code for Kosovo; the World Bank and IMF use XKX
UK_PARTS = {"ENG": "GB", "WLS": "GB", "SCT": "GB-SCT", "NIR": "GB-NIR"}  # Natural Earth map unit -> place id
UK_NAMES = {"GB": "England and Wales", "GB-SCT": "Scotland", "GB-NIR": "Northern Ireland"}


@dataclass
class Place:
    id: str  # ISO 3166-1 alpha-2; the UK parts are GB (England and Wales), GB-SCT and GB-NIR
    name: str
    iso3: str | None  # World Bank / IMF code of the country the place belongs to
    iso_n3: int | None  # UN numeric code (household size table)
    subregion: str  # UN sub-region (Natural Earth), the fallback group for the household size
    pop: float  # Natural Earth population estimate
    geom: shapely.Geometry
    part: bool = False  # a part of a larger country: its density is its own, not the country's


# --------------------------------------------------------------------------------------------- places
def area_km2(geom: shapely.Geometry) -> float:
    """Area on a sphere in km2, through the equal-area sinusoidal projection."""
    def project(xy: np.ndarray) -> np.ndarray:
        lon, lat = np.radians(xy[:, 0]), np.radians(xy[:, 1])
        return np.column_stack((EARTH_RADIUS_KM * lon * np.cos(lat), EARTH_RADIUS_KM * lat))

    return float(shapely.transform(geom, project).area)


def _code(value: object) -> int | None:
    try:
        n = int(str(value))
    except ValueError:
        return None
    return n if n > 0 else None


def _add(places: dict[str, Place], new: Place) -> None:
    """Natural Earth has several features for one country (Australia and its island territories): merge them under
    the most populous one."""
    old = places.get(new.id)
    if old is None:
        places[new.id] = new
        return
    big, small = (old, new) if old.pop >= new.pop else (new, old)
    big.geom = shapely.union_all([big.geom, small.geom])
    big.pop += small.pop
    places[new.id] = big


def places_from_natural_earth(countries: dict, units: dict) -> list[Place]:
    """One place per country (ISO alpha-2), the UK split into its parts through the Natural Earth map units."""
    places: dict[str, Place] = {}
    for f in countries["features"]:
        p = f["properties"]
        cc = p["ISO_A2_EH"]
        if cc in ("-99", "", "GB") or cc in SKIP:  # -99: disputed areas without a code (Somaliland, N. Cyprus ...)
            continue
        iso3 = ISO3_OVERRIDE.get(cc, p["ISO_A3_EH"])
        _add(places, Place(
            id=cc, name=p.get("NAME_EN") or p["NAME"], iso3=None if iso3 == "-99" else iso3,
            iso_n3=_code(p["ISO_N3_EH"]), subregion=p.get("SUBREGION") or "", pop=float(p.get("POP_EST") or 0),
            geom=shapely.geometry.shape(f["geometry"])))
    parts = 0
    for f in units["features"]:
        p = f["properties"]
        if p["ADM0_A3"] != "GBR" or p["GU_A3"] not in UK_PARTS:
            continue
        pid = UK_PARTS[p["GU_A3"]]
        _add(places, Place(id=pid, name=UK_NAMES[pid], iso3="GBR", iso_n3=826, subregion=p.get("SUBREGION") or "",
                           pop=float(p.get("POP_EST") or 0), geom=shapely.geometry.shape(f["geometry"]), part=True))
        parts += 1
    if parts != len(UK_PARTS):
        raise RuntimeError(f"Natural Earth map units: found {parts} of the {len(UK_PARTS)} parts of the United Kingdom")
    return sorted(places.values(), key=lambda p: p.id)


# --------------------------------------------------------------------------------------------- model
def income_per_capita(iso3: str | None, wb: pd.DataFrame, imf: pd.DataFrame) -> tuple[float, str, int] | None:
    """Income per person in US$ with its source and year: the World Bank's GNI (Atlas method), else the World Bank's
    GDP per capita, else the IMF's. None when no source has a value: such a country is not modelled."""
    if iso3 is None:
        return None
    for label, frame, col in (("gni", wb, "gni_atlas"), ("gdp", wb, "gdp_usd"), ("imf", imf, "gdp_imf")):
        if iso3 in frame.index and pd.notna(frame.at[iso3, col]) and frame.at[iso3, col] > 0:
            return float(frame.at[iso3, col]), label, int(frame.at[iso3, f"{col}_year"])
    return None


def household_sizes(places: list[Place], un: pd.DataFrame) -> dict[str, tuple[float, str]]:
    """Persons per household of every place: the UN DESA value, else the median of the countries in the same
    sub-region that have one, else the median of all of them."""
    by_region: dict[str, list[float]] = defaultdict(list)
    counted: set[int] = set()
    for p in places:
        if p.iso_n3 in un.index and p.iso_n3 not in counted:
            counted.add(p.iso_n3)
            by_region[p.subregion].append(float(un.at[p.iso_n3, "hh_size"]))
    if not counted:
        raise RuntimeError("the UN DESA household table matches none of the countries")
    region = {name: statistics.median(sizes) for name, sizes in by_region.items()}
    world = statistics.median(s for sizes in by_region.values() for s in sizes)
    out: dict[str, tuple[float, str]] = {}
    for p in places:
        if p.iso_n3 in un.index:
            out[p.id] = (float(un.at[p.iso_n3, "hh_size"]), "un")
        elif p.subregion in region:
            out[p.id] = (region[p.subregion], "region")
        else:
            out[p.id] = (world, "world")
    return out


def home_price(gni_per_person: float, household: float) -> float:
    return PRICE_FACTOR * gni_per_person * household


def household_income(gni_per_person: float, household: float) -> float:
    return INCOME_SHARE * gni_per_person * household


def safety_index(homicides_per_100k: float) -> int:
    """0-100 (higher = safer): 100 without homicides, falling with the log of the rate, 0 from 50 per 100,000."""
    h = max(0.0, homicides_per_100k)
    return round(100 * (1 - min(1.0, math.log1p(h) / math.log1p(HOMICIDE_CEILING))))


def fmt_density(den: float) -> float | int:
    return round(den) if den >= 10 else round(den, 1) if den >= 1 else float(f"{den:.2g}")


def _value(frame: pd.DataFrame, iso3: str | None, col: str) -> float | None:
    if iso3 is None or iso3 not in frame.index or col not in frame.columns:
        return None
    v = frame.at[iso3, col]
    return float(v) if pd.notna(v) else None


@dataclass
class Model:
    rows: list[tuple[Place, dict]]  # places with at least one metric, and their tile properties
    income_source: dict[str, str]  # place id -> gni | gdp | imf
    household_source: dict[str, str]  # place id -> un | region | world
    income_years: list[int]
    not_modelled: list[str]  # names of the places without any income value (no price)


def model_places(places: list[Place], wb: pd.DataFrame, imf: pd.DataFrame, un: pd.DataFrame) -> Model:
    hh = household_sizes(places, un)
    model = Model(rows=[], income_source={}, household_source={}, income_years=[], not_modelled=[])
    for p in places:
        props: dict = {"id": p.id, "nm": p.name, "q": 2, "u": UNCERTAINTY}
        income = income_per_capita(p.iso3, wb, imf)
        if income:
            gni, how, year = income
            size, size_how = hh[p.id]
            props["p"] = sig3(home_price(gni, size))
            props["inc"] = sig3(household_income(gni, size))
            model.income_source[p.id], model.household_source[p.id] = how, size_how
            model.income_years.append(year)
        else:
            model.not_modelled.append(p.name)
        density = p.pop / area_km2(p.geom) if p.part else _value(wb, p.iso3, "den")
        if density is None and p.pop > 0:  # not in the World Bank table (Taiwan, Jersey ...): Natural Earth population
            density = p.pop / area_km2(p.geom)
        if density:
            props["den"] = fmt_density(density)
        homicides = _value(wb, p.iso3, "hom")
        if homicides is not None:
            props["saf"] = safety_index(homicides)
        if any(m in props for m in METRICS):
            model.rows.append((p, props))
    return model


# --------------------------------------------------------------------------------------------- output
def write_layer(rows: list[tuple[Place, dict]], dst: Path) -> int:
    with dst.open("w") as out:
        for place, props in rows:
            geom = shapely.orient_polygons(place.geom, exterior_cw=False)
            out.write(json.dumps({"type": "Feature", "properties": clean_props(props),
                                  "geometry": shapely.geometry.mapping(geom)}, separators=(",", ":"),
                                 ensure_ascii=False) + "\n")
    return len(rows)


def world_bounds(places: list[Place]) -> list[float]:
    w, s, e, n = shapely.total_bounds(np.array([p.geom for p in places], dtype=object))
    return [max(-180.0, math.floor(w)), max(-85.0, math.floor(s)), min(180.0, math.ceil(e)), min(85.0, math.ceil(n))]


def year_range(years: list[int]) -> str:
    lo, hi = min(years), max(years)
    return str(hi) if lo == hi else f"{lo}-{hi}"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--clean-raw", action="store_true", help="delete the downloaded files when done")
    ap.add_argument("--skip-tiles", action="store_true", help="prepare the GeoJSONL layer only")
    args = ap.parse_args()
    ensure_dirs()
    stage = DATA_STAGE / DATASET_ID
    stage.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    last_year = date.today().year - 1  # the IMF series also holds projections: stop at the last finished year

    places = places_from_natural_earth(src.load_ne(), src.load_ne_map_units())
    wb = src.load_wb_all()
    imf = src.load_imf_gdp_pc(last_year - 6, last_year)
    un = src.load_household_size()
    model = model_places(places, wb, imf, un)
    by = lambda d, k: sum(1 for v in d.values() if v == k)  # noqa: E731
    print(f"{len(places)} places, {len(model.rows)} with data, {len(model.income_source)} with a price; income: "
          f"{by(model.income_source, 'gni')} World Bank GNI, {by(model.income_source, 'gdp')} World Bank GDP, "
          f"{by(model.income_source, 'imf')} IMF; household size: {by(model.household_source, 'un')} UN, "
          f"{by(model.household_source, 'region')} sub-region median, {by(model.household_source, 'world')} world median",
          flush=True)
    print(f"no income value (no price): {', '.join(sorted(model.not_modelled))}", flush=True)

    path = stage / "wc.geojsonl"
    rows = write_layer(model.rows, path)
    print(f"[wc] {rows:,} features, {path.stat().st_size / 1e6:.1f} MB geojsonl", flush=True)
    layer = AreaLayer("wc", "Country", path, 0, 5, METRICS, facets="base", extend=2)
    if args.skip_tiles:
        print(f"done (no tiles) in {time.time() - t0:.0f}s")
        return

    files = build_area_dataset(DATASET_ID, [layer], title="World - modelled home prices",
                               attribution="World Bank; UN DESA; IMF; Natural Earth")
    imf_places = sorted(p.name for p, _ in model.rows if model.income_source.get(p.id) == "imf")
    period = f"income {year_range(model.income_years)}, households 2022"
    entry = area_entry(
        id=DATASET_ID, name="World - modelled home prices (estimates)", country="ZZ", layers=[layer], files=files,
        bounds=world_bounds([p for p, _ in model.rows]), rows=rows, quality="modeled", period=period,
        measure=f"typical home price modelled as {PRICE_FACTOR} x GNI per person x persons per household; not "
                "observed prices",
        source={"name": "World Bank; UN DESA; IMF; Natural Earth", "url": SOURCE_URL, "license": LICENSE,
                "attribution": ATTRIBUTION},
        notes=NOTES.format(k=PRICE_FACTOR, share=round(INCOME_SHARE * 100), years=year_range(model.income_years),
                           imf=", ".join(imf_places) or "none", ceiling=HOMICIDE_CEILING),
    )
    validate_entry(entry)
    print("manifest:", write_dataset_manifest(entry))
    for f in files:
        print(f"  {f['url']}: {f['bytes'] / 1e6:.1f} MB")
    shutil.rmtree(stage, ignore_errors=True)
    if args.clean_raw:
        shutil.rmtree(src.RAW, ignore_errors=True)
    print(f"done in {time.time() - t0:.0f}s")


NOTES = (
    "Modelled estimates for countries without open house-price data, typically within a factor of two of the "
    "national median price: not observed prices, and the same value for the whole country. `p` = typical home price "
    "= {k} x GNI per person x persons per household; `inc` = typical household income = {share}% of GNI per person x "
    "persons per household. GNI per person is the World Bank's Atlas-method value ({years}); where the World Bank has "
    "none, its GDP per capita is used, then the IMF's (IMF values used for: {imf}); places without any of them have no "
    "price. Persons per household: the UN DESA 2022 survey or census value, else the median of the countries in the "
    "same UN sub-region, else the world median. The factor {k} is the geometric mean of the ratio between the "
    "observed national median price and GNI per household in the US, France, Canada and the UK. `den` = people per "
    "km2 of land (World Bank; where it has none, and for the UK parts: Natural Earth population over area). `saf` = "
    "safety index 0-100 from "
    "the intentional homicide rate per 100,000 people (UNODC, via the World Bank; the latest value of the past years): "
    "100 x (1 - ln(1 + rate) / ln(1 + {ceiling})), 0 from {ceiling} per 100,000. It is a national average that says "
    "nothing about a neighbourhood and counts violent deaths only. The United Kingdom is split in England and Wales "
    "(the area of the detailed UK dataset, which replaces it from zoom 6), Scotland and Northern Ireland, all with "
    "UK-wide income and safety. Sovereign states and territories that Natural Earth maps as countries are included; "
    "disputed areas without an ISO code and Antarctica are not."
)


if __name__ == "__main__":
    main()
