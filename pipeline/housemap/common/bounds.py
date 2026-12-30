"""Where a dataset has data: a coarse mask of boxes and the bounding box of all of them."""
from __future__ import annotations

import math
from typing import Iterable

import numpy as np
import shapely

PAD_DEG = 0.3  # about the radius of the coarsest (res 4) hexagon, so edge cells are inside their box
CELL_DEG = 0.5  # grid squares of the mask; a box is one square tall plus the padding
BRIDGE = 1  # empty squares in a row that one box may span, to keep the number of boxes down


def _lon_pad(lat: float, pad: float) -> float:
    """The padding in degrees of longitude at `lat`, where a degree of longitude is shorter."""
    return min(pad / max(math.cos(math.radians(min(abs(lat), 85.0))), 0.1), 3.0)


def polygon_points(geoms: Iterable, *, step: float = CELL_DEG / 2) -> list[tuple[float, float]]:
    """(lon, lat) points that stand in for polygons when building a coverage mask.

    Every polygon gets one point inside it, so small ones count, and polygons wider than `step` degrees also get a
    lattice of points inside them, so the mask follows the area of large polygons (northern territories) and not
    their bounding boxes.
    """
    polys = np.asarray([g for g in geoms if g is not None and not g.is_empty], dtype=object)
    if not len(polys):
        return []
    inner = shapely.point_on_surface(polys)
    points = list(zip(shapely.get_x(inner).tolist(), shapely.get_y(inner).tolist()))
    for g in polys:
        w, s, e, n = g.bounds
        if e - w <= step and n - s <= step:
            continue
        gx, gy = np.meshgrid(np.arange(math.floor(w / step) * step + step / 2, e, step),
                             np.arange(math.floor(s / step) * step + step / 2, n, step))
        gx, gy = gx.ravel(), gy.ravel()
        inside = shapely.contains_xy(g, gx, gy)
        points.extend(zip(gx[inside].tolist(), gy[inside].tolist()))
    return points


def coverage(points: Iterable[tuple[float, float]], *, cell: float = CELL_DEG, pad: float = PAD_DEG) -> dict:
    """`{"bounds": [w, s, e, n], "parts": [[w, s, e, n], ...]}` for (lon, lat) points.

    `parts` is a coarse mask of where the data is: the `cell`-degree grid squares that hold a point, grown by `pad`
    so edge hexagons stay inside, with each run of neighbouring squares in a row merged into one box. A map view only
    counts as having the data when it overlaps a box, so the sea between France and England, or the Atlantic between
    mainland France and Guyane, does not. It is left out when a single box covers everything.
    `bounds` is the union of the boxes, so no data lies outside it.
    """
    rows: dict[int, set[int]] = {}
    for lon, lat in points:
        rows.setdefault(math.floor(float(lat) / cell), set()).add(math.floor(float(lon) / cell))
    if not rows:
        raise ValueError("no points")

    boxes: list[list[float]] = []
    for r in sorted(rows):
        south, north = r * cell - pad, (r + 1) * cell + pad
        lon_pad = _lon_pad(max(abs(south), abs(north)), pad)
        cols = sorted(rows[r])
        first = last = cols[0]
        for c in [*cols[1:], None]:
            if c is not None and c - last <= BRIDGE + 1:
                last = c
                continue
            boxes.append([
                round(max(-180.0, first * cell - lon_pad), 2), round(max(-90.0, south), 2),
                round(min(180.0, (last + 1) * cell + lon_pad), 2), round(min(90.0, north), 2),
            ])
            if c is not None:
                first = last = c

    out: dict = {"bounds": [
        min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes),
    ]}
    if len(boxes) > 1:
        out["parts"] = boxes
    return out
