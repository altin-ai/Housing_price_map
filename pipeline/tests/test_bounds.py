from shapely.geometry import Polygon, box

from housemap.common.bounds import coverage, polygon_points


def inside(boxes, lon, lat):
    return any(w <= lon <= e and s <= lat <= n for w, s, e, n in boxes)


def test_every_point_lies_inside_the_boxes_and_the_bounds():
    chain = [(-5.7 + i * 0.4, 50.1 + i * 0.3) for i in range(20)]  # a diagonal from Cornwall to Northumberland
    out = coverage(chain)
    w, s, e, n = out["bounds"]
    assert w <= -5.7 and e >= 1.9 and s <= 50.1 and n >= 55.8
    assert all(inside(out["parts"], lon, lat) for lon, lat in chain)
    assert all(w <= b[0] and b[2] <= e and s <= b[1] and b[3] <= n for b in out["parts"])


def test_one_square_of_data_is_a_single_box_without_parts():
    out = coverage([(2.3, 48.8), (2.4, 48.9)])
    assert "parts" not in out
    assert out["bounds"][0] < 2.3 < 2.4 < out["bounds"][2]


def test_water_and_distant_territories_are_not_covered():
    mainland = [(lon / 4, 42 + lat / 4) for lon in range(-16, 32) for lat in range(0, 28)]  # lon -4..7.75, lat 42..48.75
    dunkirk = [(1.9, 50.95), (2.4, 51.0)]
    reunion = [(55.5, -21.1)]
    points = mainland + dunkirk + reunion
    out = coverage(points)
    parts = out["parts"]
    assert all(inside(parts, lon, lat) for lon, lat in points)
    assert not inside(parts, -1.0, 50.4)  # the Channel: inside the mainland's bounding box, but no data
    assert not inside(parts, -30.0, 20.0)  # the Atlantic between the mainland and Reunion
    assert out["bounds"][0] <= -4.0 and out["bounds"][2] >= 55.5


def test_polygons_are_covered_by_their_area_and_not_by_their_bounding_box():
    corner = Polygon([(0, 0), (6, 0), (6, 1), (1, 1), (1, 6), (0, 6)])  # an L: the far corner of its box is empty
    out = coverage(polygon_points([corner]))
    assert inside(out["parts"], 5.5, 0.5) and inside(out["parts"], 0.5, 5.5)
    assert not inside(out["parts"], 5.0, 5.0)


def test_a_polygon_smaller_than_the_grid_still_counts():
    out = coverage(polygon_points([box(10, 10, 10.01, 10.01), box(30, 40, 30.02, 40.02)]))
    assert inside(out["parts"], 10.0, 10.0) and inside(out["parts"], 30.0, 40.0)
    assert not inside(out["parts"], 20.0, 25.0)
