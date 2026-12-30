"""England & Wales - property sales from HM Land Registry Price Paid Data (PPD), placed with OS Code-Point Open.

Sources
  * Price Paid Data (yearly files, no header, 16 columns), Open Government Licence v3.0
    https://www.gov.uk/government/statistical-data-sets/price-paid-data-downloads
  * Code-Point Open (postcode unit -> OSGB36 easting/northing), OS OpenData licence (contains Royal Mail data)
    https://www.ordnancesurvey.co.uk/products/code-point-open

PPD only records the postcode of a sale, so every sale is placed at the centroid of its postcode unit. Northern Ireland and
Scotland are not covered (PPD is England & Wales only; Code-Point Open GB has no Northern Ireland postcodes).

    python -m housemap.datasets.uk_ppd --clean-raw            # full build: download -> parquet -> PMTiles + manifest
    python -m housemap.datasets.uk_ppd --years 2023 2024 2025 --skip-tiles
    python -m housemap.datasets.uk_ppd --ppd-csv a.csv b.csv --codepoint-zip codepo_gb.zip   # local files, no download
"""
from __future__ import annotations

import argparse
import csv
import io
import re
import shutil
import time
import warnings
import zipfile
from dataclasses import replace
from datetime import date
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.csv as pacsv
import pyarrow.parquet as pq
import requests
from pyproj.transformer import TransformerGroup

from ..common.config import DATA_RAW, DATA_STAGE, ensure_dirs
from ..common.download import download, is_published, rolling_years
from ..common.fx import fetch_fx, rate
from ..common.hexagg import Detail, HexLayer
from ..common.hexdataset import build_hex_dataset
from ..common.manifest import hex_entry, validate_entry, write_dataset_manifest

DATASET_ID = "uk-ppd"
NAME = "England & Wales - property sales (Price Paid Data)"
WINDOW = 4  # sale years in a build: the newest published file and the three before it

# Tried in order. The path-style HTTPS endpoint of the official bucket also works behind proxies that block the
# virtual-hosted / website endpoints that GOV.UK links to.
PPD_URLS = (
    "https://s3-eu-west-1.amazonaws.com/prod1.publicdata.landregistry.gov.uk/pp-{year}.csv",
    "http://prod1.publicdata.landregistry.gov.uk.s3-website-eu-west-1.amazonaws.com/pp-{year}.csv",
    "http://prod.publicdata.landregistry.gov.uk.s3-website-eu-west-1.amazonaws.com/pp-{year}.csv",
)
CODEPOINT_URL = "https://api.os.uk/downloads/v1/products/CodePointOpen/downloads?area=GB&format=CSV&redirect"

PPD_COLUMNS = (
    "tid", "price", "date", "postcode", "ptype", "new_build", "tenure", "paon", "saon", "street", "locality", "town",
    "district", "county", "category", "status",
)
PPD_ROW = re.compile(r'^"\{[0-9A-Fa-f-]{36}\}","\d+","\d{4}-\d\d-\d\d[ T]\d\d:\d\d')

PRICE_MIN, PRICE_MAX = 10_000, 25_000_000  # GBP, per sale
OUTLIER_FACTOR = 10  # drop sales below median/10 or above median*10 of their postcode district and property type
OUTLIER_MIN_SALES = 20  # ... when the district has at least this many sales of that type
MAX_POSITION_QUALITY = 50  # Code-Point Open PQ: 10..50 = unit / nearby-unit based, 60 = sector mean, 90 = no coordinates
MIN_LOCATED_SHARE = 0.9  # a real build places 99.98% of the standard sales

# Type facets only (PPD has no bedrooms, floor area or lot size); thresholds are higher at the fine layers because a UK
# cell often holds a handful of sales that all share one postcode centroid.
def _detail(min_n: int = 1, min_n_facet: int = 1, metrics: tuple[str, ...] = ("p", "n", "g1")) -> Detail:
    return Detail(facets="types", metrics=metrics, min_n=min_n, min_n_facet=min_n_facet)


UK_LAYERS: tuple[HexLayer, ...] = (
    HexLayer(4, 4, 5, core=_detail(), ext=_detail()),
    HexLayer(5, 6, 7, core=_detail(), ext=_detail()),
    # g1 needs hundreds of sales per cell, so it stops at h6; h6 carries it up to z13 (see hexagg.GROWTH_MIN_N)
    HexLayer(6, 8, 9, 4, core=_detail(min_n_facet=3), ext=_detail(min_n_facet=3)),
    HexLayer(7, 10, 11, core=_detail(min_n_facet=3, metrics=("p", "n")), ext=_detail(min_n_facet=3, metrics=("p", "n"))),
    HexLayer(8, 12, 13, 0, core=_detail(min_n=2, min_n_facet=4, metrics=("p", "n"))),
    HexLayer(9, 14, 14, 0, file="fine", core=_detail(min_n=3, min_n_facet=5, metrics=("p", "n"))),
)

_MACROS = (
    "CREATE OR REPLACE MACRO compact_pc(s) AS upper(regexp_replace(s, '[^A-Za-z0-9]', '', 'g'))",
    # 'sw1a1aa', ' SW1A  1AA' -> 'SW1A 1AA'; NULL when it cannot be a full postcode
    """CREATE OR REPLACE MACRO canon_pc(s) AS (
         CASE WHEN length(compact_pc(s)) BETWEEN 5 AND 7
              THEN left(compact_pc(s), length(compact_pc(s)) - 3) || ' ' || right(compact_pc(s), 3) END)""",
)


def _define_macros(con: duckdb.DuckDBPyConnection) -> None:
    for sql in _MACROS:
        con.execute(sql)


def attribution(year: int | None = None) -> str:
    year = year or date.today().year
    return (
        f"Contains HM Land Registry data © Crown copyright and database right {year}. "
        "This data is licensed under the Open Government Licence v3.0. "
        f"Contains OS data © Crown copyright and database right {year}. "
        f"Contains Royal Mail data © Royal Mail copyright and database right {year}."
    )


# --------------------------------------------------------------------------------------------------------------------
# download
# --------------------------------------------------------------------------------------------------------------------

def check_ppd_csv(path: Path) -> None:
    """Fail early (and drop the file) when a mirror or proxy handed us something that is not a PPD CSV."""
    with path.open("rb") as fh:
        first = (fh.read(4096).decode("utf-8", "replace").splitlines() or [""])[0]
    if not PPD_ROW.match(first) or len(next(csv.reader([first]))) != len(PPD_COLUMNS):
        path.unlink(missing_ok=True)
        raise RuntimeError(f"{path.name} is not a Price Paid Data CSV (16 quoted columns, no header)")


def ppd_published(year: int, *, published=is_published, log=print) -> bool:
    """Whether the Land Registry has pp-<year>.csv out. The mirrors serve one bucket, so the first that answers decides;
    one the network blocks or that is down is skipped."""
    errors = []
    for template in PPD_URLS:
        url = template.format(year=year)
        try:
            return published(url)
        except requests.RequestException as e:  # blocked or down: ask the next mirror
            errors.append(f"{url}: {e}")
            log(f"  {url} not reachable: {e}")
    raise RuntimeError(f"cannot tell whether Price Paid Data for {year} is out:\n  " + "\n  ".join(errors))


def default_years(*, published=is_published, today: date | None = None, log=print) -> list[int]:
    """The newest `WINDOW` years of Price Paid Data: the current year's file (updated every month, so its last two or so
    months are thin) as soon as the Land Registry has published it, so the monthly rebuild moves the window on by itself."""
    return rolling_years(lambda year: ppd_published(year, published=published, log=log), WINDOW, today=today)


def download_ppd(year: int, raw_dir: Path, *, force: bool = False, log=print) -> Path:
    dest = raw_dir / f"pp-{year}.csv"
    errors = []
    for template in PPD_URLS:
        url = template.format(year=year)
        try:
            download(url, dest, force=force, timeout=120, log=log)
            check_ppd_csv(dest)
            return dest
        except Exception as e:  # noqa: BLE001 - try the next mirror
            errors.append(f"{url}: {e}")
            log(f"  {url} failed: {e}")
    raise RuntimeError(f"Price Paid Data for {year} not reachable:\n  " + "\n  ".join(errors))


def download_codepoint(raw_dir: Path, *, force: bool = False, log=print) -> Path:
    dest = raw_dir / "codepo_gb.zip"
    download(CODEPOINT_URL, dest, force=force, timeout=120, log=log)
    if not zipfile.is_zipfile(dest):
        dest.unlink(missing_ok=True)
        raise RuntimeError("the Code-Point Open download is not a zip file (blocked, or the download link expired)")
    return dest


# --------------------------------------------------------------------------------------------------------------------
# postcode -> WGS84 lookup from Code-Point Open
# --------------------------------------------------------------------------------------------------------------------

def _cpo_columns(z: zipfile.ZipFile) -> list[str]:
    """Column short codes from Doc/Code-Point_Open_Column_Headers.csv (the data files have no header)."""
    name = next((n for n in z.namelist() if n.lower().endswith("column_headers.csv")), None)
    cols = z.read(name).decode("utf-8-sig").splitlines()[0].strip().split(",") if name else []
    if cols[:5] != ["PC", "PQ", "EA", "NO", "CY"]:
        raise RuntimeError(f"unexpected Code-Point Open layout: {cols}")
    return cols


def build_postcodes(zip_path: Path, out_parquet: Path, log=print) -> int:
    """Code-Point Open zip -> parquet(postcode, lat, lon, country): canonical 'SW1A 1AA', WGS84 degrees, GB postcodes with
    a usable position. Everything is read from the zip in memory (about 1.7M rows)."""
    t0 = time.time()
    with zipfile.ZipFile(zip_path) as z:
        cols = _cpo_columns(z)
        members = sorted(n for n in z.namelist() if re.fullmatch(r"(?i)data/csv/[a-z]{1,2}\.csv", n))
        if not members:
            raise RuntimeError(f"no Data/CSV/*.csv members in {zip_path}")
        types = {"PC": pa.string(), "PQ": pa.int32(), "EA": pa.int64(), "NO": pa.int64(), "CY": pa.string()}
        tables = [
            pacsv.read_csv(
                io.BytesIO(z.read(n)),
                read_options=pacsv.ReadOptions(column_names=cols),
                convert_options=pacsv.ConvertOptions(column_types=types, include_columns=list(types)),
            )
            for n in members
        ]
    raw = pa.concat_tables(tables)
    con = duckdb.connect()
    _define_macros(con)
    con.register("cpo", raw)
    df = con.execute(f"""
        SELECT canon_pc("PC") AS postcode, CAST("EA" AS DOUBLE) AS e, CAST("NO" AS DOUBLE) AS n, substr("CY", 1, 1) AS country
        FROM cpo
        WHERE "PQ" <= {MAX_POSITION_QUALITY} AND "EA" > 0 AND "NO" > 0 AND canon_pc("PC") IS NOT NULL
        QUALIFY row_number() OVER (PARTITION BY canon_pc("PC") ORDER BY "PQ") = 1
    """).df()
    con.close()
    # OSGB36 National Grid -> WGS84: the OSTN15 grid when PROJ has it, else a Helmert fallback good to a few metres
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # pyproj warns about the missing grid; the log line below says so
        group = TransformerGroup("EPSG:27700", "EPSG:4326", always_xy=True)
    if not group.transformers:
        raise RuntimeError("PROJ has no usable EPSG:27700 -> EPSG:4326 transformation")
    to_wgs84 = group.transformers[0]
    accuracy = f"{to_wgs84.accuracy:.0f} m" if to_wgs84.accuracy >= 0 else "unknown accuracy"
    lon, lat = to_wgs84.transform(df["e"].to_numpy(), df["n"].to_numpy())
    out = pa.table({
        "postcode": pa.array(df["postcode"]), "lat": pa.array(lat.round(6)), "lon": pa.array(lon.round(6)),
        "country": pa.array(df["country"]),
    })
    out_parquet.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(out, out_parquet, compression="zstd")
    log(f"  {len(df):,} of {raw.num_rows:,} Code-Point Open postcodes located (datum shift {accuracy}"
        f"{'' if group.best_available else ', OSTN15 grid not installed'}) in {time.time() - t0:.0f}s")
    return len(df)


# --------------------------------------------------------------------------------------------------------------------
# PPD -> standard transaction parquet
# --------------------------------------------------------------------------------------------------------------------

def _read_ppd_sql(files: list[str]) -> str:
    cols = "{" + ", ".join(f"'{c}': 'VARCHAR'" for c in PPD_COLUMNS) + "}"
    escaped = [str(f).replace("'", "''") for f in files]
    return " UNION ALL ".join(
        f"SELECT {i} AS fidx, * FROM read_csv('{f}', header=false, columns={cols}, "
        f"quote='\"', escape='\"', delim=',', ignore_errors=true)"
        for i, f in enumerate(escaped)
    )


def standardise(
    files: list[str], postcodes_parquet: str, gbp_per_usd: float, out_parquet: str, *,
    years: list[int] | None = None, memory_limit: str = "4GB", log=print,
) -> dict:
    """Clean PPD rows into the standard transaction schema (one row per qualifying sale); returns the row funnel.

    Later files (and, within a file, deletions / changes) supersede earlier records with the same transaction id, so a
    monthly update file can be listed last. Kept: standard-price (category A) sales of detached, semi-detached,
    terraced houses and flats priced GBP 10k-25M whose postcode is in Code-Point Open (England / Wales)."""
    con = duckdb.connect()
    tmp = DATA_STAGE / "duckdb_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    con.execute(f"SET temp_directory='{tmp}'; SET memory_limit='{memory_limit}'")
    _define_macros(con)
    t0 = time.time()
    con.execute(f"""
        CREATE TABLE ppd AS
        SELECT tid, price_gbp, date, pc, ptype, category, status FROM (
          SELECT tid, TRY_CAST(price AS BIGINT) AS price_gbp, TRY_CAST(substr(date, 1, 10) AS DATE) AS date,
                 canon_pc(postcode) AS pc, ptype, category, coalesce(status, 'A') AS status,
                 row_number() OVER (PARTITION BY tid ORDER BY fidx DESC,
                                    CASE coalesce(status, 'A') WHEN 'D' THEN 3 WHEN 'C' THEN 2 ELSE 1 END DESC) AS rk
          FROM ({_read_ppd_sql(files)})
        ) WHERE rk = 1
    """)
    funnel = {"records": con.execute("SELECT count(*) FROM ppd").fetchone()[0]}
    log(f"  {funnel['records']:,} PPD records read in {time.time() - t0:.0f}s")
    year_sql = f"AND year(date) IN ({', '.join(str(int(y)) for y in years)})" if years else ""
    con.execute(f"""
        CREATE TABLE cleaned AS
        SELECT pc, split_part(pc, ' ', 1) AS outcode, price_gbp, date, CASE ptype WHEN 'F' THEN 'A' ELSE ptype END AS ptype
        FROM ppd
        WHERE status <> 'D' AND category = 'A' AND ptype IN ('D', 'S', 'T', 'F') AND date IS NOT NULL {year_sql}
          AND price_gbp BETWEEN {PRICE_MIN} AND {PRICE_MAX}
    """)
    funnel["standard_sales"] = con.execute("SELECT count(*) FROM cleaned").fetchone()[0]
    con.execute("DROP TABLE ppd")
    con.execute(f"""
        CREATE TABLE located AS
        SELECT c.outcode, c.price_gbp, c.date, c.ptype, p.lat, p.lon
        FROM cleaned c JOIN read_parquet('{postcodes_parquet}') p ON p.postcode = c.pc
        WHERE p.country IN ('E', 'W')
    """)
    funnel["located"] = con.execute("SELECT count(*) FROM located").fetchone()[0]
    con.execute("DROP TABLE cleaned")
    # obvious outliers: far from what the same kind of home sells for in the same postcode district
    con.execute(f"""
        COPY (
          SELECT l.lat, l.lon, l.price_gbp / {gbp_per_usd} AS price_usd, l.date, l.ptype,
                 CAST(NULL AS INTEGER) AS beds, CAST(NULL AS DOUBLE) AS area_m2, CAST(NULL AS DOUBLE) AS lot_m2
          FROM located l
          LEFT JOIN (SELECT outcode, ptype, median(price_gbp) AS mp, count(*) AS c FROM located GROUP BY 1, 2) m
            USING (outcode, ptype)
          WHERE m.c < {OUTLIER_MIN_SALES} OR l.price_gbp BETWEEN m.mp / {OUTLIER_FACTOR} AND m.mp * {OUTLIER_FACTOR}
        ) TO '{out_parquet}' (FORMAT PARQUET, COMPRESSION ZSTD)
    """)
    funnel["kept"] = con.execute(f"SELECT count(*) FROM read_parquet('{out_parquet}')").fetchone()[0]
    con.close()
    log("  funnel: " + " -> ".join(f"{k} {v:,}" for k, v in funnel.items()))
    return funnel


def check_funnel(funnel: dict, min_located: float = MIN_LOCATED_SHARE) -> None:
    """Stop the build when too many sales found no postcode position: an old or truncated Code-Point Open file, or a
    changed layout, would otherwise publish a silently thin map."""
    if not funnel["standard_sales"]:
        raise RuntimeError("no standard-price sales left after cleaning - wrong years or a malformed PPD file?")
    share = funnel["located"] / funnel["standard_sales"]
    if share < min_located:
        raise RuntimeError(
            f"only {share:.0%} of the sales matched a Code-Point Open postcode (expected >= {min_located:.0%})")


# --------------------------------------------------------------------------------------------------------------------
# build
# --------------------------------------------------------------------------------------------------------------------

def layers_for(stats: dict, layers: tuple[HexLayer, ...] = UK_LAYERS) -> tuple[HexLayer, ...]:
    """Drop the price-change metric from the layer details when the period is too short to compute it."""
    if stats.get("has_growth"):
        return layers

    def strip(d: Detail) -> Detail:
        return replace(d, metrics=tuple(m for m in d.metrics if m != "g1"))

    return tuple(replace(l, core=strip(l.core), ext=strip(l.ext)) for l in layers)


def manifest_entry(stats: dict, files_meta: list[dict], *, layers: tuple[HexLayer, ...] = UK_LAYERS) -> dict:
    attr = attribution()
    entry = hex_entry(
        id=DATASET_ID, name=NAME, country="GB", stats=stats, files=files_meta, layers=layers,
        period=f"{stats['date_min'][:7]} .. {stats['date_max'][:7]}",
        measure="median sale price; small cells are smoothed toward the surrounding area",
        source={
            "name": "HM Land Registry Price Paid Data; postcode positions from Ordnance Survey Code-Point Open",
            "url": "https://www.gov.uk/government/statistical-data-sets/price-paid-data-downloads",
            "license": "Open Government Licence v3.0 (Price Paid Data); OS OpenData licence (Code-Point Open)",
            "attribution": attr,
        },
        notes="England and Wales only (Scotland and Northern Ireland are not in Price Paid Data). Standard market sales "
              "(PPD category A) of houses and flats, new builds included; 'other' property types excluded. Each sale is "
              "placed at the centre of its postcode, so the finest cells reflect postcode locations. PPD has no "
              "bedrooms or floor area, so there is no price per m2 and no bedroom filter. Prices are nominal sale "
              "prices over the whole period.",
    )
    # the pipeline-wide helpers derive these from the data; state what this dataset can never have
    if not set(entry["metrics"]) <= {"p", "n", "g1"} or entry["facets"]["beds"] or entry["facets"]["cross"]:
        raise ValueError(f"unexpected metrics/facets for {DATASET_ID}: {entry['metrics']} {entry['facets']}")
    validate_entry(entry)
    return entry


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--years", type=int, nargs="+", help=f"sale years to build (default: the newest {WINDOW} published)")
    ap.add_argument("--clean-raw", action="store_true", help="delete the downloaded CSVs / zip afterwards")
    ap.add_argument("--skip-tiles", action="store_true", help="stop after the standardised parquet")
    ap.add_argument("--refresh", action="store_true", help="download again even when the raw files are cached")
    ap.add_argument("--memory-limit", default="4GB", help="DuckDB memory limit for the cleaning step")
    ap.add_argument("--ppd-csv", nargs="+", help="use these local PPD CSV files (later files supersede earlier ones)")
    ap.add_argument("--codepoint-zip", help="use this local Code-Point Open zip instead of downloading it")
    ap.add_argument("--gbp-per-usd", type=float, help="override the FX snapshot (offline runs)")
    args = ap.parse_args()
    ensure_dirs()
    years = args.years or (None if args.ppd_csv else default_years())
    if years:
        print(f"sale years {min(years)}..{max(years)}")
    gbp = args.gbp_per_usd or rate(fetch_fx(), "GBP")
    stage = DATA_STAGE / DATASET_ID
    stage.mkdir(parents=True, exist_ok=True)
    raw_dir = DATA_RAW / DATASET_ID

    if args.ppd_csv:
        files = [str(Path(f).resolve()) for f in args.ppd_csv]
    else:
        files = [str(download_ppd(y, raw_dir, force=args.refresh)) for y in years]
    cpo_zip = Path(args.codepoint_zip) if args.codepoint_zip else download_codepoint(raw_dir, force=args.refresh)
    postcodes = stage / "postcodes.parquet"
    if args.refresh or not postcodes.exists() or postcodes.stat().st_mtime < cpo_zip.stat().st_mtime:
        build_postcodes(cpo_zip, postcodes)
    parquet = str(stage / "tx.parquet")
    funnel = standardise(files, str(postcodes), gbp, parquet, years=years, memory_limit=args.memory_limit)
    check_funnel(funnel)
    print(f"standardised {funnel['kept']:,} sales -> {parquet}")
    if args.clean_raw:
        shutil.rmtree(raw_dir, ignore_errors=True)
    if args.skip_tiles:
        return
    stats, files_meta = build_hex_dataset(DATASET_ID, parquet, title=NAME, attribution=attribution(), layers=UK_LAYERS)
    entry = manifest_entry(stats, files_meta, layers=layers_for(stats))
    print("manifest:", write_dataset_manifest(entry))


if __name__ == "__main__":
    main()
