"""Generate the app's warm sunrise icons with no third-party dependencies.

The mark is also used in the app header. Maskable variants have an opaque
background and keep the sun/horizon inside the central safe circle.
"""
from pathlib import Path
import math
import struct
import zlib

RAYS = tuple((32 + math.cos(a) * 12.5, 26 + math.sin(a) * 12.5,
              32 + math.cos(a) * 16, 26 + math.sin(a) * 16)
             for a in (i * math.pi / 4 for i in range(8)))


def segment_distance(x, y, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    t = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return math.hypot(x - x1 - t * dx, y - y1 - t * dy)


def pixel(x, y, maskable):
    # A continuous amber-to-copper field, with a little morning light at top left.
    if not maskable:
        dx, dy = max(0, abs(x - 32) - 18), max(0, abs(y - 32) - 18)
        if dx * dx + dy * dy > 14 * 14:
            return (0, 0, 0, 0)
    t = max(0, min(1, (x + y) / 128))
    glow = max(0, 1 - math.hypot(x - 12, y - 6) / 62) * 0.28
    top, bottom = (244, 178, 62), (190, 88, 36)
    background = tuple(round((a + (b - a) * t) * (1 - glow) + c * glow)
                       for a, b, c in zip(top, bottom, (255, 217, 132)))
    sun = math.hypot(x - 32, y - 26) <= 8
    if not sun:
        sun = any(segment_distance(x, y, *ray) <= 1.1 for ray in RAYS)
    # A gently bowed horizon below the sun; readable even at notification size.
    horizon = 16 <= x <= 48 and abs(y - (44 + .02 * (x - 32) ** 2)) <= 1.2
    return (255, 247, 221, 255) if sun or horizon else (*background, 255)


def make_icon_png(size, maskable=False):
    samples = 3 if size <= 144 else 1
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            colors = [pixel((x + (sx + .5) / samples) * 64 / size,
                            (y + (sy + .5) / samples) * 64 / size, maskable)
                      for sy in range(samples) for sx in range(samples)]
            alpha = sum(c[3] for c in colors)
            # Average premultiplied channels to avoid dark fringes on rounded edges.
            rgb = [round(sum(c[k] * c[3] for c in colors) / alpha) if alpha else 0 for k in range(3)]
            row.extend((*rgb, round(alpha / len(colors))))
        rows.append(bytes(row))
    raw = b''.join(b'\x00' + r for r in rows)

    def chunk(tag, data):
        body = tag + data
        return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xffffffff)

    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>II', size, size) + bytes([8, 6, 0, 0, 0]))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    output = Path(__file__).resolve().parent.parent / 'icons'
    output.mkdir(exist_ok=True)
    for size in (48, 72, 96, 144, 192, 512):
        (output / f'icon-{size}.png').write_bytes(make_icon_png(size))
    for size in (192, 512):
        (output / f'icon-maskable-{size}.png').write_bytes(make_icon_png(size, maskable=True))
    print('Generated six app icons and two opaque maskable icons.')
