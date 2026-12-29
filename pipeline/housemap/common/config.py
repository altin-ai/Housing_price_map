"""Filesystem layout and shared constants for the pipeline."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(os.environ.get("HOUSEMAP_ROOT", Path(__file__).resolve().parents[3]))
DATA_RAW = ROOT / "data" / "raw"      # downloads (deleted after conversion)
DATA_STAGE = ROOT / "data" / "stage"  # standardised parquet, intermediate geojsonl
BUILD = ROOT / "build"
BUILD_TILES = BUILD / "tiles"
BUILD_MANIFEST = BUILD / "manifest"
WEB_DATA = ROOT / "web" / "public" / "data"

USER_AGENT = "housemap-pipeline/0.1 (+https://github.com/altin-ai/Housing_price_map)"


def ensure_dirs() -> None:
    for p in (DATA_RAW, DATA_STAGE, BUILD_TILES, BUILD_MANIFEST, WEB_DATA):
        p.mkdir(parents=True, exist_ok=True)
