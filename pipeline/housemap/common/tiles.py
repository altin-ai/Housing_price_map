"""tippecanoe wrapper: GeoJSONL layers -> one PMTiles archive.

Every input feature must carry a `tippecanoe` member (see `tippecanoe_member`)."""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .config import DATA_STAGE


@dataclass(frozen=True)
class TileLayer:
    id: str
    path: Path


def tippecanoe_member(layer: str, minzoom: int, maxzoom: int) -> str:
    """JSON for the per-feature `tippecanoe` member that sets layer name and tile zoom range.

    tippecanoe ignores minzoom/maxzoom keys in -L, so every feature must carry its own range.
    """
    return json.dumps({"layer": layer, "minzoom": minzoom, "maxzoom": maxzoom}, separators=(",", ":"))


def tippecanoe_bin() -> str:
    exe = shutil.which("tippecanoe")
    if not exe:
        raise RuntimeError("tippecanoe not found on PATH (brew install tippecanoe)")
    return exe


def build_pmtiles(
    layers: list[TileLayer],
    out: Path,
    *,
    name: str,
    description: str = "",
    attribution: str = "",
    polygons: bool = True,
    extra: list[str] | None = None,
    log=print,
) -> Path:
    """Run tippecanoe once with a named layer (own zoom range) per input file."""
    out.parent.mkdir(parents=True, exist_ok=True)
    DATA_STAGE.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="tippecanoe_", dir=DATA_STAGE))  # unique per run: builds may run concurrently
    cmd = [
        tippecanoe_bin(), "-o", str(out), "--force", "--quiet",
        "--no-tile-size-limit", "--no-feature-limit", "--read-parallel",
        "-t", str(tmp), "--name", name,
    ]
    if description:
        cmd += ["--description", description]
    if attribution:
        cmd += ["--attribution", attribution]
    if polygons:
        cmd += ["--no-tiny-polygon-reduction", "--no-line-simplification"]
    cmd += extra or []
    for lyr in layers:
        cmd.append("-L" + json.dumps({"file": str(lyr.path), "layer": lyr.id}, separators=(",", ":")))
    log(f"  tippecanoe -> {out.name} ({len(layers)} layers)")
    try:
        subprocess.run(cmd, check=True)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    log(f"  wrote {out} ({out.stat().st_size / 1e6:.1f} MB)")
    return out
