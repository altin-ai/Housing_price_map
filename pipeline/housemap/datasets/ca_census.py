"""Canada - Statistics Canada 2021 Census of Population -> area dataset `ca-census` (polygons, quality "survey").

Census values (owner-estimated dwelling value, income, tenure, population) come from the full-table CSVs on
www150.statcan.gc.ca, the 2021 cartographic boundaries from the geo.statcan.gc.ca ArcGIS REST service. Both hosts
are open; the Census Profile (CT / DA level dwelling values) lives on www12.statcan.gc.ca behind a bot challenge and
is not used, so `p`, `rent` and `own` stop at the census-subdivision (CSD >= 5,000 people) / CMA level while
income, population and density go down to census tracts (CT) and dissemination areas (DA).

Layers (tile layer id -> source geography; zooms are the tile zooms, the web client over-zooms above them)::

    pr    provinces / territories              z2-6    p (+ facets) n rent inc p2i own vac pop den
    cma   census metropolitan areas / CAs      z5-10   p (+ facets) n rent inc p2i own vac pop den
    csd   census subdivisions                  z6-10   p (+ facets, CSD >= 5,000 people) n inc p2i own vac pop den
    csdp  priced CSDs again (finer boundaries) z11-12  p (+ facets) n p2i own
    ct    census tracts                        z9-11   inc vac pop den
    da    dissemination areas (<= 1,000 km2)   z11-12  vac pop den

Run (from `pipeline/`): ``python -m housemap.datasets.ca_census [--clean-raw] [--skip-tiles] [--levels pr,cma]``.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import pickle
import re
import shutil
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import requests
import shapely
from pyproj import Transformer

from housemap.common.areadataset import AreaLayer, area_entry, build_area_dataset, clean_props, sig3
from housemap.common.bounds import coverage, polygon_points
from housemap.common.config import DATA_RAW, DATA_STAGE, USER_AGENT, ensure_dirs
from housemap.common.download import download
from housemap.common.fx import fetch_fx, rate
from housemap.common.manifest import validate_entry, write_dataset_manifest

DATASET_ID = "ca-census"
CSV_ZIP = "https://www150.statcan.gc.ca/n1/tbl/csv/{pid}-eng.zip"
GEO_SERVICE = "https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer"
SOURCE_URL = "https://www150.statcan.gc.ca/n1/en/catalogue/98-10-0257-01"
LICENSE = "Statistics Canada Open Licence (census tables); Open Government Licence - Canada (boundaries)"
ATTRIBUTION = ("Adapted from Statistics Canada, 2021 Census of Population (tables 98-10-0014, -0015, -0057, -0058, "
               "-0239, -0240, -0253, -0256, -0257), used under the Statistics Canada Open Licence "
               "(https://www.statcan.gc.ca/en/terms-conditions/open-licence), and from Statistics Canada, 2021 "
               "Cartographic Boundary Files, used under the Open Government Licence - Canada "
               "(https://open.canada.ca/en/open-government-licence-canada). This does not constitute an endorsement "
               "by Statistics Canada of this product.")

# census tables: product id -> what we take from it
TABLES = {
    "98100015": "population / dwellings / land area: PR, CD, CSD, DA",
    "98100014": "population / dwellings / land area: CMA, CA, CT",
    "98100057": "household income: PR, CD, CSD",
    "98100058": "household income: CMA, CA, CT",
    "98100257": "owner-estimated dwelling value by structure and bedrooms: PR, CSD >= 5,000 people",
    "98100256": "owner-estimated dwelling value by structure and bedrooms: CMA, CA",
    "98100253": "shelter cost by tenure: PR, CMA, CA",
    "98100240": "tenure by structure: PR, CD, CSD",
    "98100239": "tenure by structure: CMA, CA",
}

MIN_N = 20  # households (or dwellings) below which a ratio / median is not published
# larger (remote, mostly northern) DAs would add ~200k solid tiles; the CSD layer covers them up to z10
DA_MAX_KM2 = 1000.0
CANADA = {"2021A000011124": ("ca", "1")}

DGUID_LEVELS = {"A0002": "pr", "A0003": "cd", "A0005": "csd", "S0503": "cma", "S0504": "cma", "S0507": "ct",
                "S0512": "da"}
PROVINCE_ABBR = {"10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC", "35": "ON", "46": "MB", "47": "SK",
                 "48": "AB", "59": "BC", "60": "YT", "61": "NT", "62": "NU"}

# value (owner-estimated) classes of tables 98-10-0256 / -0257: label -> (lower, upper) in CAD, open top class = None
VALUE_BINS = (
    ("Less than $100,000", 0, 100_000),
    ("$100,000 to $149,999", 100_000, 150_000),
    ("$150,000 to $199,999", 150_000, 200_000),
    ("$200,000 to $249,999", 200_000, 250_000),
    ("$250,000 to $299,999", 250_000, 300_000),
    ("$300,000 to $349,999", 300_000, 350_000),
    ("$350,000 to $399,999", 350_000, 400_000),
    ("$400,000 to $499,999", 400_000, 500_000),
    ("$500,000 to $599,999", 500_000, 600_000),
    ("$600,000 to $749,000", 600_000, 750_000),
    ("$750,000 to $999,999", 750_000, 1_000_000),
    ("$1,000,000 to $1,499,999", 1_000_000, 1_500_000),
    ("$1,500,000 or more", 1_500_000, None),
)
# Exponent fitted on 12.9k published medians (all geographies, types, bedroom groups): bias +0.5 % (linear +4.4 %),
# median absolute error 2.0 % (linear 4.6 %), 90th percentile 7.4 % (linear 10.6 %).
BIN_SHAPE = 2.0
VALUE_TOTAL = "Total - Value (owner-estimated) of dwelling"
VALUE_MEDIAN = "Median value of dwelling $"
STRUCT_KEYS = {
    "Total - Structural type of dwelling": "tot", "Single-detached house": "D", "Semi-detached house": "S",
    "Row house": "T", "Apartment in a building that has five or more storeys": "a5",
    "Apartment in a building that has fewer than five storeys": "a4", "Apartment or flat in a duplex": "dup",
    "Other attached dwelling": "oa", "Other single-attached house": "osa", "Movable dwelling": "mov",
}
# facet type -> census structure columns it sums; single columns use the published median, sums are interpolated
FACET_PARTS = {"": ("tot",), "D": ("D",), "S": ("S",), "T": ("T",), "H": ("D", "S", "T"), "A": ("a5", "a4", "dup")}
BED_LABELS = {"Total - Number of bedrooms": "", "No bedrooms": "0", "1 bedroom": "1", "2 bedrooms": "2",
              "3 bedrooms": "3", "4 or more bedrooms": "4"}
HH_TOTAL_INCOME = "Total \u2013 Household type including census family structure"


@dataclass(frozen=True)
class Level:
    id: str
    label: str
    service: int  # layer id in the boundary MapServer
    uid: str
    fields: tuple[str, ...]
    minzoom: int
    maxzoom: int
    extend: int
    tolerance: float  # coverage-simplify tolerance in metres (EPSG:3347), ~0.5 px at the layer's finest tile zoom
    page: int
    metrics: tuple[str, ...]
    facets: str
    generalize: float = 0.0  # server-side maxAllowableOffset (m) for layers whose raw geometry is huge
    where: str = "1=1"
    src: str = ""  # census geography the layer is made of, when it differs from the layer id


# Zoom plan. The web client draws a band from `minzoom` to `maxzoom + extend` (tile zooms), coarse to fine by band
# minzoom, and over-zooms only the *last* band of a metric (the one reaching the highest tile zoom; ties go to the
# coarser band). Hence ct must outlast csd for `inc`, da must outlast ct for pop/den/vac, and csdp (price only: it
# carries none of the metrics of ct / da, so it never hides them) must outlast csd for `p`.
_ALL = ("p", "n", "rent", "inc", "p2i", "own", "vac", "pop", "den")
LEVELS = {l.id: l for l in (
    Level("pr", "Province / territory", 0, "PRUID", ("PRUID", "PRENAME"), 2, 5, 1, 750.0, 2, _ALL, "all", 150.0),
    Level("cma", "Census metropolitan area / agglomeration", 6, "CMAUID", ("CMAUID", "CMANAME", "PRUID"), 5, 8, 2,
          40.0, 20, _ALL, "all", 20.0),
    Level("csd", "Census subdivision (municipality)", 9, "CSDUID", ("CSDUID", "CSDNAME", "PRUID"), 6, 9, 1, 30.0, 150,
          ("p", "n", "inc", "p2i", "own", "vac", "pop", "den"), "all", 20.0),
    # the priced CSDs again, with finer boundaries, so that `p` stays on the map above z10 (CT / DA carry no price)
    Level("csdp", "Census subdivision with prices (detail)", 9, "CSDUID", ("CSDUID", "CSDNAME", "PRUID"), 11, 11, 1,
          3.0, 100, ("p", "n", "p2i", "own"), "all", 3.0, src="csd"),
    Level("ct", "Census tract", 11, "CTUID", ("CTUID", "CTNAME", "PRUID"), 9, 10, 1, 8.0, 400,
          ("inc", "vac", "pop", "den"), "base", 4.0),
    Level("da", "Dissemination area", 12, "DAUID", ("DAUID", "LANDAREA", "PRUID"), 11, 11, 1, 5.0, 1000,
          ("vac", "pop", "den"), "base", 0.0, f"LANDAREA<={DA_MAX_KM2:g}"),
)}

_WGS84 = Transformer.from_crs(3347, 4326, always_xy=True)


# --------------------------------------------------------------------------------------------- parsing helpers
def split_dguid(dguid: str) -> tuple[str, str] | None:
    """'2021S05075350302.01' -> ('ct', '5350302.01'); Canada -> ('ca', '1'); anything else -> None."""
    if dguid in CANADA:
        return CANADA[dguid]
    level = DGUID_LEVELS.get(dguid[4:9])
    return (level, dguid[9:]) if level else None


def num(text: str) -> float | None:
    """Census cell -> float; empty cells (symbols x, F, .. are in the next column) -> None."""
    text = text.strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def col(header: list[str], *parts: str) -> int:
    """Index of the first header cell containing every fragment in `parts`."""
    for i, h in enumerate(header):
        if all(p in h for p in parts):
            return i
    raise KeyError(f"no column with {parts} in {header[:12]}")


def iter_rows(path: Path, pid: str, needles: tuple[bytes, ...] = ()):
    """Yield the header, then the parsed rows whose raw line contains every needle (cheap pre-filter for GB CSVs)."""
    with zipfile.ZipFile(path) as zf, zf.open(f"{pid}.csv") as raw:
        fh = io.BufferedReader(raw, 1 << 20)
        yield next(csv.reader([fh.readline().decode("utf-8-sig")]))
        for line in fh:
            if line.strip() and all(n in line for n in needles):
                yield next(csv.reader([line.decode("utf-8")]))


def median_from_bins(counts: list[float], min_n: float = MIN_N) -> float | None:
    """Median interpolated inside the value class holding the half-way household; None if it is in the open top
    class or the base is too small.

    Homes are right-skewed inside a class, so the position is `fraction ** BIN_SHAPE` rather than linear (linear
    overshoots the published medians by 4.4 % on average)."""
    total = sum(counts)
    if total < min_n:
        return None
    half, cum = total / 2, 0.0
    for (_, lo, hi), c in zip(VALUE_BINS, counts):
        if c and cum + c >= half:
            return None if hi is None else lo + ((half - cum) / c) ** BIN_SHAPE * (hi - lo)
        cum += c
    return None


def facet_cell(vals: dict[str, dict[str, float | None]], parts: tuple[str, ...]) -> tuple[int, float | None]:
    """(households, median CAD) for the structure columns `parts` of one geography x bedroom group.

    One column -> the published median; several (houses, apartments) -> interpolated from the summed classes."""
    n = int(sum((vals.get(VALUE_TOTAL, {}).get(s) or 0) for s in parts))
    if len(parts) == 1:
        published = vals.get(VALUE_MEDIAN, {}).get(parts[0])
        if published:
            return n, published
    counts = [sum((vals.get(label, {}).get(s) or 0) for s in parts) for label, _, _ in VALUE_BINS]
    return n, median_from_bins(counts)


def value_props(rec: dict, cad_per_usd: float) -> tuple[dict, float | None]:
    """Facet properties `p`/`n` (`p_D2`, `n_A`, ...) in USD for one geography; also returns the base median in CAD."""
    props: dict = {}
    base = None
    for bed, vals in rec["beds"].items():
        for ftype, parts in FACET_PARTS.items():
            n, med = facet_cell(vals, parts)
            if n < MIN_N or med is None:
                continue
            code = f"_{ftype}{bed}" if ftype + bed else ""
            props["p" + code] = sig3(med / cad_per_usd)
            props["n" + code] = n
            if not code:
                base = med
    return props, base


# --------------------------------------------------------------------------------------------- table readers
def read_value_table(path: Path, pid: str, levels: set[str], condo: bool) -> dict:
    """{(level, uid): {"nm": GEO, "beds": {bed: {value class: {structure: households}}}}}, all ages / mortgages."""
    needles = [b",Total - Age of primary household maintainer,Total - Presence of mortgage payments,",
               b",Number of private households,"]
    if condo:
        needles.append(b",Total - Condominium status,")
    it = iter_rows(path, pid, tuple(needles))
    header = next(it)
    i_bed = col(header, "Number of bedrooms")
    i_val = col(header, "Value (owner-estimated) of dwelling (16)")
    structs = {i: STRUCT_KEYS[re.sub(r"\[\d+\]$", "", h.split(":", 1)[1])]
               for i, h in enumerate(header) if h.startswith("Structural type of dwelling (10):")}
    out: dict = {}
    for row in it:
        key = split_dguid(row[2])
        bed = BED_LABELS.get(row[i_bed])
        if key is None or key[0] not in levels or bed is None:
            continue
        rec = out.setdefault(key, {"nm": row[1], "beds": {}})
        cell = rec["beds"].setdefault(bed, {}).setdefault(row[i_val], {})
        for i, s in structs.items():
            cell[s] = num(row[i])
    return out


def read_income_table(path: Path, pid: str, levels: set[str]) -> dict:
    """{(level, uid): {"inc": median household total income 2020 (CAD), "hh": households}}."""
    needle = f",Total - Households by household size,{HH_TOTAL_INCOME},".encode()
    it = iter_rows(path, pid, (needle,))
    header = next(it)
    i_inc = col(header, "Median household total income (2020)")
    i_hh = col(header, "Number of households (2021)")
    out = {}
    for row in it:
        key = split_dguid(row[2])
        if key and key[0] in levels:
            out[key] = {"inc": num(row[i_inc]), "hh": num(row[i_hh])}
    return out


def read_pop_table(path: Path, pid: str, levels: set[str]) -> dict:
    """{(level, uid): {"pop", "dw" (private dwellings), "occ" (usual residents), "area" km2, "den"}}."""
    it = iter_rows(path, pid)
    header = next(it)
    idx = {"pop": col(header, "Population, 2021"), "dw": col(header, "Total private dwellings, 2021"),
           "occ": col(header, "occupied by usual residents"), "area": col(header, "Land area"),
           "den": col(header, "density")}
    out = {}
    for row in it:
        key = split_dguid(row[2])
        if key and key[0] in levels:
            out[key] = {k: num(row[i]) for k, i in idx.items()}
    return out


def read_tenure_table(path: Path, pid: str, needle: bytes, levels: set[str]) -> dict:
    """{(level, uid): {"own": owner households, "all": private households}} (tables 98-10-0239 / -0240)."""
    it = iter_rows(path, pid, (needle,))
    header = next(it)
    i_all, i_own = col(header, "Total - Tenure"), col(header, "Tenure (4):Owner")
    out = {}
    for row in it:
        key = split_dguid(row[2])
        if key and key[0] in levels:
            out[key] = {"own": num(row[i_own]), "all": num(row[i_all])}
    return out


def read_rent_table(path: Path, pid: str, levels: set[str]) -> dict:
    """{(level, uid): median monthly shelter cost of renter households (CAD)} from table 98-10-0253."""
    needle = (b",Total - Shelter-cost-to-income ratio,Total - Household type including census family structure,"
              b"Number of private households,Total - Total income of household,Median shelter cost,")
    it = iter_rows(path, pid, (needle,))
    header = next(it)
    i_rent = col(header, "(7):Renter")
    out = {}
    for row in it:
        key = split_dguid(row[2])
        if key and key[0] in levels and num(row[i_rent]):
            out[key] = num(row[i_rent])
    return out


# --------------------------------------------------------------------------------------------- properties
def build_properties(tables: dict, cad_per_usd: float) -> dict[tuple[str, str], dict]:
    """Merge every table into one property dict per (level, uid); missing values are simply absent."""
    props: dict[tuple[str, str], dict] = {}
    base_cad: dict[tuple[str, str], float] = {}
    for key, rec in tables["values"].items():
        p, base = value_props(rec, cad_per_usd)
        if p:
            props.setdefault(key, {}).update(p)
        if base:
            base_cad[key] = base
    for key, rec in tables["income"].items():
        if rec["inc"] and (rec["hh"] or 0) >= MIN_N:
            props.setdefault(key, {})["inc"] = sig3(rec["inc"] / cad_per_usd)
            if key in base_cad:
                props[key]["p2i"] = round(base_cad[key] / rec["inc"], 1)
    for key, rent in tables["rent"].items():
        props.setdefault(key, {})["rent"] = sig3(rent / cad_per_usd)
    for key, rec in tables["tenure"].items():
        if rec["all"] and rec["all"] >= MIN_N and rec["own"] is not None:
            props.setdefault(key, {})["own"] = round(100 * rec["own"] / rec["all"], 1)
    for key, rec in tables["pop"].items():
        p = props.setdefault(key, {})
        if rec["pop"]:  # an empty area has no population / density to map
            p["pop"] = int(rec["pop"])
        den = rec["den"]
        if (not den or den < 1) and rec["pop"] and rec["area"]:  # the published figure has one decimal only
            den = rec["pop"] / rec["area"]
        if den:
            p["den"] = round(den) if den >= 10 else round(den, 1) if den >= 1 else float(f"{den:.2g}")
        if rec["dw"] and rec["dw"] >= MIN_N and rec["occ"] is not None:
            p["vac"] = round(100 * (rec["dw"] - rec["occ"]) / rec["dw"], 1)
    return props


# --------------------------------------------------------------------------------------------- boundaries
def _get_json(session: requests.Session, url: str, params: dict, tries: int = 5) -> bytes:
    for attempt in range(tries):
        try:
            r = session.get(url, params=params, timeout=300)
            r.raise_for_status()
            if b'"error"' in r.content[:200]:
                raise RuntimeError(r.content[:200].decode("utf-8", "replace"))
            return r.content
        except Exception:  # noqa: BLE001 - retry transient gateway / timeout errors
            if attempt == tries - 1:
                raise
            time.sleep(3 * 2**attempt)
    raise AssertionError("unreachable")


def fetch_level(level: Level, raw: Path, uids: list[str] | None = None, workers: int = 3, log=print) -> list[Path]:
    """Download one boundary level (EPSG:3347, metres) page by page into `raw/geo/*.json.gz`; resumable.

    With `uids` only those features are requested (batches of `level.page` ids)."""
    dest = raw / "geo"
    dest.mkdir(parents=True, exist_ok=True)
    url = f"{GEO_SERVICE}/{level.service}/query"
    session = requests.Session()
    session.headers["User-Agent"] = USER_AGENT
    tag = hashlib.md5(f"{level.where}|{level.generalize}|{level.fields}".encode()).hexdigest()[:6]
    if uids is None:
        count = json.loads(_get_json(session, url, {"where": level.where, "returnCountOnly": "true",
                                                    "f": "json"}))["count"]
        specs = [(f"{level.id}_{tag}_{off:06d}", level.where, off) for off in range(0, count, level.page)]
    else:
        count = len(uids)
        specs = []
        for i in range(0, count, level.page):
            where = f"{level.uid} IN (" + ",".join(f"'{u}'" for u in uids[i:i + level.page]) + ")"
            specs.append((f"{level.id}_{tag}_{hashlib.md5(where.encode()).hexdigest()[:10]}", where, 0))

    def page(spec: tuple[str, str, int]) -> Path:
        name, where, offset = spec
        path = dest / f"{name}.json.gz"
        if not path.exists():
            params = {"where": where, "outFields": ",".join(level.fields), "outSR": 3347, "geometryPrecision": 1,
                      "orderByFields": "OBJECTID", "resultOffset": offset, "resultRecordCount": level.page,
                      "f": "geojson"}
            if level.generalize:
                params["maxAllowableOffset"] = level.generalize
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(gzip.compress(_get_json(session, url, params), 3))
            tmp.replace(path)
        return path

    log(f"  {level.id}: {count:,} features in {len(specs)} pages")
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(page, specs))


def repair_geometry(g: shapely.Geometry, min_area: float = 1.0) -> shapely.Geometry:
    """Valid polygonal geometry without collapsed parts/holes (< `min_area` m2): server-side generalisation can leave
    self-intersections and zero-area rings, which break the coverage simplifier."""
    if not g.is_valid:
        g = shapely.make_valid(g)
    polys, stack = [], [g]
    while stack:
        x = stack.pop()
        if x.geom_type == "Polygon":
            if x.area >= min_area:
                holes = [r for r in x.interiors if shapely.Polygon(r).area >= min_area]
                polys.append(x if len(holes) == len(x.interiors) else shapely.Polygon(x.exterior, holes))
        elif hasattr(x, "geoms"):
            stack.extend(x.geoms)
    return polys[0] if len(polys) == 1 else shapely.MultiPolygon(polys)


def load_level(pages: list[Path]) -> tuple[list[dict], np.ndarray]:
    """Parse cached pages -> (attribute dicts, repaired geometry array in metres)."""
    attrs, geoms = [], []
    for page in pages:
        for feat in json.loads(gzip.decompress(page.read_bytes()))["features"]:
            attrs.append(feat["properties"])
            geoms.append(repair_geometry(shapely.geometry.shape(feat["geometry"])))
    return attrs, np.array(geoms, dtype=object)


def dissolve_duplicates(attrs: list[dict], geoms: np.ndarray, uid_field: str) -> tuple[list[dict], np.ndarray]:
    """Features split by province (e.g. Ottawa - Gatineau) share a UID: union them."""
    groups: dict[str, list[int]] = {}
    for i, a in enumerate(attrs):
        groups.setdefault(str(a[uid_field]), []).append(i)
    if all(len(ix) == 1 for ix in groups.values()):
        return attrs, geoms
    out_attrs, out_geoms = [], []
    for ix in groups.values():
        out_attrs.append(attrs[ix[0]])
        out_geoms.append(geoms[ix[0]] if len(ix) == 1 else shapely.union_all(geoms[ix]))
    return out_attrs, np.array(out_geoms, dtype=object)


def simplify_to_wgs84(geoms: np.ndarray, tolerance: float) -> np.ndarray:
    """Topology-preserving simplification of the whole coverage (shared borders stay shared), then lon/lat 5 dp."""
    simple = shapely.coverage_simplify(geoms, tolerance)

    def project(xy: np.ndarray) -> np.ndarray:
        lon, lat = _WGS84.transform(xy[:, 0], xy[:, 1])
        return np.column_stack((np.round(lon, 5), np.round(lat, 5)))

    out = shapely.transform(simple, project)
    return shapely.orient_polygons(out, exterior_cw=False)


def feature_name(level: str, a: dict, cma_names: dict[str, str]) -> str:
    if level == "pr":
        return a["PRENAME"].split(" / ")[0]
    if level == "cma":
        # "Campbellton (New Brunswick part / partie du Nouveau-Brunswick)"
        return re.sub(r" \([^()]* part / partie [^()]*\)$", "", a["CMANAME"])
    if level == "csd":
        return f"{a['CSDNAME']}, {PROVINCE_ABBR.get(str(a['PRUID']), '')}".rstrip(", ")
    if level == "ct":
        return f"{cma_names.get(str(a['CTUID'])[:3], '')} CT {a['CTNAME']}".strip()
    return f"DA {a['DAUID']}"


def write_level(level: Level, attrs: list[dict], geoms: np.ndarray, props: dict, cma_names: dict[str, str],
                dst: Path) -> dict:
    """Write the level's GeoJSONL (features without any metric are dropped) and return simple statistics."""
    src = level.src or level.id

    def level_props(uid: str) -> dict:  # only the layer's metrics (and their facet variants), as the manifest promises
        return {k: v for k, v in props.get((src, uid), {}).items() if k.split("_")[0] in level.metrics}

    keep = []
    for i, a in enumerate(attrs):
        if level.id == "da" and (a.get("LANDAREA") or 0) > DA_MAX_KM2:
            continue
        if level_props(str(a[level.uid])):
            keep.append(i)
    wgs = simplify_to_wgs84(geoms, level.tolerance)
    n_vertices = shapely.get_num_coordinates(wgs[keep]).sum() if keep else 0
    cover = coverage(polygon_points(wgs[keep])) if keep and level.id == "pr" else None  # the country's outline
    with dst.open("w") as out:
        for i in keep:
            a, g = attrs[i], wgs[i]
            if g is None or g.is_empty:
                continue
            uid = str(a[level.uid])
            p = clean_props({"id": uid, "nm": feature_name(src, a, cma_names), **level_props(uid)})
            out.write(json.dumps({"type": "Feature", "properties": p, "geometry": shapely.geometry.mapping(g)},
                                 separators=(",", ":"), ensure_ascii=False) + "\n")
    return {"features": len(keep), "of": len(attrs), "vertices": int(n_vertices), "cover": cover}


# --------------------------------------------------------------------------------------------- build
def read_tables(raw: Path) -> dict:
    """Stream the census CSV zips (GB-sized: only the matching lines are parsed); each result is cached as a pickle."""
    wide = set(LEVELS) | {"ca"}
    z = lambda pid: raw / f"{pid}-eng.zip"  # noqa: E731
    tenure240 = (b",Total - Household size,Total - Number of bedrooms,Number of private households,"
                 b"Total - Structural type of dwelling,")
    tenure239 = (b",Total - Condominium status,Total - Number of bedrooms,Total - Household size,"
                 b"Number of private households,Total - Structural type of dwelling,")
    jobs = {
        "values": [(read_value_table, "98100257", wide, False), (read_value_table, "98100256", wide, True)],
        "income": [(read_income_table, "98100057", wide), (read_income_table, "98100058", wide)],
        "pop": [(read_pop_table, "98100015", wide), (read_pop_table, "98100014", wide)],
        "tenure": [(read_tenure_table, "98100240", tenure240, wide), (read_tenure_table, "98100239", tenure239, wide)],
        "rent": [(read_rent_table, "98100253", wide)],
    }
    cache = raw / "parsed"
    cache.mkdir(exist_ok=True)
    tables: dict = {}
    for name, parts in jobs.items():
        path = cache / f"{name}.pkl"
        if not path.exists():
            merged: dict = {}
            for fn, pid, *args in parts:
                print(f"  reading {pid} ({name}) ...", flush=True)
                merged.update(fn(z(pid), pid, *args))
            path.write_bytes(pickle.dumps(merged))
        tables[name] = pickle.loads(path.read_bytes())
    return tables


def priced_csd_uids(props: dict) -> list[str]:
    """CSDs with a median dwelling value (the `csdp` layer)."""
    return sorted(uid for (lvl, uid), p in props.items() if lvl == "csd" and "p" in p)


def sanity_report(props: dict, tables: dict, cad_per_usd: float, names: dict[str, dict[str, str]]) -> None:
    """Print the national figures, extremes per level and the share of features with a price."""
    ca = ("ca", "1")
    nat = props.get(ca, {})
    base = tables["values"].get(ca, {}).get("beds", {}).get("", {})
    print("-- sanity: Canada 2021 -> "
          f"median dwelling value CAD {base.get(VALUE_MEDIAN, {}).get('tot')}, average CAD "
          f"{base.get('Average value of dwellings $', {}).get('tot')}, renter shelter cost CAD "
          f"{tables['rent'].get(ca)}, median household income CAD {tables['income'].get(ca, {}).get('inc')}, "
          f"owners {nat.get('own')} %")
    for lvl, metric, k in (("csd", "p", 8), ("cma", "p", 6), ("csd", "inc", 5), ("ct", "inc", 8), ("da", "den", 5)):
        rows = [(p[metric], uid) for (l, uid), p in props.items() if l == lvl and metric in p and uid in names[lvl]]
        if not rows:
            continue
        rows.sort(reverse=True)
        fmt = lambda r: f"{names.get(lvl, {}).get(r[1], r[1])} {r[0]:,}"  # noqa: E731
        print(f"-- {lvl} {metric} (USD @ {cad_per_usd:.3f} CAD/USD) n={len(rows)}\n   top: "
              + "; ".join(fmt(r) for r in rows[:k]) + "\n   bottom: " + "; ".join(fmt(r) for r in rows[-k:]))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--clean-raw", action="store_true", help="delete downloaded census CSVs / boundary pages when done")
    ap.add_argument("--skip-tiles", action="store_true", help="prepare GeoJSONL layers only")
    ap.add_argument("--levels", default=",".join(LEVELS), help="comma separated subset of: " + ", ".join(LEVELS))
    args = ap.parse_args()
    levels = [LEVELS[x] for x in args.levels.split(",")]
    ensure_dirs()
    raw, stage = DATA_RAW / DATASET_ID, DATA_STAGE / DATASET_ID
    raw.mkdir(parents=True, exist_ok=True)
    stage.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    fx = fetch_fx()
    cad_per_usd = rate(fx, "CAD")
    print(f"FX {fx['date']}: 1 USD = {cad_per_usd:.4f} CAD")
    for pid in TABLES:
        download(CSV_ZIP.format(pid=pid), raw / f"{pid}-eng.zip", timeout=600)
    tables = read_tables(raw)
    props = build_properties(tables, cad_per_usd)

    cma_names: dict[str, str] = {}
    layers: list[AreaLayer] = []
    names: dict[str, dict[str, str]] = {}
    cover: dict | None = None
    rows = 0
    for lvl in sorted(levels, key=lambda l: (l.id != "cma", l.minzoom)):  # CMA first: CT names need it
        print(f"[{lvl.id}] {lvl.label}", flush=True)
        uids = priced_csd_uids(props) if lvl.id == "csdp" else None
        attrs, geoms = load_level(fetch_level(lvl, raw, uids))
        attrs, geoms = dissolve_duplicates(attrs, geoms, lvl.uid)
        if lvl.id == "cma":
            cma_names = {str(a["CMAUID"]): a["CMANAME"] for a in attrs}
        names[lvl.id] = {str(a[lvl.uid]): feature_name(lvl.src or lvl.id, a, cma_names) for a in attrs}
        path = stage / f"{lvl.id}.geojsonl"
        st = write_level(lvl, attrs, geoms, props, cma_names, path)
        print(f"  {st['features']:,}/{st['of']:,} features, {st['vertices']:,} vertices, "
              f"{path.stat().st_size / 1e6:.1f} MB geojsonl", flush=True)
        rows += st["features"]
        if st["cover"]:
            cover = st["cover"]
        layers.append(AreaLayer(lvl.id, lvl.label, path, lvl.minzoom, lvl.maxzoom, lvl.metrics, facets=lvl.facets,
                                extend=lvl.extend, bed_metrics=tuple(m for m in ("p", "n") if m in lvl.metrics)))
        del attrs, geoms
    layers.sort(key=lambda l: list(LEVELS).index(l.id))  # coarse to fine, as drawn by the web client
    sanity_report(props, tables, cad_per_usd, names)
    for l in layers:
        have = sum(1 for line in l.path.open() if '"p":' in line)
        total = sum(1 for _ in l.path.open())
        print(f"-- {l.id}: {total:,} features, {have:,} with p ({have / total:.0%})")
    if args.skip_tiles:
        print(f"done (no tiles) in {time.time() - t0:.0f}s")
        return

    files = build_area_dataset(DATASET_ID, layers, title="Canada - 2021 Census (Statistics Canada)",
                               attribution="Adapted from Statistics Canada, 2021 Census of Population (Open Licence)")
    if cover is None:  # a partial run without the province level: fall back to the whole country
        cover = {"bounds": [-141.1, 41.6, -52.5, 83.2]}
    entry = area_entry(
        id=DATASET_ID, name="Canada - 2021 Census (owner-estimated values)", country="CA", layers=layers,
        files=files, bounds=cover["bounds"], parts=cover.get("parts"), rows=rows, quality="survey",
        period="Census day 2021-05-11 (incomes: calendar year 2020)",
        measure="median owner-estimated dwelling value (2021 Census; stale vintage, not a recent market price)",
        facets={"types": ["D", "S", "T", "H", "A"], "beds": [0, 1, 2, 3, 4], "cross": True},
        source={"name": "Statistics Canada, 2021 Census of Population", "url": SOURCE_URL, "license": LICENSE,
                "attribution": ATTRIBUTION},
        notes=NOTES.format(cad=f"{cad_per_usd:.3f}", fx=fx["date"]),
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
    "Vintage 2021 (census day 2021-05-11): `p` is what owners estimated their home would sell for, not recent "
    "transactions - prices in several metros have moved a lot since; no price index adjustment is applied. Incomes "
    "are calendar 2020 (pandemic benefits included). CAD converted to USD at {cad} CAD/USD ({fx}). `p` = published "
    "median (all dwellings, D, S, T); H (D+S+T) and A (apartments incl. flats in duplexes) are interpolated from the "
    "13 value classes (typical error 2 %, 7 % at the 90th percentile) and are rougher; medians in the open top class "
    "(>= CAD 1.5M) are omitted. Bedroom facet 4 = four or more. `n` = owner households behind the value. Cells "
    "under 20 households are omitted. Prices exist for provinces, CMA/CAs and municipalities (CSD) of 5,000+ people "
    "only (census-tract / dissemination-area dwelling values are not reachable): from zoom 11 the price-only "
    "`csdp` layer redraws those municipalities with finer boundaries, census tracts carry income and "
    "dissemination areas population, density and vacancy; unpriced rural municipalities stay blank. `rent` = "
    "median monthly shelter cost of renter households (incl. utilities), provinces and CMA/CAs, all homes only (no "
    "type / bedroom split). `p2i` = median dwelling value / median household income. `vac` = share of private "
    "dwellings NOT occupied by usual residents (vacant + seasonal + second homes), not a rental vacancy rate. The "
    "102 census agglomerations without census tracts have no income / population. DAs over 1,000 km2 and "
    "unpopulated DAs are not tiled."
)


if __name__ == "__main__":
    main()
