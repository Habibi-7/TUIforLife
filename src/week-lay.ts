// Where each block of a day lands in the week's narrow columns. Pure: no drawing, so tests can check it directly.
import { type Row, toMin } from "./model.ts"

/** A block narrower than this can't hold a word: habits and buffers give way first, as marks. */
const NARROW = 7

/** One block in its column: `x` cells from the column's left, rows y0..y1 of the day's grid, midnight being row 0. */
export interface Spot {
  /** Index into the day's rows. */
  i: number
  x: number
  w: number
  y0: number
  y1: number
  /** Shrunk to one cell at the column's right, for want of room. */
  mark: boolean
}

/** A small block that can shrink to a mark: it says as much as one. */
const small = (r: Row): boolean => r.kind === "habit" || r.kind === "buffer"

/** Side by side: the leftmost lane that's free for each, then as wide as its neighbors to the right allow. */
function share(list: Spot[], width: number): number {
  const lanes: number[] = []
  const at: number[] = []
  for (const s of list) {
    let k = lanes.findIndex((end) => end < s.y0)
    if (k < 0) {
      k = lanes.length
      lanes.push(-1)
    }
    lanes[k] = s.y1
    at.push(k)
  }
  const n = Math.max(1, lanes.length)
  const edge = (k: number): number => Math.floor((k * width) / n)
  list.forEach((s, j) => {
    let to = at[j] + 1
    while (to < n && !list.some((o, m) => at[m] === to && o.y0 <= s.y1 && o.y1 >= s.y0)) to++
    // However many share the hour, each keeps a cell to click.
    s.x = Math.min(edge(at[j]), Math.max(0, width - 1))
    s.w = Math.max(1, edge(to) - s.x)
  })
  return n
}

/** One run of blocks that touch each other's rows. */
function settle(rows: Row[], run: Spot[], width: number): void {
  if (run.length < 2) return void share(run, width)
  const n = share(run, width)
  const marks = run.filter((s) => small(rows[s.i]))
  if (width / n >= NARROW || !marks.length || marks.length === run.length) return
  // A habit alone in its rows has the room it needs; only the ones in another's way shrink.
  const big = run.filter((s) => !small(rows[s.i]))
  const inWay = marks.filter((s) => run.some((o) => o !== s && o.y0 <= s.y1 && o.y1 >= s.y0))
  const taken: number[] = []
  let most = 0
  for (const s of inWay) {
    const slot = taken.filter((y) => y === s.y0).length
    taken.push(s.y0)
    most = Math.max(most, slot + 1)
    s.mark = true
    s.y1 = s.y0
    s.x = Math.max(0, width - 1 - slot)
    s.w = 1
  }
  share([...big, ...marks.filter((s) => !s.mark)].sort((a, b) => a.y0 - b.y0), Math.max(1, width - most))
}

/**
 * A day's blocks in a column `width` cells wide, `scale` minutes to a row. `rows` must be sorted.
 * Blocks that overlap in time share the width. Ones that only meet in a row (one ends 14:20, the
 * next starts 14:20) don't: the earlier one gives up its last row, when it has one to give.
 */
export function placeDay(rows: Row[], scale: number, width: number): Spot[] {
  const out = rows.map((r, i): Spot => {
    const y0 = Math.floor(toMin(r.start) / scale)
    return { i, x: 0, w: width, y0, y1: Math.max(y0, Math.ceil(toMin(r.end) / scale) - 1), mark: false }
  })
  for (let b = 1; b < out.length; b++)
    for (let a = 0; a < b; a++) if (out[a].y1 >= out[b].y0 && out[a].y0 < out[b].y0 && toMin(rows[a].end) <= toMin(rows[b].start)) out[a].y1 = out[b].y0 - 1
  let run: Spot[] = []
  let end = -1
  for (const s of out) {
    if (s.y0 > end) {
      settle(rows, run, width)
      run = []
    }
    run.push(s)
    end = Math.max(end, s.y1)
  }
  settle(rows, run, width)
  return out
}

/** Minutes of a day with something planned in them, between two times: overlaps count once. `rows` must be sorted. */
export function busy(rows: Row[], from = 0, to = 24 * 60): number {
  let sum = 0
  let last = from
  for (const r of rows) {
    const a = Math.max(last, toMin(r.start))
    const b = Math.min(to, toMin(r.end))
    if (b > a) sum += b - a
    last = Math.max(last, b)
  }
  return sum
}
