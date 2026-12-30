"""France - DVF ("Demandes de valeurs foncieres") property sales, via Etalab geo-dvf.

Source: https://www.data.gouv.fr/fr/datasets/demandes-de-valeurs-foncieres-geolocalisees/
Licence Ouverte 2.0. Alsace-Moselle and Mayotte are not part of DVF.
"""
from __future__ import annotations

import argparse
import shutil
from datetime import date

import duckdb

from ..common.config import DATA_RAW, DATA_STAGE, ensure_dirs
from ..common.download import download, is_published, rolling_years
from ..common.fx import fetch_fx, rate
from ..common.hexdataset import build_hex_dataset
from ..common.manifest import hex_entry, write_dataset_manifest

DATASET_ID = "fr-dvf"
WINDOW = 3  # sale years in a build: the newest published one and the two before it
URL = "https://files.data.gouv.fr/geo-dvf/latest/csv/{year}/full.csv.gz"


def default_years(*, published=is_published, today: date | None = None) -> list[int]:
    """The newest `WINDOW` years Etalab has published, so the monthly rebuild picks up a new year when it appears."""
    return rolling_years(lambda year: published(URL.format(year=year)), WINDOW, today=today)


def standardise(files: list[str], eur_per_usd: float, out_parquet: str, log=print) -> int:
    """Clean DVF rows into the standard transaction schema (one row per qualifying sale)."""
    con = duckdb.connect()
    con.execute(f"SET temp_directory='{DATA_STAGE / 'duckdb_tmp'}'; SET memory_limit='10GB'")
    flist = ",".join(f"'{f}'" for f in files)
    con.execute(f"""
        CREATE TABLE raw AS
        SELECT id_mutation, TRY_CAST(date_mutation AS DATE) AS date, TRY_CAST(valeur_fonciere AS DOUBLE) AS val,
               type_local, TRY_CAST(surface_reelle_bati AS DOUBLE) AS surf,
               TRY_CAST(nombre_pieces_principales AS INTEGER) AS rooms, id_parcelle,
               TRY_CAST(surface_terrain AS DOUBLE) AS land,
               TRY_CAST(longitude AS DOUBLE) AS lon, TRY_CAST(latitude AS DOUBLE) AS lat
        FROM read_csv([{flist}], header=true, all_varchar=true, ignore_errors=true, union_by_name=true)
        WHERE nature_mutation = 'Vente'
    """)
    log(f"  raw sale rows: {con.execute('SELECT count(*) FROM raw').fetchone()[0]:,}")
    # a clean sale: one price, exactly one dwelling (house or apartment), no commercial premises
    con.execute("""
        CREATE TABLE mut AS
        SELECT id_mutation FROM raw GROUP BY id_mutation
        HAVING count(DISTINCT val) = 1
           AND count(DISTINCT type_local || '|' || coalesce(surf, -1) || '|' || coalesce(rooms, -1))
               FILTER (WHERE type_local IN ('Maison', 'Appartement')) = 1
           AND count(*) FILTER (WHERE type_local LIKE 'Local industriel%') = 0
    """)
    con.execute("""
        CREATE TABLE parcel_land AS
        SELECT id_mutation, sum(land) AS land FROM (
          SELECT DISTINCT id_mutation, id_parcelle, land FROM raw WHERE id_parcelle IS NOT NULL
        ) GROUP BY id_mutation
    """)
    con.execute(f"""
        COPY (
          SELECT lat, lon, price_eur / {eur_per_usd} AS price_usd, date, ptype,
                 CASE WHEN rooms BETWEEN 1 AND 30 THEN least(rooms - 1, 5) END AS beds,
                 surf AS area_m2,
                 CASE WHEN ptype = 'H' AND land > 0 AND land <= 100000 THEN land END AS lot_m2
          FROM (
            SELECT any_value(r.lat) AS lat, any_value(r.lon) AS lon, any_value(r.val) AS price_eur,
                   any_value(r.date) AS date, any_value(CASE r.type_local WHEN 'Maison' THEN 'H' ELSE 'A' END) AS ptype,
                   any_value(r.rooms) AS rooms, any_value(r.surf) AS surf, any_value(pl.land) AS land
            FROM raw r JOIN mut USING (id_mutation) LEFT JOIN parcel_land pl USING (id_mutation)
            WHERE r.type_local IN ('Maison', 'Appartement')
            GROUP BY r.id_mutation
          )
          WHERE lat BETWEEN -22 AND 51.5 AND lon BETWEEN -62 AND 56
            AND price_eur BETWEEN 8000 AND 25000000 AND surf BETWEEN 9 AND 1000
            AND price_eur / surf BETWEEN 200 AND 50000
        ) TO '{out_parquet}' (FORMAT PARQUET, COMPRESSION ZSTD)
    """)
    n = con.execute(f"SELECT count(*) FROM read_parquet('{out_parquet}')").fetchone()[0]
    con.close()
    return n


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--years", type=int, nargs="+", help=f"sale years to build (default: the newest {WINDOW} published)")
    ap.add_argument("--clean-raw", action="store_true", help="delete downloaded CSVs afterwards")
    ap.add_argument("--skip-tiles", action="store_true")
    args = ap.parse_args()
    ensure_dirs()
    years = args.years or default_years()
    print(f"sale years {years[0]}..{years[-1]}")
    fx = fetch_fx()
    eur = rate(fx, "EUR")
    stage = DATA_STAGE / DATASET_ID
    stage.mkdir(parents=True, exist_ok=True)
    raw_dir = DATA_RAW / DATASET_ID
    files = [str(download(URL.format(year=y), raw_dir / f"{y}.csv.gz")) for y in years]
    parquet = str(stage / "tx.parquet")
    n = standardise(files, eur, parquet)
    print(f"standardised {n:,} sales -> {parquet}")
    if args.clean_raw:
        shutil.rmtree(raw_dir, ignore_errors=True)
    if args.skip_tiles:
        return
    attribution = "Contains DVF data (DGFiP) via Etalab, Licence Ouverte 2.0"
    stats, files_meta = build_hex_dataset(DATASET_ID, parquet, title="France - property sales (DVF)", attribution=attribution)
    entry = hex_entry(
        id=DATASET_ID, name="France - property sales (DVF)", country="FR", stats=stats, files=files_meta,
        period=f"{stats['date_min'][:7]} .. {stats['date_max'][:7]}",
        measure="median sale price; small cells are smoothed toward the surrounding area",
        source={
            "name": "Demandes de valeurs foncieres (DGFiP) via Etalab geo-dvf",
            "url": "https://www.data.gouv.fr/fr/datasets/demandes-de-valeurs-foncieres-geolocalisees/",
            "license": "Licence Ouverte 2.0", "attribution": attribution,
        },
        notes="Existing homes sold by mutation; one house or apartment per sale. Bedrooms are approximated as main "
              "rooms - 1. Alsace-Moselle and Mayotte are not covered by DVF.",
    )
    print("manifest:", write_dataset_manifest(entry))


if __name__ == "__main__":
    main()
