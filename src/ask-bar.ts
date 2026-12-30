// The floating bar's place on the screen, and what it offers before you type.
import type { Rect } from "tui"
import type { Thing } from "./part.ts"

const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x + a.columns, b.x + b.columns) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.rows, b.y + b.rows) - Math.max(a.y, b.y))
const gap = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, b0 - a1, a0 - b1)

/** The rectangle around some rectangles. */
export function around(all: Rect[]): Rect {
  const x = Math.min(...all.map((r) => r.x))
  const y = Math.min(...all.map((r) => r.y))
  return { x, y, columns: Math.max(...all.map((r) => r.x + r.columns)) - x, rows: Math.max(...all.map((r) => r.y + r.rows)) - y }
}

/**
 * Where a box of `columns` by `rows` goes: always on the screen, off everything in `keep` as long
 * as there's any room for that, off what it's about when it can be, and as near to it as it gets.
 */
export function place(screen: Rect, columns: number, rows: number, keep: Rect[], loop: Rect): Rect {
  let best: Rect = { x: 0, y: 0, columns, rows }
  let least = Infinity
  for (let y = 0; y <= Math.max(0, screen.rows - rows); y++)
    for (let x = 0; x <= Math.max(0, screen.columns - columns); x++) {
      const r: Rect = { x, y, columns, rows }
      const dx = gap(x, x + columns, loop.x, loop.x + loop.columns)
      const dy = gap(y, y + rows, loop.y, loop.y + loop.rows)
      // A cell of air beside it, then the nearest; a row is as far as two columns.
      let cost = Math.abs(dx - 1) + 2 * dy + 0.3 * Math.abs(y + rows / 2 - loop.y - loop.rows / 2) + 0.02 * Math.abs(x + columns / 2 - loop.x - loop.columns / 2)
      cost += 20 * overlap(r, loop)
      if (cost >= least) continue
      for (const k of keep) cost += 1000 * overlap(r, k)
      if (cost < least) {
        least = cost
        best = r
      }
    }
  return best
}
export const covered = (r: Rect, keep: Rect[]): boolean => keep.some((k) => overlap(r, k) > 0)

/** Two or three things worth asking about what's picked. `over` is a block that has ended; `empty` a day with nothing on it. */
export function suggestions(picked: Thing[], over: boolean, empty: boolean): string[] {
  if (!picked.length) return empty ? ["plan this day around my classes", "plan my open tasks here"] : ["what should I do next?", "move what's left to tomorrow"]
  const kind = picked[0].kind
  const same = picked.every((t) => t.kind === kind)
  if (picked.length > 1) {
    if (same && kind === "block") return ["move these to tomorrow", "put breaks between these", "which of these can wait?"]
    if (same && kind === "task") return ["plan these over the week", "which of these comes first?"]
    if (same && kind === "day") return ["even these days out", "where is there room?"]
    return ["what's going on here?", "make this lighter"]
  }
  if (kind === "block") return over ? ["I did this", "this didn't happen", "do this tomorrow instead"] : ["push this to tomorrow", "break this into steps", "give this 30 more minutes"]
  if (kind === "task") return ["find time for this tomorrow", "break this into steps", "mark this done"]
  if (kind === "day") return empty ? ["plan this around my classes", "plan my open tasks here"] : ["make this day lighter", "why is this day so full?"]
  if (kind === "time") return over ? ["what happened here?", "write down what my computer saw here"] : ["what fits here?", "take a break here"]
  if (kind === "did") return ["what was this for?", "this was for what I had planned then"]
  if (kind === "habit") return ["find a time for this every day this week", "how is this going?"]
  return ["what does this mean?", "what should I do about it?"]
}
