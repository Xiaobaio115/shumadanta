"""Strict topology for bounded polygon-v2 rings in normalized photo coordinates.

Legacy v1 accepts the existing even-odd path and deliberately does not use this
validator. Touching boundaries and nested holes are ambiguous and are rejected.
"""
from math import hypot

EPSILON = 1e-12
MIN_AREA = 1e-6
MAX_HOLES = 16
MAX_POINTS = 1024


def area(points):
    return abs(sum(a[0]*b[1]-b[0]*a[1]
                   for a, b in zip(points, points[1:]+points[:1]))) / 2


def cross(a, b, c):
    return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])


def on_segment(p, a, b):
    return (abs(cross(a, b, p)) <= EPSILON
            and min(a[0], b[0])-EPSILON <= p[0] <= max(a[0], b[0])+EPSILON
            and min(a[1], b[1])-EPSILON <= p[1] <= max(a[1], b[1])+EPSILON)


def intersects(a, b, c, d):
    if (max(a[0], b[0])+EPSILON < min(c[0], d[0])
            or max(c[0], d[0])+EPSILON < min(a[0], b[0])
            or max(a[1], b[1])+EPSILON < min(c[1], d[1])
            or max(c[1], d[1])+EPSILON < min(a[1], b[1])):
        return False
    ac, ad, ca, cb = cross(a, b, c), cross(a, b, d), cross(c, d, a), cross(c, d, b)
    if ((ac > EPSILON and ad < -EPSILON or ac < -EPSILON and ad > EPSILON)
            and (ca > EPSILON and cb < -EPSILON or ca < -EPSILON and cb > EPSILON)):
        return True
    return (on_segment(c, a, b) or on_segment(d, a, b)
            or on_segment(a, c, d) or on_segment(b, c, d))


def edges(ring):
    return list(zip(ring, ring[1:]+ring[:1]))


def simple(ring):
    if area(ring) < MIN_AREA:
        return False
    segments = edges(ring)
    for index, (a, b) in enumerate(segments):
        if hypot(a[0]-b[0], a[1]-b[1]) <= EPSILON:
            return False
        c = ring[(index+2) % len(ring)]
        # Adjacent collinear edges may continue, but may not double back.
        if (abs(cross(a, b, c)) <= EPSILON
                and (b[0]-a[0])*(c[0]-b[0])+(b[1]-a[1])*(c[1]-b[1]) < 0):
            return False
        for other in range(index+1, len(segments)):
            if other == index+1 or (index == 0 and other == len(segments)-1):
                continue
            if intersects(a, b, *segments[other]):
                return False
    return True


def strictly_inside(point, ring):
    inside = False
    x, y = point
    for a, b in edges(ring):
        if on_segment(point, a, b):
            return False
        if (a[1] > y) != (b[1] > y) and x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]:
            inside = not inside
    return inside


def boundaries_intersect(left, right):
    return any(intersects(a, b, c, d) for a, b in edges(left) for c, d in edges(right))


def valid_topology(outer, holes):
    """Requires already validated finite points; accepts either winding order."""
    rings = [outer, *holes]
    if (len(holes) > MAX_HOLES or sum(map(len, rings)) > MAX_POINTS
            or any(not 3 <= len(ring) <= 256 or not simple(ring) for ring in rings)):
        return False
    for index, hole in enumerate(holes):
        if not strictly_inside(hole[0], outer) or boundaries_intersect(outer, hole):
            return False
        for previous in holes[:index]:
            if (boundaries_intersect(previous, hole) or strictly_inside(hole[0], previous)
                    or strictly_inside(previous[0], hole)):
                return False
    return True
