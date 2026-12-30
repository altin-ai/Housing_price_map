"""Area (polygon) datasets: pre-aggregated statistics per administrative area -> PMTiles, one layer per level.

An adapter produces one GeoJSONL file per level (one Feature per line, `properties` = final tile properties
following the key scheme in docs/DATA_CONTRACT.md plus `id` and `nm`), declares `AreaLayer`s and calls
`build_area_dataset`, then `area_entry` + `write_dataset_manifest`.
"""
from __future__ import annotations

import json
import math
import shutil
from dataclasses import dataclass, field
from pathlib import Path

from .config import BUILD_TILES, DATA_STAGE, ensure_dirs
from .tiles import TileLayer, build_pmtiles, tippecanoe_member

# Defaults for polygon choropleths: identical simplification on shared borders, keep every feature.
AREA_TIPPECANOE_ARGS = ["--detect-shared-borders", "--no-tiny-polygon-reduction", "--simplification=2"]


@dataclass(frozen=True)
class AreaLayer:
    id: str  # tile layer id, e.g. "zc"
    level: str  # human label, e.g. "ZIP code (ZCTA)"
    path: Path  # input GeoJSONL (Features with final tile properties)
    minzoom: int
    maxzoom: int
    metrics: tuple[str, ...]  # metric keys present in this layer, e.g. ("p", "n", "inc")
    # "all" | "types" | "base" | explicit facet codes, "" = the all-homes value, e.g. ("", "A", "H", "1", "2")
    facets: str | tuple[str, ...] = "base"
    extend: int = 0  # extra tile zooms (the style keeps showing the layer there)
    file: str = "main"
    bed_metrics: tuple[str, ...] | None = None  # metrics available for bedroom facets (default: all `metrics`)
    # metrics that carry any type / bedroom facet at all (default: every facetable metric of the layer); a facetable
    # metric left out (e.g. `rent` published for all homes only) is then shown for all homes, flagged as approximate
    facet_metrics: tuple[str, ...] | None = None
    detail: dict = field(default_factory=dict)  # free-form extras copied into the manifest (e.g. {"idProp": "id"})

    @property
    def tile_maxzoom(self) -> int:
        return self.maxzoom + self.extend

    def to_json(self) -> dict:
        facets = list(self.facets) if isinstance(self.facets, tuple) else self.facets
        core = {"facets": facets, "metrics": list(self.metrics),
                "bedMetrics": list(self.bed_metrics if self.bed_metrics is not None else self.metrics)}
        if self.facet_metrics is not None:
            core["facetMetrics"] = list(self.facet_metrics)
        return {"id": self.id, "kind": "area", "level": self.level, "file": self.file, "minzoom": self.minzoom,
                "maxzoom": self.maxzoom, "extend": self.extend, "core": core, "ext": None, **self.detail}


def sig3(x: float | None) -> int | None:
    """Round to 3 significant figures (smaller tiles, no false precision); None stays None."""
    if x is None or x != x or x in (math.inf, -math.inf):
        return None
    if x == 0:
        return 0
    digits = 2 - int(math.floor(math.log10(abs(x))))
    return int(round(x, digits)) if digits <= 0 else int(round(round(x, digits)))


def clean_props(props: dict) -> dict:
    """Drop null/NaN properties: a property must be *omitted* when there is no data."""
    return {k: v for k, v in props.items() if v is not None and not (isinstance(v, float) and v != v)}


def _stage_with_zoom(layer: AreaLayer, dst: Path) -> int:
    """Copy a layer's GeoJSONL adding the per-feature tippecanoe member (tippecanoe ignores -L zoom keys)."""
    member = json.loads(tippecanoe_member(layer.id, layer.minzoom, layer.tile_maxzoom))
    n = 0
    with layer.path.open() as src, dst.open("w") as out:
        for line in src:
            line = line.strip()
            if not line:
                continue
            feat = json.loads(line)
            feat["properties"] = clean_props(feat.get("properties") or {})
            feat["tippecanoe"] = member
            out.write(json.dumps(feat, separators=(",", ":"), ensure_ascii=False) + "\n")
            n += 1
    if n == 0:
        raise ValueError(f"layer {layer.id}: {layer.path} has no features")
    return n


def build_area_dataset(
    dataset_id: str,
    layers: list[AreaLayer],
    *,
    title: str,
    attribution: str,
    extra_args: list[str] | None = None,
    keep_stage: bool = False,
    log=print,
) -> list[dict]:
    """Build one PMTiles per `AreaLayer.file`; returns `files` for the manifest."""
    ensure_dirs()
    stage = DATA_STAGE / f"{dataset_id}_area"
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)
    files: list[dict] = []
    for fid in dict.fromkeys(l.file for l in layers):
        group = [l for l in layers if l.file == fid]
        inputs = []
        for l in group:
            dst = stage / f"{l.id}.geojsonl"
            n = _stage_with_zoom(l, dst)
            log(f"  {l.id}: {n:,} features, zoom {l.minzoom}-{l.tile_maxzoom}")
            inputs.append(TileLayer(l.id, dst))
        name = dataset_id if fid == "main" else f"{dataset_id}-{fid}"
        out = BUILD_TILES / f"{name}.pmtiles"
        build_pmtiles(inputs, out, name=title, description=f"{title} ({fid})", attribution=attribution,
                      polygons=False, extra=AREA_TIPPECANOE_ARGS + (extra_args or []), log=log)
        files.append({"id": fid, "url": f"data/{name}.pmtiles", "minzoom": min(l.minzoom for l in group),
                      "maxzoom": max(l.tile_maxzoom for l in group), "bytes": out.stat().st_size})
    if not keep_stage:
        shutil.rmtree(stage, ignore_errors=True)
    return files


def area_entry(
    *, id: str, name: str, country: str, layers: list[AreaLayer], files: list[dict], bounds: list[float],
    measure: str, source: dict, period: str, quality: str, facets: dict | None = None, notes: str = "",
    rows: int | None = None, parts: list[list[float]] | None = None,
) -> dict:
    """Manifest entry for an area dataset. `facets` = {"types": [...], "beds": [...], "cross": bool}.

    `parts` is the coverage mask inside `bounds` (see `bounds.coverage`); omit when one box covers everything."""
    metrics = list(dict.fromkeys(m for l in layers for m in l.metrics))
    return {
        "id": id, "name": name, "country": country, "kind": "area", "quality": quality, "files": files,
        "bounds": bounds, **({"parts": parts} if parts else {}), "period": period, "measure": measure,
        "layers": [l.to_json() for l in layers],
        "metrics": metrics, "facets": facets or {"types": [], "beds": [], "cross": False},
        **({"rows": rows} if rows is not None else {}), "source": source, "notes": notes,
    }
