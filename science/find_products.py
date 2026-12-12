"""Find calibrated MAST products and SIMBAD references used by the source manifest."""
import argparse
from astropy.coordinates import SkyCoord
from astroquery.mast import Observations
from astroquery.simbad import Simbad

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("target")
parser.add_argument("--telescope", choices=["JWST", "HST"], required=True)
parser.add_argument("--radius", default=".05 deg")
args = parser.parse_args()
catalog = Simbad()
catalog.SIMBAD_URL = "https://simbad.cfa.harvard.edu/simbad/sim-tap/"
matches = catalog.query_object(args.target)
if matches is None or len(matches) != 1:
    parser.error("target did not resolve to a unique SIMBAD object")
point = SkyCoord(matches["ra"][0], matches["dec"][0], unit="deg")
products = Observations.query_criteria(coordinates=point, radius=args.radius,
                                       obs_collection=args.telescope, calib_level=3,
                                       dataproduct_type="image")
for row in products:
    uri = str(row["dataURL"])
    if uri.endswith(("_i2d.fits", "_drc.fits")):
        print(row["proposal_id"], row["target_name"], row["filters"], uri)
