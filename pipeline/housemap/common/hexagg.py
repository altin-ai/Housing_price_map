"""Transaction parquet -> H3 hex GeoJSONL layers with facets and empirical smoothing.

Input: parquet files with the standard transaction schema
    lat, lon (DOUBLE), price_usd (DOUBLE), date (DATE), ptype (A/D/S/T/H/O or NULL),
    beds (INTEGER or NULL), area_m2 (DOUBLE or NULL), lot_m2 (DOUBLE or NULL)

Output: one GeoJSONL file per H3 resolution (features are cell polygons, properties are
metric keys, see docs/DATA_CONTRACT.md) plus a stats dict for the manifest.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import duckdb
import h3

from .bounds import coverage
from .config import DATA_STAGE
from .tiles import tippecanoe_member


ALL_METRICS = ("p", "n", "m", "ar", "lot", "g1")


@dataclass(frozen=True)
class Detail:
    """Which facets and metrics a layer (or its extension zooms) publishes, and how much evidence it needs."""

    facets: str = "all"  # "all" | "types" (no bedroom facets) | "base" (only the all-homes value)
    metrics: tuple[str, ...] = ALL_METRICS
    bed_metrics: tuple[str, ...] = ("p", "n")  # metrics kept for facets that have a bedroom part
    min_n: int = 1  # minimum observations to publish the base facet in a cell
    min_n_facet: int = 1  # minimum observations to publish any other facet in a cell

    def to_json(self) -> dict:
        return {"facets": self.facets, "metrics": list(self.metrics), "bedMetrics": list(self.bed_metrics),
                "minN": self.min_n, "minNFacet": self.min_n_facet}


@dataclass(frozen=True)
class HexLayer:
    res: int
    minzoom: int
    maxzoom: int
    extend: int = 1  # extra tile zooms (published with `ext` detail) so the layer shows through gaps of finer layers
    file: str = "main"  # PMTiles archive ("fine" is a separate archive so "main" can be over-zoomed above z13)
    core: Detail = Detail()
    ext: Detail = Detail(facets="types", metrics=("p", "n", "m"))

    @property
    def id(self) -> str:
        return f"h{self.res}"

    @property
    def tile_maxzoom(self) -> int:
        return self.maxzoom + self.extend


# Detail pyramid. Coarse layers carry every facet; fine layers carry fewer facets/metrics and need more
# observations per cell, which keeps the tile archives small.
HEX_LAYERS: tuple[HexLayer, ...] = (
    HexLayer(4, 4, 5),
    HexLayer(5, 6, 7),
    # g1 (price change) is only trustworthy where cells hold hundreds of sales, so it stops at h6 and h6 carries it up to z13
    HexLayer(6, 8, 9, 4, ext=Detail(facets="types", metrics=("p", "n", "m", "g1"))),
    HexLayer(7, 10, 11, core=Detail(metrics=("p", "n", "m", "ar", "lot"), min_n_facet=2),
             ext=Detail(facets="types", metrics=("p", "n", "m"), min_n_facet=2)),
    HexLayer(8, 12, 13, 0, core=Detail(facets="types", metrics=("p", "n", "m"), min_n_facet=2)),
    HexLayer(9, 14, 14, 0, file="fine", core=Detail(facets="types", metrics=("p", "n"), min_n=2, min_n_facet=3)),
)

SMOOTH_K = 3.0  # pseudo-observations pulling small cells toward their parent
# Min observations in EACH 12-month window to publish a price change. A median ratio from fewer sales is mostly noise:
# on UK data the spread between neighbouring cells is +-15 points at 8 sales, +-6 at 100 and +-4 at 300.
GROWTH_MIN_N = 200
GROWTH_FACETS = ("", "A", "H", "D", "S", "T")  # facets that get a g1 value


def _connect(memory_limit: str, threads: int | None) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    tmp = DATA_STAGE / "duckdb_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    con.execute(f"SET temp_directory='{tmp}'")
    con.execute(f"SET memory_limit='{memory_limit}'")
    if threads:
        con.execute(f"SET threads={int(threads)}")
    con.execute("INSTALL h3 FROM community; LOAD h3;")
    return con


_FACET_SQL = """
list_filter([
  '',
  ptype,
  CASE WHEN ptype IN ('D','S','T') THEN 'H' END,
  CASE WHEN beds IS NOT NULL THEN CAST(beds AS VARCHAR) END,
  CASE WHEN ptype IS NOT NULL AND beds IS NOT NULL THEN ptype || CAST(beds AS VARCHAR) END,
  CASE WHEN ptype IN ('D','S','T') AND beds IS NOT NULL THEN 'H' || CAST(beds AS VARCHAR) END
], lambda x: x IS NOT NULL)
"""

# round to 3 significant figures, then to integer (all of p, m, ar, lot are >= 1)
def _sig3(expr: str) -> str:
    return f"CAST(round({expr}, 2 - CAST(floor(log10({expr})) AS INTEGER)) AS BIGINT)"


def build_hex_geojsonl(
    parquet_glob: str,
    out_dir: Path,
    layers: Iterable[HexLayer] = HEX_LAYERS,
    k: float = SMOOTH_K,
    memory_limit: str = "6GB",
    threads: int | None = None,
    log=print,
) -> dict:
    """Aggregate and write `<out_dir>/<layer id>.geojsonl`; returns stats for the manifest."""
    out_dir.mkdir(parents=True, exist_ok=True)
    layers = tuple(layers)
    con = _connect(memory_limit, threads)
    t0 = time.time()

    con.execute(f"""
        CREATE TABLE tx AS
        SELECT h3_latlng_to_cell(lat, lon, 9) AS c9, price_usd, date,
               CASE WHEN area_m2 > 0 THEN area_m2 END AS area_m2,
               CASE WHEN lot_m2 > 0 THEN lot_m2 END AS lot_m2,
               ptype,
               CASE WHEN beds IS NULL THEN NULL ELSE least(greatest(beds, 0), 5) END AS beds
        FROM read_parquet('{parquet_glob}')
        WHERE lat BETWEEN -85 AND 85 AND lon BETWEEN -180 AND 180 AND price_usd > 0
    """)
    n_rows, d_min, d_max = con.execute("SELECT count(*), min(date), max(date) FROM tx").fetchone()
    if not n_rows:
        raise RuntimeError(f"no usable rows in {parquet_glob}")
    log(f"  loaded {n_rows:,} transactions {d_min}..{d_max} in {time.time() - t0:.0f}s")

    # facet-exploded view (streamed, not materialised)
    con.execute(f"CREATE VIEW txf AS SELECT *, unnest({_FACET_SQL}) AS facet FROM tx")
    con.execute("""
        CREATE TABLE root AS
        SELECT facet, ln(median(price_usd)) AS lp, ln(median(price_usd / area_m2)) AS lm,
               ln(median(area_m2)) AS lar, ln(median(lot_m2)) AS llot
        FROM txf GROUP BY facet
    """)
    # recent / previous 12 month windows for the price change metric
    has_growth = d_max is not None and d_min is not None and (d_max - d_min).days >= 700
    if has_growth:
        con.execute(f"CREATE TABLE win AS SELECT DATE '{d_max}' - INTERVAL 12 MONTH AS w1, "
                    f"DATE '{d_max}' - INTERVAL 24 MONTH AS w0")

    stats: dict = {"rows": int(n_rows), "date_min": str(d_min), "date_max": str(d_max), "layers": {}}
    prev: int | None = None
    for layer in layers:
        r = layer.res
        t1 = time.time()
        cell = "c9" if r == 9 else f"h3_cell_to_parent(c9, {r})"
        parent_join = (
            f"LEFT JOIN lvl{prev} par ON par.cell = h3_cell_to_parent(a.cell, {prev}) AND par.facet = a.facet"
            if prev else ""
        )
        par_p = "par.p" if prev else "NULL"
        par_m = "par.m" if prev else "NULL"
        par_ar = "par.ar" if prev else "NULL"
        par_lot = "par.lot" if prev else "NULL"
        con.execute(f"DROP TABLE IF EXISTS agg{r}")
        con.execute(f"""
            CREATE TABLE agg{r} AS
            SELECT {cell} AS cell, facet, count(*) AS n,
                   median(price_usd) AS p, median(price_usd / area_m2) AS m,
                   median(area_m2) AS ar, median(lot_m2) AS lot,
                   count(area_m2) AS n_ar, count(lot_m2) AS n_lot
            FROM txf GROUP BY 1, 2
        """)

        def shrink(raw: str, n: str, par: str, root: str) -> str:
            # exp((n*ln(raw) + k*ln(parent or root)) / (n + k)); raw may be NULL
            return (f"CASE WHEN a.{raw} IS NULL THEN NULL ELSE exp((a.{n} * ln(a.{raw}) + {k} * "
                    f"coalesce(ln({par}), root.{root})) / (a.{n} + {k})) END")

        con.execute(f"DROP TABLE IF EXISTS lvl{r}")
        con.execute(f"""
            CREATE TABLE lvl{r} AS
            SELECT a.cell, a.facet, a.n,
                   {shrink('p', 'n', par_p, 'lp')} AS p,
                   {shrink('m', 'n_ar', par_m, 'lm')} AS m,
                   {shrink('ar', 'n_ar', par_ar, 'lar')} AS ar,
                   {shrink('lot', 'n_lot', par_lot, 'llot')} AS lot
            FROM agg{r} a
            LEFT JOIN root ON root.facet = a.facet
            {parent_join}
        """)

        growth_sql = ""
        if has_growth and any("g1" in d.metrics for _, d, *_ in _zoom_bands(layer)):
            gf = ",".join(f"'{f}'" for f in GROWTH_FACETS)
            growth_sql = f"""
            SELECT cell, facet, 'g1' AS key, CAST(g AS DOUBLE) AS val FROM (
              SELECT {cell} AS cell, facet,
                     round(100 * (median(price_usd) FILTER (WHERE date > w1) /
                                  median(price_usd) FILTER (WHERE date > w0 AND date <= w1) - 1), 1) AS g,
                     count(*) FILTER (WHERE date > w1) AS n1,
                     count(*) FILTER (WHERE date > w0 AND date <= w1) AS n0
              FROM txf, win WHERE facet IN ({gf}) AND date > w0
              GROUP BY 1, 2
            ) WHERE n1 >= {GROWTH_MIN_N} AND n0 >= {GROWTH_MIN_N} AND g BETWEEN -60 AND 200
            """
        n_cells = 0
        for suffix, detail, zmin, zmax in _zoom_bands(layer):
            _props_table(con, r, f"props{r}{suffix}", detail, growth_sql)
            n_band = _write_geojsonl(con, f"props{r}{suffix}", out_dir / f"{layer.id}{suffix}.geojsonl", layer, zmin, zmax)
            n_cells = max(n_cells, n_band)
            con.execute(f"DROP TABLE props{r}{suffix}")
        stats["layers"][layer.id] = {"cells": n_cells}
        log(f"  {layer.id}: {n_cells:,} cells in {time.time() - t1:.0f}s")
        # the previous level is only needed to smooth this one
        if prev:
            con.execute(f"DROP TABLE lvl{prev}")
        con.execute(f"DROP TABLE agg{r}")
        prev = r

    centres = con.execute(
        "SELECT DISTINCT h3_cell_to_lng(c4), h3_cell_to_lat(c4) FROM (SELECT h3_cell_to_parent(c9, 4) AS c4 FROM tx)"
    ).fetchall()
    stats.update(coverage(centres))
    facets = [r[0] for r in con.execute("SELECT facet FROM root ORDER BY 1").fetchall()]
    stats["facets"] = facets
    stats["has_growth"] = bool(has_growth)
    stats["has_area"] = con.execute("SELECT count(area_m2) > 0 FROM tx").fetchone()[0]
    stats["has_lot"] = con.execute("SELECT count(lot_m2) > 0 FROM tx").fetchone()[0]
    con.close()
    return stats


def _zoom_bands(layer: HexLayer) -> list[tuple[str, Detail, int, int]]:
    """(file suffix, detail, first tile zoom, last tile zoom) for the core and extension zooms of a layer."""
    bands = [("", layer.core, layer.minzoom, layer.maxzoom)]
    if layer.extend > 0:
        bands.append(("x", layer.ext, layer.maxzoom + 1, layer.tile_maxzoom))
    return bands


def _props_table(con: duckdb.DuckDBPyConnection, r: int, table: str, d: Detail, growth_sql: str) -> None:
    """Build `table(cell, props)` - one JSON object of tile properties per cell - for the given detail level."""
    no_beds = "NOT regexp_matches(facet, '[0-9]')"
    facet_ok = {"all": "TRUE", "types": no_beds, "base": "facet = ''"}[d.facets]
    keep = f"{facet_ok} AND n >= CASE WHEN facet = '' THEN {d.min_n} ELSE {d.min_n_facet} END"

    def allowed(metric: str) -> str:
        return "TRUE" if metric in d.bed_metrics else no_beds

    src = {"n": ("n", "CAST(n AS DOUBLE)", "TRUE"), "p": ("p", _sig3("p"), "p > 0"), "m": ("m", _sig3("m"), "m > 0"),
           "ar": ("ar", _sig3("ar"), "ar > 0"), "lot": ("lot", _sig3("lot"), "lot > 0")}
    selects = []
    for m in d.metrics:
        if m in src:
            key, expr, cond = src[m]
            selects.append(f"SELECT cell, facet, '{key}' AS key, CAST({expr} AS DOUBLE) AS val FROM lvl{r} "
                           f"WHERE {cond} AND {keep} AND {allowed(m)}")
        elif m == "g1" and growth_sql:
            selects.append(growth_sql)
    if not selects:
        raise ValueError("a detail level needs at least one metric")
    con.execute(f"""
        CREATE TABLE {table} AS
        SELECT cell, '{{' || string_agg(
                   '"' || key || CASE WHEN facet = '' THEN '' ELSE '_' || facet END || '":' ||
                   CASE WHEN key = 'g1' THEN CAST(val AS VARCHAR) ELSE CAST(CAST(val AS BIGINT) AS VARCHAR) END,
                   ',') || '}}' AS props
        FROM ({' UNION ALL '.join(selects)}) GROUP BY cell
    """)


def _write_geojsonl(con: duckdb.DuckDBPyConnection, table: str, path: Path, layer: HexLayer, zmin: int, zmax: int,
                    batch: int = 200_000) -> int:
    """Stream (cell, props) rows to newline-delimited GeoJSON polygons carrying their tile zoom range."""
    member = tippecanoe_member(layer.id, zmin, zmax)
    cur = con.execute(f"SELECT printf('%x', cell), props FROM {table}")
    n = 0
    with path.open("w", buffering=1 << 20) as fh:
        while True:
            rows = cur.fetchmany(batch)
            if not rows:
                break
            out = []
            for cid, props in rows:
                ring = h3.cell_to_boundary(cid)
                pts = ",".join(f"[{lng:.5f},{lat:.5f}]" for lat, lng in ring)
                first = f"[{ring[0][1]:.5f},{ring[0][0]:.5f}]"
                out.append(f'{{"type":"Feature","geometry":{{"type":"Polygon","coordinates":[[{pts},{first}]]}},'
                           f'"properties":{props},"tippecanoe":{member}}}\n')
            fh.write("".join(out))
            n += len(rows)
    return n


def manifest_facets(stats: dict) -> dict:
    """Summarise the facets present in a hex build for the manifest."""
    types, beds, cross = set(), set(), False
    for f in stats["facets"]:
        t = "".join(c for c in f if c.isalpha())
        b = "".join(c for c in f if c.isdigit())
        if t:
            types.add(t)
        if b:
            beds.add(int(b))
        if t and b:
            cross = True
    return {"types": sorted(types), "beds": sorted(beds), "cross": cross}
