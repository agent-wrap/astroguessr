"""Make the share image and PNG icons with Pillow and macOS sips."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont, ImageOps, PngImagePlugin

PUBLIC = Path(__file__).resolve().parents[1] / "public"
SIZE = (1200, 630)
BACKGROUND = (9, 13, 20)
RESAMPLE = Image.Resampling.LANCZOS


def rasterize(name, width, directory):
    path = directory / f"{name}.png"
    subprocess.run(
        ["sips", "-s", "format", "png", str(PUBLIC / f"{name}.svg"), "--out", str(path)],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    with Image.open(path) as image:
        return image.convert("RGBA").resize((width, round(width * image.height / image.width)), RESAMPLE)


def main():
    catalog = json.loads((PUBLIC / "rounds.json").read_text(encoding="utf-8"))
    exposure = next(row for row in catalog if row["id"] == "4c3c6aa26233")
    with Image.open(PUBLIC / exposure["image"]) as image:
        art = ImageOps.fit(image.convert("RGB"), SIZE, RESAMPLE, centering=(0.5, 0.53))
    width, height = SIZE
    scrim = Image.new("L", SIZE)
    scrim.putdata([
        int(min(0.86, 0.19 + 0.56 * (1 - x / width) ** 1.7 + 0.17 * (1 - y / height)) * 255)
        for y in range(height) for x in range(width)
    ])
    card = Image.composite(Image.new("RGB", SIZE, BACKGROUND), art, scrim)
    with TemporaryDirectory() as temp:
        directory = Path(temp)
        lockup = rasterize("astroguessr-lockup", 800, directory)
        card.paste(lockup, (78, 102), lockup)
        credit = f'{exposure["name"]} · {exposure["credit"]} · CC BY 4.0'
        ImageDraw.Draw(card).text((82, 574), credit, font=ImageFont.load_default(size=17), fill="#f3f7fa",
                                  stroke_width=2, stroke_fill=BACKGROUND)
        info = PngImagePlugin.PngInfo()
        info.add_text("Description", f'{credit}; cropped and shaded. {exposure["source"]}')
        card.quantize(colors=128, dither=Image.Dither.NONE).save(PUBLIC / "og-image.png", optimize=True, pnginfo=info)

        for filename, size, mark_width in (("favicon-32x32.png", 32, 26), ("apple-touch-icon.png", 180, 136)):
            icon = Image.new("RGB", (size, size), BACKGROUND)
            mark = rasterize("astroguessr-mark", mark_width, directory)
            offset = (size - mark_width) // 2
            icon.paste(mark, (offset, offset), mark)
            icon.save(PUBLIC / filename, optimize=True)


if __name__ == "__main__":
    main()
