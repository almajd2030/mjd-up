from PIL import Image, ImageDraw, ImageFilter
import math

S = 1024          # final size
SS = 4            # supersample
D = S * SS

CY = (34, 211, 238)     # cyan
VI = (124, 92, 255)     # violet
INK = (7, 11, 20)

def grad(size, c1, c2, angle=45):
    """linear gradient image"""
    img = Image.new('RGB', (size, size))
    d = ImageDraw.Draw(img)
    a = math.radians(angle)
    dx, dy = math.cos(a), math.sin(a)
    for i in range(size):
        t = i / (size - 1)
        # project along the diagonal
        col = tuple(int(c1[k] + (c2[k] - c1[k]) * t) for k in range(3))
        d.line([(0, i), (size, i)], fill=col)
    # rotate-ish by shifting rows proportionally
    out = Image.new('RGB', (size, size))
    px_src = img.load(); px_out = out.load()
    for y in range(size):
        shift = int((y / size) * size * 0.55)
        for x in range(size):
            px_out[x, y] = px_src[(x + shift) % size, y]
    return out

GRAD = grad(D, CY, VI)

def base():
    img = Image.new('RGBA', (D, D), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = int(D * 0.055)
    r = int(D * 0.235)
    # soft dark squircle with a subtle inner glow
    d.rounded_rectangle([pad, pad, D - pad, D - pad], radius=r, fill=INK + (255,))
    return img

def glow(img, mask, radius):
    g = Image.new('RGBA', img.size, (0, 0, 0, 0))
    blurred = mask.filter(ImageFilter.GaussianBlur(radius))
    g.paste(GRAD, (0, 0), blurred)
    g.putalpha(blurred.point(lambda v: int(v * 0.55)))
    return Image.alpha_composite(img, g)

def stroke_mask(draw_fn):
    m = Image.new('L', (D, D), 0)
    md = ImageDraw.Draw(m)
    draw_fn(md)
    return m

def paint(img, mask):
    img.paste(GRAD, (0, 0), mask)
    return img

def cap(d, xy, r):
    x, y = xy
    d.ellipse([x - r, y - r, x + r, y + r], fill=255)

# ---------- A: twin arcs (connection / bridge) ----------
def icon_a():
    img = base()
    w = int(D * 0.072)
    def draw(d):
        d.arc([D*0.20, D*0.24, D*0.80, D*0.86], start=200, end=340, fill=255, width=w)
        cap(d, (D*0.20 + w/2*math.cos(math.radians(200)), D*0.55 + D*0.31*math.sin(math.radians(200))), w//2)
        d.arc([D*0.30, D*0.36, D*0.70, D*0.80], start=205, end=335, fill=255, width=w)
    m = stroke_mask(draw)
    img = glow(img, m, int(D*0.05))
    return paint(img, m)

# ---------- B: two chat bubbles ----------
def icon_b():
    img = base()
    def draw(d):
        # back bubble
        d.rounded_rectangle([D*0.16, D*0.22, D*0.62, D*0.58], radius=int(D*0.11), outline=255, width=int(D*0.062))
        d.polygon([(D*0.26, D*0.56), (D*0.26, D*0.70), (D*0.40, D*0.58)], fill=255)
        # front bubble
        d.rounded_rectangle([D*0.38, D*0.44, D*0.84, D*0.78], radius=int(D*0.11), fill=255)
        d.polygon([(D*0.74, D*0.76), (D*0.74, D*0.88), (D*0.60, D*0.78)], fill=255)
        # punch the front bubble out so the two read as separate shapes
        d.rounded_rectangle([D*0.46, D*0.51, D*0.76, D*0.71], radius=int(D*0.07), fill=0)
    m = stroke_mask(draw)
    img = glow(img, m, int(D*0.045))
    return paint(img, m)

# ---------- C: interlocking rings ----------
def icon_c():
    img = base()
    w = int(D * 0.075)
    m = Image.new('L', (D, D), 0)
    md = ImageDraw.Draw(m)
    md.ellipse([D*0.14, D*0.30, D*0.56, D*0.72], outline=255, width=w)
    md.ellipse([D*0.44, D*0.30, D*0.86, D*0.72], outline=255, width=w)
    # brighten the overlap
    ov = Image.new('L', (D, D), 0)
    ImageDraw.Draw(ov).ellipse([D*0.30, D*0.36, D*0.70, D*0.66], fill=120)
    m2 = Image.composite(Image.new('L', (D, D), 255), m, ov)
    img = glow(img, m2, int(D*0.05))
    return paint(img, m2)

# ---------- D: broadcast pulse ----------
def icon_d():
    img = base()
    w = int(D * 0.07)
    def draw(d):
        cx, cy = D*0.30, D*0.62
        for i, rr in enumerate([0.18, 0.28, 0.38]):
            d.arc([cx - D*rr, cy - D*rr, cx + D*rr, cy + D*rr], start=-62, end=62, fill=255, width=w)
        d.ellipse([cx - D*0.075, cy - D*0.075, cx + D*0.075, cy + D*0.075], fill=255)
    m = stroke_mask(draw)
    img = glow(img, m, int(D*0.05))
    return paint(img, m)

# ---------- E: exchange arrows ----------
def icon_e():
    img = base()
    w = int(D * 0.068)
    def draw(d):
        d.arc([D*0.20, D*0.20, D*0.80, D*0.80], start=150, end=330, fill=255, width=w)
        d.arc([D*0.30, D*0.30, D*0.70, D*0.70], start=330, end=150, fill=255, width=w)
        # arrow heads
        d.polygon([(D*0.72, D*0.66), (D*0.86, D*0.70), (D*0.76, D*0.82)], fill=255)
        d.polygon([(D*0.28, D*0.34), (D*0.14, D*0.30), (D*0.24, D*0.18)], fill=255)
    m = stroke_mask(draw)
    img = glow(img, m, int(D*0.05))
    return paint(img, m)

makers = {'a-twin-arcs': icon_a, 'b-bubbles': icon_b, 'c-rings': icon_c, 'd-pulse': icon_d, 'e-exchange': icon_e}
for name, fn in makers.items():
    big = fn().resize((S, S), Image.LANCZOS)
    big.save(f'icon-{name}.png')
    print('wrote', f'icon-{name}.png')

# launcher-size proof: each icon at its real 48px and 72px, plus a 4x nearest enlargement of the 48px
names = list(makers.keys())
tile = 240
sheet = Image.new('RGB', (tile * len(names), 420), (32, 36, 44))
d = ImageDraw.Draw(sheet)
for i, n in enumerate(names):
    big = Image.open(f'icon-{n}.png').convert('RGBA')
    x = i * tile + tile // 2
    for j, size in enumerate((48, 72)):
        ic = big.resize((size, size), Image.LANCZOS)
        px = x - size // 2
        py = 40 + (72 - size)
        sheet.paste(ic, (px, py), ic)
    big48 = big.resize((48, 48), Image.LANCZOS)
    zoom = big48.resize((192, 192), Image.NEAREST)
    sheet.paste(zoom, (x - 96, 190), zoom)
    d.text((i * tile + 12, 396), n, fill=(200, 210, 230))
sheet.save('launcher-proof.png')
print('wrote launcher-proof.png')
