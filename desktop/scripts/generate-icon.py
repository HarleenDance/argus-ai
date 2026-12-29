"""Generate crisp multi-resolution Argus AI brand icons (desktop/assets/icon.png & icon.ico).

Uses only Python stdlib (math, struct, zlib) so it runs anywhere with zero image library deps.
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ASSETS_DIR = Path(__file__).resolve().parents[1] / "assets"


def _clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _point_seg_dist(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom == 0:
        return math.hypot(px - ax, py - ay)
    t = _clamp(((px - ax) * dx + (py - ay) * dy) / denom)
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _render_rgba(size: int) -> bytes:
    """Render an anti-aliased indigo rounded square + white Argus shield & A/spark emblem."""
    out = bytearray(size * size * 4)
    aa = 1.6 / size
    r_corner = 0.22
    half = 0.46  # leaves slight crisp margin inside 0..1

    for y in range(size):
        ny = (y + 0.5) / size
        cy = ny - 0.5
        for x in range(size):
            nx = (x + 0.5) / size
            cx = nx - 0.5

            # Rounded-square SDF for app tile background
            qx = abs(cx) - (half - r_corner)
            qy = abs(cy) - (half - r_corner)
            sdf_bg = math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r_corner
            bg_alpha = _clamp(0.5 - sdf_bg / aa)
            if bg_alpha <= 0.0:
                continue

            # Rich indigo -> violet diagonal gradient
            grad = _clamp((nx * 0.65 + ny * 0.75) * 0.95)
            r = _lerp(79.0, 99.0, grad)
            g = _lerp(70.0, 102.0, grad)
            b = _lerp(229.0, 241.0, grad)

            # Subtle inner highlight ring
            ring = _clamp(1.0 - abs(sdf_bg + 0.025) / (0.014 + aa))
            r = _lerp(r, 199.0, ring * 0.22)
            g = _lerp(g, 210.0, ring * 0.22)
            b = _lerp(b, 254.0, ring * 0.22)

            # Geometric shield outline + crisp "A" + glowing emerald-cyan AI spark dot
            # Shield polygon segments in normalized (-0.5..0.5) coords
            s_top = (0.0, -0.28)
            s_tr = (0.24, -0.18)
            s_mr = (0.22, 0.06)
            s_bot = (0.0, 0.29)
            s_ml = (-0.22, 0.06)
            s_tl = (-0.24, -0.18)
            shield_edges = [
                (s_top, s_tr),
                (s_tr, s_mr),
                (s_mr, s_bot),
                (s_bot, s_ml),
                (s_ml, s_tl),
                (s_tl, s_top),
            ]
            d_shield = min(_point_seg_dist(cx, cy, a[0], a[1], bpt[0], bpt[1]) for a, bpt in shield_edges)
            stroke_w = 0.036
            shield_a = _clamp(0.5 - (d_shield - stroke_w * 0.5) / aa)

            # Inner "A" strokes
            d_a1 = _point_seg_dist(cx, cy, 0.0, -0.14, -0.11, 0.13)
            d_a2 = _point_seg_dist(cx, cy, 0.0, -0.14, 0.11, 0.13)
            d_a3 = _point_seg_dist(cx, cy, -0.065, 0.035, 0.065, 0.035)
            d_letter = min(d_a1, d_a2, d_a3)
            letter_a = _clamp(0.5 - (d_letter - 0.024) / aa)

            fg_a = max(shield_a, letter_a)
            if fg_a > 0.0:
                r = _lerp(r, 255.0, fg_a)
                g = _lerp(g, 255.0, fg_a)
                b = _lerp(b, 255.0, fg_a)

            # Emerald AI spark at top-right of shield
            d_spark = math.hypot(cx - 0.16, cy + 0.19) - 0.048
            spark_a = _clamp(0.5 - d_spark / aa)
            if spark_a > 0.0:
                r = _lerp(r, 52.0, spark_a)
                g = _lerp(g, 211.0, spark_a)
                b = _lerp(b, 153.0, spark_a)

            idx = (y * size + x) * 4
            out[idx] = int(_clamp(r, 0, 255))
            out[idx + 1] = int(_clamp(g, 0, 255))
            out[idx + 2] = int(_clamp(b, 0, 255))
            out[idx + 3] = int(_clamp(bg_alpha * 255.0, 0, 255))

    return bytes(out)


def _encode_png(size: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw_rows = bytearray()
    stride = size * 4
    for y in range(size):
        raw_rows.append(0)
        raw_rows.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _build_ico(png_entries: list[tuple[int, bytes]]) -> bytes:
    """Pack PNG images into a standard Windows multi-resolution ICO container."""
    header = struct.pack("<HHH", 0, 1, len(png_entries))
    offset = 6 + 16 * len(png_entries)
    dir_entries = bytearray()
    payload = bytearray()
    for size, png_bytes in png_entries:
        dim = 0 if size >= 256 else size
        dir_entries.extend(
            struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png_bytes), offset)
        )
        payload.extend(png_bytes)
        offset += len(png_bytes)
    return header + bytes(dir_entries) + bytes(payload)


def main() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    sizes = [256, 128, 64, 48, 32, 16]
    entries: list[tuple[int, bytes]] = []
    for sz in sizes:
        png = _encode_png(sz, _render_rgba(sz))
        entries.append((sz, png))
        if sz == 256:
            (ASSETS_DIR / "icon.png").write_bytes(png)
    ico_bytes = _build_ico(entries)
    (ASSETS_DIR / "icon.ico").write_bytes(ico_bytes)
    print(f"Generated {ASSETS_DIR / 'icon.png'} and {ASSETS_DIR / 'icon.ico'} ({len(ico_bytes)} bytes)")


if __name__ == "__main__":
    main()
