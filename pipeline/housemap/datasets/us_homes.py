"""United States - Zillow Research home values + US Census ACS -> area dataset `us-homes` (polygons, quality "index").

Zillow Research publishes the Zillow Home Value Index (ZHVI: the typical value of mid-tier homes, smoothed and
seasonally adjusted, monthly since 2000) for states, counties and ZIP codes, for all homes, single-family homes,
condos / co-ops and homes with 1-5+ bedrooms, plus the Observed Rent Index (ZORI), as open CSV files. Census tracts
have no ZHVI: they take the American Community Survey (ACS 5-year) owner-estimated median value, rescaled by the ratio
of Zillow's to the ACS value of their county so that every level shares one price level. The ACS also gives income,
tenure, vacancy, year built and population down to tracts. Boundaries are the Census Bureau's cartographic boundary
files (GENZ). Everything is read from open files (the ACS from the bulk summary files on www2.census.gov: the
data API needs a key), so no account or key is involved.

Layers (tile layer id -> geography; zooms are the tile zooms, the web client over-zooms above them)::

    st   states + DC            z2-5    p (+ type, bedroom facets) g1 g5 rent yld inc p2i own vac yb pop den
    co   counties               z5-8    same
    zc   ZIP code areas (ZCTA)  z8-11   same
    tr   census tracts          z11-12  p rent yld inc p2i own vac yb pop den (all homes only)

Run (from `pipeline/`): ``python -m housemap.datasets.us_homes [--clean-raw] [--skip-tiles] [--levels st,co]
[--states 06,36]``.
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import statistics
import time
import zipfile
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd
import requests
import shapely
import shapely.geometry
from housemap.common.areadataset import AreaLayer, area_entry, build_area_dataset, clean_props, sig3
from housemap.common.bounds import coverage, polygon_points
from housemap.common.config import DATA_RAW, DATA_STAGE, USER_AGENT, ensure_dirs
from housemap.common.download import download
from housemap.common.geom import repair_invalid
from housemap.common.manifest import validate_entry, write_dataset_manifest

DATASET_ID = "us-homes"
ZILLOW = "https://files.zillowstatic.com/research/public_csvs"
CENSUS = "https://www2.census.gov"
ACS_URL = CENSUS + "/programs-surveys/acs/summary_file/{year}/table-based-SF/data/5YRData/acsdt5y{year}-{table}.dat"
TIGER_URL = CENSUS + "/geo/tiger/GENZ{year}/shp/cb_{year}_us_{kind}_500k.zip"
SOURCE_URL = "https://www.zillow.com/research/data/"
LICENSE = ("Zillow Research data, used with attribution under Zillow's terms of use (https://www.zillow.com/z/corp/"
           "terms/); US Census Bureau data: public domain (US Government work)")
ATTRIBUTION = ("Home values and rents: Zillow Research (Zillow Home Value Index, Zillow Observed Rent Index), "
               "https://www.zillow.com/research/data/. Census statistics and boundaries: U.S. Census Bureau, American "
               "Community Survey 5-year estimates and cartographic boundary files. Not endorsed by Zillow or the "
               "Census Bureau.")

MIN_HH = 20  # households (or housing units) below which a ratio / median is not published
MIN_TIGER_YEAR = 2020
MAX_STATE_FIPS = "56"  # 50 states + DC; territories (60+) have no Zillow data and a different price level
FACTOR_RANGE = (0.5, 3.0)  # sanity clip of the Zillow / ACS rescaling factor

# facet -> file stem of the ZHVI series: "" all homes, H single-family, A condo / co-op, 1-5 bedrooms (5 = five or more)
ZHVI_STEMS = {"": "uc_sfrcondo", "H": "uc_sfr", "A": "uc_condo",
              **{str(n): f"bdrmcnt_{n}_uc_sfrcondo" for n in range(1, 6)}}
GROWTH_FACETS = ("", "A", "H")  # facets that also publish 1- and 5-year growth
ZHVI_URL = ZILLOW + "/zhvi/{level}_zhvi_{stem}_tier_0.33_0.67_sm_sa_month.csv"
ZORI_URL = ZILLOW + "/zori/{level}_zori_uc_sfrcondomfr_sm_month.csv"
ZILLOW_LEVEL = {"st": "State", "co": "County", "zc": "Zip"}
ZORI_LEVELS = ("co", "zc")  # Zillow has no state-level rent index

# ACS bulk tables -> estimate columns used
ACS_TABLES = {
    "b25077": ("B25077_E001",),  # median value of owner-occupied housing units (USD)
    "b25064": ("B25064_E001",),  # median gross rent (USD per month)
    "b19013": ("B19013_E001",),  # median household income (USD)
    "b01003": ("B01003_E001",),  # total population
    "b25003": ("B25003_E001", "B25003_E002"),  # occupied housing units, owner-occupied
    "b25002": ("B25002_E001", "B25002_E003"),  # housing units, vacant
    "b25035": ("B25035_E001",),  # median year structure built
}
# values the ACS publishes for medians inside the open top class: "$2,000,000+", "$3,500+", "$250,000+"
ACS_TOP = {"B25077_E001": 2_000_001, "B25064_E001": 3_501, "B19013_E001": 250_001}
# ... and inside the open bottom class: "less than $10,000", "less than $100", "$2,500 or less" (not real medians)
ACS_BOTTOM = {"B25077_E001": 9_999, "B25064_E001": 99, "B19013_E001": 2_499}
ZORI_MIN = 250  # USD per month; lower Zillow rents (a few tiny ZIP codes) are not market rents, the ACS value is used
ACS_LEVEL = {"0400000US": "st", "0500000US": "co", "1400000US": "tr", "860Z200US": "zc"}
_MONTH = re.compile(r"\d{4}-\d{2}-\d{2}")

FULL = ("p", "g1", "g5", "rent", "yld", "inc", "p2i", "own", "vac", "yb", "pop", "den")
TRACT = ("p", "rent", "yld", "inc", "p2i", "own", "vac", "yb", "pop", "den")
SPLIT = ("p", "g1", "g5")  # the metrics that carry type facets (the bedroom split is `p` only)
FACETS = ("A", "H", "1", "2", "3", "4", "5")


@dataclass(frozen=True)
class Level:
    id: str
    label: str
    kind: str  # TIGER cartographic boundary file kind
    minzoom: int
    maxzoom: int
    extend: int
    tolerance: float  # coverage-simplify tolerance in degrees (~0.5 px at the layer's finest tile zoom)
    metrics: tuple[str, ...]
    facets: str | tuple[str, ...]


# Zoom plan: see ca_census.py. Tracts start where ZIP codes end; tracts hold all homes only, so a type or bedroom
# choice keeps showing the ZIP layer (the client over-zooms it).
LEVELS = {
    "st": Level("st", "State", "state", 2, 4, 1, 0.004, FULL, FACETS),
    "co": Level("co", "County", "county", 5, 7, 1, 0.0015, FULL, FACETS),
    "zc": Level("zc", "ZIP code area (ZCTA)", "zcta520", 8, 10, 1, 0.0006, FULL, FACETS),
    "tr": Level("tr", "Census tract", "tract", 11, 11, 1, 0.0004, TRACT, "base"),
}


def mkey(metric: str, facet: str = "") -> str:
    return f"{metric}_{facet}" if facet else metric


# --------------------------------------------------------------------------------------------- Zillow
def month_back(months: list[str], n: int) -> str | None:
    """The column `n` months before the last of `months` (ISO dates), if the file has it."""
    t = int(months[-1][:4]) * 12 + int(months[-1][5:7]) - 1 - n
    want = f"{t // 12:04d}-{t % 12 + 1:02d}"
    return next((c for c in months if c.startswith(want)), None)


def read_zillow(path: Path, level: str, state_fips: dict[str, str] | None = None) -> tuple[dict[str, dict], str]:
    """One Zillow Research series file -> ({region id: {"v": latest value, "g1": %, "g5": %, ...}}, latest month).

    Ids: ZIP codes zero-padded to 5 digits, counties by 5-digit FIPS, states by 2-digit FIPS (`state_fips` maps the
    state names of the file). `g1` / `g5` = % change over 12 / 60 months when the file reaches back that far."""
    header = pd.read_csv(path, nrows=0).columns.tolist()
    months = [c for c in header if _MONTH.fullmatch(c)]
    if not months:
        raise ValueError(f"{path.name}: no monthly columns")
    latest = months[-1]
    back = {g: month_back(months, n) for g, n in (("g1", 12), ("g5", 60))}
    info = [c for c in ("RegionName", "State", "City", "CountyName", "StateCodeFIPS", "MunicipalCodeFIPS")
            if c in header]
    df = pd.read_csv(path, usecols=list(dict.fromkeys(info + [latest] + [c for c in back.values() if c])), dtype=str)
    if level == "zc":
        ids = df["RegionName"].str.strip().str.zfill(5)
    elif level == "co":
        ids = df["StateCodeFIPS"].str.zfill(2) + df["MunicipalCodeFIPS"].str.zfill(3)
    else:
        ids = df["RegionName"].map(state_fips or {})
    now = pd.to_numeric(df[latest], errors="coerce").to_numpy(dtype=float)
    past = {g: pd.to_numeric(df[c], errors="coerce").to_numpy(dtype=float) for g, c in back.items() if c}
    city = df["City"].fillna("").tolist() if "City" in df else None
    st = df["State"].fillna("").tolist() if "State" in df else None
    out: dict[str, dict] = {}
    for i, rid in enumerate(ids.tolist()):
        if not isinstance(rid, str) or not now[i] > 0:  # NaN > 0 is False
            continue
        rec = {"v": float(now[i])}
        for g, arr in past.items():
            if arr[i] > 0:
                rec[g] = (now[i] / arr[i] - 1) * 100
        if city and city[i]:
            rec["city"] = city[i]
        if st and st[i]:
            rec["state"] = st[i]
        out[rid] = rec
    return out, latest


# --------------------------------------------------------------------------------------------- ACS
def _num(cell: str) -> float | None:
    """ACS estimates: blank or negative (-666666666 = median not computable) means missing."""
    try:
        v = float(cell)
    except ValueError:
        return None
    return v if v >= 0 else None


def read_acs(path: Path, columns: tuple[str, ...]) -> dict[tuple[str, str], dict[str, float | None]]:
    """{(level, id): {column: estimate}} for states, counties, tracts and ZCTAs of one bulk ACS table file."""
    out: dict[tuple[str, str], dict[str, float | None]] = {}
    with path.open(encoding="utf-8-sig") as fh:
        header = fh.readline().rstrip("\r\n").split("|")
        idx = [header.index(c) for c in columns]
        for line in fh:
            level = ACS_LEVEL.get(line[:9])
            if level is None:
                continue
            cells = line.rstrip("\r\n").split("|")
            gid = cells[0][9:]
            if level != "zc" and gid[:2] > MAX_STATE_FIPS:
                continue
            out[(level, gid)] = {c: _num(cells[i]) for c, i in zip(columns, idx)}
    return out


def read_acs_tables(folder: Path) -> dict[tuple[str, str], dict[str, float | None]]:
    merged: dict[tuple[str, str], dict[str, float | None]] = {}
    for table, columns in ACS_TABLES.items():
        for key, vals in read_acs(folder / f"{table}.dat", columns).items():
            merged.setdefault(key, {}).update(vals)
    return merged


def median_of(rec: dict, col: str) -> tuple[float | None, bool]:
    """(value, top-coded). A median in the open top class counts as that class's lower bound, a floor; one in the
    open bottom class is not a value at all."""
    v = rec.get(col)
    if v is None or v <= ACS_BOTTOM.get(col, -1):
        return None, False
    top = ACS_TOP.get(col)
    if top is not None and v >= top:
        return float(top - 1), True
    return v, False


# --------------------------------------------------------------------------------------------- calibration
@dataclass
class Calibration:
    """Zillow value / ACS value per county, state and country (the fall-back chain for areas without Zillow data)."""
    county: dict[str, float]
    state: dict[str, float]
    national: float

    def factor(self, fips: str) -> float:
        """For a county (5 digits) or a state (2 digits)."""
        f = self.county.get(fips) or self.state.get(fips[:2]) or self.national
        return min(max(f, FACTOR_RANGE[0]), FACTOR_RANGE[1])


def calibrate(zillow_county: dict[str, float], acs_county: dict[str, float], zillow_state: dict[str, float] | None = None,
              acs_state: dict[str, float] | None = None) -> Calibration:
    """Ratios of Zillow to ACS values. A state without its own Zillow value gets the median of its counties' ratios
    (needs three), the country the median of all counties."""
    county = {c: z / acs_county[c] for c, z in zillow_county.items() if acs_county.get(c)}
    by_state: dict[str, list[float]] = {}
    for c, f in county.items():
        by_state.setdefault(c[:2], []).append(f)
    state = {s: z / (acs_state or {})[s] for s, z in (zillow_state or {}).items() if (acs_state or {}).get(s)}
    for s, fs in by_state.items():
        if s not in state and len(fs) >= 3:
            state[s] = statistics.median(fs)
    national = statistics.median(county.values()) if county else 1.0
    return Calibration(county, state, national)


def fmt_density(den: float) -> float | int:
    return round(den) if den >= 10 else round(den, 1) if den >= 1 else float(f"{den:.2g}")


def build_properties(zhvi: dict[str, dict[str, dict[str, dict]]], zori: dict[str, dict[str, dict]],
                     acs: dict[tuple[str, str], dict], land: dict[tuple[str, str], float],
                     zcta_county: dict[str, str]) -> dict[tuple[str, str], dict]:
    """Merge everything into one tile-property dict per (level, id); missing values are simply absent.

    `zhvi[level][facet][id]` / `zori[level][id]` come from `read_zillow`, `acs` from `read_acs_tables`, `land` is km2."""
    props: dict[tuple[str, str], dict] = {}
    for level, by_facet in zhvi.items():
        for facet, series in by_facet.items():
            for rid, s in series.items():
                p = props.setdefault((level, rid), {})
                p[mkey("p", facet)] = sig3(s["v"])
                if facet in GROWTH_FACETS:
                    for g in ("g1", "g5"):
                        if g in s and abs(s[g]) < 500:
                            p[mkey(g, facet)] = round(s[g], 1)

    price = {lvl: {rid: s["v"] for rid, s in zhvi.get(lvl, {}).get("", {}).items()} for lvl in LEVELS}
    rent = {lvl: {rid: s["v"] for rid, s in zori.get(lvl, {}).items() if s["v"] >= ZORI_MIN} for lvl in LEVELS}
    acs_p: dict[str, dict[str, float]] = {lvl: {} for lvl in LEVELS}  # ACS medians that are not top-coded
    acs_r: dict[str, dict[str, float]] = {lvl: {} for lvl in LEVELS}
    for (level, rid), rec in acs.items():
        for table, col in ((acs_p, "B25077_E001"), (acs_r, "B25064_E001")):
            v, top = median_of(rec, col)
            if v and not top:
                table[level][rid] = v
    pcal = calibrate(price["co"], acs_p["co"], price["st"], acs_p["st"])
    rcal = calibrate(rent["co"], acs_r["co"])

    keys = set(props) | set(acs) | {(lvl, rid) for lvl, d in rent.items() for rid in d}
    for level, rid in keys:
        county = {"st": rid, "co": rid, "tr": rid[:5], "zc": zcta_county.get(rid)}[level]
        if county is None:  # a ZCTA outside the 50 states + DC
            props.pop((level, rid), None)
            continue
        rec = acs.get((level, rid), {})
        p = props.setdefault((level, rid), {})
        hh = rec.get("B25003_E001")
        has_hh = hh is not None and hh >= MIN_HH

        price_v = price[level].get(rid)
        if price_v is None:
            v, _ = median_of(rec, "B25077_E001")
            if v:
                price_v = v * pcal.factor(county)
                p["p"] = sig3(price_v)
        rent_v = rent[level].get(rid)
        if rent_v is None:
            v, _ = median_of(rec, "B25064_E001")
            if v:
                rent_v = v * rcal.factor(county)
        if rent_v:
            p["rent"] = sig3(rent_v)
        if price_v and rent_v and 0.5 <= (y := 12 * rent_v / price_v * 100) <= 30:
            p["yld"] = round(y, 2)

        inc, _ = median_of(rec, "B19013_E001")
        if inc and has_hh:
            p["inc"] = sig3(inc)
            if price_v and 0.5 <= price_v / inc <= 100:
                p["p2i"] = round(price_v / inc, 1)
        if has_hh and rec.get("B25003_E002") is not None:
            p["own"] = round(100 * rec["B25003_E002"] / hh, 1)
        units, vacant = rec.get("B25002_E001"), rec.get("B25002_E003")
        if units and units >= MIN_HH and vacant is not None:
            p["vac"] = round(100 * vacant / units, 1)
        yb = rec.get("B25035_E001")
        if yb and has_hh and 1800 <= yb <= 2100:
            p["yb"] = int(yb)
        pop = rec.get("B01003_E001")
        if pop:
            p["pop"] = int(pop)
            area = land.get((level, rid))
            if area and area > 0:
                p["den"] = fmt_density(pop / area)
    return {k: v for k, v in props.items() if v}


# --------------------------------------------------------------------------------------------- boundaries
def pick(a: dict, *names: str):
    """First non-empty attribute among `names` (the 2020 ZCTA file suffixes its fields with 20)."""
    for n in names:
        if a.get(n) not in (None, ""):
            return a[n]
    return None


def read_shapes(zip_path: Path) -> tuple[list[dict], np.ndarray]:
    """Attributes and (lon, lat) geometries of a zipped cartographic boundary shapefile, via DuckDB spatial."""
    with zipfile.ZipFile(zip_path) as zf:
        shp = next(n for n in zf.namelist() if n.lower().endswith(".shp"))
    con = duckdb.connect()
    con.execute("INSTALL spatial")
    con.execute("LOAD spatial")
    src = f"/vsizip/{zip_path.resolve()}/{shp}".replace("'", "''")
    cur = con.execute(f"SELECT * EXCLUDE (geom), ST_AsWKB(geom) AS wkb FROM ST_Read('{src}')")
    cols = [d[0] for d in cur.description][:-1]
    rows = cur.fetchall()
    con.close()
    attrs = [dict(zip(cols, r[:-1])) for r in rows]
    geoms = shapely.from_wkb([bytes(r[-1]) for r in rows])
    return attrs, np.asarray(geoms, dtype=object)


def feature_id(level: str, a: dict) -> str:
    if level == "st":
        return str(a["STATEFP"])
    if level == "zc":
        return str(pick(a, "GEOID20", "ZCTA5CE20", "GEOID", "ZCTA5CE10"))
    return str(a["GEOID"])


def land_km2(a: dict) -> float | None:
    v = pick(a, "ALAND", "ALAND20")
    return float(v) / 1e6 if v else None


def drop_territories(level: str, attrs: list[dict], geoms: np.ndarray) -> tuple[list[dict], np.ndarray]:
    """Keep the 50 states + DC (ZCTAs of the territories are removed later, when no county contains them)."""
    if level == "zc":
        return attrs, geoms
    keep = [i for i, a in enumerate(attrs) if feature_id(level, a)[:2] <= MAX_STATE_FIPS]
    return [attrs[i] for i in keep], geoms[keep]


def assign_counties(zcta_ids: list[str], zcta_geoms: np.ndarray, county_ids: list[str], county_geoms: np.ndarray,
                    max_gap: float = 0.1) -> dict[str, str]:
    """County (FIPS) of every ZCTA: the one containing its representative point, else the nearest one within
    `max_gap` degrees (a point in the sea next to a clipped coastline). ZCTAs of the territories get none."""
    tree = shapely.STRtree(county_geoms)
    pts = shapely.point_on_surface(zcta_geoms)
    hit, county = tree.query(pts, predicate="within")
    out: dict[str, str] = {}
    for i, c in zip(hit.tolist(), county.tolist()):
        out.setdefault(zcta_ids[i], county_ids[c])
    missing = [i for i, z in enumerate(zcta_ids) if z not in out]
    if missing:
        src, near = tree.query_nearest(pts[missing], max_distance=max_gap, all_matches=False)
        for i, c in zip(src.tolist(), near.tolist()):
            out[zcta_ids[missing[i]]] = county_ids[c]
    return out


def simplify_lonlat(geoms: np.ndarray, tolerance: float) -> np.ndarray:
    """Topology-preserving simplification of the whole coverage (shared borders stay shared), 5 decimal places."""
    simple = shapely.coverage_simplify(geoms, tolerance)
    out = shapely.transform(simple, lambda xy: np.round(xy, 5))
    return shapely.orient_polygons(out, exterior_cw=False)


class Names:
    """Display names: states, counties ("Los Angeles County, CA"), ZIP codes ("94110 San Francisco, CA"), tracts."""

    def __init__(self, states: list[dict], counties: list[dict], zip_place: dict[str, str],
                 zcta_county: dict[str, str]):
        self.abbr = {str(a["STATEFP"]): a.get("STUSPS") or "" for a in states}
        self.state = {str(a["STATEFP"]): a["NAME"] for a in states}
        self.county = {}
        for a in counties:
            fips = str(a["GEOID"])
            label = pick(a, "NAMELSAD", "NAME") or fips
            self.county[fips] = f"{label}, {self.abbr.get(fips[:2], '')}".rstrip(", ")
        self.zip_place, self.zcta_county = zip_place, zcta_county

    def of(self, level: str, rid: str, a: dict) -> str:
        if level == "st":
            return self.state.get(rid) or str(a["NAME"])
        if level == "co":
            return self.county.get(rid, rid)
        if level == "zc":
            place = self.zip_place.get(rid) or self.county.get(self.zcta_county.get(rid, ""), "")
            return f"{rid} {place}".strip()
        return f"Tract {a.get('NAME') or rid[5:]}, {self.county.get(rid[:5], rid[:5])}"


def west_of_dateline(geoms: np.ndarray) -> np.ndarray:
    """The Aleutian islands beyond the antimeridian would stretch the coverage box across the whole globe."""
    return shapely.clip_by_rect(geoms, -180.0, -90.0, 0.0, 90.0)


def write_level(level: Level, attrs: list[dict], geoms: np.ndarray, props: dict, names: Names, dst: Path,
                states: set[str] | None = None) -> dict:
    """Write the level's GeoJSONL (features without any metric are dropped) and return simple statistics."""
    ids = [feature_id(level.id, a) for a in attrs]

    def level_props(rid: str) -> dict:  # only the layer's metrics (and their facet variants), as the manifest says
        return {k: v for k, v in props.get((level.id, rid), {}).items() if k.split("_")[0] in level.metrics}

    def in_scope(i: int) -> bool:
        if not level_props(ids[i]):
            return False
        if level.id == "zc":
            county = names.zcta_county.get(ids[i])
            return county is not None and (states is None or county[:2] in states)
        return states is None or ids[i][:2] in states

    keep = [i for i in range(len(attrs)) if in_scope(i)]
    wgs = simplify_lonlat(geoms[keep], level.tolerance) if keep else geoms[:0]
    n_vertices = int(shapely.get_num_coordinates(wgs).sum()) if keep else 0
    cover = coverage(polygon_points(west_of_dateline(wgs))) if keep and level.id == "st" else None
    written = 0
    with dst.open("w") as out:
        for i, g in zip(keep, wgs):
            if g is None or g.is_empty:
                continue
            p = clean_props({"id": ids[i], "nm": names.of(level.id, ids[i], attrs[i]), **level_props(ids[i])})
            out.write(json.dumps({"type": "Feature", "properties": p, "geometry": shapely.geometry.mapping(g)},
                                 separators=(",", ":"), ensure_ascii=False) + "\n")
            written += 1
    return {"features": written, "of": len(attrs), "vertices": n_vertices, "cover": cover}


# --------------------------------------------------------------------------------------------- download
def fetch(url: str, dest: Path) -> Path:
    return download(url, dest, timeout=900)


def newest_year(template: str, years: range | list[int], **fmt) -> int:
    """The first year (newest first) whose URL answers a HEAD request with 200."""
    for y in years:
        r = requests.head(template.format(year=y, **fmt), allow_redirects=True, timeout=60,
                          headers={"User-Agent": USER_AGENT})
        if r.status_code == 200:
            return y
    raise RuntimeError(f"no vintage of {template.format(year='<year>', **fmt)} found")


# what the Census file server answers for a table of a vintage that is not (fully) online yet
NOT_ONLINE = (401, 403, 404)


def acs_folder(raw: Path, year: int) -> Path:
    return raw / f"acs{year}"


def fetch_acs_vintage(year: int, folder: Path) -> str | None:
    """Download every table of one ACS vintage; "<table> (<status>)" for the first one that is not online, else None."""
    for table in ACS_TABLES:
        try:
            fetch(ACS_URL.format(year=year, table=table), folder / f"{table}.dat")
        except requests.HTTPError as e:
            if e.response is None or e.response.status_code not in NOT_ONLINE:
                raise
            return f"{table} ({e.response.status_code})"
    return None


def fetch_acs(raw: Path, years: range | list[int]) -> int:
    """The newest vintage in `years` (newest first) with all its tables downloaded into `acs_folder(raw, year)`.

    The Bureau publishes a vintage table by table, so one table being online says nothing about the others (the 2025
    vintage had B25077 but answered 401 for B25064); a vintage is used only when every table comes down, otherwise the
    previous one is tried. Tables of different vintages are never mixed."""
    for year in years:
        missing = fetch_acs_vintage(year, acs_folder(raw, year))
        if missing is None:
            return year
        print(f"ACS {year}: {missing} is not online, trying the previous vintage", flush=True)
    raise RuntimeError("no ACS 5-year vintage in " + ", ".join(map(str, years)) + " has all of " + ", ".join(ACS_TABLES))


def tiger_file(kind: str, raw: Path, acs_year: int) -> Path:
    """The newest cartographic boundary file of `kind` not newer than the ACS vintage (ZCTAs only exist for 2020)."""
    dest = raw / "tiger" / f"{kind}.zip"
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    year = newest_year(TIGER_URL, range(acs_year, MIN_TIGER_YEAR - 1, -1), kind=kind)
    return fetch(TIGER_URL.format(year=year, kind=kind), dest)


def zillow_file(url: str, raw: Path) -> Path:
    return fetch(url, raw / "zillow" / url.rsplit("/", 1)[1])


# --------------------------------------------------------------------------------------------- sanity
def sanity_report(props: dict, names: Names, levels: list[Level]) -> None:
    """Print the extremes per level and the share of features per metric: a quick check against known places."""
    for lvl in levels:
        for metric, k in (("p", 6), ("rent", 3), ("g1", 3), ("inc", 3)):
            rows = sorted(((v[metric], rid) for (lv, rid), v in props.items() if lv == lvl.id and metric in v),
                          reverse=True)
            if not rows:
                continue

            def label(r: tuple, lv: str = lvl.id) -> str:
                return f"{names.of(lv, r[1], {'NAME': r[1]})} {r[0]:,}"

            print(f"-- {lvl.id} {metric} n={len(rows):,}\n   top: " + "; ".join(label(r) for r in rows[:k])
                  + "\n   bottom: " + "; ".join(label(r) for r in rows[-k:]))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--clean-raw", action="store_true", help="delete the downloaded files when done")
    ap.add_argument("--skip-tiles", action="store_true", help="prepare GeoJSONL layers only")
    ap.add_argument("--levels", default=",".join(LEVELS), help="comma separated subset of: " + ", ".join(LEVELS))
    ap.add_argument("--states", default="", help="only tile these state FIPS codes (comma separated), for quick tests")
    ap.add_argument("--acs-year", type=int, default=0, help="ACS 5-year vintage (default: the newest published)")
    args = ap.parse_args()
    levels = [LEVELS[x] for x in args.levels.split(",")]
    states = set(args.states.split(",")) if args.states else None
    want = {l.id for l in levels}
    ensure_dirs()
    raw, stage = DATA_RAW / DATASET_ID, DATA_STAGE / DATASET_ID
    raw.mkdir(parents=True, exist_ok=True)
    stage.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    acs_year = fetch_acs(raw, [args.acs_year] if args.acs_year else range(date.today().year, 2020, -1))
    print(f"ACS {acs_year - 4}-{acs_year} 5-year estimates", flush=True)
    state_attrs, state_geoms = drop_territories("st", *read_shapes(tiger_file("state", raw, acs_year)))
    county_attrs, county_geoms = drop_territories("co", *read_shapes(tiger_file("county", raw, acs_year)))
    state_fips = {a["NAME"]: str(a["STATEFP"]) for a in state_attrs}
    county_ids = [feature_id("co", a) for a in county_attrs]

    # Zillow: the all-homes state and county values always feed the calibration; ZIP files and the facet series
    # (type, bedrooms) are only read for the levels that are tiled
    zhvi: dict[str, dict[str, dict[str, dict]]] = {}
    zori: dict[str, dict[str, dict]] = {}
    latest = ""
    for lvl in ZILLOW_LEVEL:
        if lvl not in want and lvl not in ("st", "co"):
            continue
        zhvi[lvl] = {}
        for facet, stem in ZHVI_STEMS.items():
            if facet and lvl not in want:
                continue
            url = ZHVI_URL.format(level=ZILLOW_LEVEL[lvl], stem=stem)
            series, month = read_zillow(zillow_file(url, raw), lvl, state_fips)
            zhvi[lvl][facet] = series
            if not facet:
                latest = max(latest, month)
            if args.clean_raw:
                (raw / "zillow" / url.rsplit("/", 1)[1]).unlink(missing_ok=True)
        if lvl in ZORI_LEVELS:
            zori[lvl], _ = read_zillow(zillow_file(ZORI_URL.format(level=ZILLOW_LEVEL[lvl]), raw), lvl)
    print(f"Zillow {latest[:7]}: " + ", ".join(f"{lvl} {len(zhvi[lvl][''])}" for lvl in zhvi), flush=True)

    acs = read_acs_tables(acs_folder(raw, acs_year))
    land: dict[tuple[str, str], float] = {}
    for lvl, attrs in (("st", state_attrs), ("co", county_attrs)):
        land.update({(lvl, feature_id(lvl, a)): land_km2(a) for a in attrs if land_km2(a)})

    zcta_attrs: list[dict] = []
    zcta_geoms = np.array([], dtype=object)
    zcta_county: dict[str, str] = {}
    if "zc" in want:
        zcta_attrs, zcta_geoms = read_shapes(tiger_file("zcta520", raw, acs_year))
        zcta_ids = [feature_id("zc", a) for a in zcta_attrs]
        zcta_county = assign_counties(zcta_ids, zcta_geoms, county_ids, county_geoms)
        land.update({("zc", i): land_km2(a) for i, a in zip(zcta_ids, zcta_attrs) if land_km2(a)})
        print(f"{len(zcta_county):,} of {len(zcta_ids):,} ZIP code areas lie in a county", flush=True)
    else:
        acs = {k: v for k, v in acs.items() if k[0] != "zc"}
    zip_place = {rid: f"{s['city']}, {s['state']}" for rid, s in zhvi.get("zc", {}).get("", {}).items()
                 if s.get("city") and s.get("state")}

    tract_attrs: list[dict] = []
    tract_geoms = np.array([], dtype=object)
    if "tr" in want:
        tract_attrs, tract_geoms = drop_territories("tr", *read_shapes(tiger_file("tract", raw, acs_year)))
        land.update({("tr", feature_id("tr", a)): land_km2(a) for a in tract_attrs if land_km2(a)})
    else:
        acs = {k: v for k, v in acs.items() if k[0] != "tr"}

    props = build_properties(zhvi, zori, acs, land, zcta_county)
    del acs
    names = Names(state_attrs, county_attrs, zip_place, zcta_county)

    sources = {"st": (state_attrs, state_geoms), "co": (county_attrs, county_geoms), "zc": (zcta_attrs, zcta_geoms),
               "tr": (tract_attrs, tract_geoms)}
    layers: list[AreaLayer] = []
    cover: dict | None = None
    rows = 0
    for lvl in levels:
        print(f"[{lvl.id}] {lvl.label}", flush=True)
        attrs, geoms = sources[lvl.id]
        geoms = repair_invalid(geoms, 1e-10)
        path = stage / f"{lvl.id}.geojsonl"
        st = write_level(lvl, attrs, geoms, props, names, path, states)
        print(f"  {st['features']:,}/{st['of']:,} features, {st['vertices']:,} vertices, "
              f"{path.stat().st_size / 1e6:.1f} MB geojsonl", flush=True)
        rows += st["features"]
        if st["cover"]:
            cover = st["cover"]
        layers.append(AreaLayer(lvl.id, lvl.label, path, lvl.minzoom, lvl.maxzoom, lvl.metrics, facets=lvl.facets,
                                extend=lvl.extend, bed_metrics=("p",), facet_metrics=SPLIT))
        sources[lvl.id] = ([], np.array([], dtype=object))
    sanity_report(props, names, levels)
    for l in layers:
        with l.path.open() as fh:
            total = have = 0
            for line in fh:
                total += 1
                have += '"p":' in line
        print(f"-- {l.id}: {total:,} features, {have:,} with p ({have / max(total, 1):.0%})")
    if args.skip_tiles:
        print(f"done (no tiles) in {time.time() - t0:.0f}s")
        return

    files = build_area_dataset(DATASET_ID, layers, title="United States - Zillow home values and Census statistics",
                               attribution="Zillow Research (ZHVI, ZORI); U.S. Census Bureau (ACS, TIGER)")
    if cover is None:  # a partial run without the state level: fall back to the whole country
        cover = {"bounds": [-125.0, 24.3, -66.8, 49.5]}
    entry = area_entry(
        id=DATASET_ID, name="United States - Zillow home values (ZHVI) and Census", country="US", layers=layers,
        files=files, bounds=cover["bounds"], parts=cover.get("parts"), rows=rows, quality="index",
        period=f"Zillow {latest[:7]} (monthly); ACS {acs_year - 4}-{acs_year} 5-year estimates",
        measure="typical home value (Zillow Home Value Index: mid-tier homes, smoothed, seasonally adjusted); census "
                "tracts and areas without a Zillow value: ACS owner-estimated median rescaled to Zillow's county level",
        facets={"types": ["A", "H"], "beds": [1, 2, 3, 4, 5], "cross": False},
        source={"name": "Zillow Research; U.S. Census Bureau", "url": SOURCE_URL, "license": LICENSE,
                "attribution": ATTRIBUTION},
        notes=NOTES.format(acs=f"{acs_year - 4}-{acs_year}", month=latest[:7]),
    )
    validate_entry(entry)
    print("manifest:", write_dataset_manifest(entry))
    for f in files:
        print(f"  {f['url']}: {f['bytes'] / 1e6:.1f} MB")
    shutil.rmtree(stage, ignore_errors=True)
    if args.clean_raw:
        shutil.rmtree(raw, ignore_errors=True)
    print(f"done in {time.time() - t0:.0f}s")


NOTES = (
    "`p` = Zillow Home Value Index of {month}: the typical value of mid-tier homes (35th-65th percentile), smoothed "
    "and seasonally adjusted, an estimate rather than a set of sale prices. All homes = single-family houses, condos "
    "and co-ops; `H` = single-family homes only; `A` = condos and co-ops; bedroom splits 1-5 (5 = five or more) cannot "
    "be combined with a type. Detached, semi-detached and terraced fall back to `H`. States, counties and ZIP codes "
    "use Zillow's value where Zillow publishes one; counties and ZIP codes without it (small rural areas) and every "
    "census tract use the ACS {acs} owner-estimated median value multiplied by the ratio of Zillow's to the ACS value "
    "of their county (state, then country, when the county has none; ratio limited to 0.5-3), so that tracts and ZIP "
    "codes share one price level; a tract whose ACS median is in the open top class ($2M+) shows that floor times the "
    "ratio, and an ACS median in the open bottom class (value under $10,000, rent under $100, income $2,500 or less) "
    "is not a value and is omitted. Tracts carry all homes only: a type or bedroom choice keeps the ZIP layer on "
    "screen. Connecticut's counties "
    "were replaced by planning regions in the Census data, so those regions have no Zillow county value and use the ACS "
    "value times the state ratio. `g1` / `g5` = % "
    "change of the index over 12 / 60 months (all homes, `H`, `A`). `rent` = Zillow Observed Rent Index (all homes "
    "and apartments, smoothed) for counties and ZIP codes, otherwise the ACS median gross rent rescaled the same way "
    "(also where Zillow's rent is below $250 a month, which is not a market rent); no type or bedroom split. `yld` = 12 x rent / price (gross yield). `inc`, `own`, `vac`, `yb` and `pop` are ACS "
    "{acs} estimates: median household income, share of occupied homes that are owner-occupied, share of all housing "
    "units that are vacant (incl. seasonal and second homes), median year built, population; `den` = people per km2 "
    "of land; `p2i` = price / median household income. Values with fewer than 20 households are omitted. Covers the "
    "50 states and DC (not the territories)."
)


if __name__ == "__main__":
    main()
