// Working on what's already drawn: recoloring cells, dimming a page, and pouring a panel out of a
// block and back into it.
import { type Color, type Frame, type Rect, setCell } from "tui"

const RGB = 0x1000000
const colorAt = (v: number | undefined): Color => {
  if (v === undefined || v < 0) return "default"
  return v >= RGB ? `#${(v - RGB).toString(16).padStart(6, "0")}` : v
}
const styled = (frame: Frame, id: number, fg: Color, bg: Color): number => {
  const attrs = frame.styles.attributes[id] ?? 0
  return frame.styles.style({ fg, bg, bold: (attrs & 1) !== 0, dim: (attrs & 2) !== 0, italic: (attrs & 4) !== 0, underline: (attrs & 8) !== 0 })
}

/** Lights up a stretch of the screen and leaves its words. */
export function light(frame: Frame, r: Rect, bg: Color): void {
  const c = frame.cells
  for (let y = Math.max(0, r.y); y < Math.min(c.rows, r.y + r.rows); y++)
    for (let x = Math.max(0, r.x); x < Math.min(c.columns, r.x + r.columns); x++) {
      const at = y * c.columns + x
      c.styles[at] = styled(frame, c.styles[at], colorAt(frame.styles.foregrounds[c.styles[at]]), bg)
    }
}

/** The words a thing stands on, without the dots and lines drawn around them. */
export function wordsUnder(frame: Frame, r: Rect): string {
  const c = frame.cells
  let out = ""
  for (let y = Math.max(0, r.y); y < Math.min(c.rows, r.y + r.rows); y++) {
    for (let x = Math.max(0, r.x); x < Math.min(c.columns, r.x + r.columns); x++) {
      const code = c.chars[y * c.columns + x]
      out += code > 0x20 && code < 0x2500 ? String.fromCodePoint(code) : " "
    }
    out += " "
  }
  return out.replace(/\s+/g, " ").trim()
}

const hexOf = (s: string | null): number => (s && /^#[0-9a-f]{6}$/i.test(s) ? parseInt(s.slice(1), 16) : 0x0b0b14)
const mixed = (v: number, to: number, k: number): number => {
  const part = (shift: number): number => Math.round(((v >> shift) & 255) + (((to >> shift) & 255) - ((v >> shift) & 255)) * k)
  return (part(16) << 16) | (part(8) << 8) | part(0)
}
/** Sinks a part of the screen into its background: 0 leaves it, 1 would hide it. */
export function dim(frame: Frame, r: Rect, k: number): void {
  if (k <= 0) return
  const c = frame.cells
  const s = frame.styles
  const back = hexOf(frame.background)
  const seen = new Map<number, number>()
  for (let y = Math.max(0, r.y); y < Math.min(c.rows, r.y + r.rows); y++)
    for (let x = Math.max(0, r.x); x < Math.min(c.columns, r.x + r.columns); x++) {
      const at = y * c.columns + x
      const id = c.styles[at]
      let to = seen.get(id)
      if (to === undefined) {
        const shade = (v: number | undefined, plain: number): Color => {
          if (v !== undefined && v >= 0 && v < RGB) return v
          return `#${mixed(v === undefined || v < 0 ? plain : v - RGB, back, k).toString(16).padStart(6, "0")}`
        }
        const bg = s.backgrounds[id]
        to = styled(frame, id, shade(s.foregrounds[id], 0xc8c8d8), bg === undefined || bg < 0 ? "default" : shade(bg, back))
        seen.set(id, to)
      }
      c.styles[at] = to
    }
}

/** A copy of a part of the screen. */
export interface Shot {
  rect: Rect
  chars: number[]
  styles: number[]
}
export function shoot(frame: Frame, r: Rect): Shot {
  const c = frame.cells
  const chars: number[] = []
  const styles: number[] = []
  for (let y = r.y; y < r.y + r.rows; y++)
    for (let x = r.x; x < r.x + r.columns; x++) {
      const at = y * c.columns + x
      const on = x >= 0 && y >= 0 && x < c.columns && y < c.rows
      // Wide characters are left out: half of one can't be drawn.
      chars.push(on && c.widths[at] === 1 && c.chars[at] <= 0x10ffff ? c.chars[at] : 0x20)
      styles.push(on ? c.styles[at] : 0)
    }
  return { rect: r, chars, styles }
}
export function restore(frame: Frame, s: Shot): void {
  for (let y = 0; y < s.rect.rows; y++) for (let x = 0; x < s.rect.columns; x++) setCell(frame.cells, s.rect.x + x, s.rect.y + y, s.chars[y * s.rect.columns + x], s.styles[y * s.rect.columns + x])
}

const clamp1 = (v: number): number => Math.max(0, Math.min(1, v))
const smooth = (v: number): number => v * v * (3 - 2 * v)
/** One row of the panel on its way: where it is on the screen, and which of the panel's rows it shows. */
export interface Slice {
  y: number
  x0: number
  x1: number
  row: number
}
/**
 * The panel `to` at `t` (0 to 1) of its way out of `from`, the way a window leaves the Dock: its
 * height comes first, and the rows far from the block widen before the ones beside it, so for a
 * while it hangs from the block by a neck.
 */
export function genie(from: Rect, to: Rect, t: number): Slice[] {
  if (t <= 0) return []
  const tall = smooth(clamp1(t * 1.3))
  const y0 = from.y + (to.y - from.y) * tall
  const y1 = from.y + from.rows + (to.y + to.rows - from.y - from.rows) * tall
  const middle = from.y + from.rows / 2
  const reach = Math.max(1, middle - to.y, to.y + to.rows - middle)
  const out: Slice[] = []
  for (let y = Math.round(y0); y < Math.round(y1); y++) {
    const far = Math.min(1, Math.abs(y + 0.5 - middle) / reach)
    const wide = smooth(clamp1((t - 0.4 * (1 - far)) / 0.6))
    const x0 = Math.round(from.x + (to.x - from.x) * wide)
    const x1 = Math.max(x0 + 1, Math.round(from.x + from.columns + (to.x + to.columns - from.x - from.columns) * wide))
    out.push({ y, x0, x1, row: Math.max(0, Math.min(to.rows - 1, Math.floor(((y + 0.5 - y0) / Math.max(1, y1 - y0)) * to.rows))) })
  }
  return out
}
/** Draws a shot of the panel squeezed through those rows. */
export function pour(frame: Frame, panel: Shot, slices: Slice[]): void {
  const w = panel.rect.columns
  for (const s of slices)
    for (let x = s.x0; x < s.x1; x++) {
      if (x < 0 || s.y < 0 || x >= frame.cells.columns || s.y >= frame.cells.rows) continue
      const at = s.row * w + Math.min(w - 1, Math.floor(((x - s.x0 + 0.5) / (s.x1 - s.x0)) * w))
      setCell(frame.cells, x, s.y, panel.chars[at], panel.styles[at])
    }
}
