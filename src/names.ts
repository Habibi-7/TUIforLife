// Names turned on their side, for a column too narrow to write across. A terminal can't turn text, so
// where it shows pictures the name is drawn, read from the bottom up; elsewhere its letters stand
// under each other.
import { type Color, createImage, drawImage, type Frame, freeImage, type Image, type Rect, text } from "tui"
import { CELL } from "./icons.ts"
import { fitted, upright } from "./letters.ts"

/** Pixels to a step of the letters' grid, of a cell's width: a capital is about as tall as in the terminal's own text. */
const UNIT = 0.11
/** Columns the picture takes. */
const WIDE = 3

/** The name in one color, see-through around it, on whole rows: at most `most` of them. */
export function namePixels(name: string, color: Color, cell: { width: number; height: number }, most: number): { pixels: Uint8Array; w: number; h: number; rows: number } {
  const unit = cell.width * UNIT
  const w = Math.round(cell.width) * WIDE
  const row = Math.round(cell.height)
  const line = upright(fitted(name, unit, most * row - 2 * unit - 2), unit, true)
  const rows = Math.max(1, Math.min(most, Math.ceil(line.h / row)))
  const h = rows * row
  const rgb = parseInt(String(color).slice(1), 16)
  // Capitals reach from 1 to 13 across the line: their middle goes in the picture's.
  const x0 = Math.round(w / 2 - 7 * unit)
  const pixels = new Uint8Array(w * h * 4)
  for (let y = 0; y < Math.min(h, line.h); y++)
    for (let x = Math.max(0, -x0); x < line.w && x0 + x < w; x++) {
      const at = (y * w + x0 + x) * 4
      pixels[at] = (rgb >> 16) & 255
      pixels[at + 1] = (rgb >> 8) & 255
      pixels[at + 2] = rgb & 255
      pixels[at + 3] = line.mask[y * line.w + x]
    }
  return { pixels, w, h, rows }
}

export interface Names {
  /** Draws a name down from the top of `at`, in the middle of it. */
  draw: (frame: Frame, at: Rect, name: string, color: Color) => void
}
export function createNames(): Names {
  const kept = new Map<string, { img: Image; rows: number }>()
  return {
    draw: (frame: Frame, at: Rect, name: string, color: Color): void => {
      if (at.rows <= 0) return
      const x = at.x + Math.floor((at.columns - WIDE) / 2)
      if (!frame.graphics || at.rows < 3) {
        name.split("").forEach((c, i) => text(frame, x + 1, at.y + i, c, { fg: color, bold: true }, at))
        return
      }
      const cell = frame.cellSize ?? CELL
      const key = `${name} ${String(color)} ${cell.width}x${cell.height} ${Math.min(at.rows, name.length)}`
      let had = kept.get(key)
      if (!had) {
        // Another size or many later, the terminal lets go of the old ones.
        if (kept.size >= 40) {
          for (const old of kept.values()) freeImage(frame, old.img)
          kept.clear()
        }
        const p = namePixels(name, color, cell, Math.min(at.rows, name.length))
        had = { img: createImage(p.pixels, p.w, p.h), rows: p.rows }
        kept.set(key, had)
      }
      drawImage(frame, { x, y: at.y, columns: WIDE, rows: had.rows }, had.img)
    },
  }
}
