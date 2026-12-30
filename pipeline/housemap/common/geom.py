"""Geometry helpers shared by the area-dataset adapters."""
from __future__ import annotations

import numpy as np
import shapely


def repair_geometry(g: shapely.Geometry, min_area: float = 1.0) -> shapely.Geometry:
    """Valid polygonal geometry without collapsed parts/holes (< `min_area` in squared coordinate units).

    Generalised boundary files can contain self-intersections and zero-area rings, which break the coverage
    simplifier. The default suits metres; use a tiny value (about 1e-10) for lon/lat degrees."""
    if not g.is_valid:
        g = shapely.make_valid(g)
    polys, stack = [], [g]
    while stack:
        x = stack.pop()
        if x.geom_type == "Polygon":
            if x.area >= min_area:
                holes = [r for r in x.interiors if shapely.Polygon(r).area >= min_area]
                polys.append(x if len(holes) == len(x.interiors) else shapely.Polygon(x.exterior, holes))
        elif hasattr(x, "geoms"):
            stack.extend(x.geoms)
    return polys[0] if len(polys) == 1 else shapely.MultiPolygon(polys)


def repair_invalid(geoms: np.ndarray, min_area: float = 1.0) -> np.ndarray:
    """`repair_geometry` for the invalid entries of an array only (valid geometries are returned untouched)."""
    out = np.array(geoms, dtype=object)
    for i in np.flatnonzero(~shapely.is_valid(out)):
        out[i] = repair_geometry(out[i], min_area)
    return out
