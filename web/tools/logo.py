#!/usr/bin/env python3
"""Draws the Tesseract mark: a knight made of board squares, white on black.
Writes web/site/img/logo.svg (mark), favicon.svg, and the wordmark lockup."""
import os, sys
KNIGHT = [
    ".....X......",
    ".....XX.....",
    "....XXXX....",
    "...XXXXXX...",
    "..XX.XXXXX..",
    ".XXXXXXXXXX.",
    "XXXXXXXXXXX.",
    "XXX..XXXXXX.",
    ".....XXXXXX.",
    "....XXXXXX..",
    "...XXXXXXXX.",
    "..XXXXXXXXXX",
]
N = len(KNIGHT)
def mark(cell=10, gap=1.4, pad=0, bg="#000", fg="#fff", rounded=0):
    size = N * cell + 2 * pad
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" viewBox="0 0 {size} {size}" width="{size}" height="{size}">']
    if bg: out.append(f'<rect width="{size}" height="{size}" rx="{rounded}" fill="{bg}"/>')
    if gap == 0:  # solid: one path, row runs merged, so no seams between squares
        d = []
        for y, row in enumerate(KNIGHT):
            x = 0
            while x < N:
                if row[x] == "X":
                    x0 = x
                    while x < N and row[x] == "X": x += 1
                    d.append(f"M{pad + x0*cell} {pad + y*cell}h{(x-x0)*cell}v{cell}h{-(x-x0)*cell}z")
                else: x += 1
        out.append(f'<path fill="{fg}" d="{"".join(d)}"/>')
    else:
        for y, row in enumerate(KNIGHT):
            for x, ch in enumerate(row):
                if ch == "X":
                    out.append(f'<rect x="{pad + x*cell + gap/2:.2f}" y="{pad + y*cell + gap/2:.2f}" width="{cell-gap:.2f}" height="{cell-gap:.2f}" fill="{fg}"/>')
    out.append("</svg>")
    return "\n".join(out)
d = sys.argv[1] if len(sys.argv) > 1 else "web/site/img"
open(os.path.join(d, "logo.svg"), "w").write(mark(bg=None, fg="currentColor"))
open(os.path.join(d, "favicon.svg"), "w").write(mark(cell=10, gap=0, pad=14, bg="#000", fg="#fff"))
open(os.path.join(d, "mark-grid.svg"), "w").write(mark(cell=10, gap=1.6, pad=14, bg="#000", fg="#fff"))
open(os.path.join(d, "logo-inverse.svg"), "w").write(mark(cell=10, gap=1.6, pad=6, bg="#fff", fg="#000"))
print("ok")

import zlib, struct
def png(path, size, pad_frac=0.12, bg=(0,0,0), fg=(255,255,255)):
    """Pixel-exact PNG of the solid mark (each board square = whole pixels where possible)."""
    inner = size * (1 - 2*pad_frac); cell = inner / N; off = (size - cell*N) / 2
    rows = []
    for py in range(size):
        r = bytearray([0])
        for px in range(size):
            gx = int((px + 0.5 - off) // cell); gy = int((py + 0.5 - off) // cell)
            on = 0 <= gx < N and 0 <= gy < N and KNIGHT[gy][gx] == "X"
            r += bytes(fg if on else bg)
        rows.append(bytes(r))
    raw = b"".join(rows)
    def chunk(t, data): return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xffffffff)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
png(os.path.join(d, "favicon-32.png"), 32, pad_frac=0.0625)
png(os.path.join(d, "favicon-192.png"), 192)
png(os.path.join(d, "favicon-512.png"), 512)
png(os.path.join(d, "apple-touch-icon.png"), 180)
open(os.path.join(d, "logo-solid.svg"), "w").write(mark(gap=0, bg=None, fg="currentColor"))

def og(path, W=1200, H=630, cell=30):
    """Share image: the gridded mark centred on black."""
    import zlib, struct
    ox, oy = (W - N*cell)//2, (H - N*cell)//2
    rows = []
    for py in range(H):
        r = bytearray([0])
        for px in range(W):
            gx, gy = (px - ox)//cell, (py - oy)//cell
            inx, iny = (px - ox) % cell, (py - oy) % cell
            on = 0 <= gx < N and 0 <= gy < N and KNIGHT[gy][gx] == "X" and 2 <= inx < cell-2 and 2 <= iny < cell-2
            acc = on and gx == 5 and gy == 0
            r += bytes((0,112,255) if acc else (233,237,242) if on else (0,0,0))
        rows.append(bytes(r))
    def chunk(t, data): return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xffffffff)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"".join(rows), 9)) + chunk(b"IEND", b""))
og(os.path.join(d, "og.png"))
