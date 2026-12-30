"""Open inputs of the `world` dataset: Natural Earth countries, World Bank indicators, GeoNames, UN DESA households.

Everything is downloaded once into data/raw/world/ (cached; World Bank files are re-fetched after 30 days).
"""
from __future__ import annotations

import json
import re
import time
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

import pandas as pd
import requests

from ..common.config import DATA_RAW
from ..common.download import download

RAW = DATA_RAW / "world"

NE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson"
GN_COUNTRY_URL = "https://download.geonames.org/export/dump/countryInfo.txt"
GN_CITIES_URL = "https://download.geonames.org/export/dump/cities15000.zip"
UN_HH_URL = ("https://www.un.org/development/desa/pd/sites/www.un.org.development.desa.pd/files/"
             "undesa_pd_2022_hh-size-composition.xlsx")
WB_URL = "https://api.worldbank.org/v2/country/all/indicator/{ind}?format=json&per_page=500&mrnev=1&date={d0}:{d1}"
WB_COUNTRIES_URL = "https://api.worldbank.org/v2/country?format=json&per_page=400"

# short name -> (World Bank indicator, first year considered, last year considered)
WB_INDICATORS = {
    "gdp_ppp": ("NY.GDP.PCAP.PP.CD", 2018, 2025),   # GDP per capita, PPP (current international $)
    "gdp_usd": ("NY.GDP.PCAP.CD", 2018, 2025),      # GDP per capita (current US$)
    "gni_atlas": ("NY.GNP.PCAP.CD", 2018, 2025),    # GNI per capita, Atlas method (current US$)
    "gni_ppp": ("NY.GNP.PCAP.PP.CD", 2018, 2025),   # GNI per capita, PPP (current international $)
    "pop": ("SP.POP.TOTL", 2018, 2025),             # population, total
    "urb": ("SP.URB.TOTL.IN.ZS", 2018, 2025),       # urban population (% of total)
    "den": ("EN.POP.DNST", 2018, 2025),             # people per sq. km of land area
    "hom": ("VC.IHR.PSRC.P5", 2012, 2025),          # intentional homicides per 100,000 people (UNODC)
    "tfr": ("SP.DYN.TFRT.IN", 2018, 2025),          # fertility rate, total births per woman
}


def cached(url: str, name: str, *, max_age_days: float | None = None, timeout: int = 120) -> Path:
    """Download into data/raw/world/<name> (skipped when present; optionally refreshed when older than N days)."""
    path = RAW / name
    if max_age_days is not None and path.exists() and (time.time() - path.stat().st_mtime) > max_age_days * 86400:
        path.unlink()
    for attempt in range(4):  # the corporate proxy and the World Bank API drop connections now and then
        try:
            return download(url, path, timeout=timeout)
        except (requests.RequestException, OSError) as e:
            if attempt == 3:
                raise
            print(f"  retry {attempt + 1} for {name}: {type(e).__name__}")
            time.sleep(3 * (attempt + 1))
    raise AssertionError("unreachable")


# ---------------------------------------------------------------------------- Natural Earth

def load_ne() -> dict:
    return json.loads(cached(NE_URL, "ne_50m_admin_0_countries.geojson").read_text())


# ---------------------------------------------------------------------------- GeoNames

def load_geonames_countries() -> pd.DataFrame:
    """countryInfo.txt -> one row per ISO alpha-2 (cur, capital, area_km2, continent, iso3)."""
    path = cached(GN_COUNTRY_URL, "countryInfo.txt")
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        f = line.split("\t")
        rows.append({"id": f[0], "iso3": f[1], "name_gn": f[4], "capital": f[5], "area_km2": _num(f[6]),
                     "pop_gn": _num(f[7]), "continent": f[8], "cur": f[10] or None})
    return pd.DataFrame(rows).set_index("id")


def load_geonames_cities() -> pd.DataFrame:
    """cities15000.txt -> country, population, lat, lon, feature code (PPLC = capital)."""
    path = cached(GN_CITIES_URL, "cities15000.zip")
    with zipfile.ZipFile(path) as z:
        with z.open("cities15000.txt") as fh:
            df = pd.read_csv(fh, sep="\t", header=None, quoting=3, dtype=str, keep_default_na=False,
                             usecols=[1, 4, 5, 6, 7, 8, 14], names=["name", "lat", "lon", "fclass", "fcode", "cc", "pop"],
                             index_col=False)
    df["pop"] = pd.to_numeric(df["pop"], errors="coerce")
    df["lat"] = pd.to_numeric(df["lat"], errors="coerce")
    df["lon"] = pd.to_numeric(df["lon"], errors="coerce")
    return df


def _num(s: str) -> float | None:
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------------------- World Bank

def _wb_json(url: str, name: str) -> list:
    payload = json.loads(cached(url, name, max_age_days=30).read_text())
    if not isinstance(payload, list) or len(payload) < 2 or payload[1] is None:
        raise RuntimeError(f"unexpected World Bank payload for {name}: {str(payload)[:200]}")
    if int(payload[0].get("pages", 1)) != 1:
        raise RuntimeError(f"World Bank payload {name} has several pages; raise per_page")
    return payload[1]


def load_wb_countries() -> pd.DataFrame:
    """Real countries/territories only (aggregates dropped): iso3, region, income group, capital coordinates."""
    rows = []
    for r in _wb_json(WB_COUNTRIES_URL, "wb_countries.json"):
        if r["region"]["id"] == "NA":  # aggregates ("World", "Euro area", ...)
            continue
        rows.append({"iso3": r["id"], "wb_region": r["region"]["value"], "wb_income": r["incomeLevel"]["id"],
                     "cap_lat": _num(r.get("latitude")), "cap_lon": _num(r.get("longitude"))})
    return pd.DataFrame(rows).set_index("iso3")


def load_wb_indicator(key: str) -> pd.DataFrame:
    """Most recent non-empty value in the configured window: iso3 -> (value, year)."""
    ind, d0, d1 = WB_INDICATORS[key]
    rows = _wb_json(WB_URL.format(ind=ind, d0=d0, d1=d1), f"wb_{ind}.json")
    # `mrnev=1` ignores the date window, so stale values are dropped here
    out = {r["countryiso3code"]: (float(r["value"]), int(r["date"])) for r in rows
           if r.get("value") is not None and r.get("countryiso3code") and d0 <= int(r["date"]) <= d1}
    return pd.DataFrame.from_dict(out, orient="index", columns=[key, f"{key}_year"])


def load_wb_all() -> pd.DataFrame:
    countries = load_wb_countries()
    df = countries
    for key in WB_INDICATORS:
        df = df.join(load_wb_indicator(key), how="left")
    return df


# ---------------------------------------------------------------------------- UN DESA household size

_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def read_xlsx_sheet(path: Path, sheet: str) -> list[dict[int, str]]:
    """Minimal stdlib .xlsx reader (no openpyxl dependency): rows as {column index: text}."""
    with zipfile.ZipFile(path) as z:
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rid = next(s.attrib[_REL] for s in wb.find("m:sheets", _NS) if s.attrib["name"] == sheet)
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        target = next(r.attrib["Target"] for r in rels if r.attrib["Id"] == rid).lstrip("/")
        target = target if target.startswith("xl/") else f"xl/{target}"
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", _NS):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{_NS['m']}}}t")))
        rows = []
        for row in ET.fromstring(z.read(target)).find("m:sheetData", _NS):
            cells: dict[int, str] = {}
            for c in row:
                col = _col_index(re.match(r"[A-Z]+", c.attrib["r"]).group())
                v = c.find("m:v", _NS)
                if c.attrib.get("t") == "inlineStr":
                    cells[col] = "".join(t.text or "" for t in c.iter(f"{{{_NS['m']}}}t"))
                elif v is not None and v.text is not None:
                    cells[col] = shared[int(v.text)] if c.attrib.get("t") == "s" else v.text
            rows.append(cells)
        return rows


def _col_index(letters: str) -> int:
    n = 0
    for ch in letters:
        n = n * 26 + ord(ch) - 64
    return n - 1


def _ref_year(value: str) -> float:
    """Reference date as 'dd/mm/yyyy' text or an Excel serial day number -> year."""
    value = str(value).strip()
    m = re.search(r"((?:19|20)\d\d)\s*$", value)
    if m and "/" in value:
        return float(m.group(1))
    try:
        return float(pd.Timestamp("1899-12-30") .year + float(value) / 365.2425)
    except ValueError:
        return float("nan")


def load_household_size() -> pd.DataFrame:
    """UN DESA 'Household Size and Composition 2022': ISO 3166-1 numeric code -> average household size (persons)."""
    path = cached(UN_HH_URL, "undesa_pd_2022_hh-size-composition.xlsx")
    rows = read_xlsx_sheet(path, "HH size and composition 2022")
    head = next(i for i, r in enumerate(rows) if "Country or area" in r.values())
    names = {c: str(v).replace("\n", " ").strip() for c, v in rows[head].items()}
    col = {n: c for c, n in names.items()}
    size_col, code_col, date_col = (col["Average household size (number of members)"], col["ISO Code"],
                                    col["Reference date (dd/mm/yyyy)"])
    out = []
    for r in rows[head + 1:]:
        try:
            hh = float(r.get(size_col, ""))
            code = int(float(r.get(code_col, "")))
        except ValueError:
            continue
        out.append({"iso_n3": code, "hh_size": hh, "hh_year": _ref_year(r.get(date_col, ""))})
    df = pd.DataFrame(out).sort_values(["iso_n3", "hh_year"])
    # several surveys/censuses per country: keep the most recent reference date
    return df.drop_duplicates("iso_n3", keep="last").set_index("iso_n3")
