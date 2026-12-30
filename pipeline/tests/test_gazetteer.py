"""gazetteer builder: GeoNames parsing, alternate-name selection, core/postal compaction and a full build on tiny fixtures.

The fixtures use the real GeoNames layouts (tab separated: countryInfo 19 columns, cities 19, postal 12, alternateNamesV2 10),
so no network is needed: the downloader is replaced by a function that writes the fixture files.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import shutil
import zipfile
from pathlib import Path

import pytest

from housemap.datasets import gazetteer as gz

PIPELINE = Path(__file__).resolve().parents[1]
SCRATCH = PIPELINE.parent / "tmp"  # git-ignored; pytest's tmp_path would live in the system temp dir


def tsv(*cols, width: int) -> str:
    cells = [str(c) for c in cols]
    return "\t".join(cells + [""] * (width - len(cells)))


COUNTRY_INFO = "\n".join([
    "# GeoNames Country Info",
    tsv("#ISO", "ISO3", "ISO-Numeric", "fips", "Country", "Capital", "Area(in sq km)", "Population", "Continent", "tld",
        "CurrencyCode", "CurrencyName", "Phone", "Postal Code Format", "Postal Code Regex", "Languages", "geonameid", width=19),
    tsv("DE", "DEU", "276", "GM", "Germany", "Berlin", "357021", "81802257", "EU", ".de", "EUR", "Euro", "49", "#####", "^(\\d{5})$",
        "de", "2921044", "CH,PL", width=19),
    tsv("US", "USA", "840", "US", "United States", "Washington", "9629091", "310232863", "NA", ".us", "USD", "Dollar", "1",
        "#####-####", "^\\d{5}(-\\d{4})?$", "en-US,es-US", "6252001", "CA,MX", width=19),
    tsv("GB", "GBR", "826", "UK", "United Kingdom", "London", "244820", "62348447", "EU", ".uk", "GBP", "Pound", "44",
        "@# #@@|@## #@@|@@# #@@|@@## #@@|@#@ #@@|@@#@ #@@|GIR0AA", "", "en-GB,cy-GB,gd", "2635167", "IE", width=19),
    tsv("FR", "FRA", "250", "FR", "France", "Paris", "547030", "64768389", "EU", ".fr", "EUR", "Euro", "33", "#####", "", "fr-FR",
        "3017382", "AD", width=19),
    tsv("AE", "ARE", "784", "AE", "United Arab Emirates", "Abu Dhabi", "82880", "4975593", "AS", ".ae", "AED", "Dirham", "971", "",
        "", "ar-AE", "290557", "OM", width=19),
    tsv("AQ", "ATA", "010", "AY", "Antarctica", "", "14000000", "0", "AN", ".aq", "", "", "", "", "", "", "6697173", "", width=19),
    "too\tshort",
])

ADMIN1 = "\n".join([
    "DE.02\tBavaria\tBavaria\t2951839",
    "DE.16\tBerlin\tBerlin\t2950157",
    "US.TX\tTexas\tTexas\t4736286",
    "US.NY\tNew York\tNew York\t5128638",
    "US.ZZ\t\tNo Name\t0",
    "GB.ENG\tEngland\tEngland\t6269131",
])


def city(gid, name, ascii_, alts, lat, lon, fcode, cc, admin1, pop) -> str:
    return tsv(gid, name, ascii_, alts, lat, lon, "P", fcode, cc, "", admin1, "", "", "", pop, "", "", "Europe/Berlin", "2020-01-01", width=19)


CITIES = [
    city(2867714, "Munich", "Munich", "München,Muenchen,Munchen,Monaco di Baviera,MUC", 48.13743, 11.57549, "PPLA", "DE", "02", 1260391),
    city(2950159, "Berlin", "Berlin", "Berlino", 52.52437, 13.41053, "PPLC", "DE", "16", 3426354),
    city(4699066, "Houston", "Houston", "", 29.76328, -95.36327, "PPLA2", "US", "TX", 2099451),
    city(4671654, "Austin", "Austin", "ATX", 30.26715, -97.74306, "PPLA", "US", "TX", 790390),
    city(5128581, "New York City", "New York City", "NYC,New York", 40.71427, -74.00597, "PPL", "US", "NY", 8175133),
    city(2643743, "London", "London", "Londres", 51.50853, -0.12574, "PPLC", "GB", "ENG", 7556900),
    city(7000001, "Brooklyn", "Brooklyn", "", 40.6501, -73.9496, "PPLX", "US", "NY", 2500000),
    city(7000002, "Ghost Town", "Ghost Town", "", 0.0, 0.0, "PPL", "XX", "", 50000),  # country not in countryInfo
    city(7000003, "Paris", "Paris", "", 48.85341, 2.3488, "PPLC", "FR", "11", 2138551),
]

ALT_NAMES = "\n".join([
    tsv(1, 2867714, "de", "München", "1", "", "", "", width=10),
    tsv(2, 2867714, "es", "Múnich", "", "", "", "", width=10),
    tsv(3, 2867714, "it", "Monaco di Baviera", "", "", "", "", width=10),
    tsv(4, 2867714, "iata", "MUC", "", "", "", "", width=10),
    tsv(5, 2867714, "pl", "Monachium", "", "", "", "", width=10),
    tsv(6, 2921044, "fr", "Allemagne", "", "", "", "", width=10),
    tsv(7, 2921044, "de", "Deutschland", "1", "", "", "", width=10),
    tsv(8, 2950159, "en", "Berlin", "", "", "", "", width=10),
    tsv(9, 99999999, "en", "Not wanted", "", "", "", "", width=10),
    "garbage line",
])

POSTAL = "\n".join([
    tsv("US", "10001", "New York", "New York", "NY", "New York", "061", "", "", 40.75, -73.99, 4, width=12),
    tsv("US", "10001", "New York", "New York", "NY", "New York", "061", "", "", 40.77, -73.97, 4, width=12),
    tsv("US", "94105", "San Francisco", "California", "CA", "San Francisco", "075", "", "", 37.79, -122.39, 4, width=12),
    tsv("US", "02110", "Boston", "Massachusetts", "MA", "Suffolk", "025", "", "", 42.35, -71.05, 4, width=12),
    tsv("FR", "75008", "Paris 08", "Île-de-France", "11", "Paris", "75", "", "", 48.87, 2.31, 5, width=12),
    tsv("FR", "77001 CEDEX 9", "Melun", "Île-de-France", "11", "Seine-et-Marne", "77", "", "", 48.54, 2.66, 5, width=12),
    tsv("FR", "77000", "Melun", "Île-de-France", "11", "Seine-et-Marne", "77", "", "", 48.53, 2.65, 5, width=12),
    tsv("GB", "SW1A 1AA", "Westminster Abbey", "England", "ENG", "", "", "", "", 51.5, -0.13, 6, width=12),
    tsv("GB", "SW1A 2AA", "Whitehall", "England", "ENG", "", "", "", "", 51.503, -0.127, 6, width=12),
    tsv("GB", "EC1A 1BB", "Smithfield", "England", "ENG", "", "", "", "", 51.52, -0.1, 6, width=12),
    tsv("AE", "1234567890", "Dubai", "Dubai", "03", "", "", "", "", 25.2, 55.3, 6, width=12),  # Makani number, not a postcode
    tsv("DE", "80331", "München", "Bayern", "02", "", "", "", "", "not-a-number", 11.57, 4, width=12),
    tsv("DE", "", "Nowhere", "Bayern", "02", "", "", "", "", 48.1, 11.5, 4, width=12),
    "short\trow",
])


def zipped(name: str, text: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, text)
    return buf.getvalue()


@pytest.fixture()
def scratch():
    SCRATCH.mkdir(exist_ok=True)
    d = SCRATCH / f"test-gazetteer-{os.getpid()}"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    yield d
    shutil.rmtree(d, ignore_errors=True)


# ----------------------------------------------------------------------------- parsing

def test_fold_strips_accents_case_and_punctuation():
    assert gz.fold("München") == "munchen"
    assert gz.fold("Saint-Étienne") == "saint etienne"
    assert gz.fold("Straße") == "strasse"
    assert gz.fold("Łódź") == "lodz"
    assert gz.fold("O'Fallon") == gz.fold("OFallon") == "ofallon"
    assert gz.fold("São  Paulo ") == "sao paulo"
    assert gz.fold("---") == ""


def test_parse_country_info_skips_comments_and_short_rows():
    info = gz.parse_country_info(COUNTRY_INFO)
    assert set(info) == {"DE", "US", "GB", "FR", "AE", "AQ"}
    assert info["DE"] == {"iso3": "DEU", "name": "Germany", "area": 357021.0, "pop": 81802257, "langs": ["de"],
                          "geonameid": 2921044, "fmt": "#####"}
    assert info["US"]["langs"] == ["en", "es"]  # regional suffixes dropped, order kept
    assert info["GB"]["langs"] == ["en", "cy", "gd"]
    assert info["AQ"]["langs"] == [] and info["AQ"]["pop"] == 0


def test_parse_admin1_falls_back_to_ascii_name():
    admin = gz.parse_admin1(ADMIN1)
    assert admin["US.NY"] == {"name": "New York", "geonameid": 5128638}
    assert admin["US.ZZ"]["name"] == "No Name"


def test_parse_cities_reads_columns_and_skips_short_rows():
    rows = list(gz.parse_cities(CITIES + ["short\trow"]))
    assert len(rows) == len(CITIES)
    munich = rows[0]
    assert munich == {"id": 2867714, "name": "Munich", "ascii": "Munich", "alts": ["München", "Muenchen", "Munchen", "Monaco di Baviera", "MUC"],
                      "lat": 48.13743, "lon": 11.57549, "fcode": "PPLA", "cc": "DE", "admin1": "02", "pop": 1260391}
    assert rows[2]["alts"] == []


def test_read_alternate_names_keeps_only_wanted_ids_and_flags(scratch):
    path = scratch / "alt.zip"
    path.write_bytes(zipped("alternateNamesV2.txt", ALT_NAMES))
    out = gz.read_alternate_names(path, {2867714, 2921044}, log=lambda *_: None)
    assert set(out) == {2867714, 2921044}
    assert ("München", "de", gz.PREFERRED) in out[2867714]
    assert ("Deutschland", "de", gz.PREFERRED) in out[2921044]
    assert ("Allemagne", "fr", 0) in out[2921044]


# ----------------------------------------------------------------------------- alternate spellings

def test_pick_alternates_drops_the_primary_name_and_noise():
    cands = [("Múnich", "es", 0), ("Monaco di Baviera", "it", 0), ("MUC", "iata", 0), ("Monachium", "pl", 0),
             ("Munchen", "de", 0), ("München", "de", gz.PREFERRED), ("Munich 2", "en", 0), ("Old Munich", "en", gz.HISTORIC),
             ("Kolloquial", "de", gz.COLLOQUIAL), ("x" * 41, "en", 0), ("", "en", 0)]
    # "Múnich" folds to the primary "Munich"; an airport code, an unrelated language, digits, historic / colloquial / very long
    # spellings are not useful; "Munchen" and "München" are one spelling (the accented one is kept)
    assert gz.pick_alternates("Munich", "Munich", cands, ["de"], 4) == ["München", "Monaco di Baviera"]


def test_pick_alternates_orders_by_language_weight_and_truncates():
    cands = [("Kolonia", "it", 0), ("Colonia", "es", 0), ("Köln", "de", 0), ("Keulen", "nl", 0)]
    assert gz.pick_alternates("Cologne", "Cologne", cands, ["de"], 4) == ["Köln", "Colonia", "Kolonia"]
    assert gz.pick_alternates("Cologne", "Cologne", cands, ["de"], 2) == ["Köln", "Colonia"]
    cands[0] = ("Kolonia", "it", gz.PREFERRED)  # a preferred name outranks a plainer one of a heavier language
    assert gz.pick_alternates("Cologne", "Cologne", cands, ["de"], 4) == ["Köln", "Kolonia", "Colonia"]


def test_pick_alternates_prefers_the_accented_spelling_of_the_same_folded_form():
    cands = [("Munchen", "en", 0), ("München", "en", 0)]
    assert gz.pick_alternates("Munich", "Munich", cands, ["fr"], 4) == ["München"]


def test_pick_alternates_keeps_region_abbreviations_first():
    cands = [("Lone Star State", "en", 0)]
    assert gz.pick_alternates("Texas", "Texas", cands, ["en"], 4, extra=["TX"]) == ["TX", "Lone Star State"]
    assert gz.pick_alternates("Texas", "Texas", cands, ["en"], 4, extra=["TEXAS"]) == ["Lone Star State"]  # same as the name
    assert gz.pick_alternates("Texas", "Texas", [], ["en"], 4, extra=["ABCDEFG"]) == []  # abbreviations are short


def test_pick_alternates_untagged_names_need_an_explicit_weight():
    cands = [("Munich", "", 0)]
    assert gz.pick_alternates("München", "München", cands, ["de"], 4) == []
    assert gz.pick_alternates("München", "München", cands, ["de"], 4, untagged_weight=1.0) == ["Munich"]


# ----------------------------------------------------------------------------- geometry

def test_zoom_for_shrinks_with_width_and_is_clamped_to_half_steps():
    zooms = [gz._zoom_for(w, 45.0) for w in (5, 30, 300, 3000, 30000)]
    assert zooms == sorted(zooms, reverse=True)
    assert zooms[0] == 10.0 and zooms[-1] == 1.5
    assert all(z * 2 == int(z * 2) for z in zooms)


def test_extent_handles_the_antimeridian_and_trims_outliers():
    lat, lon, width = gz._extent([(0.0, 179.0), (0.0, -179.0)])
    assert lat == 0 and abs(lon) == 180 and width == pytest.approx(222, abs=1)
    pts = [(10.0 + i * 0.01, 20.0 + i * 0.01) for i in range(100)] + [(80.0, 20.0)]
    assert gz._extent(pts, trim=0.05)[2] < gz._extent(pts)[2] / 3


def test_num_drops_the_decimals_of_whole_numbers():
    assert gz._num(12.0) == 12 and isinstance(gz._num(12.0), int)
    assert gz._num(12.34567) == 12.346


# ----------------------------------------------------------------------------- core

def _core():
    countries = gz.parse_country_info(COUNTRY_INFO)
    admin1 = gz.parse_admin1(ADMIN1)
    cities = list(gz.parse_cities(CITIES))
    alts = {2867714: [("München", "de", gz.PREFERRED), ("Monaco di Baviera", "it", 0), ("Múnich", "es", 0)],
            2921044: [("Allemagne", "fr", 0)], 4736286: [("Lone Star State", "en", 0)]}
    return gz.build_core(countries, admin1, cities, alts)


def test_build_core_layout_and_order():
    core = _core()
    assert core["v"] == gz.FORMAT_VERSION
    names = [c[0] for c in core["cities"]]
    # most populous first (the client relies on it for ranking); Ghost Town's country is not in countryInfo
    assert names == ["New York City", "London", "Berlin", "Brooklyn", "Paris", "Houston", "Munich", "Austin"]
    munich = next(c for c in core["cities"] if c[0] == "Munich")
    assert munich[:3] == ["Munich", "München|Monaco di Baviera", "DE"]  # "Múnich" folds to the name itself
    assert core["regions"][munich[3]][0] == "Bavaria"
    assert munich[4:] == [48.137, 11.575, 1260, 0]  # lat, lon, population (thousands), flag
    assert next(c for c in core["cities"] if c[0] == "Berlin")[7] == 2  # PPLC = capital
    assert next(c for c in core["cities"] if c[0] == "Brooklyn")[7] == 1  # PPLX = neighbourhood


def test_build_core_regions_countries_and_abbreviations():
    core = _core()
    regions = {r[0]: r for r in core["regions"]}
    assert set(regions) == {"Bavaria", "Berlin", "Texas", "New York", "England"}  # the nameless one has no city
    assert regions["Texas"][1].split("|") == ["TX", "Lone Star State"]  # US region abbreviation is searchable
    assert regions["Bavaria"][2] == "DE" and regions["Texas"][2] == "US"
    assert [r[0] for r in core["regions"]] == ["New York", "England", "Berlin", "Texas", "Bavaria"]  # by summed city population
    ctry = {c[0]: c for c in core["countries"]}
    assert [c[0] for c in core["countries"]] == ["US", "DE", "FR", "GB"]  # AE / AQ have no populated place in the dump
    assert ctry["DE"][1] == "Germany" and ctry["DE"][2].split("|") == ["DEU", "Allemagne"]  # ISO3 code first
    assert ctry["DE"][5] == 81802 and all(1.5 <= c[6] <= 10 for c in core["countries"])


def test_build_core_city_without_known_region_gets_minus_one():
    core = _core()
    assert next(c for c in core["cities"] if c[0] == "Paris")[3] == -1  # FR.11 is not in the fixture admin1 file


# ----------------------------------------------------------------------------- postal

def test_canon_and_shape():
    assert gz.canon("sw1a 1aa") == "SW1A1AA"
    assert gz.canon("100-0001") == "1000001"
    assert gz.shape("SW1A1AA") == "AA9A9AA"
    assert gz.shape("1011AB") == "9999AA"


def test_trunc_display_keeps_separators_before_the_cut():
    assert gz._trunc_display("100-0001", 3) == "100"
    assert gz._trunc_display("100-0001", 4) == "100-0"
    assert gz._trunc_display("SW1A 1AA", 4) == "SW1A"
    assert gz._trunc_display("AB", 5) == "AB"


def test_parse_postal_cleans_codes_and_skips_junk():
    rows = list(gz.parse_postal(POSTAL.splitlines()))
    by_code = {(r[0], r[1]): r for r in rows}
    assert ("FR", "77001") in by_code  # "77001 CEDEX 9" -> "77001"
    assert ("GB", "SW1A 1AA") in by_code  # UK inward codes untouched
    assert not any(r[0] == "AE" for r in rows)  # Makani numbers are not postcodes
    assert not any(r[0] == "DE" for r in rows)  # bad latitude, empty code
    us = by_code[("US", "94105")]
    assert us[2:5] == ("San Francisco", "California", "CA") and (us[5], us[6], us[7]) == (37.79, -122.39, 4)


def _rows(cc):
    return [r for r in gz.parse_postal(POSTAL.splitlines()) if r[0] == cc]


def test_build_postal_shard_merges_sorts_and_dictionary_codes_regions():
    shard, trunc = gz.build_postal_shard("US", _rows("US"), cap=45000)
    assert trunc == 0
    assert [p[0] for p in shard["p"]] == ["02110", "10001", "94105"]  # sorted by canonical code
    assert shard["r"] == ["MA", "NY", "CA"]  # US regions use the 2-letter code; most frequent first, ties by code order
    ny = shard["p"][1]
    assert ny[1] == "New York" and shard["r"][ny[2]] == "NY"
    assert ny[3:] == [40.76, -73.98]  # mean of the two rows sharing 10001


def test_build_postal_shard_uses_region_names_outside_abbreviation_countries():
    shard, _ = gz.build_postal_shard("FR", _rows("FR"), cap=45000)
    assert shard["r"] == ["Île-de-France"]
    assert [p[0] for p in shard["p"]] == ["75008", "77000", "77001"]


def test_build_postal_shard_truncates_to_the_longest_prefix_that_fits_the_cap():
    shard, trunc = gz.build_postal_shard("GB", _rows("GB"), cap=2)
    assert trunc == 4
    assert [p[0] for p in shard["p"]] == ["EC1A", "SW1A"]
    sw = shard["p"][1]
    assert sw[1] in {"Westminster Abbey", "Whitehall"} and sw[3:] == [51.502, -0.129]
    # without the cap pressure the full inward codes stay, upper-cased
    full, trunc = gz.build_postal_shard("GB", _rows("GB"), cap=10)
    assert trunc == 0 and [p[0] for p in full["p"]] == ["EC1A 1BB", "SW1A 1AA", "SW1A 2AA"]


def test_max_code_length_and_format_shapes():
    gb = "@# #@@|@## #@@|@@# #@@|@@## #@@|@#@ #@@|@@#@ #@@|GIR0AA"
    assert gz.max_code_length(gb, 4) == 7
    assert gz.max_code_length("", 5) == 5 and gz.max_code_length("#####-####", 0) == 9
    assert gz.format_shapes("@# #@@|@## #@@|GIR0AA") == ["A99AA", "A999AA", "AAA9AA"]
    assert gz.format_shapes("#####-####") == ["999999999"]
    assert gz.format_shapes("") == [] and gz.format_shapes("[A-Z]{2}") == []


# ----------------------------------------------------------------------------- full build on fixtures

FIXTURE_FILES = {
    "countryInfo.txt": COUNTRY_INFO.encode(),
    "admin1CodesASCII.txt": ADMIN1.encode(),
    "cities15000.zip": zipped("cities15000.txt", "\n".join(CITIES)),
    "allCountries.zip": zipped("allCountries.txt", POSTAL),
    "alternateNamesV2.zip": zipped("alternateNamesV2.txt", ALT_NAMES),
}


def run_build(scratch, monkeypatch, **overrides):
    fetched = []

    def fake_download(url, dest, **_):
        fetched.append(url.rsplit("/", 1)[-1])
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(FIXTURE_FILES[url.rsplit("/", 1)[-1]])
        return dest

    monkeypatch.setattr(gz, "download", fake_download)
    monkeypatch.setattr(gz, "DATA_RAW", scratch / "raw")
    args = argparse.Namespace(**{"cities": 15000, "max_alts": 4, "postal_cap": 45000, "no_alt_names": False, "out": str(scratch / "out"),
                                 "clean_raw": False, **overrides})
    index = gz.build(args, log=lambda *_: None)
    return index, scratch / "out", fetched


def test_build_writes_index_core_and_postal_shards(scratch, monkeypatch):
    index, out, fetched = run_build(scratch, monkeypatch)
    assert "alternateNamesV2.zip" in fetched
    assert json.loads((out / "index.json").read_text(encoding="utf-8")) == index
    assert index["version"] == gz.FORMAT_VERSION and index["attribution"] == gz.ATTRIBUTION and index["built"].endswith("Z")

    core_file = out / "core.json"
    core = json.loads(core_file.read_text(encoding="utf-8"))
    assert index["core"]["url"] == "core.json" and index["core"]["bytes"] == core_file.stat().st_size
    assert index["core"]["n"] == len(core["cities"]) + len(core["regions"]) + len(core["countries"])
    assert 0 < index["core"]["gz"] < index["core"]["bytes"] + 40
    assert next(c for c in core["cities"] if c[0] == "Munich")[1].split("|") == ["München", "Monaco di Baviera"]

    assert set(index["postal"]) == {"US", "FR", "GB"}  # AE excluded; DE rows are all invalid
    for cc, d in index["postal"].items():
        shard = json.loads((out / d["url"]).read_text(encoding="utf-8"))
        assert d["url"] == f"postal/{cc}.json" and d["n"] == len(shard["p"]) and d["bytes"] == (out / d["url"]).stat().st_size
        keys = [gz.canon(p[0]) for p in shard["p"]]
        assert keys == sorted(keys)
    us = index["postal"]["US"]
    assert us["x"] == 9 and us["s"] == ["99999"]  # ZIP+4 is the longest allowed code, the stored keys are 5-digit
    assert us["f"] == ["99999", "999999999"]
    assert "trunc" not in us
    assert index["postal"]["FR"]["f"] == ["99999"] and index["postal"]["FR"]["n"] == 3  # CEDEX suffix stripped and merged
    gb = index["postal"]["GB"]
    assert gb["x"] == 7 and gb["s"] == ["AA9A9AA"] and "AA9A9AA" in gb["f"]


def test_build_truncated_shards_are_flagged_in_the_index(scratch, monkeypatch):
    index, out, _ = run_build(scratch, monkeypatch, postal_cap=2)
    gb = index["postal"]["GB"]
    assert gb["trunc"] == 4 and gb["s"] == ["AA9A"] and gb["x"] == 7 and gb["n"] == 2
    assert index["postal"]["FR"]["trunc"] == 4 and index["postal"]["US"]["trunc"] == 2
    shard = json.loads((out / "postal" / "GB.json").read_text(encoding="utf-8"))
    assert [p[0] for p in shard["p"]] == ["EC1A", "SW1A"]


def test_build_without_alternate_names_uses_the_untagged_column_and_cleans_raw(scratch, monkeypatch):
    index, out, fetched = run_build(scratch, monkeypatch, no_alt_names=True, clean_raw=True)
    assert "alternateNamesV2.zip" not in fetched
    core = json.loads((out / "core.json").read_text(encoding="utf-8"))
    alts = {c[0]: c[1].split("|") for c in core["cities"]}
    assert alts["New York City"] == ["New York", "NYC"]
    assert alts["Munich"][0] == "München" and "Monaco di Baviera" in alts["Munich"]  # accented spelling kept over "Munchen"
    assert not (scratch / "raw" / gz.DATASET_ID).exists()
