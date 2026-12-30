// Drawing for the layers view: a sheet of braille dots where one surface can cover another, the
// camera that turns flat planes into tilted ones, and the small marks the cards share. Everything
// takes a clip, because a card sliding under another shows only part of itself.
import { type Color, type Frame, type Rect, setCell, type StyleInput, text } from "tui"
import { bayer, type Picture } from "./pixels.ts"

/** A color as tui takes it, from 0xrrggbb. */
export const inkOf = (c: number): Color => `#${c.toString(16).padStart(6, "0")}`
/** 0xrrggbb from "#rrggbb". */
export const rgbOf = (c: string): number => parseInt(c.slice(1), 16)
/** A color `f` of the way from `a` to `b`. */
export function mix(a: number, b: number, f: number): number {
  const t = Math.max(0, Math.min(1, f))
  const part = (shift: number): number => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t) << shift
  return part(16) | part(8) | part(0)
}
export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
/** 0 at `a`, 1 at `b`, easing at both ends. */
export function smooth(a: number, b: number, v: number): number {
  const t = clamp((v - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
/** What two rects share; empty when they don't touch. */
export function overlap(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return { x, y, columns: Math.max(0, Math.min(a.x + a.columns, b.x + b.columns) - x), rows: Math.max(0, Math.min(a.y + a.rows, b.y + b.rows) - y) }
}

// ---------- the sheet ----------
/** 2x4 dots a cell. Each lit dot has a color and a rank: where surfaces share a cell, the highest rank colors it. */
export interface Sheet {
  columns: number
  rows: number
  w: number
  h: number
  /** 0xrrggbb, or -1 when it's dark. */
  ink: Int32Array
  rank: Uint8Array
}
export function makeSheet(columns: number, rows: number): Sheet {
  const c = Math.max(1, Math.floor(columns))
  const r = Math.max(1, Math.floor(rows))
  return { columns: c, rows: r, w: c * 2, h: r * 4, ink: new Int32Array(c * 2 * r * 4).fill(-1), rank: new Uint8Array(c * 2 * r * 4) }
}
/** Sets one dot: a color, or -1 to cover what was there. */
export function mark(s: Sheet, x: number, y: number, ink: number, rank: number): void {
  const px = Math.floor(x)
  const py = Math.floor(y)
  if (px < 0 || py < 0 || px >= s.w || py >= s.h) return
  const at = py * s.w + px
  s.ink[at] = ink
  s.rank[at] = rank
}
/** A straight line of dots. */
export function line(s: Sheet, x0: number, y0: number, x1: number, y1: number, ink: number, rank: number): void {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
  for (let i = 0; i <= n; i++) mark(s, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, ink, rank)
}

const BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
/** Puts a sheet on the screen at x, y. `bg` is the surface behind it, -1 the terminal's own; cells with no dots stay as they were. */
export function drawSheet(frame: Frame, x: number, y: number, s: Sheet, bg: number, clip: Rect): void {
  for (let cy = 0; cy < s.rows; cy++) {
    const sy = y + cy
    if (sy < clip.y || sy >= clip.y + clip.rows) continue
    for (let cx = 0; cx < s.columns; cx++) {
      const sx = x + cx
      if (sx < clip.x || sx >= clip.x + clip.columns) continue
      let bits = 0
      let best = -1
      let color = -1
      for (let k = 0; k < 8; k++) {
        const at = (cy * 4 + (k >> 1)) * s.w + cx * 2 + (k & 1)
        const c = s.ink[at]
        if (c < 0) continue
        bits |= BITS[k]
        if (s.rank[at] > best) {
          best = s.rank[at]
          color = c
        }
      }
      if (!bits) continue
      setCell(frame.cells, sx, sy, 0x2800 + bits, frame.styles.colors(color, bg))
    }
  }
}

// ---------- the camera ----------
/** Looks at the middle of the planes from above and a little to one side. All lengths are dots. */
export interface Camera {
  cx: number
  cy: number
  /** The turn: how far the planes' right side swings away. */
  cos: number
  sin: number
  /** The tilt: how much depth shows (sin) and how much height does (cos). */
  deep: number
  tall: number
  /** How far the eye is: what's closer is a little larger. */
  far: number
}
export function cameraAt(cx: number, cy: number, turn: number, tilt: number, far: number): Camera {
  return { cx, cy, cos: Math.cos(turn), sin: Math.sin(turn), deep: Math.sin(tilt), tall: Math.cos(tilt), far }
}
/** Where a point shows. x is right, y is toward the reader, z is up. */
export function project(c: Camera, x: number, y: number, z: number): { x: number; y: number } {
  const X = x * c.cos - y * c.sin
  const Y = x * c.sin + y * c.cos
  const p = c.far / (c.far - Y * c.tall - z * c.deep)
  return { x: c.cx + X * p, y: c.cy + (Y * c.deep - z * c.tall) * p }
}
/** The point at height `z` that shows at a dot: project, backwards. */
export function unproject(c: Camera, sx: number, sy: number, z: number): { x: number; y: number } {
  const b = sy - c.cy
  const Y = (b * (c.far - z * c.deep) + c.far * z * c.tall) / (c.far * c.deep + b * c.tall)
  const X = ((sx - c.cx) * (c.far - Y * c.tall - z * c.deep)) / c.far
  return { x: X * c.cos + Y * c.sin, y: -X * c.sin + Y * c.cos }
}

/** A flat rounded sheet floating at a height. */
export interface Plane {
  x0: number
  y0: number
  x1: number
  y1: number
  z: number
  radius: number
}
/** How far inside a plane's edge a point is; below 0 is outside. */
export function inside(p: Plane, x: number, y: number, grow = 0): number {
  const hw = (p.x1 - p.x0) / 2 + grow
  const hh = (p.y1 - p.y0) / 2 + grow
  const r = Math.min(p.radius + grow, hw, hh)
  const qx = Math.abs(x - (p.x0 + p.x1) / 2) - hw + r
  const qy = Math.abs(y - (p.y0 + p.y1) / 2) - hh + r
  // Only the corners are round; hypot everywhere would be most of a frame.
  return qx > 0 && qy > 0 ? r - Math.sqrt(qx * qx + qy * qy) : r - Math.max(qx, qy)
}
/** How dark the shadow of `over` is at a point of a plane at height z, 0 to 1: the higher it floats, the further and softer. */
export function shade(over: Plane, x: number, y: number, z: number): number {
  const h = over.z - z
  if (h <= 0.2) return 0
  const soft = 1 + h * 0.3
  return smooth(-soft, soft, inside(over, x + h * 0.3, y - h * 0.36)) * Math.min(1, h / 5)
}

/** How a plane looks: its edge, its side, and its face from dim to bright. */
export interface Skin {
  edge: number
  side: number
  face: number[]
  /** How thick it is, in dots. */
  thick: number
  /** How much a shadow takes from its face, 0 to 1. */
  dim: number
  rank: number
}
/** Draws a plane over whatever is there. `value` is how lit the face is at a point, 0 to 1. */
export function drawPlane(s: Sheet, c: Camera, p: Plane, skin: Skin, over: Plane[], value: (x: number, y: number) => number): void {
  const corners = [project(c, p.x0, p.y0, p.z), project(c, p.x1, p.y0, p.z), project(c, p.x0, p.y1, p.z), project(c, p.x1, p.y1, p.z)]
  const left = Math.max(0, Math.floor(Math.min(...corners.map((q) => q.x))) - 1)
  const right = Math.min(s.w - 1, Math.ceil(Math.max(...corners.map((q) => q.x))) + 1)
  const top = Math.max(0, Math.floor(Math.min(...corners.map((q) => q.y))) - 1)
  const bottom = Math.min(s.h - 1, Math.ceil(Math.max(...corners.map((q) => q.y))) + 1 + skin.thick)
  if (right < left || bottom < top) return
  // How far inside each dot is, and where on the plane, worked out once: a dot's edge is about its neighbors.
  // One dot more all round, and the side's height above.
  const above = Math.max(1, skin.thick)
  const w = right - left + 3
  const h = bottom - top + 2 + above
  const deep = new Float32Array(w * h)
  const xs = new Float32Array(w * h)
  const ys = new Float32Array(w * h)
  for (let j = 0; j < h; j++) {
    // unproject, with what doesn't change along a row taken out.
    const b = top - above + j + 0.5 - c.cy
    const Y = (b * (c.far - p.z * c.deep) + c.far * p.z * c.tall) / (c.far * c.deep + b * c.tall)
    const scale = (c.far - Y * c.tall - p.z * c.deep) / c.far
    for (let i = 0; i < w; i++) {
      const X = (left - 1 + i + 0.5 - c.cx) * scale
      const k = j * w + i
      xs[k] = X * c.cos + Y * c.sin
      ys[k] = -X * c.sin + Y * c.cos
      deep[k] = inside(p, xs[k], ys[k])
    }
  }
  for (let sy = top; sy <= bottom; sy++)
    for (let sx = left; sx <= right; sx++) {
      const k = (sy - top + above) * w + sx - left + 1
      const d = deep[k]
      if (d < 0) {
        // Its side: every other dot under its near edge, so it reads as a slab. The dots between are dark.
        for (let n = 1; n <= skin.thick; n++)
          if (deep[k - n * w] >= 0) {
            mark(s, sx, sy, n > 1 && sx % 2 === 0 ? skin.side : -1, skin.rank)
            break
          }
        continue
      }
      if (deep[k - w] < 0 || deep[k + w] < 0 || deep[k - 1] < 0 || deep[k + 1] < 0) {
        mark(s, sx, sy, skin.edge, skin.rank + 1)
        continue
      }
      // Dark just inside the edge: a cell has one color, and the face would take the edge's.
      let v = d < 3.5 ? 0 : value(xs[k], ys[k])
      if (v > 0) for (const o of over) v *= 1 - skin.dim * shade(o, xs[k], ys[k], p.z)
      const ink = skin.face[clamp(Math.floor(v * skin.face.length * 1.15), 0, skin.face.length - 1)]
      mark(s, sx, sy, v > bayer(sx, sy) ? ink : -1, skin.rank)
    }
}

// ---------- marks the cards share ----------
/** Blanks a rect in a color, inside the clip. */
export function flood(frame: Frame, r: Rect, bg: number, clip: Rect): void {
  const o = overlap(r, clip)
  if (o.columns <= 0) return
  const row = " ".repeat(o.columns)
  const style: StyleInput = { bg: inkOf(bg) }
  for (let y = o.y; y < o.y + o.rows; y++) text(frame, o.x, y, row, style, clip)
}

/** Digits three by five, a row a number, the left dot worth 4. */
const FONT = new Map<string, number[]>([
  ["0", [7, 5, 5, 5, 7]],
  ["1", [2, 6, 2, 2, 7]],
  ["2", [7, 1, 7, 4, 7]],
  ["3", [7, 1, 7, 1, 7]],
  ["4", [5, 5, 7, 1, 1]],
  ["5", [7, 4, 7, 1, 7]],
  ["6", [7, 4, 7, 5, 7]],
  ["7", [7, 1, 1, 1, 1]],
  ["8", [7, 5, 7, 5, 7]],
  ["9", [7, 5, 7, 1, 7]],
  ["-", [0, 0, 7, 0, 0]],
])
/** How wide `big` draws a string. */
export function bigWidth(s: string): number {
  let w = 0
  for (const ch of s) w += FONT.has(ch) ? 4 : 2
  return Math.max(0, w - 1)
}
/** Large figures, three rows tall, in half blocks. Digits, ":", "." and "-" only. Returns the column after them. */
export function big(frame: Frame, x: number, y: number, s: string, fg: number, bg: number, clip: Rect): number {
  let at = x
  const style: StyleInput = { fg: inkOf(fg), bg: inkOf(bg) }
  for (const ch of s) {
    const glyph = FONT.get(ch)
    const wide = glyph ? 3 : 1
    for (let row = 0; row < 3; row++) {
      let out = ""
      for (let col = 0; col < wide; col++) {
        const lit = (r: number): boolean => (glyph ? r < 5 && ((glyph[r] >> (2 - col)) & 1) === 1 : ch === ":" ? r === 1 || r === 3 : ch === "." ? r === 4 : false)
        const top = lit(row * 2)
        const bottom = lit(row * 2 + 1)
        out += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " "
      }
      text(frame, at, y + row, out, style, clip)
    }
    at += wide + 1
  }
  return at - 1
}

/** A picture fitted to a size once, two pixels a cell, and kept: drawing it again only copies cells. */
export interface Fitted {
  columns: number
  rows: number
  /** 0xrrggbb, `columns` a row, two rows a cell. */
  pixels: Int32Array
}
export function fitPicture(pic: Picture, columns: number, rows: number): Fitted {
  const scale = Math.min(columns / pic.w, (rows * 2) / pic.h)
  const w = Math.max(1, Math.round(pic.w * scale))
  const h = Math.max(2, Math.round((pic.h * scale) / 2) * 2)
  const pixels = new Int32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * pic.w) / w)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * pic.w) / w))
      const y0 = Math.floor((y * pic.h) / h)
      const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * pic.h) / h))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * pic.w + xx) * 3
          r += pic.rgb[i]
          g += pic.rgb[i + 1]
          b += pic.rgb[i + 2]
          n++
        }
      pixels[y * w + x] = (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)
    }
  return { columns: w, rows: h / 2, pixels }
}
export function drawFitted(frame: Frame, x: number, y: number, f: Fitted, clip: Rect): void {
  for (let row = 0; row < f.rows; row++) {
    if (y + row < clip.y || y + row >= clip.y + clip.rows) continue
    for (let col = 0; col < f.columns; col++) {
      if (x + col < clip.x || x + col >= clip.x + clip.columns) continue
      const top = f.pixels[row * 2 * f.columns + col]
      const bottom = f.pixels[(row * 2 + 1) * f.columns + col]
      setCell(frame.cells, x + col, y + row, 0x2580, frame.styles.colors(top, bottom))
    }
  }
}
