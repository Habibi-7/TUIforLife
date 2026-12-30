// The squares of the levers and habits: small, square, a little round at the corners, with a gap on
// every side. Text can't draw that, so a terminal that shows pictures gets one picture per color;
// elsewhere they're blocks.
import { type Color, createImage, drawImage, type Frame, freeImage, type Image, text } from "tui"

/** Of a row's height: the rest is the gap to the square under it. */
const SIDE = 0.76
/** Of its side: how round a corner is. */
const ROUND = 0.2
/** A cell in pixels when the terminal doesn't say. */
const CELL = { width: 16, height: 34 }

/** A square in the middle of `w` by `h` pixels, see-through around it, its edge smoothed. */
export function squarePixels(color: Color, w: number, h: number): Uint8Array {
  const rgb = parseInt(String(color).slice(1), 16)
  const side = Math.max(2, Math.round(Math.min(h * SIDE, w * 0.84)))
  const r = side * ROUND
  const x0 = Math.floor((w - side) / 2)
  const y0 = Math.floor((h - side) / 2)
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      // How far the pixel's middle is into a corner's round part.
      const dx = Math.max(r - (x + 0.5), x + 0.5 - (side - r), 0)
      const dy = Math.max(r - (y + 0.5), y + 0.5 - (side - r), 0)
      const cover = Math.max(0, Math.min(1, r - Math.sqrt(dx * dx + dy * dy) + 0.5))
      const at = ((y0 + y) * w + x0 + x) * 4
      out[at] = (rgb >> 16) & 255
      out[at + 1] = (rgb >> 8) & 255
      out[at + 2] = rgb & 255
      out[at + 3] = Math.round(cover * 255)
    }
  return out
}

export interface Squares {
  /** Draws one in `pitch` columns of a row. `plain` keeps to text, for a page that's dimmed. */
  draw: (frame: Frame, x: number, y: number, pitch: number, color: Color, plain: boolean) => void
}
export function createSquares(): Squares {
  const kept = new Map<string, Image>()
  let size = ""
  return {
    draw: (frame: Frame, x: number, y: number, pitch: number, color: Color, plain: boolean): void => {
      if (plain || !frame.graphics) {
        text(frame, x, y, "▆".repeat(Math.max(1, pitch - 1)), { fg: color })
        return
      }
      const cell = frame.cellSize ?? CELL
      const w = Math.max(1, Math.round(cell.width * pitch))
      const h = Math.max(1, Math.round(cell.height))
      // Another size: the terminal lets go of the old pictures.
      if (size !== `${w}x${h}`) {
        for (const old of kept.values()) freeImage(frame, old)
        kept.clear()
        size = `${w}x${h}`
      }
      const key = String(color)
      const img = kept.get(key) ?? createImage(squarePixels(color, w, h), w, h)
      kept.set(key, img)
      drawImage(frame, { x, y, columns: pitch, rows: 1 }, img)
    },
  }
}
