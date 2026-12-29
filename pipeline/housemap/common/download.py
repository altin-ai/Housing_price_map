"""Small streaming downloader (no partial files left behind)."""
from __future__ import annotations

import time
from pathlib import Path

import requests

from .config import USER_AGENT


def download(url: str, dest: Path, *, force: bool = False, timeout: int = 60, log=print, headers: dict | None = None) -> Path:
    """Download `url` to `dest` (atomic rename); skip when it already exists."""
    if dest.exists() and dest.stat().st_size > 0 and not force:
        log(f"  have {dest.name} ({dest.stat().st_size / 1e6:.0f} MB)")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    h = {"User-Agent": USER_AGENT, **(headers or {})}
    t0 = time.time()
    with requests.get(url, stream=True, timeout=timeout, headers=h) as r:
        r.raise_for_status()
        total = int(r.headers.get("content-length") or 0)
        done = 0
        next_mark = 0.25
        with tmp.open("wb") as fh:
            for chunk in r.iter_content(1 << 20):
                fh.write(chunk)
                done += len(chunk)
                if total and done / total >= next_mark:
                    log(f"  {dest.name}: {done / 1e6:.0f}/{total / 1e6:.0f} MB")
                    next_mark += 0.25
    tmp.replace(dest)
    log(f"  downloaded {dest.name} ({dest.stat().st_size / 1e6:.0f} MB) in {time.time() - t0:.0f}s")
    return dest
