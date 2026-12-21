// Card fingerprint "EF1": the same steps as card-index/fingerprint.py, so a card seen by this app can be
// compared with the shared index. Inputs are RGB byte arrays (3 bytes per pixel, rows top to bottom).

export const FP_W = 160
export const FP_H = 224
const BORDER = 4
const ART = { top: 22, bottom: 112, left: 12, right: 147 }
export const FP_BYTES = 240

export interface RGBImage {
  width: number
  height: number
  data: Uint8Array // RGB
}

function weights(src: number, dst: number): { start: number; values: number[] }[] {
  const scale = src / dst
  const out: { start: number; values: number[] }[] = []
  for (let i = 0; i < dst; i++) {
    const a = i * scale
    const b = (i + 1) * scale
    const j0 = Math.floor(a)
    const j1 = Math.min(Math.ceil(b), src)
    const values: number[] = []
    for (let j = j0; j < j1; j++) {
      const overlap = Math.min(b, j + 1) - Math.max(a, j)
      values.push(overlap > 0 ? overlap / scale : 0)
    }
    out.push({ start: j0, values })
  }
  return out
}

/** Exact fractional box filter, channel by channel, rows first then columns (same order as wy @ img @ wx.T). */
export function areaResize(src: Float64Array, w: number, h: number, channels: number, outW: number, outH: number): Float64Array {
  const wy = weights(h, outH)
  const wx = weights(w, outW)
  // rows: (outH x w x c)
  const rows = new Float64Array(outH * w * channels)
  for (let i = 0; i < outH; i++) {
    const { start, values } = wy[i]
    for (let k = 0; k < values.length; k++) {
      const weight = values[k]
      if (weight === 0) continue
      const srcRow = (start + k) * w * channels
      const dstRow = i * w * channels
      for (let x = 0; x < w * channels; x++) rows[dstRow + x] += weight * src[srcRow + x]
    }
  }
  const out = new Float64Array(outH * outW * channels)
  for (let i = 0; i < outH; i++) {
    for (let j = 0; j < outW; j++) {
      const { start, values } = wx[j]
      for (let c = 0; c < channels; c++) {
        let sum = 0
        for (let k = 0; k < values.length; k++) sum += values[k] * rows[(i * w + start + k) * channels + c]
        out[(i * outW + j) * channels + c] = sum
      }
    }
  }
  return out
}

function round255(v: number): number {
  const r = Math.floor(v + 0.5)
  return r < 0 ? 0 : r > 255 ? 255 : r
}

export function canonical(img: RGBImage): Uint8Array {
  const src = new Float64Array(img.data.length)
  for (let i = 0; i < img.data.length; i++) src[i] = img.data[i]
  const resized = areaResize(src, img.width, img.height, 3, FP_W, FP_H)
  const out = new Uint8Array(resized.length)
  for (let i = 0; i < resized.length; i++) out[i] = round255(resized[i])
  return out
}

function crop(rgb: Uint8Array, width: number, top: number, bottom: number, left: number, right: number): { data: Uint8Array; w: number; h: number } {
  const w = right - left
  const h = bottom - top
  const out = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) out.set(rgb.subarray(((top + y) * width + left) * 3, ((top + y) * width + right) * 3), y * w * 3)
  return { data: out, w, h }
}

function grey(rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgb.length / 3)
  for (let i = 0; i < out.length; i++) out[i] = (77 * rgb[i * 3] + 150 * rgb[i * 3 + 1] + 29 * rgb[i * 3 + 2] + 128) >> 8
  return out
}

function equalise(g: Uint8Array): Uint8Array {
  const hist = new Array(256).fill(0)
  for (const v of g) hist[v]++
  const cdf = new Array(256)
  let running = 0
  for (let i = 0; i < 256; i++) cdf[i] = running += hist[i]
  const total = cdf[255]
  const first = hist.findIndex((h) => h > 0)
  const cmin = cdf[first]
  if (total === cmin) return g.slice()
  const lut = cdf.map((c: number) => round255(Math.floor(((c - cmin) * 255) / (total - cmin) + 0.5)))
  const out = new Uint8Array(g.length)
  for (let i = 0; i < g.length; i++) out[i] = lut[g[i]]
  return out
}

const C32: number[][] = Array.from({ length: 32 }, (_, u) => Array.from({ length: 32 }, (_, x) => Math.cos((Math.PI * (2 * x + 1) * u) / 64)))

function pack(bits: boolean[]): Uint8Array {
  const out = new Uint8Array(bits.length / 8)
  bits.forEach((bit, i) => { if (bit) out[i >> 3] |= 0x80 >> (i & 7) })
  return out
}

function asFloat(g: Uint8Array): Float64Array {
  const f = new Float64Array(g.length)
  for (let i = 0; i < g.length; i++) f[i] = g[i]
  return f
}

function phash(g: Uint8Array, w: number, h: number): Uint8Array {
  const small = areaResize(asFloat(g), w, h, 1, 32, 32)
  // dct = C @ small @ C.T  ->  dct[v][u] = sum_y sum_x C[v][y] small[y][x] C[u][x]
  const tmp = new Float64Array(32 * 32) // tmp[y][u] = sum_x small[y][x] C[u][x]
  for (let y = 0; y < 32; y++) for (let u = 0; u < 16; u++) {
    let s = 0
    for (let x = 0; x < 32; x++) s += small[y * 32 + x] * C32[u][x]
    tmp[y * 32 + u] = s
  }
  const block: number[] = []
  for (let v = 0; v < 16; v++) for (let u = 0; u < 16; u++) {
    let s = 0
    for (let y = 0; y < 32; y++) s += C32[v][y] * tmp[y * 32 + u]
    block.push(s)
  }
  const median = block.slice(1).sort((a, b) => a - b)[127]
  return pack(block.map((v) => v > median))
}

function dhash(g: Uint8Array, w: number, h: number): Uint8Array {
  const small = areaResize(asFloat(g), w, h, 1, 17, 16)
  const bits: boolean[] = []
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) bits.push(small[y * 17 + x + 1] > small[y * 17 + x])
  return pack(bits)
}

export function fingerprint(img: RGBImage): Uint8Array {
  const c = canonical(img)
  const inner = crop(c, FP_W, BORDER, FP_H - BORDER, BORDER, FP_W - BORDER)
  const gi = equalise(grey(inner.data))
  const art = crop(c, FP_W, ART.top, ART.bottom, ART.left, ART.right)
  const ga = equalise(grey(art.data))
  const colour = areaResize(asFloat(inner.data), inner.w, inner.h, 3, 6, 8)
  const out = new Uint8Array(FP_BYTES)
  out.set(phash(gi, inner.w, inner.h), 0)
  out.set(dhash(gi, inner.w, inner.h), 32)
  out.set(phash(ga, art.w, art.h), 64)
  for (let i = 0; i < 144; i++) out[96 + i] = round255(colour[i])
  return out
}

const POP = new Uint8Array(256).map((_, i) => { let n = 0; for (let v = i; v; v >>= 1) n += v & 1; return n })

/** Lower is better: same weights as the Python matcher. */
export function score(fp: Uint8Array, table: Uint8Array, offset: number): number {
  let ph = 0, dh = 0, ah = 0
  for (let i = 0; i < 32; i++) ph += POP[fp[i] ^ table[offset + i]]
  for (let i = 32; i < 64; i++) dh += POP[fp[i] ^ table[offset + i]]
  for (let i = 64; i < 96; i++) ah += POP[fp[i] ^ table[offset + i]]
  let col = 0
  for (let i = 96; i < 240; i++) { const d = (fp[i] - table[offset + i]) / 255; col += d * d }
  return ph + dh * 0.7 + ah * 1.3 + Math.sqrt(col) * 60
}

export function rotate180(img: RGBImage): RGBImage {
  const out = new Uint8Array(img.data.length)
  const n = img.width * img.height
  for (let i = 0; i < n; i++) out.set(img.data.subarray(i * 3, i * 3 + 3), (n - 1 - i) * 3)
  return { width: img.width, height: img.height, data: out }
}
