"""Draw the RAIO Capture icons (16/48/128 PNG) with the standard library: dark tile, screen outline, play mark, blue
line. Run: py make_icons.py"""
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
BG, FG, ACC = (23, 23, 25), (244, 244, 245), (74, 138, 214)


def png(path, w, h, px):
    raw = b"".join(b"\x00" + bytes(c for p in px[y * w:(y + 1) * w] for c in p) for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)  # noqa: E731
    with open(path, "wb") as fh:
        fh.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
                 + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def draw(n):
    s = 4                                     # supersample
    N = n * s
    acc = [[0, 0, 0, 0] for _ in range(n * n)]
    for Y in range(N):
        for X in range(N):
            x, y = (X + 0.5) / N * 32, (Y + 0.5) / N * 32
            r = 6.0
            inside_tile = not ((x < r and y < r and (x - r) ** 2 + (y - r) ** 2 > r * r) or
                               (x > 32 - r and y < r and (x - 32 + r) ** 2 + (y - r) ** 2 > r * r) or
                               (x < r and y > 32 - r and (x - r) ** 2 + (y - 32 + r) ** 2 > r * r) or
                               (x > 32 - r and y > 32 - r and (x - 32 + r) ** 2 + (y - 32 + r) ** 2 > r * r))
            if not inside_tile:
                c = (0, 0, 0, 0)
            else:
                c = BG + (255,)
                outer = 4.5 <= x <= 27.5 and 7.5 <= y <= 23.5
                inner = 6.5 <= x <= 25.5 and 9.5 <= y <= 21.5
                if outer and not inner:
                    c = FG + (255,)
                if 13 <= x <= 20 and abs(y - 15.5) <= (20 - x) * 0.55:
                    c = FG + (255,)
                if 4.5 <= x <= 27.5 and 25.5 <= y <= 27.5:
                    c = ACC + (255,)
            a = acc[(Y // s) * n + X // s]
            for i in range(4):
                a[i] += c[i]
    return [tuple(v // (s * s) for v in a) for a in acc]


if __name__ == "__main__":
    os.makedirs(os.path.join(HERE, "icons"), exist_ok=True)
    for n in (16, 48, 128):
        png(os.path.join(HERE, "icons", f"{n}.png"), n, n, draw(n))
        print("icons/%d.png" % n)
