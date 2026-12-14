"""Reference implementation of the Labello class-colour rule and migration.

Archived design material. The normative prose is in ../design-system.md,
section "Class colours". This file exists so a backend implementation can be
checked against the same numbers. Run with `python3 -I class_colors.py` to
print the test vectors; `python3 -I class_colors.py --check` asserts them.

Everything uses float64 and the published OKLab matrices
(Björn Ottosson, 2020). No third-party packages.
"""

from __future__ import annotations

import functools
import math
import re
import sys

# ---------------------------------------------------------------- constants

HALO = "#000000"
MIN_HALO_LUMINANCE = 0.30          # WCAG relative luminance; equals 7.0:1 against black
MIN_CHROMA = 0.100                 # OKLCH C
MAX_LIGHTNESS = 0.950              # OKLab L
GRASS_HUE_START = 115.0            # OKLCH h, inclusive
GRASS_HUE_END = 175.0              # OKLCH h, exclusive
MIN_DISTANCE = 0.080               # Euclidean OKLab distance between two classes

# Default palette in assignment order. Index i also selects glyph i.
DEFAULT_PALETTE = [
    "#ff9a2e",  # 0 orange   circle
    "#ff5fd2",  # 1 magenta  square
    "#ffe45c",  # 2 yellow   triangle
    "#7ccbff",  # 3 sky      diamond
    "#ff7a6b",  # 4 coral    inverted triangle
    "#b49cff",  # 5 violet   pentagon
    "#4fe3e0",  # 6 aqua     plus
    "#f7a8ff",  # 7 orchid   hexagon
]

# Candidate grid for the nearest-compliant search. Channels round half up:
# floor(v * 255 + 0.5), never banker's rounding.
GRID_L = [round(0.66 + 0.01 * i, 2) for i in range(30)]    # 0.66 .. 0.95
GRID_C = [round(0.10 + 0.01 * i, 2) for i in range(23)]    # 0.10 .. 0.32
GRID_H = list(range(360))                                  # 0 .. 359 degrees

# ---------------------------------------------------------------- conversions


def parse_hex(value: str) -> tuple[int, int, int] | None:
    if re.fullmatch(r"#[0-9a-fA-F]{6}", value) is None:
        return None
    return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))  # type: ignore[return-value]


def to_hex(rgb: tuple[int, int, int]) -> str:
    return "#%02x%02x%02x" % rgb


def srgb_to_linear(channel8: int) -> float:
    c = channel8 / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c: float) -> float:
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def relative_luminance(rgb: tuple[int, int, int]) -> float:
    r, g, b = (srgb_to_linear(x) for x in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def linear_to_oklab(r: float, g: float, b: float) -> tuple[float, float, float]:
    l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
    m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
    s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
    l, m, s = (math.copysign(abs(x) ** (1 / 3), x) for x in (l, m, s))
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )


def oklab_to_linear(L: float, a: float, b: float) -> tuple[float, float, float]:
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    return (
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    )


@functools.lru_cache(maxsize=None)
def oklab(rgb: tuple[int, int, int]) -> tuple[float, float, float]:
    return linear_to_oklab(*(srgb_to_linear(x) for x in rgb))


def oklch(rgb: tuple[int, int, int]) -> tuple[float, float, float]:
    L, a, b = oklab(rgb)
    return L, math.hypot(a, b), math.degrees(math.atan2(b, a)) % 360.0


def distance(x: tuple[int, int, int], y: tuple[int, int, int]) -> float:
    return math.dist(oklab(x), oklab(y))


# ---------------------------------------------------------------- the rule

# Stable error codes for the structured field errors (ADM-20).
SYNTAX = "classColor.syntax"
HALO_CONTRAST = "classColor.haloContrast"
CHROMA = "classColor.lowChroma"
TOO_LIGHT = "classColor.tooLight"
GRASS = "classColor.grassHue"
TOO_SIMILAR = "classColor.tooSimilar"


def violations(value: str) -> list[str]:
    """Single-colour rules, in reporting order. Empty list means compliant."""
    rgb = parse_hex(value)
    if rgb is None:
        return [SYNTAX]
    out = []
    if relative_luminance(rgb) < MIN_HALO_LUMINANCE:
        out.append(HALO_CONTRAST)
    L, C, h = oklch(rgb)
    if C < MIN_CHROMA:
        out.append(CHROMA)
    if L > MAX_LIGHTNESS:
        out.append(TOO_LIGHT)
    if C >= MIN_CHROMA and GRASS_HUE_START <= h < GRASS_HUE_END:
        out.append(GRASS)
    return out


def too_similar(value: str, others: list[str]) -> list[str]:
    """Return the other colours closer than MIN_DISTANCE (for the edited class only)."""
    rgb = parse_hex(value)
    if rgb is None:
        return []
    return [o for o in others if (p := parse_hex(o)) and distance(rgb, p) < MIN_DISTANCE]


# ---------------------------------------------------------------- candidates

_CANDIDATES: list[tuple[int, int, int]] | None = None


def candidates() -> list[tuple[int, int, int]]:
    """Deterministic compliant set: OKLCH grid, in sRGB gamut, rounded to 8 bit,
    re-checked after rounding, de-duplicated, sorted by hex string."""
    global _CANDIDATES
    if _CANDIDATES is None:
        seen: set[tuple[int, int, int]] = set()
        for L in GRID_L:
            for C in GRID_C:
                for hd in GRID_H:
                    hr = math.radians(hd)
                    lin = oklab_to_linear(L, C * math.cos(hr), C * math.sin(hr))
                    if any(x < -1e-9 or x > 1 + 1e-9 for x in lin):
                        continue  # out of sRGB gamut: never clamp
                    rgb = tuple(
                        min(255, max(0, math.floor(linear_to_srgb(min(1.0, max(0.0, x))) * 255 + 0.5)))
                        for x in lin
                    )
                    if not violations(to_hex(rgb)):  # type: ignore[arg-type]
                        seen.add(rgb)  # type: ignore[arg-type]
        _CANDIDATES = sorted(seen, key=to_hex)
    return _CANDIDATES


def _key(d: float) -> float:
    # Distances are compared after rounding to 1e-9 so float noise cannot
    # decide a tie; ties then fall to the hex string.
    return round(d, 9)


def nearest_compliant(value: str, avoid: list[str] = ()) -> str:
    """Nearest candidate to `value` that is at least MIN_DISTANCE from every
    colour in `avoid`. Falls back to the candidate with the largest minimum
    distance to `avoid` when none qualifies."""
    rgb = parse_hex(value) or parse_hex(DEFAULT_PALETTE[0])
    avoid_rgb = [p for a in avoid if (p := parse_hex(a))]
    best = None
    for cand in candidates():
        if all(distance(cand, a) >= MIN_DISTANCE for a in avoid_rgb):
            k = (_key(distance(rgb, cand)), to_hex(cand))
            if best is None or k < best:
                best = k
    if best is not None:
        return best[1]
    fallback = None
    for cand in candidates():
        sep = min(distance(cand, a) for a in avoid_rgb)
        k = (-_key(sep), _key(distance(rgb, cand)), to_hex(cand))
        if fallback is None or k < fallback:
            fallback = k
    return fallback[2]


def next_default(assigned: list[str]) -> str:
    """Colour for a new class (schema editor, import): the first palette entry
    that keeps MIN_DISTANCE, else the max-min fallback search from palette[0]."""
    for p in DEFAULT_PALETTE:
        if not too_similar(p, assigned):
            return p
    return nearest_compliant(DEFAULT_PALETTE[len(assigned) % len(DEFAULT_PALETTE)], assigned)


def migrate(classes: list[tuple[str, str]]) -> list[tuple[str, str, str, str | None]]:
    """classes: [(class_id, colour)] in dataset configuration order.
    Returns [(class_id, old, new, reason)] where reason is None when unchanged.

    Pass 1 keeps, in order, every colour that passes the single-colour rules and
    keeps MIN_DISTANCE to the colours kept before it. Pass 2 re-colours the rest,
    in order, to the nearest candidate that keeps MIN_DISTANCE to everything
    already assigned. Comparison is case-insensitive; output is lowercase."""
    assigned: list[str] = []
    result: dict[str, tuple[str, str, str | None]] = {}
    pending: list[tuple[str, str, str]] = []
    for cid, colour in classes:
        norm = colour.lower()
        errs = violations(norm)
        if not errs and not too_similar(norm, assigned):
            assigned.append(norm)
            result[cid] = (colour, norm, None)
        else:
            pending.append((cid, colour, errs[0] if errs else TOO_SIMILAR))
    for cid, colour, reason in pending:
        source = colour.lower() if parse_hex(colour.lower()) else next_default(assigned)
        new = nearest_compliant(source, assigned)
        assigned.append(new)
        result[cid] = (colour, new, reason)
    return [(cid, *result[cid]) for cid, _ in classes]


# ---------------------------------------------------------------- vectors

SINGLE = [
    # colour, expected violations, expected nearest compliant (no avoid set)
    "#5eead4", "#34d399", "#ffffff", "#000000", "#ff0000", "#0000ff",
    "#2e6f2c", "#22c55e", "#ffff00", "#60a5fa", "#fbbf24", "#f472b6",
    "#a78bfa", "#ff9a2e", "#7ccbff", "#123456", "#654321", "#c0ffee",
]

DATASETS = {
    "legacy egui defaults": [
        ("ball", "#5eead4"), ("robot", "#60a5fa"), ("goal_post", "#fbbf24"),
        ("penalty_spot", "#f472b6"), ("line_cross", "#a78bfa"), ("centre", "#34d399"),
    ],
    "all white": [("ball", "#ffffff"), ("robot", "#ffffff"), ("goal_post", "#ffffff")],
    "phase 1 touchline": [
        ("ball", "#FF9A2E"), ("robot", "#FF5FD2"), ("goal_post", "#FFE45C"),
        ("penalty_spot", "#7CCBFF"),
    ],
}


EXPECTED_NEAREST = {
    "#34d399": "#1cd1b1", "#ffffff": "#faf2a2", "#000000": "#31a3b1",
    "#ff0000": "#fa6540", "#0000ff": "#2598fe", "#2e6f2c": "#40a690",
    "#22c55e": "#0dcaa9", "#ffff00": "#fff61b", "#123456": "#35a2b7",
    "#654321": "#ae9247", "#c0ffee": "#9cfee4",
}
EXPECTED_MIGRATION = {
    "legacy egui defaults": ["#5eead4", "#60a5fa", "#fbbf24", "#f472b6", "#a78bfa", "#1cd1b1"],
    "all white": ["#faf2a2", "#93fef7", "#ffc4fe"],
    "phase 1 touchline": ["#ff9a2e", "#ff5fd2", "#ffe45c", "#7ccbff"],
}


def check() -> None:
    for malformed in ("#ff+a2e", "#ff９a2e"):
        assert violations(malformed) == [SYNTAX]
        assert nearest_compliant(malformed) == "#fc9934"
    assert len(candidates()) == 27839, len(candidates())
    for c, want in EXPECTED_NEAREST.items():
        assert violations(c), c
        got = nearest_compliant(c)
        assert got == want, (c, got, want)
    for c in SINGLE:
        if c not in EXPECTED_NEAREST:
            assert not violations(c), c
    for name, want in EXPECTED_MIGRATION.items():
        got = [new for _, _, new, _ in migrate(DATASETS[name])]
        assert got == want, (name, got, want)
        assert migrate([(i, c) for i, c in enumerate(got)]) == [
            (i, c, c, None) for i, c in enumerate(got)
        ], "migration must be idempotent"
    print("all vectors pass")


def main() -> None:
    print("candidates:", len(candidates()))
    print("palette min distance: %.4f" % min(
        distance(parse_hex(a), parse_hex(b))
        for i, a in enumerate(DEFAULT_PALETTE) for b in DEFAULT_PALETTE[i + 1 :]
    ))
    for p in DEFAULT_PALETTE:
        assert not violations(p), p
    print("\nsingle colours")
    for c in SINGLE:
        L, C, h = oklch(parse_hex(c))
        errs = violations(c)
        near = nearest_compliant(c) if errs else c
        print(f"  {c}  L={L:.3f} C={C:.3f} h={h:6.1f}  Y={relative_luminance(parse_hex(c)):.3f}"
              f"  {','.join(e.split('.')[1] for e in errs) or 'ok':<24} -> {near}")
    for name, cls in DATASETS.items():
        print(f"\ndataset: {name}")
        for cid, old, new, reason in migrate(cls):
            print(f"  {cid:<13} {old} -> {new}  {reason.split('.')[1] if reason else 'kept'}")
    # capacity: how many classes can the default path place before falling back
    assigned: list[str] = []
    while True:
        nxt = next_default(assigned)
        if too_similar(nxt, assigned):
            break
        assigned.append(nxt)
        if len(assigned) >= 40:
            break
    print("\ncapacity with next_default:", len(assigned))


if __name__ == "__main__":
    check() if "--check" in sys.argv else main()
