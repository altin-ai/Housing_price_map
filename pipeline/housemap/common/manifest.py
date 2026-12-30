"""Dataset manifest entries (see docs/DATA_CONTRACT.md)."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from .config import BUILD_MANIFEST, ensure_dirs
from .hexagg import HEX_LAYERS, HexLayer, manifest_facets

QUALITIES = {"observed", "survey", "index", "modeled"}


def hex_layer_entries(layers: tuple[HexLayer, ...] = HEX_LAYERS) -> list[dict]:
    return [
        {"id": l.id, "kind": "hex", "file": l.file, "res": l.res, "minzoom": l.minzoom, "maxzoom": l.maxzoom,
         "extend": l.extend, "core": l.core.to_json(), "ext": l.ext.to_json() if l.extend else None}
        for l in layers
    ]


def hex_metrics(stats: dict) -> list[str]:
    m = ["p", "n"]
    if stats.get("has_area"):
        m += ["m", "ar"]
    if stats.get("has_lot"):
        m.append("lot")
    if stats.get("has_growth"):
        m.append("g1")
    return m


def write_dataset_manifest(entry: dict) -> Path:
    ensure_dirs()
    validate_entry(entry)
    path = BUILD_MANIFEST / f"{entry['id']}.json"
    entry = {**entry, "updated": datetime.now(timezone.utc).strftime("%Y-%m-%d")}
    path.write_text(json.dumps(entry, indent=1, ensure_ascii=False))
    return path


def validate_entry(e: dict) -> None:
    for k in ("id", "name", "country", "kind", "quality", "files", "bounds", "layers", "metrics", "source", "measure"):
        if k not in e:
            raise ValueError(f"manifest entry {e.get('id')} missing {k}")
    if e["kind"] not in ("hex", "area"):
        raise ValueError("kind must be hex or area")
    if e["quality"] not in QUALITIES:
        raise ValueError(f"quality must be one of {sorted(QUALITIES)}")
    for k in ("name", "url", "license", "attribution"):
        if k not in e["source"]:
            raise ValueError(f"source.{k} missing")
    w, s, ea, n = e["bounds"]
    if not (-180 <= w < ea <= 180 and -90 <= s < n <= 90):
        raise ValueError(f"bad bounds {e['bounds']}")
    for part in e.get("parts", []):
        pw, ps, pe, pn = part
        if not (w <= pw < pe <= ea and s <= ps < pn <= n):
            raise ValueError(f"part {part} is not inside bounds {e['bounds']}")


def hex_entry(
    *, id: str, name: str, country: str, stats: dict, files: list[dict], measure: str, source: dict, period: str,
    quality: str = "observed", notes: str = "", layers: tuple[HexLayer, ...] = HEX_LAYERS,
) -> dict:
    return {
        "id": id, "name": name, "country": country, "kind": "hex", "quality": quality,
        "files": files, "bounds": stats["bounds"], **({"parts": stats["parts"]} if "parts" in stats else {}),
        "period": period, "measure": measure,
        "layers": hex_layer_entries(layers), "metrics": hex_metrics(stats), "facets": manifest_facets(stats),
        "rows": stats["rows"], "source": source, "notes": notes,
    }
