"""Card fingerprint "EF1" — the reference implementation.

The Windows (TypeScript) and Mac/iPhone (Swift) apps implement exactly the same steps, so a card
photographed in any app can be compared with this index. Every step is simple integer or
double-precision arithmetic so the three implementations agree bit for bit.

  1. Area-resize the card picture to 160 x 224 (exact fractional box filter) and round to bytes.
  2. Inner card = 4 px border removed. Artwork = rows 22..112, columns 12..147 of the 160 x 224 card.
  3. Grey = (77 R + 150 G + 29 B + 128) >> 8, then histogram-equalised.
  4. ph: 32 x 32 area-resize, 2-D DCT-II, top-left 16 x 16 coefficients above their median (DC excluded
     from the median) -> 256 bits.   dh: 17 x 16 area-resize, left < right -> 256 bits.
     ah: ph of the artwork.   col: inner card area-resized to 6 x 8, RGB bytes -> 144 bytes.
"""
import numpy as np

W, H = 160, 224
BORDER = 4
ART = (22, 112, 12, 147)          # top, bottom, left, right
RECORD = 4 + 32 + 32 + 32 + 144   # productId + ph + dh + ah + col


def _weights(src, dst):
    """dst x src matrix: each output cell is the average of the source span it covers."""
    m = np.zeros((dst, src), dtype=np.float64)
    scale = src / dst
    for i in range(dst):
        a, b = i * scale, (i + 1) * scale
        j0, j1 = int(np.floor(a)), int(np.ceil(b))
        for j in range(j0, min(j1, src)):
            overlap = min(b, j + 1) - max(a, j)
            if overlap > 0:
                m[i, j] = overlap / scale
    return m


def area_resize(img, w, h):
    """img: (H, W) or (H, W, C) float64 -> (h, w[, C]) float64."""
    wy = _weights(img.shape[0], h)
    wx = _weights(img.shape[1], w)
    if img.ndim == 2:
        return wy @ img @ wx.T
    return np.stack([wy @ img[..., c] @ wx.T for c in range(img.shape[2])], axis=-1)


def canonical(rgb):
    """Any RGB uint8 card picture -> 224 x 160 x 3 uint8."""
    out = area_resize(rgb.astype(np.float64), W, H)
    return np.clip(np.floor(out + 0.5), 0, 255).astype(np.uint8)


def grey(rgb):
    r, g, b = (rgb[..., i].astype(np.int32) for i in range(3))
    return ((77 * r + 150 * g + 29 * b + 128) >> 8).astype(np.uint8)


def equalise(g):
    hist = np.bincount(g.ravel(), minlength=256)
    cdf = np.cumsum(hist)
    total = cdf[-1]
    cmin = cdf[np.nonzero(hist)[0][0]]
    if total == cmin:
        return g.copy()
    lut = np.floor((cdf - cmin) * 255.0 / (total - cmin) + 0.5)
    lut = np.clip(lut, 0, 255).astype(np.uint8)
    return lut[g]


_C32 = np.array([[np.cos(np.pi * (2 * x + 1) * u / 64.0) for x in range(32)] for u in range(32)])


def phash(g):
    small = area_resize(g.astype(np.float64), 32, 32)
    dct = _C32 @ small @ _C32.T            # [v][u]: rows are vertical frequency
    block = dct[:16, :16].ravel()
    med = np.sort(block[1:])[127]
    return np.packbits(block > med)


def dhash(g):
    small = area_resize(g.astype(np.float64), 17, 16)
    return np.packbits((small[:, 1:] > small[:, :-1]).ravel())


def fingerprint(rgb):
    """rgb: card picture (any size, upright) -> 240 bytes: ph, dh, ah, col."""
    c = canonical(rgb)
    inner = c[BORDER:H - BORDER, BORDER:W - BORDER]
    gi = equalise(grey(inner))
    t, b, l, r = ART
    ga = equalise(grey(c[t:b, l:r]))
    col = np.clip(np.floor(area_resize(inner.astype(np.float64), 6, 8) + 0.5), 0, 255).astype(np.uint8)
    return np.concatenate([phash(gi), dhash(gi), phash(ga), col.ravel()])


_POP = np.array([bin(i).count("1") for i in range(256)], dtype=np.uint16)


def score(fp, table):
    """fp: (240,) uint8; table: (N, 240) uint8 -> (N,) lower is better."""
    x = np.bitwise_xor(table[:, :96], fp[:96])
    pc = _POP[x]
    d = pc[:, :32].sum(1) * 1.0 + pc[:, 32:64].sum(1) * 0.7 + pc[:, 64:96].sum(1) * 1.3
    col = np.sqrt((((table[:, 96:].astype(np.float64) - fp[96:].astype(np.float64)) / 255.0) ** 2).sum(1)) * 60.0
    return d + col
