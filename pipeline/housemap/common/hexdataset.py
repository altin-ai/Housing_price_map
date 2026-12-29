"""Orchestrates a full hex dataset build: parquet -> aggregation -> PMTiles (main + optional fine file)."""
from __future__ import annotations

import shutil
from pathlib import Path

from .config import BUILD_TILES, DATA_STAGE, ensure_dirs
from .hexagg import HEX_LAYERS, HexLayer, _zoom_bands, build_hex_geojsonl
from .tiles import TileLayer, build_pmtiles


def build_hex_dataset(
    dataset_id: str,
    parquet_glob: str,
    *,
    title: str,
    attribution: str,
    layers: tuple[HexLayer, ...] = HEX_LAYERS,
    keep_stage: bool = False,
    log=print,
) -> tuple[dict, list[dict]]:
    """Returns (stats, files) where files = [{"id","url","minzoom","maxzoom","bytes"}] for the manifest."""
    ensure_dirs()
    stage = DATA_STAGE / f"{dataset_id}_hex"
    shutil.rmtree(stage, ignore_errors=True)
    stats = build_hex_geojsonl(parquet_glob, stage, layers=layers, log=log)
    files: list[dict] = []
    for fid in dict.fromkeys(l.file for l in layers):
        group = [l for l in layers if l.file == fid]
        name = dataset_id if fid == "main" else f"{dataset_id}-{fid}"
        out = BUILD_TILES / f"{name}.pmtiles"
        inputs = [TileLayer(l.id, stage / f"{l.id}{sfx}.geojsonl") for l in group for sfx, *_ in _zoom_bands(l)]
        build_pmtiles(
            inputs,
            out, name=title, description=f"{title} ({fid})", attribution=attribution, log=log,
        )
        files.append({
            "id": fid, "url": f"data/{name}.pmtiles",
            "minzoom": min(l.minzoom for l in group), "maxzoom": max(l.tile_maxzoom for l in group),
            "bytes": out.stat().st_size,
        })
        for lyr in inputs:  # drop the big intermediates as soon as they are tiled
            lyr.path.unlink(missing_ok=True)
    if not keep_stage:
        shutil.rmtree(stage, ignore_errors=True)
    return stats, files
