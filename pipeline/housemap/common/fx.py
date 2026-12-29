"""Foreign-exchange snapshot used to store every price in USD."""
from __future__ import annotations

import json
import time
from datetime import date

import requests

from .config import BUILD, USER_AGENT, ensure_dirs

FX_PATH = BUILD / "fx.json"

_SOURCES = (
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
    "https://latest.currency-api.pages.dev/v1/currencies/usd.json",
)


def _from_fawaz(payload: dict) -> dict:
    rates = {k.upper(): float(v) for k, v in payload["usd"].items() if isinstance(v, (int, float)) and v > 0}
    return {"base": "USD", "date": payload.get("date", date.today().isoformat()), "rates": rates}


def _from_er_api(payload: dict) -> dict:
    rates = {k.upper(): float(v) for k, v in payload["rates"].items() if v}
    return {"base": "USD", "date": date.today().isoformat(), "rates": rates}


def fetch_fx(force: bool = False, max_age_days: float = 3.0) -> dict:
    """Return {"base","date","rates"}; cached in build/fx.json."""
    ensure_dirs()
    if FX_PATH.exists() and not force and (time.time() - FX_PATH.stat().st_mtime) < max_age_days * 86400:
        return json.loads(FX_PATH.read_text())
    headers = {"User-Agent": USER_AGENT}
    last_err: Exception | None = None
    for url in _SOURCES:
        try:
            r = requests.get(url, timeout=30, headers=headers)
            r.raise_for_status()
            fx = _from_fawaz(r.json())
            break
        except Exception as e:  # noqa: BLE001 - try the next source
            last_err = e
    else:
        try:
            r = requests.get("https://open.er-api.com/v6/latest/USD", timeout=30, headers=headers)
            r.raise_for_status()
            fx = _from_er_api(r.json())
        except Exception as e:  # noqa: BLE001
            if FX_PATH.exists():
                return json.loads(FX_PATH.read_text())
            raise RuntimeError(f"no FX source reachable: {last_err}; {e}") from e
    FX_PATH.write_text(json.dumps(fx, separators=(",", ":")))
    return fx


def rate(fx: dict, currency: str) -> float:
    """Units of `currency` per 1 USD."""
    cur = currency.upper()
    if cur == "USD":
        return 1.0
    return float(fx["rates"][cur])


def slim(fx: dict, currencies: set[str] | None = None) -> dict:
    """Manifest-sized copy of the FX table (ISO-4217 codes only, 3 letters)."""
    rates = {k: round(v, 6 if v < 100 else 3) for k, v in fx["rates"].items() if len(k) == 3 and k.isalpha()}
    if currencies:
        rates = {k: v for k, v in rates.items() if k in currencies or k == "USD"}
    rates["USD"] = 1.0
    return {"base": "USD", "date": fx["date"], "rates": dict(sorted(rates.items()))}
