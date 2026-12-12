"""Position angle of displayed raster up, using the release or registered WCS."""
from math import isfinite, radians, sin


def image_axes(wcs, x, y, up_sign, sample):
    center = wcs.pixel_to_world(x, y).icrs
    up = center.position_angle(wcs.pixel_to_world(x, y + up_sign * sample).icrs).deg
    left = center.position_angle(wcs.pixel_to_world(x - sample, y).icrs).deg
    parity = sin(radians(left - up))
    if not isfinite(up) or not isfinite(parity) or abs(parity) < 1e-6:
        return None, "unknown"
    if parity < 0:
        return None, "east-right"
    return round(float(up), 8) % 360, "east-left"
