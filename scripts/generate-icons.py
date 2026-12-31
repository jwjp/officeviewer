"""Generate the installer and Store icons to match web/icon.svg. Requires Pillow."""

from pathlib import Path
from PIL import Image, ImageDraw

output = Path(__file__).resolve().parents[1] / "src-tauri" / "icons"
output.mkdir(parents=True, exist_ok=True)
SCALE = 32  # The SVG uses a 64 unit square.
image = Image.new("RGBA", (64 * SCALE, 64 * SCALE))
draw = ImageDraw.Draw(image)
at = lambda *values: [round(value * SCALE) for value in values]

draw.rounded_rectangle(at(0, 0, 64, 64), radius=14 * SCALE, fill="#101c29")
draw.polygon(at(18, 11, 37, 11, 48, 22, 48, 53, 18, 53), fill="#ffffff")
draw.polygon(at(37, 11, 48, 22, 37, 22), fill="#52d6be")
for y, end in [(31, 41), (38, 41), (45, 35)]:
    draw.rounded_rectangle(at(23.25, y - 1.75, end + 1.75, y + 1.75), radius=1.75 * SCALE, fill="#101c29")

icon = image.resize((512, 512), Image.Resampling.LANCZOS)
for pixels, name in [(32, "32x32.png"), (128, "128x128.png"), (256, "128x128@2x.png")]:
    icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(output / name)
icon.save(output / "icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)])

# "unplated" keeps Windows from drawing a coloured square behind the icon.
store = output.parents[1] / "packaging" / "windows" / "Assets"
store.mkdir(parents=True, exist_ok=True)
sizes = {"StoreLogo": 50, "Square44x44Logo": 44, "Square150x150Logo": 150}
sizes |= {f"Square44x44Logo.targetsize-{n}_altform-unplated": n for n in (16, 24, 32, 48, 256)}
for name, pixels in sizes.items():
    icon.resize((pixels, pixels), Image.Resampling.LANCZOS).save(store / f"{name}.png")
