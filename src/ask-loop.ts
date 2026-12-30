// Circling: the loop a pointer draws, and what's inside it. Points are cells; the line is braille
// dots, 2 by 4 to a cell, drawn between the words and never over them.
import { type Canvas, type Color, type Frame, setCell } from "tui"
import type { Thing } from "./part.ts"

export interface Point {
  x: number
  y: number
}

/** Whether a point is inside the loop, closed from its last point to its first. */
export function inside(loop: Point[], x: number, y: number): boolean {
  let is = false
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]
    const b = loop[j]
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) is = !is
  }
  return is
}
/** The loop's area in cells. */
export function areaOf(loop: Point[]): number {
  let sum = 0
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) sum += loop[j].x * loop[i].y - loop[i].x * loop[j].y
  return Math.abs(sum) / 2
}

/** How much of a thing is inside, 0 to 1, from at most 8 by 6 spots spread over it. */
function share(loop: Point[], t: Thing): number {
  const nx = Math.min(8, Math.max(1, t.columns))
  const ny = Math.min(6, Math.max(1, t.rows))
  let hit = 0
  for (let i = 0; i < nx; i++) for (let k = 0; k < ny; k++) if (inside(loop, t.x + ((i + 0.5) * t.columns) / nx - 0.5, t.y + ((k + 0.5) * t.rows) / ny - 0.5)) hit++
  return hit / (nx * ny)
}
const covers = (t: Thing, x: number, y: number): boolean => x >= t.x && x < t.x + t.columns && y >= t.y && y < t.y + t.rows

/** How big a thing counts: a block wins over the day it's on, and anything over a plain note about it. */
const size = (t: Thing): number => t.columns * t.rows + (t.kind === "text" ? 1e6 : 0)
/** What's under a point: the smallest thing there. */
export function thingAt(things: Thing[], x: number, y: number): Thing | null {
  let best: Thing | null = null
  for (const t of things) if (covers(t, x, y) && (best === null || size(t) < size(best))) best = t
  return best
}

export const sameThing = (a: Thing, b: Thing): boolean => a.kind === b.kind && a.ref === b.ref && a.text === b.text

/**
 * What a loop picks: everything whose center, or most of it, is inside. A stroke with nothing
 * inside it picks what it runs through, and a small loop drawn on a big thing picks that thing.
 */
export function circled(things: Thing[], loop: Point[]): Thing[] {
  const out: Thing[] = []
  const add = (t: Thing | null): void => {
    if (t !== null && !out.some((o) => sameThing(o, t))) out.push(t)
  }
  for (const t of things) if (inside(loop, t.x + (t.columns - 1) / 2, t.y + (t.rows - 1) / 2) || share(loop, t) > 0.5) add(t)
  // A block brings its own note along: the words on the screen count only when they're all there is.
  const real = out.filter((t) => t.kind !== "text")
  if (out.length) return real.length ? real : out
  if (areaOf(loop) < loop.length / 2) for (const p of loop) add(thingAt(things, p.x, p.y))
  else add(thingAt(things, Math.round(loop.reduce((s, p) => s + p.x, 0) / loop.length), Math.round(loop.reduce((s, p) => s + p.y, 0) / loop.length)))
  return out
}

/** Draws the loop as one smooth line: a curve through the middle of each step, so cells don't show as stairs. */
function strokeLoop(c: Canvas, loop: Point[], color: number, closing: number): void {
  const px = (p: Point): number => p.x * 2 + 0.5
  const py = (p: Point): number => p.y * 4 + 1.5
  if (loop.length < 2) return
  let x = px(loop[0])
  let y = py(loop[0])
  for (let i = 1; i < loop.length; i++) {
    const a = loop[i]
    const last = i === loop.length - 1
    const ex = last ? px(a) : (px(a) + px(loop[i + 1])) / 2
    const ey = last ? py(a) : (py(a) + py(loop[i + 1])) / 2
    const steps = Math.max(2, Math.min(12, Math.ceil((Math.abs(ex - x) + Math.abs(ey - y)) / 4)))
    let fx = x
    let fy = y
    for (let s = 1; s <= steps; s++) {
      const t = s / steps
      const u = 1 - t
      const nx = u * u * x + 2 * u * t * px(a) + t * t * ex
      const ny = u * u * y + 2 * u * t * py(a) + t * t * ey
      c.line(fx, fy, nx, ny, color)
      fx = nx
      fy = ny
    }
    x = ex
    y = ey
  }
  // The rest of the way round, in single dots: where it closes when the button is let go.
  if (closing < 0) return
  const a = loop[0]
  const dx = px(a) - x
  const dy = py(a) - y
  const n = Math.floor(Math.max(Math.abs(dx), Math.abs(dy)) / 4)
  for (let i = 1; i < n; i++) c.set(x + (dx * i) / n, y + (dy * i) / n, closing)
}

/** Whether a cell has something to read in it: a line drawn there would wipe it. */
function hasText(frame: Frame, x: number, y: number): boolean {
  const c = frame.cells
  if (x < 0 || y < 0 || x >= c.columns || y >= c.rows) return true
  const at = y * c.columns + x
  const code = c.chars[at]
  // Blank, braille, and the lines, blocks and shades of a border: nothing lost.
  return !(c.widths[at] === 1 && (code === 0x20 || (code >= 0x2800 && code <= 0x28ff) || (code >= 0x2500 && code <= 0x259f)))
}

const RGB = 0x1000000
const colorAt = (v: number | undefined): Color => {
  if (v === undefined || v < 0) return "default"
  return v >= RGB ? `#${(v - RGB).toString(16).padStart(6, "0")}` : v
}
/** Recolors one cell and leaves its text: `fg` or `bg` null keeps that color as it was. */
export function tint(frame: Frame, x: number, y: number, fg: Color | null, bg: Color | null, code = 0): void {
  const c = frame.cells
  if (x < 0 || y < 0 || x >= c.columns || y >= c.rows) return
  const at = y * c.columns + x
  const id = c.styles[at]
  const s = frame.styles
  const attrs = s.attributes[id] ?? 0
  const style = s.style({ fg: fg ?? colorAt(s.foregrounds[id]), bg: bg ?? colorAt(s.backgrounds[id]), bold: (attrs & 1) !== 0, dim: (attrs & 2) !== 0, italic: (attrs & 4) !== 0, underline: (attrs & 8) !== 0 })
  if (code) setCell(c, x, y, code, style)
  else c.styles[at] = style
}
/** Lights a thing up where it stands. */
export function light(frame: Frame, t: Thing, bg: Color): void {
  for (let y = t.y; y < t.y + t.rows; y++) for (let x = t.x; x < t.x + t.columns; x++) tint(frame, x, y, null, bg)
}

const BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
/** Puts the loop on the screen: dots where there's room, and a tint on the words it runs over. */
export function drawLoop(frame: Frame, canvas: Canvas, loop: Point[], color: Color, closing: boolean): void {
  if (loop.length < 2) return
  const x0 = Math.min(...loop.map((p) => p.x)) - 1
  const y0 = Math.min(...loop.map((p) => p.y)) - 1
  const columns = Math.max(...loop.map((p) => p.x)) - x0 + 2
  const rows = Math.max(...loop.map((p) => p.y)) - y0 + 2
  canvas.resize(columns, rows)
  strokeLoop(canvas, loop.map((p): Point => ({ x: p.x - x0, y: p.y - y0 })), 1, closing ? 1 : -1)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      let bits = 0
      for (let d = 0; d < 8; d++) if (canvas.get(c * 2 + (d & 1), r * 4 + (d >> 1)) >= 0) bits |= BITS[d]
      if (bits) tint(frame, x0 + c, y0 + r, color, null, hasText(frame, x0 + c, y0 + r) ? 0 : 0x2800 + bits)
    }
}
/** The words a thing stands on, without the dots and lines drawn around them. */
export function wordsUnder(frame: Frame, t: Thing): string {
  let out = ""
  for (let y = Math.max(0, t.y); y < Math.min(frame.cells.rows, t.y + t.rows); y++) {
    for (let x = Math.max(0, t.x); x < Math.min(frame.cells.columns, t.x + t.columns); x++) {
      const code = frame.cells.chars[y * frame.cells.columns + x]
      out += code > 0x20 && code < 0x2500 ? String.fromCodePoint(code) : " "
    }
    out += " "
  }
  return out.replace(/\s+/g, " ").trim()
}
