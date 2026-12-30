"""uk-ppd adapter: Code-Point Open lookup, Price Paid Data cleaning rules, and a full build on synthetic input.

The fixtures use the exact real file layouts (headerless 16-column quoted PPD lines; Code-Point Open zip with
Data/CSV/<area>.csv, CRLF, and Doc/Code-Point_Open_Column_Headers.csv), so no network is needed.
"""
from __future__ import annotations

import csv
import gzip
import io
import itertools
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import uuid
import zipfile
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import duckdb
import pyarrow.parquet as pq
import pytest
import requests
from housemap.common.hexagg import build_hex_geojsonl
from housemap.common.manifest import validate_entry
from housemap.datasets import uk_ppd

PIPELINE = Path(__file__).resolve().parents[1]
SCRATCH = PIPELINE.parent / "tmp"  # git-ignored; pytest's tmp_path would live in the system temp dir
GBP_PER_USD = 0.8
COUNTRY = {"E": "E92000001", "W": "W92000004", "S": "S92000003"}
CPO_HEADERS = (
    "PC,PQ,EA,NO,CY,RH,LH,CC,DC,WC\r\n"
    "Postcode,Positional_quality_indicator,Eastings,Northings,Country_code,NHS_regional_HA_code,NHS_HA_code,"
    "Admin_county_code,Admin_district_code,Admin_ward_code\r\n"
)


def quiet(*_args) -> None:
    pass


def write_codepoint_zip(path: Path, rows: list[tuple]) -> Path:
    """rows: (postcode, position quality, easting, northing, country letter) written as Code-Point Open lines."""
    by_area: dict[str, list[str]] = {}
    for pc, quality, e, n, country in rows:
        area = re.match(r"[A-Z]+", pc).group().lower()
        by_area.setdefault(area, []).append(f'"{pc}",{quality},{e},{n},"{COUNTRY[country]}","","","","",""')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("Doc/Code-Point_Open_Column_Headers.csv", CPO_HEADERS)
        for area, lines in sorted(by_area.items()):
            z.writestr(f"Data/CSV/{area}.csv", "\r\n".join(lines) + "\r\n")
    return path


def tid(n: int) -> str:
    return str(uuid.UUID(int=n)).upper()


def ppd_line(n: int, price: int, day: str, postcode: str, ptype: str, *, category: str = "A", status: str = "A") -> str:
    """One Price Paid Data line: 16 quoted columns, no header."""
    buf = io.StringIO()
    csv.writer(buf, quoting=csv.QUOTE_ALL, lineterminator="\n").writerow([
        "{" + tid(n) + "}", price, f"{day} 00:00", postcode, ptype, "N", "F", "12", "", "HIGH STREET", "", "TOWN",
        "DISTRICT", "COUNTY", category, status,
    ])
    return buf.getvalue()


@pytest.fixture(scope="module")
def scratch():
    SCRATCH.mkdir(exist_ok=True)
    d = SCRATCH / f"test-uk-ppd-{os.getpid()}"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    yield d
    shutil.rmtree(d, ignore_errors=True)


# --------------------------------------------------------------------------------------------------------------------
# small unit tests
# --------------------------------------------------------------------------------------------------------------------

def test_canonical_postcodes():
    con = duckdb.connect()
    uk_ppd._define_macros(con)
    cases = {
        "SW1A 1AA": "SW1A 1AA", "sw1a1aa": "SW1A 1AA", " sw1a  1aa ": "SW1A 1AA", "M11AE": "M1 1AE",
        "CF10-1AA": "CF10 1AA", "": None, "M1": None, "SW1A 1AAA XX": None, None: None,
    }
    for raw, expected in cases.items():
        assert con.execute("SELECT canon_pc(?)", [raw]).fetchone()[0] == expected, raw


def test_check_ppd_csv_rejects_anything_but_ppd(scratch: Path):
    bad = scratch / "pp-html.csv"
    bad.write_text("<html><body>Access denied by proxy</body></html>\n")
    with pytest.raises(RuntimeError, match="not a Price Paid Data CSV"):
        uk_ppd.check_ppd_csv(bad)
    assert not bad.exists(), "a rejected download must not stay in the cache"
    good = scratch / "pp-ok.csv"
    good.write_text(ppd_line(1, 250000, "2024-05-01", "M1 1AA", "T"))
    uk_ppd.check_ppd_csv(good)
    assert good.exists()


def test_downloads_go_through_the_shared_downloader_and_try_the_next_mirror(scratch: Path, monkeypatch):
    asked = []

    def fake_download(url, dest, **kwargs):
        asked.append((url, kwargs["timeout"]))
        if len(asked) == 1:
            raise RuntimeError("503")  # the first mirror is down
        dest.parent.mkdir(parents=True, exist_ok=True)
        if "codepoint" in url.lower():
            with zipfile.ZipFile(dest, "w") as z:
                z.writestr("Data/CSV/ab.csv", "x")
        else:
            dest.write_text(ppd_line(1, 250000, "2024-05-01", "M1 1AA", "T"))
        return dest

    monkeypatch.setattr(uk_ppd, "download", fake_download)
    raw = scratch / "raw-downloads"
    pp = uk_ppd.download_ppd(2024, raw, log=lambda *_: None)
    assert pp == raw / "pp-2024.csv" and len(asked) == 2 and asked[0][0] != asked[1][0]
    cpo = uk_ppd.download_codepoint(raw, log=lambda *_: None)
    assert zipfile.is_zipfile(cpo) and asked[-1][0] == uk_ppd.CODEPOINT_URL


def test_the_first_mirror_that_answers_decides_whether_a_year_is_out():
    asked = []

    def published(url):
        asked.append(url)
        if len(asked) == 1:
            raise requests.ConnectionError("blocked by the proxy")
        return False

    assert uk_ppd.ppd_published(2027, published=published, log=quiet) is False
    assert len(asked) == 2 and asked[0] != asked[1] and all(u.endswith("pp-2027.csv") for u in asked)

    asked.clear()
    assert uk_ppd.ppd_published(2026, published=lambda url: asked.append(url) or True, log=quiet) is True
    assert len(asked) == 1, "a mirror that answered is not second-guessed by the others"

    def blocked(url):
        raise requests.ConnectionError("blocked")

    with pytest.raises(RuntimeError, match="cannot tell whether Price Paid Data for 2026 is out"):
        uk_ppd.ppd_published(2026, published=blocked, log=quiet)


def test_the_default_window_is_the_newest_four_published_years():
    out = {"pp-2026.csv", "pp-2025.csv"}
    published = lambda url: url.rsplit("/", 1)[1] in out  # noqa: E731
    assert uk_ppd.default_years(published=published, today=date(2026, 12, 30), log=quiet) == [2023, 2024, 2025, 2026]
    assert uk_ppd.default_years(published=published, today=date(2027, 1, 5), log=quiet) == [2023, 2024, 2025, 2026]
    assert uk_ppd.default_years(published=lambda url: True, today=date(2027, 2, 1), log=quiet) == [2024, 2025, 2026, 2027]


def test_check_funnel():
    uk_ppd.check_funnel({"standard_sales": 1000, "located": 999})
    with pytest.raises(RuntimeError, match="matched a Code-Point Open postcode"):
        uk_ppd.check_funnel({"standard_sales": 1000, "located": 500})
    with pytest.raises(RuntimeError, match="no standard-price sales"):
        uk_ppd.check_funnel({"standard_sales": 0, "located": 0})


MINI_POSTCODES = [
    ("SW1A 1AA", 10, 529090, 179645, "E"),
    ("M1 1AA", 10, 384300, 398500, "E"),
    ("CF10 1AA", 10, 318000, 176300, "W"),
    ("EH1 1AA", 10, 325500, 673500, "S"),
    ("AB43 1AJ", 90, 0, 0, "S"),  # Code-Point Open: no coordinates
    ("CF45 3TD", 60, 304912, 198415, "W"),  # sector mean, not a unit position
]


def build_mini_postcodes(scratch: Path, name: str) -> Path:
    zip_path = write_codepoint_zip(scratch / f"{name}.zip", MINI_POSTCODES)
    out = scratch / f"{name}.parquet"
    uk_ppd.build_postcodes(zip_path, out, log=quiet)
    return out


def test_build_postcodes(scratch: Path):
    out = build_mini_postcodes(scratch, "cpo-mini")
    rows = {r["postcode"]: r for r in pq.read_table(out).to_pylist()}
    assert set(rows) == {"SW1A 1AA", "M1 1AA", "CF10 1AA", "EH1 1AA"}  # quality 60 / 90 positions are not used
    assert rows["SW1A 1AA"]["lat"] == pytest.approx(51.5014, abs=0.0015)  # OSGB36 -> WGS84
    assert rows["SW1A 1AA"]["lon"] == pytest.approx(-0.1419, abs=0.0015)
    assert [rows[p]["country"] for p in ("SW1A 1AA", "CF10 1AA", "EH1 1AA")] == ["E", "W", "S"]


def test_standardise_rules(scratch: Path):
    postcodes = build_mini_postcodes(scratch, "cpo-rules")
    first = scratch / "pp-first.csv"
    first.write_text("".join([
        ppd_line(1, 450000, "2024-03-01", "SW1A 1AA", "F"),  # flat -> A
        ppd_line(2, 300000, "2024-04-01", "M1 1AA", "T"),
        ppd_line(3, 200000, "2024-04-02", "M1 1AA", "D", category="B"),  # additional price paid
        ppd_line(4, 200000, "2024-04-03", "M1 1AA", "O"),  # other property type
        ppd_line(5, 9999, "2024-04-04", "M1 1AA", "T"),  # below the price floor
        ppd_line(6, 10000, "2024-04-05", "M1 1AA", "T"),  # bounds are inclusive
        ppd_line(7, 25000000, "2024-04-06", "SW1A 1AA", "D"),
        ppd_line(8, 25000001, "2024-04-07", "SW1A 1AA", "D"),
        ppd_line(9, 250000, "2024-05-01", "ZZ9 9ZZ", "S"),  # postcode not in Code-Point Open
        ppd_line(10, 250000, "2024-05-02", "", "S"),  # no postcode
        ppd_line(11, 250000, "2024-05-03", "EH1 1AA", "S"),  # Scotland is not covered
        ppd_line(12, 150000, "2024-05-04", "cf10 1aa", "F"),  # spelling is normalised
        ppd_line(13, 150000, "2021-12-31", "M1 1AA", "T"),  # outside the requested years
        ppd_line(14, 280000, "2024-06-01", "M1 1AA", "S"),  # deleted by the update file
        ppd_line(15, 310000, "2024-06-02", "M1 1AA", "T"),  # changed by the update file
    ]))
    update = scratch / "pp-update.csv"
    update.write_text("".join([
        ppd_line(14, 280000, "2024-06-01", "M1 1AA", "S", status="D"),
        ppd_line(15, 330000, "2024-06-02", "M1 1AA", "T", status="C"),
        ppd_line(17, 410000, "2024-07-01", "SW1A 1AA", "D"),
        ppd_line(99, 100000, "2024-07-02", "M1 1AA", "T", status="D"),  # deletes something we never saw
    ]))
    files = [str(first), str(update)]

    out = scratch / "tx-rules.parquet"
    funnel = uk_ppd.standardise(files, str(postcodes), GBP_PER_USD, str(out), years=[2022, 2023, 2024, 2025],
                                memory_limit="1GB", log=quiet)
    assert (funnel["records"], funnel["standard_sales"], funnel["located"], funnel["kept"]) == (17, 10, 7, 7)

    table = pq.read_table(out)
    assert table.column_names == ["lat", "lon", "price_usd", "date", "ptype", "beds", "area_m2", "lot_m2"]
    assert [str(table.schema.field(c).type) for c in ("date", "beds", "area_m2", "lot_m2")] == [
        "date32[day]", "int32", "double", "double"]
    rows = table.to_pylist()
    assert all(r["beds"] is None and r["area_m2"] is None and r["lot_m2"] is None for r in rows)
    sales = sorted((round(r["price_usd"] * GBP_PER_USD), r["ptype"]) for r in rows)
    assert sales == [(10000, "T"), (150000, "A"), (300000, "T"), (330000, "T"), (410000, "D"), (450000, "A"),
                     (25000000, "D")]
    welsh = next(r for r in rows if r["ptype"] == "A" and round(r["price_usd"] * GBP_PER_USD) == 150000)
    assert 51.3 < welsh["lat"] < 51.7 and -3.4 < welsh["lon"] < -3.0

    # no year filter: the 2021 sale is kept too
    out_all = scratch / "tx-rules-all.parquet"
    funnel_all = uk_ppd.standardise(files, str(postcodes), GBP_PER_USD, str(out_all), memory_limit="1GB", log=quiet)
    assert (funnel_all["standard_sales"], funnel_all["kept"]) == (11, 8)


def test_outlier_filter(scratch: Path):
    postcodes = build_mini_postcodes(scratch, "cpo-outliers")
    ppd = scratch / "pp-outliers.csv"
    lines = [ppd_line(100 + i, 200000 + i * 2500, f"2024-{1 + i % 12:02d}-10", "M1 1AA", "T") for i in range(24)]
    lines += [
        ppd_line(200, 5000000, "2024-03-03", "M1 1AA", "T"),  # > 10x the district median
        ppd_line(201, 15000, "2024-03-04", "M1 1AA", "T"),  # < median / 10
        ppd_line(202, 5000000, "2024-03-05", "CF10 1AA", "T"),  # too few comparable sales to judge: kept
    ]
    ppd.write_text("".join(lines))
    out = scratch / "tx-outliers.parquet"
    funnel = uk_ppd.standardise([str(ppd)], str(postcodes), GBP_PER_USD, str(out), memory_limit="1GB", log=quiet)
    assert (funnel["standard_sales"], funnel["located"], funnel["kept"]) == (27, 27, 25)
    prices = sorted(round(r * GBP_PER_USD) for r in pq.read_table(out).column("price_usd").to_pylist())
    assert 15000 not in prices and prices.count(5000000) == 1


# --------------------------------------------------------------------------------------------------------------------
# synthetic fixture with real-looking geography: ~5,000 sales over 16 postcode districts
# --------------------------------------------------------------------------------------------------------------------

ANCHORS = {  # postcode district: (easting, northing, typical terraced-house price in GBP, country)
    "SW3": (527300, 178300, 1_900_000, "E"), "W8": (525300, 179800, 2_100_000, "E"),
    "NW3": (526300, 185000, 1_300_000, "E"), "E8": (534500, 184500, 700_000, "E"),
    "SE15": (534500, 176500, 620_000, "E"), "M14": (384500, 395500, 260_000, "E"),
    "M1": (384300, 398500, 250_000, "E"), "B15": (406000, 285500, 330_000, "E"),
    "LS6": (427500, 436000, 270_000, "E"), "OX2": (450000, 208000, 650_000, "E"),
    "BB11": (383900, 433300, 95_000, "E"), "TS24": (450000, 532500, 105_000, "E"),
    "CF37": (307500, 190000, 110_000, "W"), "CF10": (318000, 176300, 230_000, "W"),
    "SA1": (265500, 193000, 170_000, "W"), "PL26": (199000, 52000, 340_000, "E"),
}
TYPE_FACTOR = {"D": 1.6, "S": 1.15, "T": 0.9, "F": 0.65}
TYPE_WEIGHTS = (0.12, 0.28, 0.35, 0.25)
SALES_PER_DISTRICT = 300


@dataclass
class Fixture:
    cpo: Path
    ppd: list[Path]  # yearly files, then an update file with deletions and changes (must be listed last)
    standard: int  # standard sales after the type / category / price rules
    located: int  # ... that have a postcode position (includes the two outliers)
    kept: int  # ... after the outlier rule


@pytest.fixture(scope="module")
def synthetic(scratch: Path) -> Fixture:
    rng = random.Random(2025)
    cpo, units = [], {}
    for outcode, (e, n, _, country) in ANCHORS.items():
        units[outcode] = [f"{outcode} {s}{a}{b}" for s in "123" for a in "ABCD" for b in "AB"]
        cpo += [(pc, 10, e + rng.randint(-900, 900), n + rng.randint(-900, 900), country) for pc in units[outcode]]
    cpo += [(f"EH1 {i}AA", 10, 325500 + 40 * i, 673500, "S") for i in range(1, 4)]
    cpo += [("AB43 1AJ", 90, 0, 0, "S"), ("CF45 3TD", 60, 304912, 198415, "W")]
    cpo_zip = write_codepoint_zip(scratch / "codepo_gb.zip", cpo)

    ids = itertools.count(1)
    by_year: dict[int, list[str]] = {y: [] for y in range(2022, 2026)}
    sales: dict[int, tuple] = {}  # transaction number -> (price, day, postcode, ptype) that must survive
    types, weights = list(TYPE_FACTOR), TYPE_WEIGHTS
    for outcode, (_, _, base, _) in ANCHORS.items():
        for _ in range(SALES_PER_DISTRICT):
            ptype = rng.choices(types, weights)[0]
            day = date(2022, 1, 1) + timedelta(days=rng.randrange(1461))
            price = base * TYPE_FACTOR[ptype] * math.exp(rng.gauss(0, 0.25)) * (1 + 0.03 * (day.year - 2022))
            n = next(ids)
            sales[n] = (max(15000, int(round(price, -3))), day.isoformat(), rng.choice(units[outcode]), ptype)
            by_year[day.year].append(ppd_line(n, *sales[n]))

    junk = by_year[2024]
    extra = [(250000, "T", {"category": "B"})] * 40 + [(250000, "O", {})] * 40 + [(9000, "T", {})] * 5
    extra += [(30_000_000, "D", {})] * 5
    for price, ptype, opts in extra:
        junk.append(ppd_line(next(ids), price, "2024-06-15", rng.choice(units["M14"]), ptype, **opts))
    unlocated = ["ZZ99 9ZZ"] * 25 + [""] * 10 + ["EH1 2AA"] * 20
    for pc in unlocated:
        junk.append(ppd_line(next(ids), 250000, "2024-07-15", pc, "S"))
    junk.append(ppd_line(next(ids), 15_000_000, "2024-08-15", "BB11 1AA", "T"))  # absurd for a Burnley terrace
    junk.append(ppd_line(next(ids), 11_000, "2024-08-16", "SW3 1AA", "F"))  # absurd for a Chelsea flat

    # the update file: 8 deletions and 8 price changes of sales published earlier
    victims = sorted(sales)[::37][:16]
    update = []
    for n in victims[:8]:
        update.append(ppd_line(n, *sales.pop(n), status="D"))
    for n in victims[8:]:
        price, day, pc, ptype = sales[n]
        sales[n] = (int(round(price * 1.1, -3)), day, pc, ptype)
        update.append(ppd_line(n, *sales[n], status="C"))

    raw = scratch / "raw"
    raw.mkdir()
    files = []
    for year, lines in by_year.items():
        path = raw / f"pp-{year}.csv"
        path.write_text("".join(lines))
        files.append(path)
    path = raw / "pp-monthly-update.csv"
    path.write_text("".join(update))
    files.append(path)
    located = len(sales) + 2
    return Fixture(cpo_zip, files, standard=located + len(unlocated), located=located, kept=len(sales))


@pytest.fixture(scope="module")
def standardised(scratch: Path, synthetic: Fixture) -> tuple[Path, dict]:
    stage = scratch / "stage"
    stage.mkdir()
    postcodes = stage / "postcodes.parquet"
    uk_ppd.build_postcodes(synthetic.cpo, postcodes, log=quiet)
    tx = stage / "tx.parquet"
    funnel = uk_ppd.standardise([str(p) for p in synthetic.ppd], str(postcodes), GBP_PER_USD, str(tx),
                                memory_limit="1GB", log=quiet)
    return tx, funnel


def test_standardise_fixture(synthetic: Fixture, standardised: tuple[Path, dict]):
    tx, funnel = standardised
    assert (funnel["standard_sales"], funnel["located"], funnel["kept"]) == (synthetic.standard, synthetic.located,
                                                                              synthetic.kept)
    uk_ppd.check_funnel(funnel)
    con = duckdb.connect()
    london, burnley, types = con.execute(f"""
        SELECT median(price_usd) FILTER (WHERE lat BETWEEN 51.4 AND 51.6 AND lon BETWEEN -0.3 AND 0.1),
               median(price_usd) FILTER (WHERE lat BETWEEN 53.7 AND 53.9 AND lon BETWEEN -2.4 AND -2.1),
               list(DISTINCT ptype ORDER BY ptype)
        FROM read_parquet('{tx}')""").fetchone()
    assert london > 5 * burnley
    assert types == ["A", "D", "S", "T"]


def test_pyramid_properties(scratch: Path, standardised: tuple[Path, dict]):
    tx, _ = standardised
    out = scratch / "hex"
    stats = build_hex_geojsonl(str(tx), out, layers=uk_ppd.UK_LAYERS, memory_limit="1GB", log=quiet)
    assert stats["has_growth"] and not stats["has_area"] and not stats["has_lot"]
    assert stats["facets"] == ["", "A", "D", "H", "S", "T"]
    allowed = re.compile(r"^(p|n|g1)(_[ADHST])?$")
    saw_growth = False
    for layer in uk_ppd.UK_LAYERS:
        for suffix, detail in (("", layer.core), ("x", layer.ext)):
            path = out / f"{layer.id}{suffix}.geojsonl"
            if not path.exists():
                assert suffix == "x" and layer.extend == 0
                continue
            features = [json.loads(line) for line in path.read_text().splitlines()]
            assert features, path.name
            for f in features:
                props = f["properties"]
                assert all(allowed.match(k) for k in props), sorted(props)  # no m / ar / lot / bedroom keys
                assert props["n"] >= detail.min_n and props["p"] > 0
                assert all(v >= detail.min_n_facet for k, v in props.items() if k.startswith("n_"))
                assert "g1" in detail.metrics or not any(k.startswith("g1") for k in props)
                saw_growth |= "g1" in props
    assert saw_growth
    assert uk_ppd.UK_LAYERS[-1].core.metrics == ("p", "n")  # the fine layer carries no price change


# --------------------------------------------------------------------------------------------------------------------
# the CLI exactly as CI runs it, only with local inputs
# --------------------------------------------------------------------------------------------------------------------

def tile_keys(path: Path) -> dict[str, set[str]]:
    reader = pytest.importorskip("pmtiles.reader")
    mvt = pytest.importorskip("mapbox_vector_tile")
    keys: dict[str, set[str]] = {}
    with path.open("rb") as fh:
        for _, data in reader.all_tiles(reader.MmapSource(fh)):
            data = gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
            for name, layer in mvt.decode(data).items():
                for feature in layer["features"]:
                    keys.setdefault(name, set()).update(feature["properties"])
    return keys


@pytest.mark.skipif(shutil.which("tippecanoe") is None, reason="tippecanoe is not installed")
def test_cli_end_to_end(scratch: Path, synthetic: Fixture):
    root = scratch / "root"
    cmd = [sys.executable, "-m", "housemap.datasets.uk_ppd", "--ppd-csv", *map(str, synthetic.ppd),
           "--codepoint-zip", str(synthetic.cpo), "--gbp-per-usd", str(GBP_PER_USD)]
    done = subprocess.run(cmd, cwd=PIPELINE, env={**os.environ, "HOUSEMAP_ROOT": str(root)}, capture_output=True,
                          text=True, timeout=900)
    assert done.returncode == 0, (done.stdout + done.stderr)[-3000:]

    entry = json.loads((root / "build" / "manifest" / "uk-ppd.json").read_text())
    validate_entry(entry)
    assert (entry["id"], entry["kind"], entry["quality"]) == ("uk-ppd", "hex", "observed")
    assert entry["rows"] == synthetic.kept
    assert entry["metrics"] == ["p", "n", "g1"]
    assert entry["facets"] == {"types": ["A", "D", "H", "S", "T"], "beds": [], "cross": False}
    assert entry["period"] == "2022-01 .. 2025-12"
    for text in ("HM Land Registry", "Open Government Licence v3.0", "Contains OS data", "Contains Royal Mail data"):
        assert text in entry["source"]["attribution"]
    assert [l["id"] for l in entry["layers"]] == ["h4", "h5", "h6", "h7", "h8", "h9"]
    assert [f["id"] for f in entry["files"]] == ["main", "fine"]
    tiles = root / "build" / "tiles"
    for f, name in zip(entry["files"], ("uk-ppd.pmtiles", "uk-ppd-fine.pmtiles")):
        assert f["bytes"] == (tiles / name).stat().st_size > 0

    allowed = re.compile(r"^(p|n|g1)(_[ADHST])?$")
    main_keys = tile_keys(tiles / "uk-ppd.pmtiles")
    assert set(main_keys) == {"h4", "h5", "h6", "h7", "h8"}
    assert all(allowed.match(k) for keys in main_keys.values() for k in keys)
    assert {"p", "n", "p_A", "p_H", "p_D", "p_S", "p_T"} <= main_keys["h6"]
    # g1 needs hundreds of sales per cell and period (hexagg.GROWTH_MIN_N): the small fixture only reaches that on the
    # coarsest cells, and no layer finer than h6 may ever carry it or declare it
    growth_layers = {name for name, keys in main_keys.items() if "g1" in keys}
    assert growth_layers and growth_layers <= {"h4", "h5", "h6"}
    assert [l["id"] for l in entry["layers"] if "g1" in l["core"]["metrics"]] == ["h4", "h5", "h6"]
    fine_keys = tile_keys(tiles / "uk-ppd-fine.pmtiles")
    assert set(fine_keys) == {"h9"} and "g1" not in fine_keys["h9"] and {"p", "n"} <= fine_keys["h9"]
