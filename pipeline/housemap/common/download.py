"""Small streaming downloader (no partial files left behind)."""
from __future__ import annotations

import time
from pathlib import Path

import requests

from .config import USER_AGENT


# answers that mean "try again later" (429, 5xx and Cloudflare's 52x) rather than "this file is not there"
TRANSIENT_STATUS = {408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524}
TRANSIENT_ERRORS = (requests.ConnectionError, requests.Timeout, requests.exceptions.ChunkedEncodingError,
                    ConnectionError, TimeoutError)


def is_transient(error: BaseException) -> bool:
    if isinstance(error, requests.HTTPError):
        return error.response is not None and error.response.status_code in TRANSIENT_STATUS
    return isinstance(error, TRANSIENT_ERRORS)


def download(url: str, dest: Path, *, force: bool = False, timeout: int = 60, log=print, headers: dict | None = None,
             tries: int = 5, backoff: float = 5.0) -> Path:
    """Download `url` to `dest` (atomic rename); skip when it already exists.

    Timeouts, dropped connections and "try again later" answers (429, 5xx) are retried up to `tries` times in all,
    pausing `backoff`, 3 x `backoff`, ... seconds in between; any other failure (401, 403, 404, a full disk) is
    raised at once."""
    if dest.exists() and dest.stat().st_size > 0 and not force:
        log(f"  have {dest.name} ({dest.stat().st_size / 1e6:.0f} MB)")
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    h = {"User-Agent": USER_AGENT, **(headers or {})}
    t0 = time.time()
    for attempt in range(1, tries + 1):
        try:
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
            break
        except (requests.RequestException, OSError) as e:
            tmp.unlink(missing_ok=True)
            if attempt == tries or not is_transient(e):
                raise
            wait = backoff * 3 ** (attempt - 1)
            log(f"  {dest.name}: {type(e).__name__}: {str(e)[:120]} - retry {attempt}/{tries - 1} in {wait:.0f}s")
            time.sleep(wait)
    tmp.replace(dest)
    log(f"  downloaded {dest.name} ({dest.stat().st_size / 1e6:.0f} MB) in {time.time() - t0:.0f}s")
    return dest
