import os, sys, glob
from PIL import Image, ImageDraw
res = sys.argv[1]
src = Image.open(sys.argv[2]).convert("RGBA")
bg = src.getpixel((2, 2))
hexbg = "#%02x%02x%02x" % bg[:3]
fg_sizes = {"mdpi": 108, "hdpi": 162, "xhdpi": 216, "xxhdpi": 324, "xxxhdpi": 432}
ic_sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for d, s in fg_sizes.items():
    out = os.path.join(res, "mipmap-%s" % d)
    os.makedirs(out, exist_ok=True)
    for old in glob.glob(os.path.join(out, "ic_launcher*")):
        os.remove(old)
    src.resize((s, s), Image.LANCZOS).save(os.path.join(out, "ic_launcher_foreground.png"))
    n = ic_sizes[d]
    big = src.resize((n * 4, n * 4), Image.LANCZOS)
    for name, kind in (("ic_launcher.png", "round-square"), ("ic_launcher_round.png", "circle")):
        mask = Image.new("L", (n * 4, n * 4), 0)
        dr = ImageDraw.Draw(mask)
        if kind == "circle":
            dr.ellipse((0, 0, n * 4 - 1, n * 4 - 1), fill=255)
        else:
            dr.rounded_rectangle((0, 0, n * 4 - 1, n * 4 - 1), radius=n * 4 // 5, fill=255)
        o = Image.new("RGBA", (n * 4, n * 4), (0, 0, 0, 0))
        o.paste(big, (0, 0), mask)
        o.resize((n, n), Image.LANCZOS).save(os.path.join(out, name))
for p in glob.glob(os.path.join(res, "mipmap-*v26")) + glob.glob(os.path.join(res, "mipmap-anydpi*")):
    for f in glob.glob(os.path.join(p, "ic_launcher*.xml")):
        os.remove(f)
any_dir = os.path.join(res, "mipmap-anydpi-v26")
os.makedirs(any_dir, exist_ok=True)
xml = '<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/rydo_icon_bg"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n</adaptive-icon>\n'
for n in ("ic_launcher.xml", "ic_launcher_round.xml"):
    open(os.path.join(any_dir, n), "w").write(xml)
for f in glob.glob(os.path.join(res, "drawable*", "ic_launcher_foreground.xml")) + glob.glob(os.path.join(res, "drawable*", "ic_launcher_background.xml")):
    os.remove(f)
os.makedirs(os.path.join(res, "values"), exist_ok=True)
open(os.path.join(res, "values", "rydo_colors.xml"), "w").write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="rydo_icon_bg">%s</color>\n</resources>\n' % hexbg)
print("icons done, bg", hexbg)
