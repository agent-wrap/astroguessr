"""Register a Roman release mosaic against compact Gaia DR3 samples."""
import numpy as np
from astropy.coordinates import SkyCoord
from astropy.wcs import WCS
from astropy.wcs.utils import fit_wcs_from_points
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.spatial import cKDTree


def raster_seed(avm, shape):
    """Transform original FITS-style AVM into the release raster's coordinates."""
    w, h = shape
    template = avm.to_wcs()
    fx, fy = np.array(shape) / np.array(avm.Spatial.ReferenceDimension)
    out = WCS(naxis=2)
    out.wcs.crval = template.wcs.crval
    px, py = template.wcs.crpix
    out.wcs.crpix = [(px - .5)*fx+.5, h+.5-(py-.5)*fy]
    out.wcs.ctype = template.wcs.ctype
    out.wcs.cd = template.pixel_scale_matrix @ np.diag([1/fx, -1/fy])
    return out


def register_on_gaia(image, gaia, seed):
    """Fit against Gaia, keeping a deterministic quarter of sources as a holdout."""
    points = SkyCoord(gaia["ra"], gaia["dec"], unit="deg")
    x, y = seed.world_to_pixel(points)
    w, h = image.size
    valid = np.isfinite(x+y) & (x > 12) & (x < w-13) & (y > 12) & (y < h-13)
    points = points[valid]
    xy = np.column_stack((x[valid], y[valid]))
    if len(xy) < 25:
        raise ValueError("Fewer than 25 Gaia coordinates project into the release raster")
    pixels = np.asarray(image.convert("L"), dtype=np.float32)
    filtered = gaussian_filter(pixels, .7) - gaussian_filter(pixels, 3)
    peaks = np.argwhere((maximum_filter(filtered, size=5) == filtered) & (filtered >= 8))[:, ::-1]
    tree = cKDTree(peaks)
    # In crowded fields, larger matches need a common displacement across many stars.
    counts = []
    for dx in range(-12, 13, 2):
        for dy in range(-12, 13, 2):
            d, _ = tree.query(xy + [dx, dy])
            counts.append((np.count_nonzero(d < 1.8), dx, dy))
    _, dx, dy = max(counts)
    for i in range(2):
        dist, nearest = tree.query(xy + [dx, dy])
        close = dist < (4 if i == 0 else 3)
        if close.sum() < 25:
            raise ValueError("Fewer than 25 Gaia stars align with compact image peaks")
        dx, dy = np.median(peaks[nearest[close]] - xy[close], axis=0)
    unique, first = np.unique(nearest[close], return_index=True)
    matches = peaks[unique]
    reference = points[np.flatnonzero(close)[first]]
    train = np.arange(len(matches)) % 4 != 0
    if np.ptp(matches[:, 0]) < w * .35 or np.ptp(matches[:, 1]) < h * .35:
        raise ValueError("Gaia registration does not span enough of the release mosaic")
    fitted = fit_wcs_from_points((matches[train, 0], matches[train, 1]), reference[train],
                                 projection="TAN")
    px, py = fitted.world_to_pixel(reference[~train])
    residuals = np.hypot(px-matches[~train, 0], py-matches[~train, 1])
    median = float(np.median(residuals))
    if median > 2.5:
        raise ValueError(f"Gaia holdout residual too large: {median:.2f} px")
    return fitted, len(matches), residuals, np.column_stack((px, py)), matches[~train]
