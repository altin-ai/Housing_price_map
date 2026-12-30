import csv
import io
import json
import zipfile
from pathlib import Path

import numpy as np
import pytest
import shapely
from pyproj import Transformer
from shapely.geometry import Polygon

from housemap.datasets import ca_census as ca

TO_3347 = Transformer.from_crs(4326, 3347, always_xy=True)
MID_CLASS = 400_000 + 0.5 ** ca.BIN_SHAPE * 100_000  # median of households spread over $400,000-$499,999


def make_zip(path: Path, pid: str, header: list[str], rows: list[list], trailing_blank: bool = True) -> Path:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(header)
    w.writerows(rows)
    text = "\ufeff" + buf.getvalue() + ("\n\n" if trailing_blank else "")
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr(f"{pid}.csv", text)
    return path


# ------------------------------------------------------------------------------------------------ small helpers
def test_split_dguid():
    assert ca.split_dguid("2021A000011124") == ("ca", "1")
    assert ca.split_dguid("2021A000235") == ("pr", "35")
    assert ca.split_dguid("2021A00053520005") == ("csd", "3520005")
    assert ca.split_dguid("2021S0503535") == ("cma", "535")
    assert ca.split_dguid("2021S0504015") == ("cma", "015")  # census agglomerations share the CMA layer
    assert ca.split_dguid("2021S05075350302.01") == ("ct", "5350302.01")
    assert ca.split_dguid("2021S051235200001") == ("da", "35200001")
    assert ca.split_dguid("2021A00043520") is None  # census divisions are not a layer


def test_median_from_bins():
    counts = [0] * 13
    counts[7] = 100  # all households in $400,000-$499,999 -> halfway through the class, skewed to its low end
    assert ca.median_from_bins(counts) == pytest.approx(MID_CLASS)
    counts = [10, 0, 0, 0, 0, 0, 0, 40, 0, 0, 0, 0, 0]  # the 25th of 50 households is the 15th of 40 in the class
    assert ca.median_from_bins(counts) == pytest.approx(400_000 + ((25 - 10) / 40) ** ca.BIN_SHAPE * 100_000)
    assert ca.median_from_bins([0] * 12 + [100]) is None  # median inside the open top class
    assert ca.median_from_bins([0] * 7 + [10] + [0] * 5) is None  # fewer than MIN_N households


def vals(total: dict, median: dict, classes: dict[str, dict]) -> dict:
    out = {ca.VALUE_TOTAL: total, ca.VALUE_MEDIAN: median}
    out.update({label: {} for label, _, _ in ca.VALUE_BINS})
    out.update(classes)
    return out


def test_facet_cell_published_and_interpolated():
    cell = vals({"D": 100, "S": 50, "T": 50, "tot": 220}, {"D": 480_000, "tot": 450_000},
                {"$400,000 to $499,999": {"D": 100, "S": 50, "T": 50, "tot": 220}})
    assert ca.facet_cell(cell, ("D",)) == (100, 480_000)  # one column: the published median
    n, med = ca.facet_cell(cell, ("D", "S", "T"))  # H: summed classes, interpolated
    assert n == 200 and med == pytest.approx(MID_CLASS)
    assert ca.facet_cell(cell, ("S",)) == (50, pytest.approx(MID_CLASS))  # no published median -> interpolated


def test_value_props_facet_codes_and_usd():
    cell = vals({"tot": 100, "D": 60, "S": 0, "T": 0}, {"tot": 450_000, "D": 500_000},
                {"$400,000 to $499,999": {"tot": 100, "D": 60}})
    rec = {"beds": {"": cell, "3": cell, "0": vals({"tot": 5}, {"tot": 300_000}, {})}}
    props, base = ca.value_props(rec, 1.5)
    assert base == 450_000
    assert props["p"] == 300_000 and props["n"] == 100  # 450,000 CAD / 1.5, 3 significant figures
    assert props["p_D"] == 333_000 and props["p_D3"] == 333_000 and props["p_3"] == 300_000
    assert not any(k.endswith("0") for k in props)  # 5 households: below MIN_N, omitted
    assert "p_S" not in props and "p_T3" not in props  # no households of that type


# ------------------------------------------------------------------------------------------------ table readers
VALUE_HEADER = (["REF_DATE", "GEO", "DGUID", "Age of primary household maintainer (9)",
                 "Presence of mortgage payments (3)", "Number of bedrooms (6)", "Statistics (3C)",
                 "Value (owner-estimated) of dwelling (16)", "Coordinate"]
                + [x for h in ("Total - Structural type of dwelling[1]", "Single-detached house[2]",
                               "Apartment in a building that has five or more storeys[3]", "Other attached dwelling[4]")
                   for x in ("Structural type of dwelling (10):" + h, "Symbol")])


def value_row(geo, dguid, label, tot, d, a5, oa, age="Total - Age of primary household maintainer", bed="Total - Number of bedrooms"):
    return ["2021", geo, dguid, age, "Total - Presence of mortgage payments", bed, "Number of private households", label,
            "1.1.1.1.1.1", tot, "", d, "", a5, "", oa, ""]


def test_read_value_table(tmp_path):
    rows = [
        value_row("Ontario", "2021A000235", "Total - Value (owner-estimated) of dwelling", 100, 60, 30, 10),
        value_row("Ontario", "2021A000235", "$400,000 to $499,999", 100, 60, 30, 10),
        value_row("Ontario", "2021A000235", "Median value of dwelling $", 450000, 500000, "", 300000),
        value_row("Ontario", "2021A000235", "$400,000 to $499,999", 3, 3, 0, 0, age="25 to 34 years"),
        value_row("Ontario", "2021A000235", "$400,000 to $499,999", 7, 7, 0, 0, bed="2 bedrooms"),
        value_row("Elsewhere", "2021A000999", "$400,000 to $499,999", 1, 1, 0, 0),  # unknown level code: skipped
    ]
    path = make_zip(tmp_path / "v.zip", "98100257", VALUE_HEADER, rows)
    out = ca.read_value_table(path, "98100257", {"pr", "ca"}, condo=False)
    assert set(out) == {("pr", "35")}
    rec = out[("pr", "35")]
    assert rec["nm"] == "Ontario" and set(rec["beds"]) == {"", "2"}
    assert rec["beds"][""]["$400,000 to $499,999"] == {"tot": 100.0, "D": 60.0, "a5": 30.0, "oa": 10.0}
    assert rec["beds"][""][ca.VALUE_MEDIAN]["a5"] is None  # suppressed cell
    assert rec["beds"]["2"]["$400,000 to $499,999"]["tot"] == 7.0  # the 25-34 row was filtered out


def test_read_income_pop_tenure_rent(tmp_path):
    inc_header = ["REF_DATE", "GEO", "DGUID", "Household size (7)", "Household type including census family structure  (11)",
                  "Coordinate", "Household income statistics (6):Number of households (2021)[1]", "Symbol",
                  "Household income statistics (6):Median household total income (2020) (2020 constant dollars)[3]", "Symbol"]
    inc_rows = [["2021", "Canada", "2021A000011124", "Total - Households by household size",
                 "Total \u2013 Household type including census family structure", "1.1", 100, "", 84000, ""],
                ["2021", "Canada", "2021A000011124", "Total - Households by household size", "One-person households",
                 "1.2", 30, "", 50000, ""]]
    inc = ca.read_income_table(make_zip(tmp_path / "i.zip", "98100057", inc_header, inc_rows), "98100057", {"ca"})
    assert inc == {("ca", "1"): {"inc": 84000.0, "hh": 100.0}}

    pop_header = ["REF_DATE", "GEO", "DGUID", "Coordinate", "Population and dwelling counts (5): Population, 2021 [1]",
                  "Symbols", "Population and dwelling counts (5): Total private dwellings, 2021 [2]", "Symbols",
                  "Population and dwelling counts (5): Private dwellings occupied by usual residents, 2021 [3]", "Symbols",
                  "Population and dwelling counts (5): Land area in square kilometres, 2021 [4]", "Symbols",
                  "Population and dwelling counts (5): Population density per square kilometre, 2021 [5]", "Symbols"]
    pop_rows = [["2021", "35200001", "2021S051235200001", "1.1", 600, "", 250, "", 230, "", 0.5, "", 1200, ""],
                ["2021", "35200002", "2021S051235200002", "1.2", "", "", "", "", "", "", 0.3, "", "", ""]]
    pop = ca.read_pop_table(make_zip(tmp_path / "p.zip", "98100015", pop_header, pop_rows), "98100015", {"da"})
    assert pop[("da", "35200001")] == {"pop": 600.0, "dw": 250.0, "occ": 230.0, "area": 0.5, "den": 1200.0}
    assert pop[("da", "35200002")]["pop"] is None

    ten_header = ["REF_DATE", "GEO", "DGUID", "Condominium status (3)", "Number of bedrooms (6)", "Household size (8)",
                  "Statistics (3C)", "Structural type of dwelling (10)", "Coordinate", "Tenure (4):Total - Tenure[1]",
                  "Symbol", "Tenure (4):Owner[2]", "Symbol"]
    ten_row = ["2021", "Ontario", "2021A000235", "Total - Condominium status", "Total - Number of bedrooms",
               "Total - Household size", "Number of private households", "Total - Structural type of dwelling", "1",
               5000, "", 3300, ""]
    needle = (b",Total - Condominium status,Total - Number of bedrooms,Total - Household size,"
              b"Number of private households,Total - Structural type of dwelling,")
    ten = ca.read_tenure_table(make_zip(tmp_path / "t.zip", "98100239", ten_header, [ten_row]), "98100239", needle, {"pr"})
    assert ten == {("pr", "35"): {"own": 3300.0, "all": 5000.0}}

    rent_header = ["REF_DATE", "GEO", "DGUID", "Shelter-cost-to-income ratio (9)",
                   "Household type including census family structure (16)", "Statistics (3C)",
                   "Household total income groups (14)", "Shelter cost (12)", "Coordinate",
                   "Tenure including presence of mortgage payments and subsidized housing (7):Total[1]", "Symbol",
                   "Tenure including presence of mortgage payments and subsidized housing (7):Renter[5]", "Symbol"]
    rent_row = ["2021", "Ontario", "2021A000235", "Total - Shelter-cost-to-income ratio",
                "Total - Household type including census family structure", "Number of private households",
                "Total - Total income of household", "Median shelter cost", "1", 1500, "", 1300, ""]
    rent = ca.read_rent_table(make_zip(tmp_path / "r.zip", "98100253", rent_header, [rent_row]), "98100253", {"pr"})
    assert rent == {("pr", "35"): 1300.0}


# ------------------------------------------------------------------------------------------------ properties
def test_build_properties():
    cell = vals({"tot": 100}, {"tot": 450_000}, {})
    tables = {
        "values": {("csd", "1"): {"nm": "A", "beds": {"": cell}}, ("csd", "2"): {"nm": "B", "beds": {"": vals({"tot": 5}, {"tot": 9}, {})}}},
        "income": {("csd", "1"): {"inc": 90_000.0, "hh": 100.0}, ("csd", "2"): {"inc": 90_000.0, "hh": 10.0}},
        "rent": {("pr", "35"): 1500.0},
        "tenure": {("csd", "1"): {"own": 66.0, "all": 100.0}, ("csd", "2"): {"own": 3.0, "all": 5.0}},
        "pop": {("da", "7"): {"pop": 40.0, "dw": 20.0, "occ": 15.0, "area": 8.0, "den": None},
                ("da", "8"): {"pop": 4000.0, "dw": 10.0, "occ": 10.0, "area": 1.0, "den": 4000.4},
                ("da", "9"): {"pop": None, "dw": None, "occ": None, "area": 2.0, "den": None},
                ("da", "6"): {"pop": 3.0, "dw": None, "occ": None, "area": 400.0, "den": 0.0}},  # published as 0.0
    }
    props = ca.build_properties(tables, 1.5)
    assert props[("csd", "1")] == {"p": 300_000, "n": 100, "inc": 60_000, "p2i": 5.0, "own": 66.0}
    assert ("csd", "2") not in props  # every metric is below the minimum base
    assert props[("pr", "35")] == {"rent": 1000}
    assert props[("da", "7")] == {"pop": 40, "den": 5.0, "vac": 25.0}  # density < 10 keeps one decimal
    assert props[("da", "8")] == {"pop": 4000, "den": 4000}  # < MIN_N dwellings: no vacancy share
    assert props[("da", "9")] == {}
    assert props[("da", "6")] == {"pop": 3, "den": 0.0075}  # remote areas keep two significant figures


# ------------------------------------------------------------------------------------------------ geometry
def square(lon: float, lat: float, w: float, wiggle: float = 0.0, side: str = "right") -> Polygon:
    x0, y0 = TO_3347.transform(lon, lat)
    x1, y1 = TO_3347.transform(lon + w, lat + w)
    mid = [(x1 + (wiggle if i % 2 else -wiggle), y0 + (y1 - y0) * i / 8) for i in range(9)]
    if side == "right":
        return Polygon([(x0, y0), *mid, (x1, y1), (x0, y1)])
    return Polygon([(x1, y0), (x1, y1), (x1 + (x1 - x0), y1), (x1 + (x1 - x0), y0)])


def test_simplify_to_wgs84_keeps_shared_borders():
    left = Polygon([(0, 0)] + [(1000 + (3 if i % 2 else -3), 125 * i) for i in range(9)] + [(0, 1000)])
    right = Polygon([(2000, 0), (2000, 1000)] + [(1000 + (3 if i % 2 else -3), 125 * (8 - i)) for i in range(9)])
    shift = np.array([TO_3347.transform(-79.4, 43.7)])[0]
    shift_geoms = shapely.transform(np.array([left, right], dtype=object), lambda xy: xy + shift - np.array([1000, 500]))
    out = ca.simplify_to_wgs84(shift_geoms, 100.0)  # tolerance^2 is the area threshold
    assert all(g.is_valid and not g.is_empty for g in out)
    assert shapely.get_num_coordinates(out).sum() < shapely.get_num_coordinates(shift_geoms).sum()
    shared = out[0].intersection(out[1])
    assert shared.length > 0.004  # one common straight border, no slivers or gaps between the neighbours
    assert out[0].union(out[1]).area == pytest.approx(out[0].area + out[1].area, rel=1e-6)
    lon, lat = out[0].exterior.coords[0]
    assert -79.5 < lon < -79.3 and 43.6 < lat < 43.8 and round(lon, 5) == lon
    assert shapely.is_ccw(out[0].exterior)  # RFC 7946 winding


def test_dissolve_duplicates():
    a, b = Polygon([(0, 0), (1, 0), (1, 1)]), Polygon([(1, 0), (2, 0), (1, 1)])
    c = Polygon([(5, 5), (6, 5), (6, 6)])
    attrs = [{"CMAUID": "505", "n": 1}, {"CMAUID": "505", "n": 2}, {"CMAUID": "932", "n": 3}]
    out_attrs, out_geoms = ca.dissolve_duplicates(attrs, np.array([a, b, c], dtype=object), "CMAUID")
    assert [x["CMAUID"] for x in out_attrs] == ["505", "932"]
    assert out_geoms[0].area == pytest.approx(a.area + b.area) and out_geoms[1].equals(c)


def test_feature_name():
    assert ca.feature_name("pr", {"PRENAME": "Quebec / Qu\u00e9bec"}, {}) == "Quebec"
    assert ca.feature_name("csd", {"CSDNAME": "Westmount", "PRUID": "24"}, {}) == "Westmount, QC"
    assert ca.feature_name("ct", {"CTUID": "5350302.01", "CTNAME": "0302.01"}, {"535": "Toronto"}) == "Toronto CT 0302.01"
    assert ca.feature_name("da", {"DAUID": "35200001"}, {}) == "DA 35200001"


def test_priced_csd_uids():
    props = {("csd", "2"): {"p": 1}, ("csd", "1"): {"p": 2, "inc": 3}, ("csd", "3"): {"inc": 4}, ("cma", "9"): {"p": 5}}
    assert ca.priced_csd_uids(props) == ["1", "2"]  # sorted, CSDs with a price only


def test_repair_geometry():
    bowtie = Polygon([(0, 0), (10, 10), (10, 0), (0, 10)])  # self-intersecting
    fixed = ca.repair_geometry(bowtie)
    assert fixed.is_valid and fixed.area == pytest.approx(50.0)
    tiny_part = shapely.MultiPolygon([Polygon([(0, 0), (10, 0), (10, 10), (0, 10)]),
                                      Polygon([(20, 0), (20.5, 0), (20.5, 0.5), (20, 0.5)])])
    assert ca.repair_geometry(tiny_part).geom_type == "Polygon"  # the 0.25 m2 sliver is dropped
    holed = Polygon([(0, 0), (10, 0), (10, 10), (0, 10)], [[(2, 2), (2.5, 2), (2.5, 2.5), (2, 2.5)]])
    assert not list(ca.repair_geometry(holed).interiors)  # so is the 0.25 m2 hole


def test_write_level_drops_empty_and_oversized(tmp_path):
    sq = lambda x: Polygon([(x, 0), (x + 100, 0), (x + 100, 100), (x, 100)])  # noqa: E731
    shift = np.array(TO_3347.transform(-79.4, 43.7))
    geoms = shapely.transform(np.array([sq(0), sq(100), sq(200), sq(300)], dtype=object), lambda xy: xy + shift)
    attrs = [{"DAUID": "1", "LANDAREA": 0.5}, {"DAUID": "2", "LANDAREA": 0.5},  # 2 has no metrics
             {"DAUID": "3", "LANDAREA": 5000.0}, {"DAUID": "4", "LANDAREA": 1.0}]
    props = {("da", "1"): {"pop": 10, "den": 20}, ("da", "3"): {"pop": 5}, ("da", "4"): {"pop": 7, "vac": None}}
    dst = tmp_path / "da.geojsonl"
    st = ca.write_level(ca.LEVELS["da"], attrs, geoms, props, {}, dst)
    feats = [json.loads(line) for line in dst.read_text().splitlines()]
    assert st["features"] == 2 and st["of"] == 4
    assert [f["properties"] for f in feats] == [{"id": "1", "nm": "DA 1", "pop": 10, "den": 20},
                                                {"id": "4", "nm": "DA 4", "pop": 7}]  # nulls are omitted
    assert feats[0]["geometry"]["type"] == "Polygon"


def test_write_level_keeps_only_the_layers_metrics(tmp_path):
    shift = np.array(TO_3347.transform(-79.4, 43.7))
    geoms = shapely.transform(np.array([Polygon([(0, 0), (100, 0), (100, 100), (0, 100)])], dtype=object), lambda xy: xy + shift)
    props = {("csd", "7"): {"p": 300_000, "p_D2": 400_000, "n": 50, "n_D2": 20, "p2i": 4.0, "own": 60.0, "inc": 70_000,
                            "pop": 900, "den": 40, "vac": 5.0}}
    dst = tmp_path / "csdp.geojsonl"
    ca.write_level(ca.LEVELS["csdp"], [{"CSDUID": "7", "CSDNAME": "X", "PRUID": "35"}], geoms, props, {}, dst)
    out = json.loads(dst.read_text())["properties"]
    assert out == {"id": "7", "nm": "X, ON", "p": 300_000, "p_D2": 400_000, "n": 50, "n_D2": 20, "p2i": 4.0, "own": 60.0}
