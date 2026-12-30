"""US adapter (Zillow ZHVI / ZORI + Census ACS + TIGER): the file readers, the Zillow/ACS calibration, the merge into
tile properties, the boundary helpers and a full CLI build on small synthetic files (no network)."""
from __future__ import annotations

import calendar
import csv
import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace

import duckdb
import numpy as np
import pytest
import requests
import shapefile
import shapely
from shapely.geometry import Polygon, box

from housemap.common.manifest import validate_entry
from housemap.datasets import us_homes as us

PIPELINE = Path(__file__).resolve().parents[1]
SCRATCH = PIPELINE.parent / "tmp"


@pytest.fixture(scope="module")
def scratch():
    SCRATCH.mkdir(exist_ok=True)
    d = SCRATCH / f"test-us-homes-{os.getpid()}"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    yield d
    shutil.rmtree(d, ignore_errors=True)


@pytest.fixture(scope="module")
def spatial():
    try:
        con = duckdb.connect()
        con.execute("INSTALL spatial")
        con.execute("LOAD spatial")
        con.close()
    except duckdb.Error as e:
        pytest.skip(f"the DuckDB spatial extension is not available: {e}")


# ------------------------------------------------------------------------------------------------ Zillow files
def month_ends(year: int = 2020, month: int = 10, n: int = 61) -> list[str]:
    out = []
    for k in range(n):
        y, m0 = divmod(year * 12 + month - 1 + k, 12)
        out.append(f"{y:04d}-{m0 + 1:02d}-{calendar.monthrange(y, m0 + 1)[1]:02d}")
    return out


MONTHS = month_ends()  # 2020-10-31 .. 2025-10-31: 61 columns, so the 12 and the 60 months change both exist


def monthly(latest: float | None, g1: float = 5.0, g5: float = 50.0) -> list[str]:
    """Cells of a 61-month series ending at `latest`; 12 and 60 months earlier it was g1 / g5 percent lower."""
    if latest is None:
        return [""] * len(MONTHS)
    cells = [latest / 1.2] * len(MONTHS)
    cells[-1], cells[-13], cells[-61] = latest, latest / (1 + g1 / 100), latest / (1 + g5 / 100)
    return [repr(c) for c in cells]


STATE_INFO = ["RegionID", "SizeRank", "RegionName", "RegionType", "StateName"]
COUNTY_INFO = ["RegionID", "SizeRank", "RegionName", "RegionType", "StateName", "State", "Metro", "StateCodeFIPS",
               "MunicipalCodeFIPS"]
ZIP_INFO = ["RegionID", "SizeRank", "RegionName", "RegionType", "StateName", "State", "City", "Metro", "CountyName"]
INFO = {"st": STATE_INFO, "co": COUNTY_INFO, "zc": ZIP_INFO}


def state_row(name: str, cells: list[str]) -> list:
    return [0, 0, name, "country" if name == "United States" else "state", name, *cells]


def county_row(state_fips: int, county_fips: int, cells: list[str]) -> list:  # the files drop the leading zeros
    return [0, 0, "Some County", "county", "XX", "XX", "", state_fips, county_fips, *cells]


def zip_row(zip_code: int, city: str, state: str, cells: list[str]) -> list:
    return [0, 0, zip_code, "zip", state, state, city, "", "", *cells]


def write_csv(path: Path, header: list[str], rows: list[list]) -> Path:
    with path.open("w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        w.writerows(rows)
    return path


def test_month_back():
    assert us.month_back(MONTHS, 0) == "2025-10-31"
    assert us.month_back(MONTHS, 12) == "2024-10-31"
    assert us.month_back(MONTHS, 60) == "2020-10-31"
    assert us.month_back(MONTHS, 61) is None
    assert us.month_back(MONTHS[-30:], 60) is None  # a file that does not reach back that far


def test_read_zillow_zip_codes(scratch: Path):
    path = write_csv(scratch / "zip.csv", ZIP_INFO + MONTHS, [
        zip_row(1001, "Agawam", "MA", monthly(300_000)),  # 01001: the file lost the leading zero
        zip_row(94110, "San Francisco", "CA", monthly(1_500_000, g1=-4, g5=25)),
        zip_row(10001, "", "NY", [""] * 60 + ["250000"]),  # a young series: no history, no city
        zip_row(99999, "Nowhere", "AK", monthly(None)),  # no values at all
        zip_row(5, "Zero", "NY", ["0"] * 61),  # zero is not a value either
    ])
    out, latest = us.read_zillow(path, "zc")
    assert latest == "2025-10-31"
    assert set(out) == {"01001", "94110", "10001"}
    assert out["01001"]["v"] == 300_000 and out["01001"]["city"] == "Agawam" and out["01001"]["state"] == "MA"
    assert out["01001"]["g1"] == pytest.approx(5.0) and out["01001"]["g5"] == pytest.approx(50.0)
    assert out["94110"]["g1"] == pytest.approx(-4.0) and out["94110"]["g5"] == pytest.approx(25.0)
    assert out["10001"] == {"v": 250_000, "state": "NY"}


def test_read_zillow_counties_and_states(scratch: Path):
    counties = write_csv(scratch / "county.csv", COUNTY_INFO + MONTHS, [
        county_row(6, 37, monthly(900_000)), county_row(36, 61, monthly(1_100_000, g1=2, g5=20)),
        county_row(1, 1, monthly(250_000))])
    out, _ = us.read_zillow(counties, "co")
    assert set(out) == {"06037", "36061", "01001"}
    assert out["36061"]["g1"] == pytest.approx(2.0)

    states = write_csv(scratch / "state.csv", STATE_INFO + MONTHS, [
        state_row("California", monthly(800_000)), state_row("New York", monthly(600_000)),
        state_row("United States", monthly(350_000))])
    out, _ = us.read_zillow(states, "st", {"California": "06", "New York": "36"})
    assert set(out) == {"06", "36"}  # the country row has no state id


def test_read_zillow_rejects_a_page_that_is_not_a_series(scratch: Path):
    path = scratch / "denied.csv"
    path.write_text("<html><body>Access denied by proxy</body></html>\n")
    with pytest.raises(ValueError, match="no monthly columns"):
        us.read_zillow(path, "zc")


# ------------------------------------------------------------------------------------------------ ACS files
def test_read_acs(scratch: Path):
    rows = [
        ("0100000US", "United States", "281900", "1", "1500", "2"),  # the country is not a layer
        ("0400000US06", "California", "715900", "100", "1900", "5"),
        ("0500000US06037", "Los Angeles County, California", "-666666666", "-555555555", "1700", "5"),  # no median
        ("0500000US72001", "Adjuntas Municipio, Puerto Rico", "90000", "100", "500", "5"),  # territory
        ("1400000US06037000100", "Census Tract 1", "", "", "1450", "9"),  # empty cell
        ("860Z200US00601", "ZCTA5 00601", "70000", "1", "600", "2"),  # ZCTAs are not filtered by state code
        ("860Z200US94110", "ZCTA5 94110", "1500000", "1", "2500", "2"),
    ]
    text = "\r\n".join("|".join(r) for r in [("GEO_ID", "NAME", "B25077_E001", "B25077_M001", "B25064_E001", "B25064_M001"),
                                             *rows]) + "\r\n"
    path = scratch / "acs.dat"
    path.write_bytes(("\ufeff" + text).encode("utf-8"))  # the bulk files carry a byte order mark
    out = us.read_acs(path, ("B25077_E001", "B25064_E001"))
    assert out == {
        ("st", "06"): {"B25077_E001": 715_900.0, "B25064_E001": 1_900.0},
        ("co", "06037"): {"B25077_E001": None, "B25064_E001": 1_700.0},
        ("tr", "06037000100"): {"B25077_E001": None, "B25064_E001": 1_450.0},
        ("zc", "00601"): {"B25077_E001": 70_000.0, "B25064_E001": 600.0},
        ("zc", "94110"): {"B25077_E001": 1_500_000.0, "B25064_E001": 2_500.0},
    }


def test_median_of_open_classes():
    value, rent = "B25077_E001", "B25064_E001"
    assert us.median_of({value: 450_000.0}, value) == (450_000.0, False)
    assert us.median_of({value: 2_000_001.0}, value) == (2_000_000.0, True)  # "$2,000,000+" is a floor
    assert us.median_of({value: 9_999.0}, value) == (None, False)  # "less than $10,000" is not a value
    assert us.median_of({value: 10_000.0}, value) == (10_000.0, False)
    assert us.median_of({rent: 3_501.0}, rent) == (3_500.0, True)
    assert us.median_of({rent: 99.0}, rent) == (None, False)
    assert us.median_of({value: None}, value) == (None, False)
    assert us.median_of({}, value) == (None, False)


# ------------------------------------------------------------------------------------------------ calibration
def test_calibration_fallback_chain():
    zillow = {"06037": 900_000, "06075": 1_200_000, "06001": 800_000, "36061": 600_000}
    acs = {"06037": 600_000, "06075": 600_000, "06001": 400_000, "36061": 400_000, "06999": 0}
    cal = us.calibrate(zillow, acs)
    assert cal.county == {"06037": 1.5, "06075": 2.0, "06001": 2.0, "36061": 1.5}
    assert cal.state == {"06": 2.0}  # the median of California's three counties; New York has only one
    assert cal.national == 1.75
    assert cal.factor("06037") == 1.5  # the county's own ratio
    assert cal.factor("06099") == 2.0  # another county of the state
    assert cal.factor("36999") == 1.75  # a state without a ratio: the country's
    assert cal.factor("06") == 2.0  # state level lookups work with a state code

    own = us.calibrate(zillow, acs, {"36": 700_000}, {"36": 500_000})
    assert own.state["36"] == pytest.approx(1.4)  # a state's own Zillow / ACS ratio beats the median of its counties
    assert us.calibrate({}, {}).national == 1.0


def test_calibration_factor_is_clipped():
    cal = us.Calibration({"06037": 9.0, "06075": 0.01}, {}, 1.0)
    assert (cal.factor("06037"), cal.factor("06075")) == (3.0, 0.5)


def test_fmt_density():
    assert us.fmt_density(1234.56) == 1235
    assert us.fmt_density(10.0) == 10
    assert us.fmt_density(9.84) == 9.8
    assert us.fmt_density(0.0123456) == 0.012


# ------------------------------------------------------------------------------------------------ merging
def zs(v: float, g1: float | None = None, g5: float | None = None) -> dict:
    return {"v": float(v), **({"g1": g1} if g1 is not None else {}), **({"g5": g5} if g5 is not None else {})}


def acs_rec(p=None, rent=None, inc=None, pop=None, hh=None, own=None, units=None, vacant=None, yb=None) -> dict:
    cols = {"B25077_E001": p, "B25064_E001": rent, "B19013_E001": inc, "B01003_E001": pop, "B25003_E001": hh,
            "B25003_E002": own, "B25002_E001": units, "B25002_E003": vacant, "B25035_E001": yb}
    return {k: None if v is None else float(v) for k, v in cols.items()}


# Price ratios (Zillow / ACS): counties 06037 1.5, 06075 1.5, 06001 2.0, 36061 1.5; states 06 1.6 and 36 1.5 from the
# state files; the country 1.5. Rent ratios: 06037 2.0, 06075 2.0, so 2.0 everywhere.
MERGE_ZHVI = {
    "st": {"": {"06": zs(800_000), "36": zs(600_000)}},
    "co": {"": {"06037": zs(900_000, 5.04, 600.0), "06075": zs(1_200_000), "06001": zs(800_000),
                "36061": zs(600_000)},
           "A": {"06037": zs(700_000, -3.26)}},
    "zc": {"": {"90001": zs(500_000, 2.0, 30.0), "00601": zs(100_000)},
           "A": {"90001": zs(400_000, 3.0, 40.0)},
           "3": {"90001": zs(520_000, 9.0, 55.0)}},
}
MERGE_ZORI = {"co": {"06037": {"v": 3_000.0}, "06075": {"v": 3_600.0}}, "zc": {"90001": {"v": 120.0}}}
MERGE_ACS = {
    ("st", "06"): acs_rec(p=500_000),
    ("st", "36"): acs_rec(p=400_000),
    ("co", "06037"): acs_rec(p=600_000, rent=1_500, pop=10_000_000),
    ("co", "06075"): acs_rec(p=600_000, rent=1_800),
    ("co", "06001"): acs_rec(p=400_000),
    ("co", "36061"): acs_rec(p=400_000),
    ("co", "06099"): acs_rec(p=500_000),  # no Zillow value: the state's ratio
    ("co", "48001"): acs_rec(p=400_000),  # no Zillow value and no state ratio: the country's
    ("zc", "90001"): acs_rec(p=450_000, rent=1_600, inc=62_500, hh=3_000, own=900),
    ("zc", "00601"): acs_rec(p=80_000),  # a territory
    ("tr", "06037000100"): acs_rec(p=400_000, rent=1_250, inc=100_000, pop=4_000, hh=1_500, own=900, units=2_000,
                                   vacant=200, yb=1962),
    ("tr", "06037000200"): acs_rec(p=2_000_001),  # top-coded: "$2,000,000+"
    ("tr", "06037000300"): acs_rec(p=9_999, rent=99, inc=2_499, pop=4_000),  # bottom-coded: nothing but the people
    ("tr", "06037000400"): acs_rec(p=400_000, inc=80_000, hh=10, own=5, units=40, vacant=4, yb=1970),  # 10 households
    ("tr", "06037000500"): acs_rec(p=20_000, rent=1_250, inc=100_000, hh=500),  # implausible ratios
    ("tr", "06037000600"): acs_rec(p=9_999),  # nothing usable
}
MERGE_LAND = {("co", "06037"): 10_000.0, ("tr", "06037000100"): 2.0, ("tr", "06037000300"): 4.0}


@pytest.fixture(scope="module")
def merged() -> dict:
    return us.build_properties(MERGE_ZHVI, MERGE_ZORI, MERGE_ACS, MERGE_LAND, {"90001": "06037"})


def test_zillow_values_win_and_keep_their_facets(merged: dict):
    assert merged[("zc", "90001")] == {
        "p": 500_000, "g1": 2.0, "g5": 30.0, "p_A": 400_000, "g1_A": 3.0, "g5_A": 40.0,
        "p_3": 520_000,  # a bedroom series is a price only: no growth, even if the file had it
        # Zillow's rent of $120 is not a market rent: the ACS median x 2.0
        "rent": 3_200, "yld": 7.68, "inc": 62_500, "p2i": 8.0, "own": 30.0,
    }
    assert merged[("st", "06")] == {"p": 800_000}  # Zillow's value, not the ACS median x anything
    assert merged[("co", "06037")] == {
        "p": 900_000, "g1": 5.0,  # g5 = +600 % is not a plausible index change: left out
        "p_A": 700_000, "g1_A": -3.3, "rent": 3_000, "yld": 4.0, "pop": 10_000_000, "den": 1_000,
    }


def test_areas_without_zillow_data_use_the_acs_median_rescaled(merged: dict):
    assert merged[("co", "06099")] == {"p": 800_000}  # 500,000 x California's ratio 1.6
    assert merged[("co", "48001")] == {"p": 700_000}  # 400,000 x the national ratio 1.75
    assert merged[("tr", "06037000100")] == {  # x the county's ratio 1.5 and the rent ratio 2.0
        "p": 600_000, "rent": 2_500, "yld": 5.0, "inc": 100_000, "p2i": 6.0, "own": 60.0, "vac": 10.0, "yb": 1962,
        "pop": 4_000, "den": 2_000,
    }


def test_open_classes_and_small_counts(merged: dict):
    assert merged[("tr", "06037000200")] == {"p": 3_000_000}  # the $2M+ floor x 1.5
    assert merged[("tr", "06037000300")] == {"pop": 4_000, "den": 1_000}  # bottom classes are not values
    assert ("tr", "06037000600") not in merged  # nothing left: no empty entry
    # 10 households: no income, tenure or year built (too few to publish), but 40 housing units give a vacancy rate
    assert merged[("tr", "06037000400")] == {"p": 600_000, "vac": 10.0}
    # a price of 30,000 against a rent of 2,500 (100 % a year) and an income of 100,000 (0.3 years): ratios left out
    assert merged[("tr", "06037000500")] == {"p": 30_000, "rent": 2_500, "inc": 100_000}


def test_areas_outside_the_states_are_dropped(merged: dict):
    assert ("zc", "00601") not in merged  # a ZIP code area with no county: Puerto Rico and the like


# ------------------------------------------------------------------------------------------------ boundaries
def test_feature_ids_and_land_area():
    assert us.feature_id("st", {"STATEFP": "06"}) == "06"
    assert us.feature_id("tr", {"GEOID": "06037000100"}) == "06037000100"
    assert us.feature_id("zc", {"GEOID20": "90001"}) == "90001"
    assert us.feature_id("zc", {"ZCTA5CE10": "90001"}) == "90001"  # older field names
    assert us.land_km2({"ALAND": 2_500_000}) == 2.5
    assert us.land_km2({"ALAND20": 4e6}) == 4.0
    assert us.land_km2({"ALAND": 0}) is None


def test_drop_territories():
    geoms = np.array([box(0, 0, 1, 1)] * 4, dtype=object)
    attrs, kept = us.drop_territories("st", [{"STATEFP": f} for f in ("06", "56", "60", "72")], geoms)
    assert [a["STATEFP"] for a in attrs] == ["06", "56"] and len(kept) == 2
    attrs, kept = us.drop_territories("tr", [{"GEOID": "06037000100"}, {"GEOID": "72001000100"}], geoms[:2])
    assert [a["GEOID"] for a in attrs] == ["06037000100"] and len(kept) == 1
    zctas = [{"GEOID20": "00601"}]  # ZIP code areas are matched to counties later
    assert us.drop_territories("zc", zctas, geoms[:1])[0] is zctas


def test_assign_counties():
    counties = np.array([box(-122, 37, -121, 39), box(-121, 37, -120, 39)], dtype=object)
    zctas = np.array([
        box(-121.9, 37.2, -121.5, 37.6),  # inside the first county
        box(-120.8, 38.0, -120.5, 38.4),  # inside the second
        box(-121.6, 36.95, -121.4, 36.99),  # 0.03 degrees off the coast: the nearest county
        box(-100, 30, -99.9, 30.1),  # nowhere near: no county
    ], dtype=object)
    got = us.assign_counties(["A", "B", "C", "D"], zctas, ["c1", "c2"], counties)
    assert got == {"A": "c1", "B": "c2", "C": "c1"}


def test_names():
    states = [{"STATEFP": "06", "STUSPS": "CA", "NAME": "California"}]
    counties = [{"GEOID": "06037", "NAMELSAD": "Los Angeles County", "NAME": "Los Angeles"},
                {"GEOID": "06999", "NAME": "Nowhere"}, {"GEOID": "72001", "NAME": "Adjuntas"}]
    names = us.Names(states, counties, {"90001": "Los Angeles, CA"}, {"90001": "06037", "90002": "06037"})
    assert names.of("st", "06", {"NAME": "California"}) == "California"
    assert names.of("co", "06037", {}) == "Los Angeles County, CA"
    assert names.of("co", "06999", {}) == "Nowhere, CA"
    assert names.of("co", "72001", {}) == "Adjuntas"  # a state we have no abbreviation for
    assert names.of("zc", "90001", {}) == "90001 Los Angeles, CA"
    assert names.of("zc", "90002", {}) == "90002 Los Angeles County, CA"  # Zillow names no place: the county
    assert names.of("zc", "90003", {}) == "90003"
    assert names.of("tr", "06037101110", {"NAME": "1011.10"}) == "Tract 1011.10, Los Angeles County, CA"
    assert names.of("tr", "06037101110", {}) == "Tract 101110, Los Angeles County, CA"


def test_west_of_dateline_drops_the_aleutians_beyond_it():
    out = us.west_of_dateline(np.array([box(-179, 51, -170, 55), box(172, 51, 179, 55)], dtype=object))
    assert out[0].bounds == (-179.0, 51.0, -170.0, 55.0)
    assert out[1].is_empty


def test_repair_invalid_repairs_self_intersections_and_honours_a_degree_scale_threshold():
    from housemap.common.geom import repair_invalid

    square = box(0, 0, 0.001, 0.001)  # 1e-6 square degrees: far below the default 1.0 threshold, above 1e-10
    bowtie = Polygon([(0, 0), (1, 1), (1, 0), (0, 1)])
    out = repair_invalid(np.array([square, bowtie], dtype=object), 1e-10)
    assert out[0].equals(square)  # valid, and not mistaken for a collapsed part
    assert out[1].is_valid and out[1].geom_type == "MultiPolygon" and out[1].area == pytest.approx(0.5)


def test_simplify_lonlat_keeps_shared_borders_shared_and_rings_counter_clockwise():
    wiggly = [(-121.0 + (0.0001 if i % 2 else 0.0), 37.0 + i / 10) for i in range(11)]  # the border of two polygons
    left, right = Polygon([(-122, 37), *wiggly, (-122, 38)]), Polygon([(-120, 37), *wiggly, (-120, 38)])
    out = us.simplify_lonlat(np.array([left, right], dtype=object), 0.01)
    assert [len(g.exterior.coords) for g in out] == [5, 5]  # the wiggle is gone on both sides
    assert all(g.exterior.is_ccw for g in out)
    assert shapely.coverage_is_valid(out)
    precise = us.simplify_lonlat(np.array([box(-121.1234567, 37.1234567, -120.5, 37.9)], dtype=object), 0.0001)
    assert precise[0].bounds[:2] == (-121.12346, 37.12346)  # five decimal places


STATE_FIELDS = [("STATEFP", "C", 2, 0), ("STUSPS", "C", 2, 0), ("NAME", "C", 40, 0), ("ALAND", "N", 18, 0)]
COUNTY_FIELDS = [("STATEFP", "C", 2, 0), ("GEOID", "C", 5, 0), ("NAME", "C", 40, 0), ("NAMELSAD", "C", 60, 0),
                 ("ALAND", "N", 18, 0)]
ZCTA_FIELDS = [("GEOID20", "C", 5, 0), ("ALAND20", "N", 18, 0)]
TRACT_FIELDS = [("STATEFP", "C", 2, 0), ("GEOID", "C", 11, 0), ("NAME", "C", 12, 0), ("ALAND", "N", 18, 0)]

# Two states made of two counties each and a territory, in (west, south, east, north) boxes; the ZIP code areas and
# tracts halve the counties. All of them lie west of the antimeridian, and the boxes tile each other exactly.
STATE_BOXES = {"06": ("CA", "California", (-122, 37, -120, 39)), "36": ("NY", "New York", (-75, 40, -73, 42)),
               "72": ("PR", "Puerto Rico", (-67, 18, -66, 19))}
COUNTY_BOXES = {"06037": ("Los Angeles", "Los Angeles County", (-122, 37, -121, 39)),
                "06075": ("San Francisco", "San Francisco County", (-121, 37, -120, 39)),
                "36061": ("New York", "New York County", (-75, 40, -74, 42)),
                "36047": ("Kings", "Kings County", (-74, 40, -73, 42)),
                "72001": ("Adjuntas", "Adjuntas Municipio", (-67, 18, -66, 19))}
ZCTA_BOXES = {"90001": (-122, 37, -121, 38), "90002": (-122, 38, -121, 39), "94110": (-121, 37, -120, 38),
              "94103": (-121, 38, -120, 39), "10001": (-75, 40, -74, 41), "10002": (-75, 41, -74, 42),
              "11201": (-74, 40, -73, 41), "11202": (-74, 41, -73, 42), "00601": (-67, 18, -66, 19)}
TRACT_BOXES = {"06037000100": (-122, 37, -121, 38), "06037000200": (-122, 38, -121, 39),
               "06075000100": (-121, 37, -120, 38), "06075000200": (-121, 38, -120, 39),
               "36061000100": (-75, 40, -74, 41), "36061000200": (-75, 41, -74, 42),
               "36047000100": (-74, 40, -73, 41), "36047000200": (-74, 41, -73, 42),
               "72001000100": (-67, 18, -66, 19)}
LAND_M2 = 1_000_000_000  # 1,000 km2 for every polygon


def write_shapes(zip_path: Path, fields: list[tuple], records: list[tuple[tuple, tuple]]) -> Path:
    """A zipped polygon shapefile like the Census Bureau's: `records` are (box, attribute values), rings clockwise."""
    base = zip_path.with_suffix("")
    with shapefile.Writer(str(base), shapeType=shapefile.POLYGON) as w:
        for f in fields:
            w.field(*f)
        for (x0, y0, x1, y1), values in records:
            w.poly([[(x0, y0), (x0, y1), (x1, y1), (x1, y0), (x0, y0)]])
            w.record(*values)
    with zipfile.ZipFile(zip_path, "w") as zf:
        for ext in ("shp", "shx", "dbf"):
            part = base.with_suffix(f".{ext}")
            zf.write(part, f"{base.name}.{ext}")
            part.unlink()
    return zip_path


def test_read_shapes(scratch: Path, spatial):
    path = write_shapes(scratch / "counties.zip", COUNTY_FIELDS,
                        [(b, (fips[:2], fips, name, lsad, LAND_M2)) for fips, (name, lsad, b) in COUNTY_BOXES.items()])
    attrs, geoms = us.read_shapes(path)
    assert [a["GEOID"] for a in attrs] == list(COUNTY_BOXES)
    assert attrs[0]["NAMELSAD"] == "Los Angeles County" and us.land_km2(attrs[0]) == 1000.0
    assert geoms[0].bounds == (-122.0, 37.0, -121.0, 39.0)


def test_write_level_keeps_the_layers_metrics_and_the_features_in_scope(scratch: Path):
    names = us.Names([{"STATEFP": "06", "STUSPS": "CA", "NAME": "California"}],
                     [{"GEOID": "06037", "NAMELSAD": "Los Angeles County"}], {"90001": "Los Angeles, CA"},
                     {"90001": "06037", "10001": "36061"})
    attrs = [{"GEOID20": z} for z in ("90001", "90002", "00601", "10001")]
    geoms = np.array([box(-122, 37, -121, 38), box(-122, 38, -121, 39), box(-67, 18, -66, 19),
                      box(-75, 40, -74, 41)], dtype=object)
    props = {("zc", "90001"): {"p": 500_000, "p_A": 400_000, "pop": 1_000, "n": 9},  # `n` is not a ZIP layer metric
             ("zc", "90002"): {},  # no data
             ("zc", "00601"): {"p": 100_000},  # no county
             ("zc", "10001"): {"p": 1_400_000}}
    out = scratch / "zc.geojsonl"
    stats = us.write_level(us.LEVELS["zc"], attrs, geoms, props, names, out)
    assert (stats["features"], stats["of"], stats["cover"]) == (2, 4, None)
    feats = [json.loads(line)["properties"] for line in out.read_text().splitlines()]
    assert feats == [{"id": "90001", "nm": "90001 Los Angeles, CA", "p": 500_000, "p_A": 400_000, "pop": 1_000},
                     {"id": "10001", "nm": "10001", "p": 1_400_000}]

    only = us.write_level(us.LEVELS["zc"], attrs, geoms, props, names, scratch / "zc6.geojsonl", states={"06"})
    assert only["features"] == 1  # `states` restricts a partial build


def test_write_level_covers_the_states(scratch: Path):
    names = us.Names([{"STATEFP": "06", "STUSPS": "CA", "NAME": "California"},
                      {"STATEFP": "36", "STUSPS": "NY", "NAME": "New York"}], [], {}, {})
    attrs = [{"STATEFP": "06"}, {"STATEFP": "36"}]
    geoms = np.array([box(-122, 37, -120, 39), box(-75, 40, -73, 42)], dtype=object)
    props = {("st", "06"): {"p": 800_000}, ("st", "36"): {"p": 600_000}}
    stats = us.write_level(us.LEVELS["st"], attrs, geoms, props, names, scratch / "st.geojsonl")
    west, south, east, north = stats["cover"]["bounds"]
    assert west <= -122 and south <= 37 and east >= -73 and north >= 42
    assert len(stats["cover"]["parts"]) >= 2  # California and New York are not one box


# ------------------------------------------------------------------------------------------------ vintages
def test_newest_year_probes_newest_first(monkeypatch):
    probed = []

    def head(url, **kwargs):
        probed.append(url)
        return SimpleNamespace(status_code=200 if "2022" in url else 401)  # a vintage answers 401 until it is published

    monkeypatch.setattr(us.requests, "head", head)
    assert us.newest_year(us.TIGER_URL, range(2024, 2020, -1), kind="state") == 2022
    assert len(probed) == 3 and "GENZ2024" in probed[0] and "GENZ2023" in probed[1]

    monkeypatch.setattr(us.requests, "head", lambda url, **kwargs: SimpleNamespace(status_code=404))
    with pytest.raises(RuntimeError, match="no vintage"):
        us.newest_year(us.TIGER_URL, range(2024, 2022, -1), kind="state")


def http_error(status: int) -> requests.HTTPError:
    return requests.HTTPError(f"{status} Error", response=SimpleNamespace(status_code=status))


def fake_acs_server(monkeypatch, online: dict[int, int | None], failure=None):
    """Replace the downloader: `online[year]` tables of that vintage exist (None: all), the others answer 401; years not
    listed answer 404. Returns the list of requested (year, table)."""
    asked = []
    order = list(us.ACS_TABLES)

    def fake_download(url, dest, **kwargs):
        year, table = re.search(r"acsdt5y(\d{4})-(\w+)\.dat", url).groups()
        asked.append((int(year), table))
        if failure is not None and int(year) == failure[0]:
            raise failure[1]
        if int(year) not in online:
            raise http_error(404)
        count = online[int(year)]
        if count is not None and order.index(table) >= count:
            raise http_error(401)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(f"{year} {table}")
        return dest

    monkeypatch.setattr(us, "download", fake_download)
    return asked


def test_fetch_acs_skips_a_vintage_that_is_only_partly_online(scratch: Path, monkeypatch):
    raw = scratch / "raw-acs"
    asked = fake_acs_server(monkeypatch, {2025: 1, 2024: None, 2023: None})  # 2025: the first table only, 404 for 2026
    assert us.fetch_acs(raw, range(2026, 2020, -1)) == 2024
    assert asked[:3] == [(2026, "b25077"), (2025, "b25077"), (2025, "b25064")]  # stops at the first missing table
    folder = us.acs_folder(raw, 2024)
    assert {p.name for p in folder.glob("*.dat")} == {f"{t}.dat" for t in us.ACS_TABLES}
    assert all((folder / f"{t}.dat").read_text() == f"2024 {t}" for t in us.ACS_TABLES)  # nothing of 2025 mixed in
    assert not any(y == 2023 for y, _ in asked)  # the newest complete vintage wins


def test_fetch_acs_takes_the_newest_vintage_when_it_is_complete(scratch: Path, monkeypatch):
    asked = fake_acs_server(monkeypatch, {2025: None, 2024: None})
    assert us.fetch_acs(scratch / "raw-acs-new", range(2026, 2020, -1)) == 2025
    assert {y for y, _ in asked} == {2026, 2025}


def test_fetch_acs_fails_loudly(scratch: Path, monkeypatch):
    fake_acs_server(monkeypatch, {2024: 3})
    with pytest.raises(RuntimeError, match="no ACS 5-year vintage"):
        us.fetch_acs(scratch / "raw-acs-partial", [2025, 2024])  # nothing complete: pinning an unpublished year fails
    with pytest.raises(RuntimeError, match="no ACS 5-year vintage"):
        us.fetch_acs(scratch / "raw-acs-pinned", [2026])

    fake_acs_server(monkeypatch, {2025: None, 2024: None}, failure=(2025, http_error(503)))
    with pytest.raises(requests.HTTPError):  # a server error is not "not published": do not fall back silently
        us.fetch_acs(scratch / "raw-acs-503", range(2026, 2020, -1))


def test_tiger_file_takes_the_newest_vintage_that_exists(scratch: Path, monkeypatch):
    monkeypatch.setattr(us.requests, "head",
                        lambda url, **kwargs: SimpleNamespace(status_code=200 if "GENZ2020" in url else 404))
    fetched = []
    monkeypatch.setattr(us, "fetch", lambda url, dest: fetched.append(url) or dest)
    us.tiger_file("zcta520", scratch / "raw-vintage", 2024)  # ZIP code areas are only published for 2020
    assert fetched == ["https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_zcta520_500k.zip"]


# ------------------------------------------------------------------------------------------------ end to end
FACET_FACTOR = {"": 1.0, "H": 1.1, "A": 0.7, "1": 0.5, "2": 0.8, "3": 1.0, "4": 1.4, "5": 1.8}
E2E_STATES = {"California": 800_000, "New York": 600_000, "United States": 350_000}
E2E_COUNTIES = {(6, 37): 900_000, (6, 75): 1_200_000, (36, 61): 1_100_000, (36, 47): 800_000}
E2E_ZIPS = {"90001": ("Los Angeles", "CA", 500_000), "94110": ("San Francisco", "CA", 1_500_000),
            "10001": ("New York", "NY", 1_400_000), "11201": ("Brooklyn", "NY", 900_000),
            "00601": ("Adjuntas", "PR", 100_000)}
E2E_RENT_COUNTIES = {(6, 37): 3_000, (6, 75): 3_600}
E2E_RENT_ZIPS = {"90001": ("Los Angeles", "CA", 120), "94110": ("San Francisco", "CA", 3_600)}
E2E_ACS = {
    "0100000US": acs_rec(p=300_000, pop=330_000_000),
    "0400000US06": acs_rec(p=500_000, rent=1_800, pop=39_000_000),
    "0400000US36": acs_rec(p=400_000, rent=1_500, pop=19_000_000),
    "0400000US72": acs_rec(p=150_000, pop=3_200_000),
    "0500000US06037": acs_rec(p=600_000, rent=1_500, pop=10_000_000),
    "0500000US06075": acs_rec(p=800_000, rent=1_800, pop=800_000),
    "0500000US36061": acs_rec(p=550_000, pop=1_600_000),
    "0500000US36047": acs_rec(p=400_000, pop=2_600_000),
    "0500000US72001": acs_rec(p=100_000),
    "860Z200US90001": acs_rec(p=450_000, rent=1_600, inc=62_500, pop=50_000, hh=3_000, own=900, units=4_000,
                              vacant=200, yb=1955),
    "860Z200US90002": acs_rec(p=300_000),
    "860Z200US94110": acs_rec(p=1_000_000, rent=2_400),
    "860Z200US00601": acs_rec(p=80_000),
    "1400000US06037000100": acs_rec(p=400_000, rent=1_250, inc=100_000, pop=4_000, hh=1_500, own=900, units=2_000,
                                    vacant=200, yb=1962),
    "1400000US06037000200": acs_rec(p=2_000_001),
    "1400000US06075000100": acs_rec(p=700_000, pop=2_000),
    "1400000US36061000100": acs_rec(p=500_000),
    "1400000US72001000100": acs_rec(p=50_000, pop=1_000),
}


def zillow_rows(level: str, factor: float) -> list[list]:
    if level == "st":
        return [state_row(name, monthly(v * factor)) for name, v in E2E_STATES.items()]
    if level == "co":
        return [county_row(s, c, monthly(v * factor)) for (s, c), v in E2E_COUNTIES.items()]
    return [zip_row(int(z), city, st, monthly(v * factor)) for z, (city, st, v) in E2E_ZIPS.items()]


def zori_rows(level: str) -> list[list]:
    if level == "co":
        return [county_row(s, c, monthly(v)) for (s, c), v in E2E_RENT_COUNTIES.items()]
    return [zip_row(int(z), city, st, monthly(v)) for z, (city, st, v) in E2E_RENT_ZIPS.items()]


def write_acs_tables(folder: Path, records: dict[str, dict]) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for table, columns in us.ACS_TABLES.items():
        lines = ["|".join(["GEO_ID", "NAME", *columns, "B00000_M001"])]
        for gid, rec in records.items():
            cells = ["" if rec.get(c) is None else repr(rec[c]) for c in columns]
            lines.append("|".join([gid, "name", *cells, "9"]))
        (folder / f"{table}.dat").write_bytes(("\ufeff" + "\r\n".join(lines) + "\r\n").encode("utf-8"))


def prepare_raw(root: Path) -> Path:
    """What the CLI would download, as small synthetic files in the cache location it looks at first."""
    raw = root / "data" / "raw" / "us-homes"
    (raw / "tiger").mkdir(parents=True)
    (raw / "zillow").mkdir()
    write_shapes(raw / "tiger" / "state.zip", STATE_FIELDS,
                 [(b, (fips, abbr, name, LAND_M2)) for fips, (abbr, name, b) in STATE_BOXES.items()])
    write_shapes(raw / "tiger" / "county.zip", COUNTY_FIELDS,
                 [(b, (fips[:2], fips, name, lsad, LAND_M2)) for fips, (name, lsad, b) in COUNTY_BOXES.items()])
    write_shapes(raw / "tiger" / "zcta520.zip", ZCTA_FIELDS, [(b, (z, LAND_M2)) for z, b in ZCTA_BOXES.items()])
    write_shapes(raw / "tiger" / "tract.zip", TRACT_FIELDS,
                 [(b, (g[:2], g, str(int(g[5:]) // 100), LAND_M2)) for g, b in TRACT_BOXES.items()])
    for facet, stem in us.ZHVI_STEMS.items():
        for level, label in us.ZILLOW_LEVEL.items():
            name = us.ZHVI_URL.format(level=label, stem=stem).rsplit("/", 1)[1]
            write_csv(raw / "zillow" / name, INFO[level] + MONTHS, zillow_rows(level, FACET_FACTOR[facet]))
    for level in us.ZORI_LEVELS:
        name = us.ZORI_URL.format(level=us.ZILLOW_LEVEL[level]).rsplit("/", 1)[1]
        write_csv(raw / "zillow" / name, INFO[level] + MONTHS, zori_rows(level))
    write_acs_tables(us.acs_folder(raw, 2024), E2E_ACS)
    return raw


def run_cli(root: Path, *args: str) -> subprocess.CompletedProcess:
    cmd = [sys.executable, "-m", "housemap.datasets.us_homes", "--acs-year", "2024", *args]
    done = subprocess.run(cmd, cwd=PIPELINE, env={**os.environ, "HOUSEMAP_ROOT": str(root)}, capture_output=True,
                          text=True, timeout=900)
    assert done.returncode == 0, (done.stdout + done.stderr)[-3000:]
    return done


def tile_features(path: Path) -> dict[str, dict[str, dict]]:
    """{tile layer: {feature id: properties}} for every feature in a PMTiles archive."""
    reader = pytest.importorskip("pmtiles.reader")
    mvt = pytest.importorskip("mapbox_vector_tile")
    out: dict[str, dict[str, dict]] = {}
    with path.open("rb") as fh:
        for _, data in reader.all_tiles(reader.MmapSource(fh)):
            data = gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
            for name, layer in mvt.decode(data).items():
                for feature in layer["features"]:
                    out.setdefault(name, {}).setdefault(str(feature["properties"]["id"]), feature["properties"])
    return out


def metrics_of(props: dict) -> dict:
    return {k: v for k, v in props.items() if k not in ("id", "nm")}


@pytest.mark.skipif(shutil.which("tippecanoe") is None, reason="tippecanoe is not installed")
def test_cli_end_to_end(scratch: Path, spatial):
    root = scratch / "root"
    prepare_raw(root)
    done = run_cli(root)
    assert "ACS 2020-2024 5-year estimates" in done.stdout

    entry = json.loads((root / "build" / "manifest" / "us-homes.json").read_text())
    validate_entry(entry)
    assert (entry["id"], entry["country"], entry["kind"], entry["quality"]) == ("us-homes", "US", "area", "index")
    assert entry["period"] == "Zillow 2025-10 (monthly); ACS 2020-2024 5-year estimates"
    assert entry["facets"] == {"types": ["A", "H"], "beds": [1, 2, 3, 4, 5], "cross": False}
    assert entry["rows"] == 2 + 4 + 5 + 4  # states, counties, ZIP code areas, tracts that have any data
    layers = {l["id"]: l for l in entry["layers"]}
    assert [(i, l["minzoom"], l["maxzoom"]) for i, l in layers.items()] == [
        ("st", 2, 4), ("co", 5, 7), ("zc", 8, 10), ("tr", 11, 11)]
    assert layers["zc"]["core"]["facetMetrics"] == ["p", "g1", "g5"]  # the type facets exist for these only
    assert layers["zc"]["core"]["bedMetrics"] == ["p"]  # bedrooms: prices only
    assert layers["tr"]["core"]["facets"] == "base" and "rent" in layers["tr"]["core"]["metrics"]
    west, south, east, north = entry["bounds"]
    assert west <= -122 and south <= 37 and east >= -73 and north >= 42
    assert len(entry["parts"]) >= 2 and not any(b[1] < 30 for b in entry["parts"])  # no Puerto Rico

    tiles = tile_features(root / "build" / "tiles" / "us-homes.pmtiles")
    assert set(tiles) == {"st", "co", "zc", "tr"}
    assert set(tiles["st"]) == {"06", "36"}  # no territory
    assert set(tiles["co"]) == {"06037", "06075", "36061", "36047"}
    assert set(tiles["zc"]) == {"90001", "90002", "94110", "10001", "11201"}  # no data: 94103 ...; no county: 00601
    assert set(tiles["tr"]) == {"06037000100", "06037000200", "06075000100", "36061000100"}

    assert tiles["st"]["06"]["nm"] == "California" and tiles["co"]["06037"]["nm"] == "Los Angeles County, CA"
    assert tiles["zc"]["90001"]["nm"] == "90001 Los Angeles, CA"
    assert tiles["zc"]["90002"]["nm"] == "90002 Los Angeles County, CA"
    assert tiles["tr"]["06037000100"]["nm"] == "Tract 1, Los Angeles County, CA"

    assert metrics_of(tiles["zc"]["90001"]) == {
        "p": 500_000, "g1": 5.0, "g5": 50.0, "p_A": 350_000, "g1_A": 5.0, "g5_A": 50.0, "p_H": 550_000, "g1_H": 5.0,
        "g5_H": 50.0, "p_1": 250_000, "p_2": 400_000, "p_3": 500_000, "p_4": 700_000, "p_5": 900_000,
        "rent": 3_200, "yld": 7.68, "inc": 62_500, "p2i": 8.0, "own": 30.0, "vac": 5.0, "yb": 1955, "pop": 50_000,
        "den": 50,
    }
    assert tiles["zc"]["94110"]["p"] == 1_500_000 and tiles["zc"]["94110"]["rent"] == 3_600
    assert metrics_of(tiles["zc"]["90002"]) == {"p": 450_000}  # no Zillow data: the ACS median x the county's 1.5
    assert metrics_of(tiles["tr"]["06037000100"]) == {
        "p": 600_000, "rent": 2_500, "yld": 5.0, "inc": 100_000, "p2i": 6.0, "own": 60.0, "vac": 10.0, "yb": 1962,
        "pop": 4_000, "den": 4.0}
    assert tiles["tr"]["06037000200"]["p"] == 3_000_000  # a top-coded tract
    assert tiles["tr"]["36061000100"]["p"] == 1_000_000  # 500,000 x New York County's 2.0
    assert not any("_" in k for t in tiles["tr"].values() for k in t)  # tracts carry all homes only


def test_cli_levels_and_states_options(scratch: Path, spatial):
    root = scratch / "root-partial"
    prepare_raw(root)
    run_cli(root, "--levels", "st,co", "--states", "06", "--skip-tiles")
    stage = root / "data" / "stage" / "us-homes"
    ids = {lvl: sorted(json.loads(line)["properties"]["id"] for line in (stage / f"{lvl}.geojsonl").read_text().splitlines())
           for lvl in ("st", "co")}
    assert ids == {"st": ["06"], "co": ["06037", "06075"]}
    assert not (stage / "zc.geojsonl").exists() and not (stage / "tr.geojsonl").exists()
