"""Merge dataset manifests and tiles into web/public/data - the folder the web app serves.

    python -m housemap.assemble            # link (or copy) every dataset found in build/
    python -m housemap.assemble --only fr-dvf us-zillow

Inputs  : build/manifest/<id>.json, build/tiles/*.pmtiles, build/public/** (extra static assets, e.g. gazetteer shards)
Outputs : web/public/data/manifest.json (+ the tiles and assets), which is all the web app depends on.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

from .common.config import BUILD, BUILD_MANIFEST, BUILD_TILES, WEB_DATA, ensure_dirs
from .common.fx import fetch_fx, slim
from .common.manifest import validate_entry

BUILD_PUBLIC = BUILD / "public"


def _place(src: Path, dst: Path, copy: bool) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists() or dst.is_symlink():
        if not dst.is_symlink() and dst.stat().st_size == src.stat().st_size and dst.stat().st_mtime >= src.stat().st_mtime:
            return
        dst.unlink()
    if not copy:
        try:
            os.link(src, dst)  # same filesystem: no extra disk space
            return
        except OSError:
            pass
    shutil.copy2(src, dst)


def assemble(only: list[str] | None = None, copy: bool = False, fx: dict | None = None) -> dict:
    ensure_dirs()
    entries = []
    for path in sorted(BUILD_MANIFEST.glob("*.json")):
        entry = json.loads(path.read_text())
        if only and entry["id"] not in only:
            continue
        validate_entry(entry)
        for f in entry["files"]:
            tile = BUILD_TILES / Path(f["url"]).name
            if not tile.exists():
                raise FileNotFoundError(f"{entry['id']}: missing {tile}")
            f["bytes"] = tile.stat().st_size
        entries.append(entry)
    if not entries:
        raise SystemExit("no dataset manifests found in build/manifest - run an adapter first")

    wanted = {Path(f["url"]).name for e in entries for f in e["files"]}
    for e in entries:
        for f in e["files"]:
            _place(BUILD_TILES / Path(f["url"]).name, WEB_DATA / Path(f["url"]).name, copy)
    for stale in WEB_DATA.glob("*.pmtiles"):
        if stale.name not in wanted:
            stale.unlink()

    if BUILD_PUBLIC.exists():
        for src in sorted(p for p in BUILD_PUBLIC.rglob("*") if p.is_file()):
            _place(src, WEB_DATA / src.relative_to(BUILD_PUBLIC), copy)

    fx = fx or fetch_fx()
    manifest = {
        "schema": 1,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "fx": slim(fx),
        "datasets": entries,
    }
    (WEB_DATA / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":"), ensure_ascii=False))
    total = sum(f["bytes"] for e in entries for f in e["files"])
    print(f"assembled {len(entries)} dataset(s), {total / 1e6:.1f} MB of tiles -> {WEB_DATA}")
    return manifest


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", nargs="+", help="dataset ids to include (default: all in build/manifest)")
    ap.add_argument("--copy", action="store_true", help="copy instead of hard-linking")
    args = ap.parse_args()
    assemble(args.only, args.copy)


if __name__ == "__main__":
    main()
