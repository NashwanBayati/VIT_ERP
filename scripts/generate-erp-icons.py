"""Generate VIT's original monochrome 24-unit stroke icons (requires Pillow).

The resulting transparent PNGs are committed, so the app has no Python or
icon-font runtime dependency. Regenerate with python3 scripts/generate-erp-icons.py.
"""
from pathlib import Path
from PIL import Image, ImageDraw

SCALE = 6
SIZE = 24 * SCALE
DEST = Path(__file__).resolve().parents[1] / "assets" / "erp-icons"
DEST.mkdir(parents=True, exist_ok=True)

def draw_icon(name, paths=(), circles=(), rects=(), arcs=()):
    icon = Image.new("RGBA", (SIZE, SIZE))
    d = ImageDraw.Draw(icon)
    color = (0, 0, 0, 255)
    weight = round(1.7 * SCALE)
    def xy(point):
        return tuple(round(n * SCALE) for n in point)
    for path in paths:
        points = [xy(p) for p in path]
        d.line(points, fill=color, width=weight, joint="curve")
        # Round stroke caps, including closed-shape joins.
        radius = weight / 2
        for x, y in (points[0], points[-1]):
            d.ellipse((int(x-radius), int(y-radius), int(x+radius), int(y+radius)), fill=color)
    for x, y, r in circles:
        d.ellipse(xy((x-r, y-r, x+r, y+r)), outline=color, width=weight)
    for x1, y1, x2, y2, r in rects:
        d.rounded_rectangle(xy((x1, y1, x2, y2)), radius=round(r*SCALE), outline=color, width=weight)
    for x1, y1, x2, y2, start, end in arcs:
        d.arc(xy((x1, y1, x2, y2)), start=start, end=end, fill=color, width=weight)
    icon.resize((72, 72), Image.Resampling.LANCZOS).save(DEST / (name + ".png"), optimize=True)

draw_icon("plus", [[(12,5),(12,19)],[(5,12),(19,12)]])
draw_icon("save", [[(7,3),(7,9),(16,9),(16,3)],[(7,21),(7,14),(17,14),(17,21)],[(17,3),(21,7),(21,19),(19,21),(5,21),(3,19),(3,5),(5,3),(17,3)]])
draw_icon("edit", [[(4,17),(15,6),(19,10),(8,21),(3,22),(4,17)],[(14,7),(17,4),(20,4),(21,7),(19,10)]])
draw_icon("delete", [[(3,6),(21,6)],[(9,6),(9,3),(15,3),(15,6)],[(5,6),(6,21),(18,21),(19,6)],[(10,10),(10,17)],[(14,10),(14,17)]])
draw_icon("search", [[(16,16),(21,21)]], circles=[(10.5,10.5,6.6)])
draw_icon("print", [[(6,8),(6,3),(18,3),(18,8)],[(6,17),(3,17),(3,9),(21,9),(21,17),(18,17)],[(6,14),(18,14),(18,21),(6,21),(6,14)],[(17,11),(18,11)]])
draw_icon("first", [[(8,5),(15,12),(8,19)],[(19,5),(19,19)]])
draw_icon("previous", [[(9,5),(16,12),(9,19)]])
draw_icon("next", [[(15,5),(8,12),(15,19)]])
draw_icon("last", [[(16,5),(9,12),(16,19)],[(5,5),(5,19)]])
draw_icon("home", [[(3,10),(12,3),(21,10)],[(6,9),(6,21),(10,21),(10,14),(14,14),(14,21),(18,21),(18,9)]])
draw_icon("invoice", [[(6,3),(18,3),(18,21),(15,19),(12,21),(9,19),(6,21),(6,3)],[(9,8),(15,8)],[(9,12),(15,12)],[(9,16),(13,16)]])
draw_icon("box", [[(3,7),(12,3),(21,7),(21,17),(12,21),(3,17),(3,7),(12,11),(21,7)],[(12,11),(12,21)],[(7,5),(16,9)]])
draw_icon("warehouse", [[(3,9),(12,3),(21,9),(21,21),(3,21),(3,9)],[(7,21),(7,11),(17,11),(17,21)],[(7,15),(17,15)],[(7,18),(17,18)]])
draw_icon("users", circles=[(9,7,3),(17,8,2.4)], arcs=[(2,12,16,24,180,360),(13,12,23,22,220,360)])
draw_icon("wallet", [[(19,8),(19,5),(5,5),(3,7),(3,19),(5,21),(20,21),(21,20),(21,8),(5,8)],[(21,12),(16,12),(14,14),(16,17),(21,17)],[(17,14.5),(17.2,14.5)]])
draw_icon("truck", [[(2,6),(14,6),(14,18),(2,18),(2,6)],[(14,9),(19,9),(22,13),(22,18),(14,18)]], circles=[(6,18.5,2.1),(18,18.5,2.1)])
draw_icon("expenses", [[(4,4),(20,4),(20,20),(4,20),(4,4)],[(8,9),(16,9)],[(8,13),(16,13)],[(8,17),(12,17)]])
draw_icon("shield", [[(12,3),(20,6),(20,12),(18,17),(12,21),(6,17),(4,12),(4,6),(12,3)],[(8,12),(11,15),(16,9)]])
draw_icon("support", paths=[[(5,12),(5,17),(8,17),(8,12),(5,12)],[(19,12),(19,17),(16,17),(16,12),(19,12)],[(19,17),(19,19),(16,20),(12,20)]], arcs=[(5,3,19,17,180,360)])
draw_icon("company", [[(5,21),(5,3),(17,3),(17,21)],[(3,21),(21,21)],[(17,9),(20,9),(20,21)],[(9,7),(10,7)],[(13,7),(14,7)],[(9,11),(10,11)],[(13,11),(14,11)],[(9,15),(10,15)],[(13,15),(14,15)],[(10,21),(10,18),(13,18),(13,21)]])
draw_icon("logout", [[(11,4),(4,4),(4,20),(11,20)],[(9,12),(21,12)],[(17,8),(21,12),(17,16)]])
draw_icon("menu", [[(4,6),(20,6)],[(4,12),(20,12)],[(4,18),(20,18)]])
draw_icon("close", [[(6,6),(18,18)],[(18,6),(6,18)]])
