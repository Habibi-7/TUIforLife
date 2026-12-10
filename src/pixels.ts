// Dot-matrix drawing: braille characters give 2x4 dots a cell with dark gaps between them.
// Fields are ordered-dithered against an 8x8 Bayer matrix counted from the screen's top left,
// so every surface shares one grid; pictures use Atkinson error diffusion.
import { existsSync, readFileSync } from "node:fs"
import { type Color, type Frame, type Rect, text } from "tui"

// prettier-ignore
const B8 = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
]
/** The threshold, 0 to 1, of a screen pixel. */
export const bayer = (x: number, y: number) => (B8[((y & 7) << 3) | (x & 7)] + 0.5) / 64

const hex = (c: number): Color => `#${c.toString(16).padStart(6, "0")}`

// ---------- images ----------
export interface Picture {
  w: number
  h: number
  rgb: Uint8Array
}

/** A binary PPM (P6) file, or null if it's missing or not one. */
export function loadPpm(path: string): Picture | null {
  if (!existsSync(path)) return null
  try {
    const b = readFileSync(path)
    let pos = 0
    const fields: number[] = []
    let magic = ""
    while (fields.length < 3 && pos < b.length) {
      while (pos < b.length && (b[pos] === 32 || b[pos] === 10 || b[pos] === 13 || b[pos] === 9)) pos++
      let tok = ""
      while (pos < b.length && b[pos] !== 32 && b[pos] !== 10 && b[pos] !== 13 && b[pos] !== 9) tok += String.fromCharCode(b[pos++])
      if (!magic) magic = tok
      else fields.push(Number(tok))
    }
    pos++
    if (magic !== "P6") return null
    const [w, h] = fields
    const rgb = new Uint8Array(w * h * 3)
    for (let i = 0; i < rgb.length; i++) rgb[i] = b[pos + i]
    return { w, h, rgb }
  } catch {
    return null
  }
}

const BRAILLE_BIT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
]

/** How a picture becomes dots: what is figure, how dense each part is, and how strong its outlines. */
export interface ArtStyle {
  /** 0..1: how much a color belongs to the figure (1) rather than the background (0). */
  mask: (r: number, g: number, b: number) => number
  /** How lit a figure dot is, 0..1, from its brightness (after local contrast). */
  shade: (lum: number) => number
  /** Outline strength along the figure's silhouette (a one-dot rim). */
  outline: number
  /** How much edges inside the figure (knuckles, the gaps between fingers) are cut dark. */
  inner: number
  /** How much each dot is pushed away from the average of the skin around it. */
  contrast: number
  /** The part of the picture (fractions of width and height: x0, y0, x1, y1) that must show whole. */
  crop: [number, number, number, number]
}

/**
 * A picture as 1-bit dots, w x h: each dot averages the source pixels under it, the figure is
 * shaded by `shade` and outlined from its mask (so plaster cracks don't draw lines), then
 * Atkinson error diffusion picks the dots. Exported for previews and tests.
 */
export function artDots(pic: Picture, w: number, h: number, style: ArtStyle): Uint8Array {
  const [cx0, cy0, cx1, cy1] = style.crop
  const cw = (cx1 - cx0) * pic.w
  const ch = (cy1 - cy0) * pic.h
  // Dots are square (a cell is about twice as tall as wide, and holds 2x4 dots): one scale for both axes.
  const scale = Math.min(w / cw, h / ch)
  const ox = cx0 * pic.w + cw / 2 - w / 2 / scale
  const oy = cy0 * pic.h + ch / 2 - h / 2 / scale
  const mask = new Float32Array(w * h)
  const val = new Float32Array(w * h)
  const lum = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Box-average the source pixels this dot covers.
      const sx0 = ox + x / scale
      const sy0 = oy + y / scale
      const ax = Math.max(0, Math.floor(sx0))
      const ay = Math.max(0, Math.floor(sy0))
      const bx = Math.min(pic.w, Math.max(ax + 1, Math.ceil(sx0 + 1 / scale)))
      const by = Math.min(pic.h, Math.max(ay + 1, Math.ceil(sy0 + 1 / scale)))
      let rr = 0
      let gg = 0
      let bb = 0
      let n = 0
      for (let yy = ay; yy < by; yy++)
        for (let xx = ax; xx < bx; xx++) {
          const i = (yy * pic.w + xx) * 3
          rr += pic.rgb[i]
          gg += pic.rgb[i + 1]
          bb += pic.rgb[i + 2]
          n++
        }
      const k = y * w + x
      if (!n || ax >= pic.w || ay >= pic.h) continue
      rr /= n
      gg /= n
      bb /= n
      mask[k] = style.mask(rr, gg, bb)
      lum[k] = (0.3 * rr + 0.59 * gg + 0.11 * bb) / 255
    }
  // Local contrast inside the figure: each dot against the average skin around it, so a finger in
  // shadow beside a lit one, or the crease of a knuckle, separates even when both are mid-grey.
  const R = 3
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      if (mask[k] < 0.5) continue
      let sum = 0
      let n = 0
      for (let dy = -R; dy <= R; dy++)
        for (let dx = -R; dx <= R; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || mask[yy * w + xx] < 0.5) continue
          sum += lum[yy * w + xx]
          n++
        }
      const local = lum[k] + style.contrast * (lum[k] - sum / n)
      val[k] = mask[k] * style.shade(local)
    }
  const at = (a: Float32Array, x: number, y: number) => a[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))]
  const sobel = (a: Float32Array, x: number, y: number) => {
    const gx = at(a, x + 1, y - 1) + 2 * at(a, x + 1, y) + at(a, x + 1, y + 1) - at(a, x - 1, y - 1) - 2 * at(a, x - 1, y) - at(a, x - 1, y + 1)
    const gy = at(a, x - 1, y + 1) + 2 * at(a, x, y + 1) + at(a, x + 1, y + 1) - at(a, x - 1, y - 1) - 2 * at(a, x, y - 1) - at(a, x + 1, y - 1)
    return Math.hypot(gx, gy)
  }
  const edged = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x
      // The outline is one dot wide: figure dots with background beside them.
      const inside = mask[k] >= 0.5
      const rim = inside && (at(mask, x - 1, y) < 0.5 || at(mask, x + 1, y) < 0.5 || at(mask, x, y - 1) < 0.5 || at(mask, x, y + 1) < 0.5)
      // Inside, strong light-to-dark edges are cut dark: the gaps between fingers and the knuckle creases.
      edged[k] = rim ? style.outline : inside ? Math.max(0, val[k] - style.inner * sobel(lum, x, y)) : 0
    }
  const on = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const old = edged[i]
      const bit = old > 0.5 ? 1 : 0
      on[i] = bit
      const e = (old - bit) / 8
      const add = (dx: number, dy: number) => {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && nx < w && ny < h) edged[ny * w + nx] += e
      }
      add(1, 0)
      add(2, 0)
      add(-1, 1)
      add(0, 1)
      add(1, 1)
      add(0, 2)
    }
  return on
}

/** Draws a picture as braille dots in a rect; fuller cells take the brighter inks. */
export function brailleArt(frame: Frame, r: Rect, pic: Picture, style: ArtStyle, inks: Color[]) {
  const w = r.columns * 2
  const on = artDots(pic, w, r.rows * 4, style)
  for (let cy = 0; cy < r.rows; cy++)
    for (let cx = 0; cx < r.columns; cx++) {
      let bits = 0
      let n = 0
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 2; dx++)
          if (on[(cy * 4 + dy) * w + cx * 2 + dx]) {
            bits |= BRAILLE_BIT[dy][dx]
            n++
          }
      if (!bits) continue
      const ink = inks[Math.min(inks.length - 1, Math.floor(((n - 1) / 8) * inks.length))]
      text(frame, r.x + cx, r.y + cy, String.fromCharCode(0x2800 + bits), { fg: ink })
    }
}

// ---------- dot matrix ----------
/**
 * Braille dots as a dot matrix: 2x4 dots a cell, each lit or not, with the gaps between them
 * left dark. One color per cell; when several marks share a cell, the highest priority wins.
 */
export interface Dots {
  columns: number
  rows: number
  w: number
  h: number
  on: Uint8Array
  color: Int32Array
  prio: Int8Array
}

export function makeDots(columns: number, rows: number): Dots {
  const c = Math.max(1, columns)
  const r = Math.max(1, rows)
  return { columns: c, rows: r, w: c * 2, h: r * 4, on: new Uint8Array(c * 2 * r * 4), color: new Int32Array(c * r).fill(-1), prio: new Int8Array(c * r).fill(-1) }
}

/** Lights one dot and offers its cell a color at a priority. */
export function dot(d: Dots, x: number, y: number, color: number, prio = 0) {
  x = Math.floor(x)
  y = Math.floor(y)
  if (x < 0 || y < 0 || x >= d.w || y >= d.h) return
  d.on[y * d.w + x] = 1
  const cell = (y >> 2) * d.columns + (x >> 1)
  if (prio >= d.prio[cell]) {
    d.prio[cell] = prio
    d.color[cell] = color
  }
}

/** Puts the dots on the screen at r's top left, drawing only rows clipY..clipY+clipRows. */
export function drawDots(frame: Frame, r: Rect, d: Dots, clipY = r.y, clipRows = r.rows) {
  for (let cy = 0; cy < Math.min(d.rows, r.rows); cy++) {
    const y = r.y + cy
    if (y < clipY || y >= clipY + clipRows) continue
    for (let cx = 0; cx < Math.min(d.columns, r.columns); cx++) {
      let bits = 0
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 2; dx++) if (d.on[(cy * 4 + dy) * d.w + cx * 2 + dx]) bits |= BRAILLE_BIT[dy][dx]
      const c = d.color[cy * d.columns + cx]
      if (bits && c >= 0) text(frame, r.x + cx, y, String.fromCharCode(0x2800 + bits), { fg: hex(c) })
    }
  }
}

/**
 * An ordered-dither field: each dot is lit where `v(u, w)` (0..1 over the rect) beats its Bayer
 * threshold, and each cell takes the ramp color for its average value, so dense areas are also
 * brighter. `ramp[0]` is for the faintest cells. `ox, oy` are the rect's screen cell position.
 */
export function dotField(d: Dots, ramp: number[], v: (u: number, w: number) => number, ox: number, oy: number, prio = 0) {
  const cols = ramp.filter((c) => c >= 0)
  for (let cy = 0; cy < d.rows; cy++)
    for (let cx = 0; cx < d.columns; cx++) {
      let sum = 0
      const vals: number[] = []
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const x = cx * 2 + dx
          const y = cy * 4 + dy
          const val = v(x / Math.max(1, d.w - 1), y / Math.max(1, d.h - 1))
          vals.push(val)
          sum += val
        }
      const mean = sum / 8
      if (mean <= 0.001) continue
      const color = cols[Math.min(cols.length - 1, Math.floor(mean * cols.length))]
      let k = 0
      for (let dy = 0; dy < 4; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const val = vals[k++]
          if (val > bayer((ox + cx) * 2 + dx, (oy + cy) * 4 + dy)) dot(d, cx * 2 + dx, cy * 4 + dy, color, prio)
        }
    }
}
