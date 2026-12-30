// The icons of what was recorded: line drawings in one color, two columns wide. A terminal that shows
// pictures gets them drawn; elsewhere a plain sign stands for each.
import { createImage, drawImage, type Frame, freeImage, type Image, type Rect, text } from "tui"
import { light } from "./cells.ts"
import { inkOf } from "./stack-dots.ts"
import type { Trace } from "./traces.ts"

export type IconName = "music" | "heart" | "moon" | "camera" | "computer" | "run" | "ride" | "swim" | "strength" | "racket"
/** What stands for each where pictures can't be shown. */
export const SIGNS: Record<IconName, string> = { music: "♫", heart: "♥", moon: "☾", camera: "◉", computer: "▣", run: "»", ride: "∞", swim: "≈", strength: "╫", racket: "◯" }

export function iconOf(t: Trace): IconName {
  if (t.layer === "music") return "music"
  if (t.layer === "health") return "heart"
  if (t.layer === "sleep") return "moon"
  if (t.layer === "photo") return "camera"
  if (t.layer === "computer") return "computer"
  const what = `${t.title} ${t.detail}`.toLowerCase()
  if (/\b(ride|cycling|bike)\b/.test(what)) return "ride"
  if (/\b(swim|swimming)\b/.test(what)) return "swim"
  if (/\b(tennis|squash|badminton|padel)\b/.test(what)) return "racket"
  if (/\b(strength|weights|lifting|gym)\b/.test(what)) return "strength"
  return "run"
}

// ---------- the drawings: whether a point of a 1 by 1 square is inside ----------
/** Lines of x0, y0, x1, y1, half their thickness, with round ends. */
const LINES: Record<IconName, number[][]> = {
  music: [[0.4, 0.76, 0.4, 0.22, 0.045], [0.86, 0.66, 0.86, 0.12, 0.045], [0.4, 0.24, 0.86, 0.14, 0.075]],
  heart: [],
  moon: [],
  camera: [],
  computer: [[0.04, 0.84, 0.96, 0.84, 0.05]],
  run: [
    [0.56, 0.34, 0.45, 0.58, 0.085],
    [0.57, 0.34, 0.73, 0.48, 0.05], [0.73, 0.48, 0.89, 0.4, 0.05],
    [0.53, 0.32, 0.31, 0.34, 0.05], [0.31, 0.34, 0.22, 0.5, 0.05],
    [0.48, 0.6, 0.67, 0.71, 0.062], [0.67, 0.71, 0.61, 0.94, 0.055],
    [0.44, 0.6, 0.34, 0.8, 0.062], [0.34, 0.8, 0.1, 0.81, 0.055],
  ],
  ride: [
    [0.22, 0.68, 0.4, 0.4, 0.035], [0.4, 0.4, 0.68, 0.4, 0.035], [0.68, 0.4, 0.5, 0.68, 0.035], [0.5, 0.68, 0.22, 0.68, 0.035],
    [0.5, 0.68, 0.38, 0.32, 0.035], [0.79, 0.68, 0.65, 0.25, 0.035], [0.65, 0.25, 0.78, 0.23, 0.035], [0.3, 0.31, 0.46, 0.31, 0.04],
  ],
  swim: [[0.14, 0.56, 0.56, 0.4, 0.07], [0.56, 0.4, 0.36, 0.2, 0.055], [0.36, 0.2, 0.2, 0.26, 0.05]],
  strength: [[0.08, 0.5, 0.92, 0.5, 0.05], [0.28, 0.26, 0.28, 0.74, 0.075], [0.72, 0.26, 0.72, 0.74, 0.075], [0.12, 0.38, 0.12, 0.62, 0.055], [0.88, 0.38, 0.88, 0.62, 0.055]],
  racket: [[0.38, 0.62, 0.12, 0.88, 0.065], [0.44, 0.22, 0.78, 0.56, 0.02], [0.62, 0.14, 0.86, 0.38, 0.02], [0.44, 0.56, 0.78, 0.22, 0.02]],
}
const far = (x: number, y: number, cx: number, cy: number): number => Math.hypot(x - cx, y - cy)
function onLine(x: number, y: number, l: number[]): boolean {
  const dx = l[2] - l[0]
  const dy = l[3] - l[1]
  const t = Math.max(0, Math.min(1, ((x - l[0]) * dx + (y - l[1]) * dy) / (dx * dx + dy * dy)))
  return far(x, y, l[0] + dx * t, l[1] + dy * t) <= l[4]
}
const inBox = (x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number): boolean =>
  Math.hypot(Math.max(x0 + r - x, x - (x1 - r), 0), Math.max(y0 + r - y, y - (y1 - r), 0)) <= r
function inside(name: IconName, x: number, y: number): boolean {
  for (const l of LINES[name]) if (onLine(x, y, l)) return true
  if (name === "music") return far(x, y, 0.27, 0.78) <= 0.165 || far(x, y, 0.73, 0.68) <= 0.165
  if (name === "heart") {
    const u = (x - 0.5) * 2.5
    const v = (0.54 - y) * 2.5
    const k = u * u + v * v - 1
    return k * k * k - u * u * v * v * v <= 0
  }
  if (name === "moon") return far(x, y, 0.47, 0.52) <= 0.43 && far(x, y, 0.68, 0.36) > 0.36
  if (name === "camera") {
    const lens = far(x, y, 0.5, 0.56)
    return lens <= 0.12 || (lens > 0.2 && (inBox(x, y, 0.03, 0.26, 0.97, 0.88, 0.1) || inBox(x, y, 0.33, 0.13, 0.67, 0.4, 0.06)))
  }
  if (name === "computer") return inBox(x, y, 0.12, 0.16, 0.88, 0.7, 0.08) && !inBox(x, y, 0.21, 0.25, 0.79, 0.61, 0.02)
  if (name === "run") return far(x, y, 0.65, 0.14) <= 0.115
  if (name === "racket") return Math.abs(far(x, y, 0.61, 0.39) - 0.29) <= 0.05 || far(x, y, 0.85, 0.84) <= 0.09
  if (name === "ride") return Math.abs(far(x, y, 0.21, 0.68) - 0.18) <= 0.035 || Math.abs(far(x, y, 0.79, 0.68) - 0.18) <= 0.035
  if (name === "swim") return far(x, y, 0.76, 0.4) <= 0.11 || (x > 0.05 && x < 0.95 && [0.72, 0.9].some((at) => Math.abs(y - at - 0.045 * Math.sin(x * 13)) <= 0.045))
  return false
}
const masks = new Map<string, Uint8Array>()
/** How much of each pixel of a `side` by `side` square an icon covers, 0 to 255. */
export function iconMask(name: IconName, side: number): Uint8Array {
  const key = `${name} ${side}`
  const had = masks.get(key)
  if (had) return had
  const out = new Uint8Array(side * side)
  const N = 4
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      let n = 0
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (inside(name, (x + (i + 0.5) / N) / side, (y + (j + 0.5) / N) / side)) n++
      out[y * side + x] = Math.round((n / (N * N)) * 255)
    }
  if (masks.size > 200) masks.clear()
  masks.set(key, out)
  return out
}
/** An icon in `w` by `h` pixels, its edges smoothed, see-through around it. */
export function iconPixels(name: IconName, ink: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * 4)
  const side = Math.round(Math.min(w * 0.86, h * 0.8))
  const x0 = Math.floor((w - side) / 2)
  const y0 = Math.floor((h - side) / 2)
  const mask = iconMask(name, side)
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      const at = ((y0 + y) * w + x0 + x) * 4
      out[at] = (ink >> 16) & 255
      out[at + 1] = (ink >> 8) & 255
      out[at + 2] = ink & 255
      out[at + 3] = mask[y * side + x]
    }
  return out
}

const kept = new Map<string, Image>()
/** A cell in pixels when the terminal doesn't say. */
export const CELL = { width: 16, height: 34 }
/** Draws an icon on two columns of a row, all of it or nothing. Returns the column after it. */
export function drawIcon(frame: Frame, x: number, y: number, name: IconName, ink: number, bg: number, clip: Rect): number {
  const whole = y >= clip.y && y < clip.y + clip.rows && x >= clip.x && x + 2 <= clip.x + clip.columns
  if (!frame.graphics || !whole) return text(frame, x, y, `${SIGNS[name]} `, { fg: inkOf(ink), bg: inkOf(bg) }, clip)
  const cell = frame.cellSize ?? CELL
  const w = Math.max(2, Math.round(cell.width * 2))
  const h = Math.max(2, Math.round(cell.height))
  const key = `${name} ${ink} ${w}x${h}`
  let img = kept.get(key)
  if (!img) {
    // Another size or many colors later, the terminal lets go of the old ones.
    if (kept.size >= 40) {
      for (const old of kept.values()) freeImage(frame, old)
      kept.clear()
    }
    img = createImage(iconPixels(name, ink, w, h), w, h)
    kept.set(key, img)
  }
  const at: Rect = { x, y, columns: 2, rows: 1 }
  drawImage(frame, at, img)
  light(frame, at, inkOf(bg))
  return x + 2
}
