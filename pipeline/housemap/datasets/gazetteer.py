"""Place-search gazetteer for the web app (GeoNames -> compact static JSON, no backend).

Sources (CC BY 4.0, https://www.geonames.org/):
  dump/cities15000.zip        populated places >= 15,000 inhabitants (+ capitals / seats)   (--cities 5000 for more)
  dump/countryInfo.txt        countries (names, population, area, languages, postal formats)
  dump/admin1CodesASCII.txt   first-level regions (states / provinces)
  dump/alternateNamesV2.zip   language-tagged alternate names (exonyms: Muenchen / Munich / Monaco di Baviera)
  zip/allCountries.zip        postal codes (CA / GB / NL / IE ... only the first part: see docs/datasets/gazetteer.md)

Outputs (build/public/gazetteer/, linked into web/public/data/gazetteer/ by `python -m housemap.assemble`):
  index.json            version, attribution, core + per-country postal shard descriptors
  core.json             countries + regions + cities, compact arrays (format in docs/datasets/gazetteer.md)
  postal/<CC>.json      {"r": [regions], "p": sorted [code, place, regionIdx, lat, lon] rows}, loaded lazily by the client

    python -m housemap.datasets.gazetteer [--cities 15000] [--max-alts 4] [--postal-cap 45000] [--clean-raw]
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import math
import re
import shutil
import statistics
import time
import unicodedata
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Iterator

from ..common.config import BUILD, DATA_RAW, ensure_dirs
from ..common.download import download

DATASET_ID = "gazetteer"
GEONAMES = "https://download.geonames.org/export"
OUT_DIR = BUILD / "public" / "gazetteer"
ATTRIBUTION = (
    "Place names and postal codes: GeoNames (https://www.geonames.org), CC BY 4.0. "
    "Address search: Photon (komoot) with data (c) OpenStreetMap contributors, ODbL."
)
FORMAT_VERSION = 1

# alternateNamesV2 `isolanguage` values that are identifiers / links, not names a person would type
SKIP_LANGS = {
    "link", "wkdt", "post", "iata", "icao", "faac", "unlc", "lauc", "tcid", "nuts", "geoid", "uicn",
    "fr_1793", "phon", "piny", "pinyin", "kana", "hira", "kata", "romaji", "ja-latn", "zh-latn", "ko-latn",
}
PRIORITY_LANGS = {"en": 7.0, "fr": 5.0, "de": 5.0, "es": 5.0, "it": 3.0, "pt": 3.0}
PREFERRED, SHORT, COLLOQUIAL, HISTORIC = 1, 2, 4, 8
# countries whose first-level region has a universally used 2-3 letter abbreviation (TX, ON, NSW, SP)
ABBREV_REGION_COUNTRIES = {"US", "CA", "AU", "BR"}
# GeoNames "postal codes" that are not postal codes (AE: 10-digit Makani building numbers; the UAE has no postcodes)
EXCLUDE_POSTAL = {"AE"}
LOCAL_LANG_WEIGHTS = (10.0, 8.0)  # the country's first two languages; further official languages rank below en/fr/de/es/it/pt
OTHER_LOCAL_WEIGHT = 2.0

_SPECIAL = str.maketrans({"ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "đ": "d", "ð": "d", "þ": "th", "ł": "l", "ı": "i", "ħ": "h"})


def fold(s: str) -> str:
    """Accent/case/punctuation folding used to dedupe spellings ("Münich" == "munich", "Saint-Étienne" == "saint etienne")."""
    t = unicodedata.normalize("NFKD", s).lower().translate(_SPECIAL)
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = re.sub(r"['’`´ʻʼ]", "", t)
    return re.sub(r"[\W_]+", " ", t).strip()


# ----------------------------------------------------------------------------- parsing

def parse_country_info(text: str) -> dict[str, dict]:
    """countryInfo.txt -> {iso2: {iso3, name, area, pop, langs, geonameid, fmt}}."""
    out: dict[str, dict] = {}
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        c = line.split("\t")
        if len(c) < 17:
            continue
        langs = [x.split("-")[0].lower() for x in c[15].split(",") if x.strip()]
        out[c[0]] = {
            "iso3": c[1], "name": c[4], "area": float(c[6] or 0), "pop": int(c[7] or 0),
            "langs": list(dict.fromkeys(langs)), "geonameid": int(c[16]) if c[16] else 0, "fmt": c[13],
        }
    return out


def parse_admin1(text: str) -> dict[str, dict]:
    """admin1CodesASCII.txt -> {"US.NY": {name, geonameid}}."""
    out: dict[str, dict] = {}
    for line in text.splitlines():
        c = line.split("\t")
        if len(c) >= 4 and c[0]:
            out[c[0]] = {"name": c[1] or c[2], "geonameid": int(c[3]) if c[3].isdigit() else 0}
    return out


def parse_cities(lines: Iterable[str]) -> Iterator[dict]:
    """cities*.txt rows (feature class P) -> dicts."""
    for line in lines:
        c = line.rstrip("\n").split("\t")
        if len(c) < 15:
            continue
        yield {
            "id": int(c[0]), "name": c[1], "ascii": c[2], "alts": [a for a in c[3].split(",") if a],
            "lat": float(c[4]), "lon": float(c[5]), "fcode": c[7], "cc": c[8], "admin1": c[10],
            "pop": int(c[14] or 0),
        }


def read_alternate_names(zip_path: Path, wanted: set[int], log=print) -> dict[int, list[tuple[str, str, int]]]:
    """Stream alternateNamesV2.txt once; keep (name, lang, flags) for the wanted geoname ids."""
    wanted_b = {str(i).encode() for i in wanted}
    out: dict[int, list[tuple[str, str, int]]] = defaultdict(list)
    t0, n = time.time(), 0
    with zipfile.ZipFile(zip_path) as z, z.open("alternateNamesV2.txt") as fh:
        for raw in fh:
            n += 1
            head = raw.split(b"\t", 2)
            if len(head) < 3 or head[1] not in wanted_b:
                continue
            c = raw.decode("utf-8", "replace").rstrip("\n").split("\t")
            if len(c) < 8:
                continue
            flags = (PREFERRED if c[4] == "1" else 0) | (SHORT if c[5] == "1" else 0) | \
                    (COLLOQUIAL if c[6] == "1" else 0) | (HISTORIC if c[7] == "1" else 0)
            out[int(c[1])].append((c[3], c[2].lower(), flags))
    log(f"  alternate names: scanned {n:,} rows in {time.time() - t0:.0f}s, kept {sum(map(len, out.values())):,}")
    return out


def pick_alternates(name: str, ascii_name: str, cands: Iterable[tuple[str, str, int]], local_langs: list[str],
                    max_alts: int, extra: Iterable[str] = (), untagged_weight: float = 0.0) -> list[str]:
    """Choose up to `max_alts` useful alternate spellings (local language, English, fr/de/es/it/pt exonyms, abbreviations).

    Spellings are deduplicated on their accent-folded form and never repeat the primary name. `extra` abbreviations
    (region codes such as TX / ON) are always kept first. Untagged alternates are ignored unless `untagged_weight` > 0.
    """
    local_rank = {lang: i for i, lang in enumerate(local_langs)}
    seen = {fold(name), fold(ascii_name)}
    score: dict[str, float] = defaultdict(float)
    best: dict[str, tuple[int, float, str]] = {}  # folded form -> (diacritics, score, spelling)
    for alt, lang, flags in list(cands) + [(e, "abbr", 0) for e in extra]:
        if flags & (HISTORIC | COLLOQUIAL) or lang in SKIP_LANGS:
            continue
        base = lang.split("-")[0]
        if not alt or len(alt) > 40 or re.search(r"[\d/\\()\[\]{}@#=]", alt):
            continue
        if lang == "abbr":
            if len(alt) > 6:
                continue
            s = 4.0
        elif base in local_rank:
            r = local_rank[base]
            s = max(LOCAL_LANG_WEIGHTS[r] if r < len(LOCAL_LANG_WEIGHTS) else OTHER_LOCAL_WEIGHT, PRIORITY_LANGS.get(base, 0.0))
        else:
            s = PRIORITY_LANGS.get(base, untagged_weight if base == "" else 0.0)
        if s <= 0:
            continue
        s += (3.0 if flags & PREFERRED else 0.0) + (1.0 if flags & SHORT else 0.0)
        key = fold(alt)
        if not key or key in seen:
            continue
        score[key] += s
        marks = sum(1 for ch in unicodedata.normalize("NFD", alt) if unicodedata.combining(ch))
        cur = best.get(key)
        if cur is None or (marks, s) > cur[:2]:
            best[key] = (marks, s, alt)  # prefer the spelling with diacritics ("München" over "Munchen")
    forced = [fold(e) for e in extra if fold(e) in score]
    ranked = forced + [k for k in sorted(score, key=lambda k: (-score[k], k)) if k not in forced]
    return [best[k][2] for k in ranked[:max_alts]]


# ----------------------------------------------------------------------------- geometry helpers

def _zoom_for(width_km: float, lat: float, lo: float = 1.5, hi: float = 10.0) -> float:
    """Zoom (512 px tiles) at which `width_km` fills ~80 % of a 1000 px viewport, rounded to 0.5."""
    width_km = max(width_km, 1.0) * 1.25
    z = math.log2(62617 * max(math.cos(math.radians(lat)), 0.15) / width_km)
    return round(min(max(z, lo), hi) * 2) / 2


def _extent(points: list[tuple[float, float]], trim: float = 0.0) -> tuple[float, float, float]:
    """(lat, lon, width_km) of the (optionally percentile-trimmed) bounding box of (lat, lon) points; antimeridian aware."""
    lats = sorted(p[0] for p in points)
    lons = [p[1] for p in points]
    if max(lons) - min(lons) > 200:  # crosses the antimeridian: work in [0, 360)
        lons = [x % 360 for x in lons]
    lons.sort()

    def cut(v: list[float]) -> tuple[float, float]:
        k = int(len(v) * trim)
        return v[k], v[len(v) - 1 - k]

    la0, la1 = cut(lats)
    lo0, lo1 = cut(lons)
    lat = (la0 + la1) / 2
    lon = (lo0 + lo1) / 2
    lon = lon - 360 if lon > 180 else lon
    width = max((la1 - la0) * 111.0, (lo1 - lo0) * 111.0 * max(math.cos(math.radians(lat)), 0.15))
    return lat, lon, width


def _num(x: float, nd: int = 3) -> float | int:
    x = round(x, nd)
    return int(x) if x == int(x) else x


# ----------------------------------------------------------------------------- core build

def build_core(countries: dict[str, dict], admin1: dict[str, dict], cities: list[dict],
               alts: dict[int, list[tuple[str, str, int]]], max_alts: int = 4, untagged: float = 0.0) -> dict:
    """Compose the compact core arrays (see docs/datasets/gazetteer.md for the exact layout)."""
    cities = sorted((c for c in cities if c["cc"] in countries), key=lambda c: (-c["pop"], c["id"]))
    # first-level regions that have at least one city
    reg_cities: dict[str, list[dict]] = defaultdict(list)
    for c in cities:
        key = f"{c['cc']}.{c['admin1']}"
        if c["admin1"] and key in admin1:
            reg_cities[key].append(c)
    reg_keys = sorted(reg_cities, key=lambda k: (-sum(c["pop"] for c in reg_cities[k]), k))
    reg_index = {k: i for i, k in enumerate(reg_keys)}

    regions = []
    for k in reg_keys:
        cc, code = k.split(".", 1)
        info, cs = admin1[k], reg_cities[k]
        extra = [code] if cc in ABBREV_REGION_COUNTRIES and re.fullmatch(r"[A-Za-z]{2,3}", code) else []
        names = pick_alternates(info["name"], info["name"], alts.get(info["geonameid"], []), countries[cc]["langs"], 4, extra)
        lat, lon, width = _extent([(c["lat"], c["lon"]) for c in cs])
        pop_k = max(1, round(sum(c["pop"] for c in cs) / 1000))
        regions.append([info["name"], "|".join(names), cc, _num(lat), _num(lon), pop_k, _zoom_for(max(width, 25.0), lat, 4.0, 9.0)])

    by_cc: dict[str, list[dict]] = defaultdict(list)
    for c in cities:
        by_cc[c["cc"]].append(c)
    ctry_rows = []
    for cc, info in sorted(countries.items(), key=lambda kv: -kv[1]["pop"]):
        cs = by_cc.get(cc, [])
        names = pick_alternates(info["name"], info["name"], alts.get(info["geonameid"], []), info["langs"], 6, [info["iso3"]])
        area_width = math.sqrt(info["area"]) if info["area"] else 20.0
        if len(cs) >= 3:
            lat, lon, width = _extent([(c["lat"], c["lon"]) for c in cs], trim=0.03 if len(cs) >= 30 else 0.0)
            width = max(width, area_width * 0.5)
        elif cs:
            lat, lon, width = cs[0]["lat"], cs[0]["lon"], area_width
        else:
            continue  # no populated place in the dump: not searchable on the map
        ctry_rows.append([cc, info["name"], "|".join(names), _num(lat), _num(lon), max(1, round(info["pop"] / 1000)),
                          _zoom_for(width, lat)])

    city_rows = []
    for c in cities:
        key = f"{c['cc']}.{c['admin1']}"
        a = pick_alternates(c["name"], c["ascii"], alts.get(c["id"], []), countries[c["cc"]]["langs"], max_alts, untagged_weight=untagged)
        flag = 2 if c["fcode"] == "PPLC" else 1 if c["fcode"] == "PPLX" else 0
        city_rows.append([c["name"], "|".join(a), c["cc"], reg_index.get(key, -1), _num(c["lat"]), _num(c["lon"]),
                          max(1, round(c["pop"] / 1000)), flag])
    return {"v": FORMAT_VERSION, "countries": ctry_rows, "regions": regions, "cities": city_rows}


# ----------------------------------------------------------------------------- postal build

def canon(code: str) -> str:
    return re.sub(r"[\s\-]+", "", code).upper()


def shape(key: str) -> str:
    return re.sub(r"[A-Z]", "A", re.sub(r"\d", "9", key))


def _trunc_display(display: str, n: int) -> str:
    seen = 0
    for i, ch in enumerate(display):
        if ch.isalnum():
            seen += 1
            if seen == n:
                return display[: i + 1]
    return display


def parse_postal(lines: Iterable[str]) -> Iterator[tuple]:
    """allCountries rows -> (cc, code, place, admin1 name, admin1 code, lat, lon, accuracy)."""
    for line in lines:
        c = line.rstrip("\n").split("\t")
        if len(c) < 11 or not c[1].strip() or c[0] in EXCLUDE_POSTAL:
            continue
        try:
            lat, lon = float(c[9]), float(c[10])
        except ValueError:
            continue
        code = re.sub(r"^(\d{4,6})\s+[A-Za-z].*$", r"\1", c[1].strip())  # "77001 CEDEX 9" -> "77001"
        yield c[0], code, c[2].strip(), c[3].strip(), c[4].strip(), lat, lon, int(c[11]) if len(c) > 11 and c[11].isdigit() else 0


def build_postal_shard(cc: str, rows: list[tuple], cap: int) -> tuple[dict, int]:
    """Collapse one country's rows to a shard {"r": [region names], "p": [[code, place, regionIdx, lat, lon], ...]}.

    Rows sharing a postal code (many places per code) are merged (most common place, mean position); `p` is sorted by
    the canonical code and regions are dictionary-coded (most frequent first), which roughly halves the big shards.
    When there are more distinct codes than `cap` the codes are truncated to a shorter prefix (the client matches the
    longest stored prefix of what the user typed). Returns (shard, key_length_used or 0 when untruncated).
    """
    keyed = [(canon(r[1]), r) for r in rows]
    longest = max(len(k) for k, _ in keyed)
    n = longest
    while n > 2:
        if len({k[:n] for k, _ in keyed}) <= cap:
            break
        n -= 1
    groups: dict[str, list[tuple]] = defaultdict(list)
    for k, r in keyed:
        groups[k[:n]].append(r)
    recs = []
    for key in sorted(groups):
        g = groups[key]
        place = Counter(r[2] for r in g).most_common(1)[0][0]
        top = max(g, key=lambda r: (r[2] == place, r[7]))
        region = top[4] if cc in ABBREV_REGION_COUNTRIES and top[4] else top[3]
        display = top[1] if n >= longest else _trunc_display(top[1], n)
        recs.append((display.upper() if re.search(r"[a-z]", display) else display, place, region,
                     _num(sum(r[5] for r in g) / len(g)), _num(sum(r[6] for r in g) / len(g))))
    order = [name for name, _ in Counter(r[2] for r in recs).most_common()]
    pos = {name: i for i, name in enumerate(order)}
    return {"r": order, "p": [[c, pl, pos[rg], la, lo] for c, pl, rg, la, lo in recs]}, (n if n < longest else 0)


def max_code_length(fmt: str, fallback: int) -> int:
    """Longest alphanumeric code length allowed by a GeoNames `Postal Code Format` ("@# #@@|@## #@@|GIR0AA")."""
    best = max((len(re.sub(r"[^0-9A-Za-z#@?%]", "", alt)) for alt in fmt.split("|") if alt), default=0)
    return max(best, fallback)


def format_shapes(fmt: str) -> list[str]:
    """Shapes (digit -> 9, letter -> A) of the full codes a GeoNames `Postal Code Format` allows: "@# #@@" -> "A99AA"."""
    out = set()
    for alt in fmt.split("|"):
        alt = re.sub(r"[\s\-]", "", alt).upper()
        if alt and not re.search(r"[^0-9A-Z#@]", alt):
            out.add(shape(alt.replace("#", "9").replace("@", "A")))
    return sorted(out, key=lambda s: (len(s), s))


# ----------------------------------------------------------------------------- output

def write_json(path: Path, obj) -> tuple[int, int]:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    path.write_bytes(data)
    return len(data), len(gzip.compress(data, 9))


def build(args: argparse.Namespace, log=print) -> dict:
    raw = DATA_RAW / DATASET_ID
    out_dir = Path(args.out)
    t0 = time.time()
    log("downloading GeoNames dumps (cached in data/raw/gazetteer)")
    info_p = download(f"{GEONAMES}/dump/countryInfo.txt", raw / "countryInfo.txt", log=log)
    adm_p = download(f"{GEONAMES}/dump/admin1CodesASCII.txt", raw / "admin1CodesASCII.txt", log=log)
    cities_zip = download(f"{GEONAMES}/dump/cities{args.cities}.zip", raw / f"cities{args.cities}.zip", log=log)
    postal_zip = download(f"{GEONAMES}/zip/allCountries.zip", raw / "postal_allCountries.zip", log=log)
    alt_zip = None if args.no_alt_names else download(f"{GEONAMES}/dump/alternateNamesV2.zip", raw / "alternateNamesV2.zip", log=log, timeout=300)

    countries = parse_country_info(info_p.read_text(encoding="utf-8"))
    admin1 = parse_admin1(adm_p.read_text(encoding="utf-8"))
    with zipfile.ZipFile(cities_zip) as z, z.open(f"cities{args.cities}.txt") as fh:
        cities = list(parse_cities(io.TextIOWrapper(fh, encoding="utf-8")))
    log(f"  {len(countries)} countries, {len(admin1)} admin1 regions, {len(cities):,} cities")

    if alt_zip:
        wanted = {c["id"] for c in cities} | {a["geonameid"] for a in admin1.values()} | {c["geonameid"] for c in countries.values()}
        alts = read_alternate_names(alt_zip, wanted, log)
    else:  # no language tags: fall back to the untagged `alternatenames` column
        alts = {c["id"]: [(a, "", 0) for a in c["alts"]] for c in cities}
    core = build_core(countries, admin1, cities, alts, args.max_alts, untagged=1.0 if args.no_alt_names else 0.0)
    core_bytes, core_gz = write_json(out_dir / "core.json", core)
    log(f"core.json: {len(core['countries'])} countries, {len(core['regions'])} regions, {len(core['cities']):,} cities -> "
        f"{core_bytes / 1e6:.2f} MB raw, {core_gz / 1e6:.2f} MB gzip")

    by_cc: dict[str, list[tuple]] = defaultdict(list)
    with zipfile.ZipFile(postal_zip) as z, z.open("allCountries.txt") as fh:
        for row in parse_postal(io.TextIOWrapper(fh, encoding="utf-8")):
            by_cc[row[0]].append(row)
    shutil.rmtree(out_dir / "postal", ignore_errors=True)
    postal: dict[str, dict] = {}
    for cc, rows in sorted(by_cc.items()):
        shard, trunc = build_postal_shard(cc, rows, args.postal_cap)
        keys = [canon(r[0]) for r in shard["p"]]
        longest = max(map(len, keys))
        shapes = sorted({shape(k) for k in keys}, key=lambda s: (len(s), s))
        fmt = countries.get(cc, {}).get("fmt", "")
        size, gz = write_json(out_dir / "postal" / f"{cc}.json", shard)
        postal[cc] = {
            "url": f"postal/{cc}.json", "n": len(shard["p"]), "bytes": size, "gz": gz,
            "x": max_code_length(fmt, longest), "s": shapes[:16],
        }
        full = format_shapes(fmt)
        # only trust a GeoNames format that agrees with the stored keys (its Irish one does not)
        if full and all(any(f.startswith(s) for f in full) for s in shapes):
            postal[cc]["f"] = sorted(set(full) | set(shapes), key=lambda s: (len(s), s))[:24]
        if trunc:
            postal[cc]["trunc"] = trunc
    total = sum(p["bytes"] for p in postal.values())
    log(f"postal: {len(postal)} countries, {sum(p['n'] for p in postal.values()):,} codes, {total / 1e6:.1f} MB raw, "
        f"{sum(p['gz'] for p in postal.values()) / 1e6:.1f} MB gzip; largest "
        f"{max(postal.items(), key=lambda kv: kv[1]['bytes'])[0]}")

    index = {
        "version": FORMAT_VERSION,
        "built": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "attribution": ATTRIBUTION,
        "core": {"url": "core.json", "n": len(core["cities"]) + len(core["regions"]) + len(core["countries"]),
                 "bytes": core_bytes, "gz": core_gz},
        "postal": postal,
    }
    write_json(out_dir / "index.json", index)
    log(f"done in {time.time() - t0:.0f}s -> {out_dir}")
    if args.clean_raw:
        shutil.rmtree(raw, ignore_errors=True)
    return index


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cities", type=int, default=15000, choices=[500, 1000, 5000, 15000], help="GeoNames cities<N> dump to use")
    ap.add_argument("--max-alts", type=int, default=4, help="alternate spellings kept per city")
    ap.add_argument("--postal-cap", type=int, default=45000, help="max distinct codes per country shard (longer codes are truncated)")
    ap.add_argument("--no-alt-names", action="store_true", help="skip the 205 MB alternateNamesV2 download (untagged alternates only)")
    ap.add_argument("--out", default=str(OUT_DIR), help="output directory")
    ap.add_argument("--clean-raw", action="store_true", help="delete downloaded dumps afterwards")
    args = ap.parse_args()
    ensure_dirs()
    build(args)


if __name__ == "__main__":
    main()
