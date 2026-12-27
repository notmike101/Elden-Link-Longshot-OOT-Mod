"""Regenerate the original encounter art in a fresh private art directory.

Usage: python art.py DIRECTORY. Requires NumPy, Pillow and SciPy. The local
Windows Baskerville font is preferred, with Times New Roman as a fallback.
No font files or game art are read from, or bundled into, the source release.
"""

import argparse
import io
import json
import math
import os
import struct
import sys
from pathlib import Path

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter, ImageFont
    from scipy.ndimage import gaussian_filter, map_coordinates
except ImportError as error:
    sys.exit(
        f"Missing visual build dependency ({error}). Run: python -m pip install numpy Pillow scipy"
    )

# Draw at triple resolution before downsampling to preserve the filigree.
S = 3
F = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"


pi = math.pi


def grid(w, h):
    v, u = np.mgrid[:h, :w].astype("f")
    return u / (w - 1), v / (h - 1)


def sat(v):
    return np.clip(v, 0, 1)


def ease(v):
    t = sat(v)
    return t * t * (3 - 2 * t)


def fbm(u, v, fx, fy, layers=5, fall=0.55):
    result = np.zeros_like(u)
    for i in range(layers):
        a = rgen.normal(size=(round(fy), round(fx))).astype("f")
        result += fall**i * map_coordinates(a, [v * fy, u * fx], mode="grid-wrap", order=3)
        fx *= 2
        fy *= 2
    return result


def image(value, alpha, palette):
    bands = np.array(palette)
    return Image.fromarray(
        np.uint8(
            np.clip(
                np.stack(
                    [np.interp(value, bands[:, 0], col) for col in bands[:, 1:].T] + [255 * alpha],
                    axis=-1,
                ),
                0,
                255,
            )
        )
    )


def veil_texture():
    u, v = grid(1024, 768)
    y = (1 - v) * 12.6 - 3.6
    cloud = fbm(u, v, 6, 4, 6)
    warp = fbm(u, v, 9, 7, 5)
    haze = fbm(u, v, 13, 10, 5)
    wx = u + 0.023 * cloud + 0.008 * warp + 0.006 * np.sin(y * 1.8)
    wy = v - 0.037 * warp + 0.014 * cloud
    curl = fbm(wx, wy, 14, 8, 5)
    slip = fbm(wx + 0.012 * curl, wy, 50, 4, 4)
    veins = (0.5 + 0.5 * np.cos(10 * curl + 7 * wx)) ** 7
    folds = fbm(wx + 0.003 * slip, wy, 145, 4, 3)
    density = ease((5.46 - y + 0.42 * cloud + 0.28 * curl + 0.43 * slip) / 4.32)
    bright = (
        0.38
        + 0.047 * cloud
        + 0.048 * curl
        + 0.064 * slip
        + 0.029 * folds
        + 0.038 * veins
        + 0.028 * haze
    )
    # Interrupted light above the grass, not a bright stripe cut off by the terrain.
    bank = np.exp(-(((y - 1.12 + 0.4 * haze + 0.33 * cloud) / 1.26) ** 2))
    foot = ease((y + 0.83 + 0.14 * haze) / 1.88)
    val = bright + 0.11 * bank + 0.08 * ease((y - 2) / 4)
    alpha = (0.34 + 0.35 * sat(bright + 0.13) + 0.09 * bank) * density
    edge = ease((0.50 - np.abs(u - 0.5)) / 0.25)
    return image(
        val,
        alpha * edge * foot,
        # Elden Ring fog wall: desaturated cool gray-blue to pale white.
        [
            (0, 40, 48, 62),
            (0.27, 92, 106, 124),
            (0.47, 146, 160, 177),
            (0.66, 190, 203, 217),
            (0.82, 222, 232, 243),
            (1, 245, 249, 254),
        ],
    )


class Mesh:
    def __init__(self):
        self.pos = []
        self.norm = []
        self.st = []
        self.tri = []

    def add(self, pos, uv, tri, norm=(0, 1, 0)):
        start = len(self.pos)
        self.pos.extend(pos)
        self.st.extend(uv)
        self.norm.extend(np.broadcast_to(norm, (len(pos), 3)))
        self.tri.extend(np.array(tri) + start)

    def rect(self, center, right, up):
        c = np.array(center)
        r = np.array(right)
        t = np.array(up)
        self.add(
            [c - r - t, c - r + t, c + r + t, c + r - t],
            [(0, 1), (0, 0), (1, 0), (1, 1)],
            [(0, 1, 2), (2, 3, 0)],
        )

    def sheet(self, slices, start, stop, lines):
        pos = []
        uv = []
        tri = []
        for i, angle in enumerate(np.linspace(start, stop, slices + 1)):
            for j, (radius, height, v) in enumerate(lines):
                pos.append((radius * np.sin(angle), height, radius * np.cos(angle)))
                uv.append((i / slices, v))
                n = len(pos) - 1
                w = len(lines)
                if i and j:
                    tri.extend([(n - w - 1, n - w, n), (n, n - 1, n - w - 1)])
        self.add(pos, uv, tri)

    def data(self, im):
        if len(self.pos) > 65535 or np.max(self.tri) >= len(self.pos) or max(im.size) > 2048:
            raise ValueError("Effect exceeds the model or texture limits")
        views = []
        acc = []
        raw = bytearray()

        def push(b):
            views.append({"buffer": 0, "byteOffset": len(raw), "byteLength": len(b)})
            raw.extend(b)
            raw.extend(bytes(-len(raw) % 4))
            return len(views) - 1

        for x, typ in [
            (self.pos, "VEC3"),
            (self.norm, "VEC3"),
            (self.st, "VEC2"),
            (np.ravel(self.tri), "SCALAR"),
        ]:
            idx = typ == "SCALAR"
            ar = np.array(x, dtype="<u2" if idx else "<f4")
            d = {
                "bufferView": push(ar.tobytes()),
                "componentType": 5123 if idx else 5126,
                "count": len(ar),
                "type": typ,
            }
            if not acc:
                d.update(min=ar.min(axis=0).tolist(), max=ar.max(axis=0).tolist())
            acc.append(d)
        png = io.BytesIO()
        im.save(png, format="PNG")
        pic = push(png.getvalue())
        doc = {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [
                {
                    "primitives": [
                        {
                            "attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2},
                            "indices": 3,
                            "material": 0,
                        }
                    ]
                }
            ],
            "materials": [
                {
                    "alphaMode": "BLEND",
                    "doubleSided": True,
                    "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}},
                }
            ],
            "textures": [{"source": 0}],
            "images": [{"mimeType": "image/png", "bufferView": pic}],
            "buffers": [{"byteLength": len(raw)}],
            "bufferViews": views,
            "accessors": acc,
        }
        j = json.dumps(doc, separators=(",", ":")).encode()
        j += b" " * (-len(j) % 4)
        return (
            struct.pack("<4sIII4s", b"glTF", 2, 28 + len(j) + len(raw), len(j), b"JSON")
            + j
            + struct.pack("<I4s", len(raw), b"BIN\0")
            + raw
        )


rock_ramp = [
    (-0.1, 28, 24, 20),
    (0.22, 49, 42, 33),
    (0.4, 69, 60, 47),
    (0.6, 104, 88, 67),
    (0.85, 155, 127, 87),
    (1.0, 219, 190, 132),
]
sand_ramp = [
    (-0.1, 42, 35, 26),
    (0.24, 68, 59, 44),
    (0.4, 98, 85, 67),
    (0.63, 146, 125, 95),
    (0.84, 204, 171, 123),
    (1.0, 246, 224, 171),
]
gold_ramp = [
    (0, 145, 77, 19),
    (0.25, 214, 128, 32),
    (0.52, 252, 182, 58),
    (0.80, 254, 221, 125),
    (1, 255, 247, 196),
]


def billow(dark):
    u, v = grid(256, 256)
    x = u - 0.5
    y = v - 0.47
    n = fbm(u, v, 5, 5, 5)
    f = fbm(u + 0.051 * n, v - 0.06 * n, 9, 9, 4)
    f2 = fbm(u, v, 26, 26, 3)
    d = np.hypot(x, y)
    g = np.exp(-((d / 0.24) ** 2))
    edge = ease((0.41 - d + 0.033 * f + 0.056 * n) / 0.24)
    j = np.hypot((x + 0.09) * 0.85, y + 0.085)
    light = ease((0.47 - j + 0.08 * f + 0.027 * n) / 0.53)
    crest = np.maximum(-0.1, np.gradient(gaussian_filter(f + n, 3), axis=0))
    a = (0.12 * g + 0.66 * edge) * ease((0.5 - np.maximum(abs(x), abs(v - 0.5))) * 16)
    val = (
        0.32
        + 0.24 * light
        + 0.055 * f
        + 0.039 * n
        + 0.014 * f2
        + 0.048 * crest
        - 0.08 * y
        - 0.21 * dark
    )
    return image(val, a, sand_ramp)


def plume():
    u, v = grid(384, 512)
    x = u - 0.5
    y = 1 - v
    n = fbm(u, v, 5, 5, 5)
    p = fbm(u + 0.038 * n, v, 15, 8, 5)
    tr = fbm(u + 0.05 * n, v, 39, 8, 3)
    w = 0.145 + 0.27 * y
    d = np.abs(x + 0.075 * n + 0.022 * p) * 0.86 / w
    den = (
        ease((1.0 - d + 0.24 * p + 0.084 * tr) * 1.4)
        * ease((0.78 - y + 0.13 * n + 0.086 * p) * 3)
        * ease(v * 10)
        * ease((0.5 - np.abs(x)) * 16)
        * ease(y * 8)
    )
    # Backlight only the foot of each plume. Keep loose soil at the tips.
    light = ease((0.55 - y + 0.045 * p) / 0.43)
    value = 0.24 + 0.35 * y + 0.075 * n + 0.076 * p + 0.032 * tr + 0.5 * light
    return image(value, den * (0.47 - 0.17 * light), sand_ramp)


def radial_glow():
    u, v = grid(256, 256)
    x = u - 0.5
    y = v - 0.5
    d = np.hypot(x, y)
    r = fbm(u, v, 9, 9)
    lip = np.exp(-((d / 0.095) ** 2))
    core = np.exp(-((d / 0.19) ** 2))
    return image(
        0.35 + 0.74 * lip + 0.36 * core + 0.026 * r,
        (0.52 * core + 0.56 * lip) * ease((0.5 - d) * 8),
        gold_ramp,
    )


def fracture():
    u, v = grid(640, 640)
    x = u - 0.5
    y = v - 0.5
    r = np.hypot(x, y) * 2
    n = fbm(u, v, 7, 7, 6)
    p = fbm(u, v, 30, 30, 4)
    rock = fbm(u, v, 136, 136, 3)
    d = r + 0.05 * n + 0.036 * p
    soft = ease((0.94 - d) * 3)
    mask = Image.new("L", (640, 640))
    ink = ImageDraw.Draw(mask)
    for i in range(40):
        a = i * 2.4
        pt = np.array([320.0, 320.0])
        h = int(rgen.integers(6, 21))
        w = rgen.uniform(3.3, 11)
        for j in range(h):
            t = a + rgen.uniform(-0.69, 0.69)
            nx = pt + np.array([np.sin(t), np.cos(t)]) * rgen.uniform(8, 24)
            ink.line([tuple(pt), tuple(nx)], fill=217, width=max(1, int((1 - j / h) * w)))
            pt = nx
    crack = np.asarray(mask) / 255
    rock_shade = gaussian_filter(crack, 1.7)
    f = gaussian_filter(crack, 8)
    val = (
        0.23
        + 0.07 * n
        + 0.048 * p
        + 0.06 * rock
        - 0.29 * f
        + 0.141 * rock_shade
        + 0.30 * crack
        + 0.18 * (d > 0.63)
    )
    col = np.array(image(val, 0.91 * soft * ease((1 - r) * 6), rock_ramp))
    col[:, :, :3] = np.uint8(
        np.clip(
            col[:, :, :3]
            + (crack * ease((0.46 - r + 0.034 * n) / 0.34))[:, :, None] * np.array([164, 95, 33]),
            0,
            255,
        )
    )
    return Image.fromarray(col)


def atlas(images, cols, spark_tiles=0):
    w, h = images[0].size
    rows = math.ceil(len(images) / cols)
    ret = Image.new("RGBA", (w * cols, h * rows))
    windows = []
    for j, im in enumerate(images):
        x = (j % cols) * w
        y = (j // cols) * h
        ret.paste(im, (x, y))
        inset = 4 if j < spark_tiles else 1.5
        windows.append(
            [
                ((x + inset) / ret.width, (y + h - inset) / ret.height),
                ((x + inset) / ret.width, (y + inset) / ret.height),
                ((x + w - inset) / ret.width, (y + inset) / ret.height),
                ((x + w - inset) / ret.width, (y + h - inset) / ret.height),
            ]
        )
    return ret, windows


def card(m, uv, center, right, up):
    c = np.array(center)
    a = np.array(right)
    b = np.array(up)
    m.add([c - a - b, c - a + b, c + a + b, c + a - b], uv, [(0, 1, 2), (0, 2, 3)])


def aim(a):
    return np.array([np.sin(a), 0, np.cos(a)])


up = np.array([0, 1.0, 0])


def shardsurf():
    u, v = grid(160, 160)
    n = fbm(u, v, 7, 8, 4)
    p = fbm(u + 0.03 * n, v, 23, 33, 3)
    val = 0.36 + 0.25 * (1 - v) + 0.094 * n + 0.063 * p + 0.049 * fbm(u, v, 66, 75, 2)
    return image(val, np.ones_like(val), rock_ramp)


def sparksurf():
    u, v = grid(96, 96)
    x = u - 0.5
    y = v - 0.5
    r = np.hypot(x, y)
    alpha = sat(np.exp(-31 * r * r) * 1.45)
    return image(0.19 + 0.72 * alpha, alpha, gold_ramp)


def effects():
    global rgen
    rgen = np.random.default_rng(83193)
    gate = Mesh()
    gate.sheet(28, -pi / 9, pi / 9, [(1, -3.6 / 24, 1), (1, 9 / 24, 0)])
    yield "veil", gate, veil_texture()
    # Keep the impact seed independent of the gate. Geometry and texture
    # draws are interleaved deliberately: changing their order changes the scene.
    rgen = np.random.default_rng(4447)
    rnd = rgen.uniform
    clouds = [billow(i >= 6) for i in range(8)]
    plumes = [plume() for _ in range(4)]
    contact_flash = radial_glow()
    terra = fracture()

    dust_map, duv = atlas(clouds, 4)
    cmap, cuv = atlas(plumes + [contact_flash.resize((384, 512)), plumes[0]], 3)
    # Flat and vertical cards share a bank of eight cloud tiles.
    wave_mesh = Mesh()
    for i in range(73):
        a = 2.39996 * i + rnd(-0.17, 0.17)
        p = aim(a)
        dr = aim(a + pi / 2 + rnd(-0.89, 0.89))
        sz = rnd(0.63, 1.32)
        r = rnd(0.51, 1.02)
        h = rnd(0.055, 0.182) * sz
        cen = p * r + up * (h * 0.23 - 0.025)
        card(wave_mesh, duv[i % 8], cen, dr * rnd(0.21, 0.41) * sz, up * h + p * rnd(-0.08, 0.09))
        if i % 2 == 0:
            card(wave_mesh, duv[(i + 3) % 8], cen + up * 0.021, dr * 0.22, p * 0.23 + up * 0.068)

    # First the outward fan, then a pair of crossed contact flashes.
    blast_mesh = Mesh()
    for i in range(27):
        a = i * 2.39996
        p = aim(a)
        h = rnd(0.65, 1.73)
        r = rnd(0.46, 2.1)
        b = p * r + up * h
        card(
            blast_mesh,
            cuv[i % 4],
            b * 0.86,
            aim(a + pi / 2 + rnd(-0.55, 0.55)) * rnd(0.36, 1.14),
            b,
        )
    for i in range(3):
        card(blast_mesh, cuv[4], up * 0.45, aim(i * pi / 3) * 3.75, up * 2.31)
    card(blast_mesh, cuv[4], up * 0.08, aim(0) * 5.45, aim(pi / 2) * 5.45)

    # Ground decal and solid chipped rock fragments.
    mark_mesh = Mesh()
    mark_mesh.rect((0, 0, 0), (1, 0, 0), (0, 0, 1))
    rocks = shardsurf()
    talus_mesh = Mesh()

    def boulder(c, scale, m, n=6):
        ps = []
        texture = []
        ang = rnd(0, pi)
        width = rnd(0.67, 1.46)
        depth = rnd(0.62, 1.23)
        height = rnd(0.34, 0.92)
        for level, r in [(-1, 0.49), (-0.43, 1), (0.26, 0.92), (0.85, 0.56)]:
            for j in range(n):
                a = ang + pi * 2 * j / n + rnd(-0.16, 0.16)
                rad = r * rnd(0.81, 1.13)
                ps.append(
                    c
                    + scale
                    * np.array(
                        (
                            np.cos(a) * rad * width,
                            (level + rnd(-0.26, 0.24)) * height,
                            np.sin(a) * rad * depth,
                        )
                    )
                )
        for i in range(3):
            for j in range(n):
                k = i * n + j
                l = i * n + (j + 1) % n
                texture.extend([(k, k + n, l), (l, k + n, l + n)])
        for j in range(1, n - 1):
            texture.extend([(0, j, j + 1), (3 * n, 3 * n + j + 1, 3 * n + j)])
        for f in texture:
            x, y, z = [ps[k] for k in f]
            normal = np.cross(y - x, z - x)
            normal /= np.linalg.norm(normal)
            tu = rnd(0.24, 0.75)
            tv = rnd(0.18, 0.75)
            m.add(
                [x, y, z],
                [(tu - 0.18, tv + 0.22), (tu + 0.21, tv - 0.16), (tu - 0.15, tv - 0.15)],
                [(0, 1, 2)],
                normal,
            )

    for i, s in enumerate([0.122, 0.054, 0.031, 0.019, 0.021]):
        a = i * 2.4
        boulder(aim(a) * 0.132 * i + up * rnd(-0.07, 0.092), s, talus_mesh, 6 if i == 0 else 4)

    # Preserve the original 96px spark tile inset in the 256px atlas.
    sm = sparksurf()
    chip = rocks.resize((96, 96))
    chip.putalpha(sm.getchannel("A"))
    smap, suv = atlas(
        [sm.resize((256, 256)), chip.resize((256, 256)), *clouds[:6]], 4, spark_tiles=2
    )
    spark_mesh = Mesh()
    for i in range(252):
        a = i * 2.39996
        ang = rnd(0.14, 1.53)
        r = rnd(0.5, 3.45)
        direction = np.cos(ang) * aim(a) + np.sin(ang) * up
        c = r * direction
        wid = rnd(0.008, 0.029)
        h = rnd(0.025, 0.12) if i % 5 else rnd(0.12, 0.37)
        h *= 1 if i % 3 else 0.36
        col = 0 if i % 3 else 1
        card(spark_mesh, suv[col], c, aim(a + pi / 2) * wid, direction * h)
        if i % 2:
            card(spark_mesh, suv[col], c, np.cross(aim(a + pi / 2), direction) * wid, direction * h)

    # Reshape the cards around their own centers, not the point of impact.
    dust_map.putalpha(dust_map.getchannel("A").point(lambda a: a * 0.69))
    p = np.array(wave_mesh.pos)
    p[:, 1] *= 1.36
    wave_mesh.pos = list(p)
    for i in range(0, len(wave_mesh.pos), 4):
        center = np.mean(wave_mesh.pos[i : i + 4], axis=0)
        disp = np.array(wave_mesh.pos[i : i + 4]) - center
        wave_mesh.pos[i : i + 4] = list(center + disp * [0.94, 1.12, 0.94])
    e = np.array(blast_mesh.pos)
    e[: 27 * 4] *= [1.03, 1.19, 1.03]
    blast_mesh.pos = list(e)
    for i in range(9):
        a = i * 2.39996
        p = aim(a)
        h = rnd(1.0, 1.94)
        r = rnd(0.89, 1.8)
        b = p * r + up * h
        card(
            blast_mesh, cuv[i % 4], b * 0.86, aim(a + pi / 2 + rnd(-0.55, 0.55)) * rnd(0.6, 1.14), b
        )
    sparks = np.array(spark_mesh.pos).reshape((-1, 4, 3))
    ctr = sparks.mean(axis=1, keepdims=True)
    spark_mesh.pos = list((ctr + (sparks - ctr) * 1.57).reshape((-1, 3)))
    # Additional turbulent vertical tendrils near the impact centre, independent of the outward fronts
    plume_start = len(spark_mesh.pos)
    for i in range(19):
        a = i * 2.39996
        p = aim(a)
        r = rnd(0.47, 1.2)
        h = rnd(0.44, 1.16)
        c = p * r + up * rnd(-0.55, 0.49)
        card(
            spark_mesh,
            suv[2 + i % 6],
            c,
            aim(a + pi / 2 + rnd(-0.7, 0.7)) * rnd(0.29, 0.71),
            p * rnd(0.23, 0.65) + up * h,
        )

    talus_mesh.pos = list(np.array(talus_mesh.pos) * [1.22, 1.12, 1.16])
    for i in range(3):
        boulder(
            aim(i * 2.4) * rnd(0.23, 0.42) + up * rnd(-0.15, 0.2), rnd(0.034, 0.063), talus_mesh, 4
        )

    for angle in [0, pi / 2]:
        card(blast_mesh, cuv[4], up * 0.41, aim(angle) * 2.95, up * 1.72)
    airp = np.array(spark_mesh.pos)
    airp[plume_start:, 1] -= 0.39
    spark_mesh.pos = list(airp)
    ap = np.array(smap)
    ap[256:, :, 3] = np.uint8(ap[256:, :, 3] * 0.38)
    smap = Image.fromarray(ap)

    yield "surge", wave_mesh, dust_map
    yield "fracture", mark_mesh, terra
    yield "crown", blast_mesh, cmap
    yield "talus", talus_mesh, rocks
    yield "cinders", spark_mesh, smap


def prep(w, h):
    return Image.new("RGBA", (w * S, h * S))


def coords(vals):
    return tuple(round(z * S) for z in vals)


def brass(d, points, width=1, col="#c0ab79"):
    d.line(coords(points), fill=col, width=max(1, round(S * width)), joint="curve")


def diamond(d, x, y, w, h, col, inside):
    pts = (x - w, y, x, y - h, x + w, y, x, y + h, x - w, y)
    d.polygon(coords(pts), fill=inside)
    brass(d, pts, 0.8, col)


def patina(im, bw=6):
    a = np.asarray(im).astype("f")
    rn = np.random.default_rng(813)
    a[:, :, :3] += rn.normal(size=a.shape[:2]).astype("f")[:, :, None] * bw
    return Image.fromarray(np.uint8(np.clip(a, 0, 255)))


def glow(im, sigma, x=0, y=0, strength=1):
    layer = Image.new("RGBA", im.size, "#100a05")
    layer.putalpha(
        im.getchannel("A")
        .filter(ImageFilter.GaussianBlur(S * sigma))
        .point(lambda a: min(255, a * strength))
    )
    ret = Image.new("RGBA", im.size)
    ret.alpha_composite(layer, coords((x, y)))
    ret.alpha_composite(im)
    return ret


def bar_art():
    im = prep(1040, 58)
    d = ImageDraw.Draw(im)
    for a, b, c in [
        (32.4, 49.6, "#110e09bd"),
        (33.65, 48.4, "#e7d39c"),
        (34.35, 47.45, "#5c4832"),
        (35.3, 46.8, "#30221c"),
    ]:
        d.rectangle(coords((20, a, 1020, b)), fill=c)
    d.rectangle(coords((22, 36, 1018, 46)), fill="#140e09ea")
    brass(d, [20, 47.8, 1020, 47.8], 0.6, "#d6c59a")
    for x, sign in [(21, -1), (1019, 1)]:
        for k in range(3):
            loc = x + k * sign * 1.35
            brass(
                d, [loc, 33 - k * 0.25, loc, 49 + k * 0.25], 1, ["#d8ccae", "#523f2c", "#ac9367"][k]
            )
        brass(d, [x + 4 * sign, 34, x + 4 * sign, 48], 0.67, "#674e34")
        for y in [35, 47]:
            diamond(d, x + 3.6 * sign, y, 2.3, 1.8, "#e0cda5", "#98754d")
        diamond(d, x + 6 * sign, 41, 4, 4, "#d3bc92", "#493928")
        diamond(d, x + 6.5 * sign, 41, 1.4, 1.75, "#f3dda8", "#d3b985")
        if sign < 0:
            brass(d, [17, 35, 9, 44, 3, 45.5, 17, 47], 0.7)
            brass(d, [16, 41, 10, 47, 4, 48], 0.7, "#957148")
    body = glow(patina(im, 14), 2, 0, 1.5, 1.4)
    text = prep(1040, 58)
    d = ImageDraw.Draw(text)
    font = F / "BASKVILL.TTF"
    face = ImageFont.truetype(str(font if font.is_file() else F / "times.ttf"), 24 * S)
    d.text((21 * S, 28 * S), "Margit, the Fell Omen", font=face, fill="#fff6df", anchor="ls")
    title = glow(glow(text, 0.95, 1, 1, 2.4), 3, 0, 1.4, 1.8)
    body.alpha_composite(title)
    return body.resize((2080, 116), Image.Resampling.LANCZOS)


def seal_art():
    im = prep(790, 108)
    w, h = im.size
    y, x = np.mgrid[0:h, 0:w].astype("f") / S
    f = np.clip((395 - np.abs(x - 395)) / 176, 0, 1)
    f = f * f * (3 - 2 * f)
    g = np.clip((54 - abs(y - 54)) / 14, 0, 1)
    a = np.uint8(228 * f * g)
    draw = np.array(im)
    draw[:, :, 0] = 17 + 9 * (y / h)
    draw[:, :, 1] = 15 + 8 * (y / h)
    draw[:, :, 2] = 12 + 5 * (y / h)
    draw[:, :, 3] = a
    im = Image.fromarray(draw)
    d = ImageDraw.Draw(im)
    for y in [13, 93]:
        for x in range(790 * S):
            a = int(f[1, x] * 208)
            d.line((x, y * S, x, y * S + S * 1.0), fill=(186, 153, 96, a), width=1)
            d.line((x, (y + 2) * S, x, (y + 2.4) * S), fill=(151, 126, 75, a // 2), width=1)
    for sign in [-1, 1]:
        x = 395 + sign * 235
        for y in [13.5, 93.5]:
            diamond(d, x, y, 5.8, 3.3, "#ddcc98", "#6d532d")
            brass(d, [x + 7 * sign, y - 2, x + 25 * sign, y, x + 7 * sign, y + 2], 0.55, "#af925d")
        for h, w in [(28, 16), (21, 11), (14, 7)]:
            diamond(d, x + 18 * sign, 54, w, h, "#a8894e", "#1c1a12")
        x += 18 * sign
        diamond(d, x, 54, 4, 8, "#fee094", "#e6c28b")
        brass(d, (x, 25, x, 83), 0.7, "#eac990")
        for y in [35, 73]:
            brass(d, [x, y, x + 26 * sign, 54, x, 108 - y], 0.8, "#806d42")
        for i in range(1, 8):
            diamond(
                d, x + sign * (29 + i * 6), 54, 1.6 / i**0.4, 1.6 / i**0.4, "#ac945d", "#665235"
            )
    return glow(patina(im, 5), 3, 0, 1, 1.0).resize((1580, 216), Image.Resampling.LANCZOS)


def render(folder):
    with (folder / "omen-bar.png").open("xb") as out:
        bar_art().resize((1040, 58), Image.Resampling.LANCZOS).save(out, format="PNG")
    with (folder / "omen-seal.png").open("xb") as out:
        seal_art().save(out, format="PNG")
    for name, mesh, texture in effects():
        with (folder / f"{name}.glb").open("xb") as out:
            out.write(mesh.data(texture))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        render(args.directory)
    except (ValueError, OSError) as error:
        sys.exit(f"Cannot render original art: {error}")
