"""World dataset: modelled home prices for every country (inputs, model, layer and the CLI end to end)."""
from __future__ import annotations

import gzip
import json
import os
import shutil
import subprocess
import sys
import zipfile
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from shapely.geometry import box, mapping, shape

from housemap.common.manifest import validate_entry
from housemap.datasets import world
from housemap.datasets import world_sources as src

PIPELINE = Path(__file__).resolve().parents[1]
SCRATCH = PIPELINE.parent / "tmp"
KM2 = world.area_km2(box(0, 0, 1, 1))  # one degree square at the equator, about 12,364 km2


@pytest.fixture(scope="module")
def scratch():
    SCRATCH.mkdir(exist_ok=True)
    d = SCRATCH / f"test-world-{os.getpid()}"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    yield d
    shutil.rmtree(d, ignore_errors=True)


# ------------------------------------------------------------------------------------------------ source tables
def wb_frame(rows: dict[str, dict[str, float]], year: int = 2023) -> pd.DataFrame:
    """The World Bank table as `load_wb_all` returns it: iso3 -> gni_atlas, gdp_usd, den, hom and their years."""
    df = pd.DataFrame.from_dict(rows, orient="index")
    for col in ("gni_atlas", "gdp_usd", "den", "hom"):
        if col not in df:
            df[col] = np.nan
        df[f"{col}_year"] = df[col].map(lambda v: year if pd.notna(v) else np.nan)
    return df


def imf_frame(rows: dict[str, tuple[float, int]]) -> pd.DataFrame:
    return pd.DataFrame.from_dict(rows, orient="index", columns=["gdp_imf", "gdp_imf_year"])


def un_frame(sizes: dict[int, float]) -> pd.DataFrame:
    return pd.DataFrame({"hh_size": sizes, "hh_year": 2020.0}).rename_axis("iso_n3")


def place(pid: str, *, iso3: str | None = None, n3: int | None = None, sub: str = "S1", pop: float = 0.0,
          geom=None, part: bool = False) -> world.Place:
    return world.Place(id=pid, name=pid, iso3=iso3, iso_n3=n3, subregion=sub, pop=pop,
                       geom=geom if geom is not None else box(0, 0, 1, 1), part=part)


# ------------------------------------------------------------------------------------------------ places
GERMANY, JAPAN = box(6, 47, 15, 55), box(130, 31, 142, 45)
KOSOVO, NAURU, KOREA = box(20, 42, 21, 43), box(166, -1, 167, 0), box(125, 38, 130, 43)
AUSTRALIA, ASHMORE = box(113, -39, 153, -14), box(123, -13, 124, -12)
ENGLAND, WALES, SCOTLAND, N_IRELAND = box(-5, 50, 2, 55), box(-7.5, 51.5, -5.5, 53), box(-6, 55.2, -2, 58), box(-8, 54, -6, 55)
POPULATION = {"ENG": 56_290_000, "WLS": 3_153_000, "SCT": 5_463_000, "NIR": 1_894_000}


def feature(props: dict, geom) -> dict:
    return {"type": "Feature", "properties": props, "geometry": mapping(geom)}


def country(cc: str, a3: str, n3: str, name: str, sub: str, pop: float, geom) -> dict:
    return feature({"ISO_A2_EH": cc, "ISO_A3_EH": a3, "ISO_N3_EH": n3, "NAME": name, "NAME_EN": name, "SUBREGION": sub,
                    "POP_EST": pop}, geom)


def unit(gu: str, geom, adm0: str = "GBR") -> dict:
    return feature({"ADM0_A3": adm0, "GU_A3": gu, "SUBREGION": "Northern Europe", "POP_EST": POPULATION.get(gu, 1)}, geom)


def natural_earth() -> tuple[dict, dict]:
    countries = [
        country("DE", "DEU", "276", "Germany", "Western Europe", 83_000_000, GERMANY),
        country("JP", "JPN", "392", "Japan", "Eastern Asia", 125_000_000, JAPAN),
        country("XK", "-99", "-99", "Kosovo", "Western Europe", 100 * world.area_km2(KOSOVO), KOSOVO),
        country("NR", "NRU", "520", "Nauru", "Micronesia", 10 * world.area_km2(NAURU), NAURU),
        country("KP", "PRK", "408", "North Korea", "Eastern Asia", 26_000_000, KOREA),
        country("BV", "BVT", "074", "Bouvet Island", "Seven seas (open ocean)", 0, box(3, -55, 4, -54)),
        country("AU", "AUS", "036", "Ashmore and Cartier Is.", "Australia and New Zealand", 0, ASHMORE),
        country("AU", "AUS", "036", "Australia", "Australia and New Zealand", 25_000_000, AUSTRALIA),
        country("-99", "-99", "-99", "Somaliland", "Eastern Africa", 4_000_000, box(44, 8, 48, 11)),
        country("AQ", "ATA", "010", "Antarctica", "Antarctica", 4_000, box(-180, -85, 180, -70)),
        country("GB", "GBR", "826", "United Kingdom", "Northern Europe", 67_000_000, box(-8, 50, 2, 58)),
    ]
    units = [unit("ENG", ENGLAND), unit("WLS", WALES), unit("SCT", SCOTLAND), unit("NIR", N_IRELAND),
             unit("FXX", box(10, 10, 11, 11), adm0="FRA")]
    return ({"type": "FeatureCollection", "features": countries}, {"type": "FeatureCollection", "features": units})


def test_area_km2_is_an_equal_area_measure():
    assert KM2 == pytest.approx(12_364, rel=0.002)
    assert world.area_km2(box(0, 60, 1, 61)) == pytest.approx(6_089, rel=0.01)  # a degree square shrinks with cos(lat)


def test_places_from_natural_earth():
    countries, units = natural_earth()
    places = {p.id: p for p in world.places_from_natural_earth(countries, units)}
    # no Antarctica, no area without a code (Somaliland), the UK only through its map units
    assert sorted(places) == ["AU", "BV", "DE", "GB", "GB-NIR", "GB-SCT", "JP", "KP", "NR", "XK"]
    de = places["DE"]
    assert (de.name, de.iso3, de.iso_n3, de.subregion, de.part) == ("Germany", "DEU", 276, "Western Europe", False)
    assert (places["XK"].iso3, places["XK"].iso_n3) == ("XKX", None)  # the codes the World Bank uses; no UN numeric code
    au = places["AU"]  # the most populous feature names the country; the others are merged into it
    assert au.name == "Australia" and au.pop == 25_000_000
    assert au.geom.area == pytest.approx(AUSTRALIA.area + ASHMORE.area)
    gb = places["GB"]  # England and Wales are one place: the area the detailed UK dataset covers
    assert (gb.name, gb.iso3, gb.iso_n3, gb.part) == ("England and Wales", "GBR", 826, True)
    assert gb.pop == POPULATION["ENG"] + POPULATION["WLS"]
    assert gb.geom.area == pytest.approx(ENGLAND.area + WALES.area)
    assert (places["GB-SCT"].name, places["GB-SCT"].part) == ("Scotland", True)
    assert places["GB-NIR"].pop == POPULATION["NIR"]


def test_places_from_natural_earth_needs_all_four_uk_parts():
    countries, units = natural_earth()
    units["features"] = [f for f in units["features"] if f["properties"]["GU_A3"] != "SCT"]
    with pytest.raises(RuntimeError, match="3 of the 4"):
        world.places_from_natural_earth(countries, units)


# ------------------------------------------------------------------------------------------------ model
def test_income_per_capita_falls_back_from_gni_to_gdp_to_the_imf():
    wb = wb_frame({"AAA": {"gni_atlas": 50_000, "gdp_usd": 40_000}, "BBB": {"gdp_usd": 30_000},
                   "CCC": {"gni_atlas": float("nan"), "gdp_usd": 0}, "EEE": {}})
    imf = imf_frame({"CCC": (20_000, 2022)})
    assert world.income_per_capita("AAA", wb, imf) == (50_000.0, "gni", 2023)
    assert world.income_per_capita("BBB", wb, imf) == (30_000.0, "gdp", 2023)
    assert world.income_per_capita("CCC", wb, imf) == (20_000.0, "imf", 2022)  # no GNI, a GDP of zero is no value
    assert world.income_per_capita("EEE", wb, imf) is None
    assert world.income_per_capita("DDD", wb, imf) is None  # in no table
    assert world.income_per_capita(None, wb, imf) is None


def test_household_sizes_fall_back_to_the_sub_region_then_the_world():
    places = [place("A", n3=1, sub="S1"), place("B", n3=2, sub="S1"), place("C", n3=3, sub="S1"),
              place("D", n3=4, sub="S2"), place("E", sub="S1"),
              # the UK parts share one numeric code: they count once in the medians
              place("U1", n3=826, sub="S3"), place("U2", n3=826, sub="S3"), place("U3", n3=826, sub="S3")]
    sizes = world.household_sizes(places, un_frame({1: 2.0, 2: 4.0, 826: 5.0}))
    assert sizes["A"] == (2.0, "un") and sizes["B"] == (4.0, "un")
    assert sizes["U1"] == sizes["U3"] == (5.0, "un")
    assert sizes["C"] == (3.0, "region")  # the median of the UN values of S1
    assert sizes["E"] == (3.0, "region")  # no numeric code (Kosovo)
    assert sizes["D"] == (4.0, "world")  # S2 has no value: the median of 2, 4 and 5
    with pytest.raises(RuntimeError, match="matches none"):
        world.household_sizes(places, un_frame({999: 2.0}))


def test_the_model_formulas():
    assert world.home_price(10_000, 2.5) == pytest.approx(57_500)  # 2.3 x GNI per household
    assert world.household_income(10_000, 2.5) == pytest.approx(10_000)  # 40% of it


def test_safety_index():
    assert world.safety_index(0) == world.safety_index(-1) == 100
    assert [world.safety_index(h) for h in (0.2, 1, 5, 10, 20)] == [95, 82, 54, 39, 23]
    assert world.safety_index(50) == world.safety_index(300) == 0  # the ceiling
    rates = [0, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100]
    scores = [world.safety_index(h) for h in rates]
    assert scores == sorted(scores, reverse=True) and all(0 <= s <= 100 for s in scores)


def test_fmt_density():
    assert [world.fmt_density(d) for d in (881.4, 12.6, 3.14159, 0.5, 0.0123)] == [881, 13, 3.1, 0.5, 0.012]


def test_model_places_builds_the_tile_properties():
    places = [
        place("AA", iso3="AAA", n3=1, pop=1e6),
        place("BB", iso3="BBB", n3=2, pop=1e6),
        place("CC", iso3="CCC", n3=3, pop=1e6),
        place("DD", iso3="DDD", n3=4, sub="S2", pop=1000 * KM2),
        place("EE", iso3="EEE", n3=5, sub="S2"),
        place("P1", iso3="PPP", n3=6, pop=1000 * KM2, part=True),
    ]
    wb = wb_frame({
        "AAA": {"gni_atlas": 10_000, "den": 50.0, "hom": 1.0},
        "BBB": {"gdp_usd": 8_000, "hom": 20.0},  # no GNI: the GDP; no density: Natural Earth's
        "CCC": {"den": 5.3},  # no income: no price
        "PPP": {"gni_atlas": 20_000, "den": 9.9, "hom": 0.5},  # a part of a country has its own density
    })
    model = world.model_places(places, wb, imf_frame({"DDD": (6_000, 2022)}), un_frame({1: 2.5, 2: 4.0, 6: 3.0}))
    props = {p.id: v for p, v in model.rows}
    base = {"q": 2, "u": 50}
    assert props == {
        "AA": {"id": "AA", "nm": "AA", **base, "p": 57_500, "inc": 10_000, "den": 50, "saf": 82},
        "BB": {"id": "BB", "nm": "BB", **base, "p": 73_600, "inc": 12_800, "den": 81, "saf": 23},
        "CC": {"id": "CC", "nm": "CC", **base, "den": 5.3},
        "DD": {"id": "DD", "nm": "DD", **base, "p": 41_400, "inc": 7_200, "den": 1_000},  # IMF, the world median 3.0
        "P1": {"id": "P1", "nm": "P1", **base, "p": 138_000, "inc": 24_000, "den": 1_000, "saf": 90},
    }  # EE has no value at all: no feature
    assert model.income_source == {"AA": "gni", "BB": "gdp", "DD": "imf", "P1": "gni"}
    assert model.household_source == {"AA": "un", "BB": "un", "DD": "world", "P1": "un"}
    assert model.income_years == [2023, 2023, 2022, 2023]
    assert model.not_modelled == ["CC", "EE"]


# ------------------------------------------------------------------------------------------------ inputs
def test_parse_wb_indicator_keeps_the_values_inside_the_window():
    rows = [
        {"countryiso3code": "AAA", "value": 12.5, "date": "2023"},
        {"countryiso3code": "BBB", "value": None, "date": "2023"},  # empty
        {"countryiso3code": "CCC", "value": 3.0, "date": "2009"},  # older than the window
        {"countryiso3code": "DDD", "value": 7.0, "date": "2026"},  # newer
        {"countryiso3code": "", "value": 1.0, "date": "2023"},  # an aggregate
    ]
    assert src.parse_wb_indicator(rows, "den", 2017, 2025).to_dict("index") == {"AAA": {"den": 12.5, "den_year": 2023}}


def test_wb_window_follows_the_calendar(monkeypatch):
    asked = []

    def fake(url: str, name: str) -> list:
        asked.append((url, name))
        return [{"countryiso3code": "AAA", "value": 1.0, "date": "2018"},
                {"countryiso3code": "BBB", "value": 2.0, "date": "2010"}]

    monkeypatch.setattr(src, "_wb_json", fake)
    gni = src.load_wb_indicator("gni_atlas", today=date(2026, 3, 1))
    assert "date=2018:2026" in asked[0][0] and asked[0][1] == "wb_NY.GNP.PCAP.CD.json"
    assert list(gni.index) == ["AAA"]  # 2010 is too old for an income value
    hom = src.load_wb_indicator("hom", today=date(2026, 3, 1))
    assert "date=2012:2026" in asked[1][0] and list(hom.index) == ["AAA"]  # homicides are reported later: 14 years
    hom = src.load_wb_indicator("hom", today=date(2024, 3, 1))
    assert "date=2010:2024" in asked[2][0] and list(hom.index) == ["AAA", "BBB"]


def test_parse_imf_gdp_pc_stops_at_the_last_finished_year():
    payload = {"values": {"NGDPDPC": {
        "ERI": {"2019": 600.0, "2021": 620.0, "2022": None, "2031": 999.0},  # 2031 is a projection
        "OLD": {"2005": 100.0}, "NIL": {"2022": None}}}}
    out = src.parse_imf_gdp_pc(payload, 2018, 2025)
    assert out.to_dict("index") == {"ERI": {"gdp_imf": 620.0, "gdp_imf_year": 2021}}
    with pytest.raises(RuntimeError, match="unexpected IMF payload"):
        src.parse_imf_gdp_pc({"values": {}}, 2018, 2025)


def write_un_xlsx(path: Path, rows: list[tuple[str, int, str, float]]) -> None:
    """A minimal workbook shaped like the UN DESA table (inline strings, a sheet of the same name)."""
    header = ["Notes", "Country or area", "ISO Code", "Reference date (dd/mm/yyyy)",
              "Average household size (number of members)"]

    def cell(ref: str, v) -> str:
        return f'<c r="{ref}" t="inlineStr"><is><t>{v}</t></is></c>' if isinstance(v, str) else f'<c r="{ref}"><v>{v}</v></c>'

    table = [header[1:], *[[n, code, d, size] for n, code, d, size in rows]]
    sheet = "".join(f'<row r="{i}">' + "".join(cell(f"{'ABCD'[j]}{i}", v) for j, v in enumerate(r)) + "</row>"
                    for i, r in enumerate(table, start=3))  # two lines of notes above the header, as in the real file
    sheet = "".join(f'<row r="{i}">{cell(f"A{i}", "note")}</row>' for i in (1, 2)) + sheet
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("xl/workbook.xml", f'<workbook {ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/'
                   'relationships"><sheets><sheet name="HH size and composition 2022" sheetId="1" r:id="rId1"/>'
                   "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/'
                   '2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/worksheets/sheet1.xml", f"<worksheet {ns}><sheetData>{sheet}</sheetData></worksheet>")


def test_load_household_size_keeps_the_latest_survey_of_a_country(scratch: Path, monkeypatch):
    raw = scratch / "un"
    raw.mkdir()
    write_un_xlsx(raw / "undesa_pd_2022_hh-size-composition.xlsx", [
        ("Germany", 276, "31/12/2010", 2.1), ("Germany", 276, "31/12/2020", 2.0), ("Japan", 392, "01/10/2015", 2.3),
        ("No size", 12, "01/01/2020", "..")])  # a row without a number is skipped
    monkeypatch.setattr(src, "RAW", raw)
    out = src.load_household_size()
    assert out["hh_size"].to_dict() == {276: 2.0, 392: 2.3}
    assert out.at[276, "hh_year"] == 2020.0


# ------------------------------------------------------------------------------------------------ output
def test_write_layer_orients_the_polygons_and_drops_unset_properties(scratch: Path):
    clockwise = shape({"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]]})
    assert not clockwise.exterior.is_ccw
    dst = scratch / "layer.geojsonl"
    n = world.write_layer([(place("AA", geom=clockwise), {"id": "AA", "nm": "Ålesund", "q": 2, "p": 1000})], dst)
    (line,) = dst.read_text(encoding="utf-8").splitlines()
    f = json.loads(line)
    assert n == 1 and f["properties"] == {"id": "AA", "nm": "Ålesund", "q": 2, "p": 1000}
    assert shape(f["geometry"]).exterior.is_ccw  # MVT wants counter-clockwise exteriors in this pipeline


def test_world_bounds_and_year_range():
    assert world.world_bounds([place("A", geom=box(-178.5, -59.2, 20, 10)), place("B", geom=box(0, 0, 179.9, 83.1))]) == [
        -179, -60, 180, 84]
    assert world.world_bounds([place("A", geom=box(-190, -89.9, 20, 10)), place("B", geom=box(0, 0, 200, 89))]) == [
        -180, -85, 180, 85]
    assert world.year_range([2022, 2022]) == "2022" and world.year_range([2025, 2018, 2022]) == "2018-2025"


# ------------------------------------------------------------------------------------------------ the CLI
def write_wb(path: Path, rows: list[dict]) -> None:
    path.write_text(json.dumps([{"page": 1, "pages": 1, "per_page": 500, "total": len(rows)}, rows]))


def prepare_raw(root: Path) -> Path:
    """What the CLI would download, as small synthetic files in the cache location it looks at first."""
    raw = root / "data" / "raw" / "world"
    raw.mkdir(parents=True)
    countries, units = natural_earth()
    (raw / "ne_50m_admin_0_countries.geojson").write_text(json.dumps(countries))
    (raw / "ne_50m_admin_0_map_units.geojson").write_text(json.dumps(units))
    year = str(date.today().year - 1)

    def row(iso3: str, value: float) -> dict:
        return {"countryiso3code": iso3, "value": value, "date": year}

    write_wb(raw / "wb_countries.json", [{"id": iso3, "region": {"id": "ECS"}}
                                         for iso3 in ("DEU", "JPN", "XKX", "NRU", "PRK", "GBR", "AUS")]
             + [{"id": "WLD", "region": {"id": "NA"}}])  # region "NA" marks an aggregate
    write_wb(raw / "wb_NY.GDP.PCAP.CD.json", [row("DEU", 45_000), row("AUS", 60_000)])
    write_wb(raw / "wb_NY.GNP.PCAP.CD.json", [row("DEU", 50_000), row("JPN", 40_000), row("XKX", 5_000),
                                              row("GBR", 45_000), row("WLD", 12_000)])
    write_wb(raw / "wb_EN.POP.DNST.json", [row("DEU", 240), row("JPN", 340), row("PRK", 200), row("GBR", 270)])
    write_wb(raw / "wb_VC.IHR.PSRC.P5.json", [row("DEU", 1.0), row("JPN", 0.2), row("GBR", 1.0)])
    (raw / "imf_NGDPDPC.json").write_text(json.dumps({"values": {"NGDPDPC": {
        "NRU": {str(date.today().year - 2): 8_000, str(date.today().year + 3): 99_999}}}}))
    write_un_xlsx(raw / "undesa_pd_2022_hh-size-composition.xlsx", [
        ("Germany", 276, "31/12/2020", 2.0), ("Japan", 392, "01/10/2020", 2.2), ("United Kingdom", 826, "27/03/2021", 2.4),
        ("Australia", 36, "09/08/2021", 2.5)])
    return raw


def run_cli(root: Path, *args: str) -> subprocess.CompletedProcess:
    done = subprocess.run([sys.executable, "-m", "housemap.datasets.world", *args], cwd=PIPELINE, capture_output=True,
                          env={**os.environ, "HOUSEMAP_ROOT": str(root)}, text=True, timeout=600)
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
                for f in layer["features"]:
                    out.setdefault(name, {}).setdefault(str(f["properties"]["id"]), f["properties"])
    return out


EXPECTED_IDS = {"AU", "DE", "GB", "GB-NIR", "GB-SCT", "JP", "KP", "NR", "XK"}  # not Antarctica, Somaliland, Bouvet Island


@pytest.mark.skipif(shutil.which("tippecanoe") is None, reason="tippecanoe is not installed")
def test_cli_end_to_end(scratch: Path):
    root = scratch / "root"
    raw = prepare_raw(root)
    done = run_cli(root, "--clean-raw")
    assert "10 places, 9 with data, 8 with a price; income: 6 World Bank GNI, 1 World Bank GDP, 1 IMF; household size: " \
           "6 UN, 1 sub-region median, 1 world median" in done.stdout
    assert "no income value (no price): Bouvet Island, North Korea" in done.stdout
    assert not raw.exists()  # --clean-raw
    assert not (root / "data" / "stage" / "world").exists()

    entry = json.loads((root / "build" / "manifest" / "world.json").read_text())
    validate_entry(entry)
    assert (entry["id"], entry["country"], entry["kind"], entry["quality"]) == ("world", "ZZ", "area", "modeled")
    assert [(l["id"], l["minzoom"], l["maxzoom"]) for l in entry["layers"]] == [("wc", 0, 5)]
    assert entry["metrics"] == ["p", "inc", "den", "saf"]
    assert entry["facets"] == {"types": [], "beds": [], "cross": False}  # no home types or bedrooms
    assert entry["rows"] == 9
    assert entry["bounds"] == [-8, -39, 167, 58]
    y = date.today().year
    assert entry["period"] == f"income {y - 2}-{y - 1}, households 2022"
    assert "IMF values used for: Nauru" in entry["notes"] and "{" not in entry["notes"]

    tiles = tile_features(root / "build" / "tiles" / "world.pmtiles")
    assert set(tiles) == {"wc"} and set(tiles["wc"]) == EXPECTED_IDS
    de = tiles["wc"]["DE"]
    assert de == {"id": "DE", "nm": "Germany", "q": 2, "u": 50, "p": 230_000, "inc": 40_000, "den": 240, "saf": 82}
    assert tiles["wc"]["JP"]["p"] == 202_000 and tiles["wc"]["JP"]["saf"] == 95  # 2.3 x 40,000 x 2.2 = 202,400
    assert tiles["wc"]["XK"] == {"id": "XK", "nm": "Kosovo", "q": 2, "u": 50, "p": 23_000, "inc": 4_000, "den": 100}
    # the IMF GDP, and the median of the four UN household sizes (2.0, 2.2, 2.4, 2.5) for a country without one
    assert tiles["wc"]["NR"]["p"] == 42_300 and tiles["wc"]["NR"]["inc"] == 7_360 and tiles["wc"]["NR"]["den"] == 10
    assert tiles["wc"]["KP"] == {"id": "KP", "nm": "North Korea", "q": 2, "u": 50, "den": 200}  # no price without income
    assert tiles["wc"]["AU"]["nm"] == "Australia" and tiles["wc"]["AU"]["p"] == 345_000  # 2.3 x 60,000 (GDP) x 2.5
    uk = {i: tiles["wc"][i] for i in ("GB", "GB-SCT", "GB-NIR")}
    assert {(f["p"], f["inc"], f["saf"]) for f in uk.values()} == {(248_000, 43_200, 82)}  # UK-wide income and safety
    assert [uk[i]["nm"] for i in uk] == ["England and Wales", "Scotland", "Northern Ireland"]
    assert len({f["den"] for f in uk.values()}) == 3 and 270 not in {f["den"] for f in uk.values()}  # their own densities


def test_cli_skip_tiles_writes_the_layer_only(scratch: Path):
    root = scratch / "root-layer"
    prepare_raw(root)
    run_cli(root, "--skip-tiles")
    layer = root / "data" / "stage" / "world" / "wc.geojsonl"
    ids = {json.loads(line)["properties"]["id"] for line in layer.read_text(encoding="utf-8").splitlines()}
    assert ids == EXPECTED_IDS
    assert not (root / "build" / "manifest" / "world.json").exists()
