import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from housemap.common.hexagg import HexLayer, build_hex_geojsonl, manifest_facets


@pytest.fixture()
def synthetic(tmp_path: Path) -> Path:
    rng = np.random.default_rng(7)
    n = 6000
    df = pd.DataFrame({
        "lat": 48.85 + rng.normal(0, 0.05, n),
        "lon": 2.35 + rng.normal(0, 0.08, n),
        "ptype": rng.choice(["A", "H", None], n, p=[0.6, 0.3, 0.1]),
        "beds": rng.choice([0, 1, 2, 3, 4, 7], n),
        "area_m2": rng.uniform(15, 160, n),
        "lot_m2": np.where(rng.random(n) < 0.3, rng.uniform(100, 900, n), np.nan),
        "date": pd.to_datetime("2022-01-01") + pd.to_timedelta(rng.integers(0, 1095, n), unit="D"),
    })
    df["price_usd"] = df["area_m2"] * 8000 * np.exp(rng.normal(0, 0.25, n))
    p = tmp_path / "tx.parquet"
    df.to_parquet(p)
    return p


def test_hex_build_structure(synthetic: Path, tmp_path: Path):
    layers = (HexLayer(5, 6, 7), HexLayer(7, 10, 11, 0))
    out = tmp_path / "out"
    stats = build_hex_geojsonl(str(synthetic), out, layers=layers, memory_limit="2GB", log=lambda *_: None)
    assert stats["rows"] == 6000 and stats["has_area"] and stats["has_lot"] and stats["has_growth"]
    f5 = [json.loads(l) for l in (out / "h5.geojsonl").read_text().splitlines()]
    assert f5, "no features"
    f = f5[0]
    ring = f["geometry"]["coordinates"][0]
    assert f["geometry"]["type"] == "Polygon" and len(ring) == 7 and ring[0] == ring[-1]
    assert 1.5 < ring[0][0] < 3.2 and 48.3 < ring[0][1] < 49.4  # lon, lat order
    props = {}
    for feat in f5:
        props.update(feat["properties"])
    for key in ("p", "n", "m", "ar", "lot", "p_A", "p_H", "p_2", "p_A2", "n_H3", "g1"):
        assert key in props, key
    # beds are capped at 5
    assert "p_7" not in props and "p_5" in props
    assert sum(feat["properties"]["n"] for feat in f5) == 6000
    # smoothed values stay inside the observed price range
    assert all(1e4 < feat["properties"]["p"] < 5e6 for feat in f5)
    # the extension zooms publish only type facets and p/n/m
    ext = {}
    for line in (out / "h5x.geojsonl").read_text().splitlines():
        ext.update(json.loads(line)["properties"])
    assert {"p", "n", "m", "p_A", "p_H"} <= set(ext) and not {"p_2", "p_A2", "ar", "lot", "g1"} & set(ext)
    zr = json.loads((out / "h5x.geojsonl").read_text().splitlines()[0])["tippecanoe"]
    assert zr == {"layer": "h5", "minzoom": 8, "maxzoom": 8}
    # more cells at the finer resolution
    f7 = (out / "h7.geojsonl").read_text().splitlines()
    assert len(f7) > len(f5)
    facets = manifest_facets(stats)
    assert facets["types"] == ["A", "H"] and facets["cross"] and 5 in facets["beds"]
