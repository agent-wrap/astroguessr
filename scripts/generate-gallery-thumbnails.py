"""Make the small previews used in the Gallery list. Requires Pillow."""

import json
from pathlib import Path

from PIL import Image

PUBLIC = Path(__file__).resolve().parents[1] / "public"


def generate(path, size):
    source = PUBLIC / path
    with Image.open(source) as image:
        image.thumbnail((size, size), Image.Resampling.LANCZOS)
        image.save(source.with_name(f"{source.stem}-gallery.webp"), "WEBP", quality=72)


for name in ("rounds.json", "supplemental-rounds.json", "apod-rounds.json"):
    for observation in json.loads((PUBLIC / name).read_text()):
        generate(observation["image"], 112)

# One overview per board keeps every Roman window on the same image. Its crop
# coordinates are proportional to the overview and do not need a new manifest.
for board in json.loads((PUBLIC / "mosaics/boards.json").read_text())["boards"]:
    generate(board["imagePath"], 640)
