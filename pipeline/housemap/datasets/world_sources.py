"""Open inputs of the `world` dataset: Natural Earth countries, World Bank and IMF indicators, UN DESA households.

Everything is downloaded once into data/raw/world/ (cached; World Bank and IMF files are re-fetched after 30 days).
"""
from __future__ import annotations

import json
import re
import time
import zipfile
from datetime import date
from pathlib import Path
from xml.etree import ElementTree as ET

import pandas as pd

from ..common.config import DATA_RAW
from ..common.download import download

RAW = DATA_RAW / "world"

NE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson"
NE_UNITS_URL = NE_URL.replace("admin_0_countries", "admin_0_map_units")
UN_HH_URL = ("https://www.un.org/development/desa/pd/sites/www.un.org.development.desa.pd/files/"
             "undesa_pd_2022_hh-size-composition.xlsx")
WB_URL = "https://api.worldbank.org/v2/country/all/indicator/{ind}?format=json&per_page=500&mrnev=1&date={d0}:{d1}"
WB_COUNTRIES_URL = "https://api.worldbank.org/v2/country?format=json&per_page=400"
IMF_GDP_URL = "https://www.imf.org/external/datamapper/api/v1/NGDPDPC"  # key-free JSON, World Economic Outlook

# short name -> (World Bank indicator, how many years back from the current year a value may be)
WB_INDICATORS = {
    "gdp_usd": ("NY.GDP.PCAP.CD", 8),      # GDP per capita (current US$)
    "gni_atlas": ("NY.GNP.PCAP.CD", 8),    # GNI per capita, Atlas method (current US$)
    "den": ("EN.POP.DNST", 8),             # people per sq. km of land area
    "hom": ("VC.IHR.PSRC.P5", 14),         # intentional homicides per 100,000 people (UNODC)
}


def cached(url: str, name: str, *, max_age_days: float | None = None, timeout: int = 120) -> Path:
    """Download into data/raw/world/<name> (skipped when present; optionally refreshed when older than N days)."""
    path = RAW / name
    if max_age_days is not None and path.exists() and (time.time() - path.stat().st_mtime) > max_age_days * 86400:
        path.unlink()
    return download(url, path, timeout=timeout)


# ---------------------------------------------------------------------------- Natural Earth

def load_ne() -> dict:
    return json.loads(cached(NE_URL, "ne_50m_admin_0_countries.geojson").read_text())


def load_ne_map_units() -> dict:
    """Map units split a country into its parts (the UK into England, Scotland, Wales and Northern Ireland)."""
    return json.loads(cached(NE_UNITS_URL, "ne_50m_admin_0_map_units.geojson").read_text())


# ---------------------------------------------------------------------------- World Bank

def _wb_json(url: str, name: str) -> list:
    payload = json.loads(cached(url, name, max_age_days=30).read_text())
    if not isinstance(payload, list) or len(payload) < 2 or payload[1] is None:
        raise RuntimeError(f"unexpected World Bank payload for {name}: {str(payload)[:200]}")
    if int(payload[0].get("pages", 1)) != 1:
        raise RuntimeError(f"World Bank payload {name} has several pages; raise per_page")
    return payload[1]


def load_wb_countries() -> pd.DataFrame:
    """The real countries and territories, indexed by iso3 (aggregates such as "World" or "Euro area" are dropped)."""
    rows = [{"iso3": r["id"]} for r in _wb_json(WB_COUNTRIES_URL, "wb_countries.json") if r["region"]["id"] != "NA"]
    return pd.DataFrame(rows).set_index("iso3")


def parse_wb_indicator(rows: list, key: str, first_year: int, last_year: int) -> pd.DataFrame:
    """Most recent non-empty value inside the window: iso3 -> (value, year)."""
    # `mrnev=1` ignores the date window, so stale values are dropped here
    out = {r["countryiso3code"]: (float(r["value"]), int(r["date"])) for r in rows
           if r.get("value") is not None and r.get("countryiso3code") and first_year <= int(r["date"]) <= last_year}
    return pd.DataFrame.from_dict(out, orient="index", columns=[key, f"{key}_year"])


def load_wb_indicator(key: str, today: date | None = None) -> pd.DataFrame:
    """The indicator's latest value of the last few years (the window follows the calendar, so the monthly rebuild
    picks up each new release)."""
    ind, years_back = WB_INDICATORS[key]
    last = (today or date.today()).year
    rows = _wb_json(WB_URL.format(ind=ind, d0=last - years_back, d1=last), f"wb_{ind}.json")
    return parse_wb_indicator(rows, key, last - years_back, last)


def load_wb_all() -> pd.DataFrame:
    """One row per World Bank country with the columns of every indicator in `WB_INDICATORS` (and their years)."""
    df = load_wb_countries()
    for key in WB_INDICATORS:
        df = df.join(load_wb_indicator(key), how="left")
    return df


# ---------------------------------------------------------------------------- IMF World Economic Outlook

def parse_imf_gdp_pc(payload: dict, first_year: int, last_year: int) -> pd.DataFrame:
    """GDP per capita (current US$) by ISO alpha-3: the latest value inside the window, with its year.

    The series also carries the IMF's projections, so `last_year` must be the last finished year."""
    try:
        series = payload["values"]["NGDPDPC"]
    except (KeyError, TypeError):
        raise RuntimeError(f"unexpected IMF payload: {str(payload)[:200]}") from None
    out = {}
    for iso3, by_year in series.items():
        years = [int(y) for y, v in by_year.items() if v is not None and first_year <= int(y) <= last_year]
        if years:
            out[iso3] = (float(by_year[str(max(years))]), max(years))
    return pd.DataFrame.from_dict(out, orient="index", columns=["gdp_imf", "gdp_imf_year"])


def load_imf_gdp_pc(first_year: int, last_year: int) -> pd.DataFrame:
    payload = json.loads(cached(IMF_GDP_URL, "imf_NGDPDPC.json", max_age_days=30).read_text())
    return parse_imf_gdp_pc(payload, first_year, last_year)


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
