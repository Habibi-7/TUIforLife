// The layered calendar's geometry: which lanes show, the time scale, and where each block lands.
// Pure: no drawing, so tests can check placement directly.
import { type Kind, type Row, toMin } from "./model.ts"

export type LaneId = "FIXED" | "LEVERS" | "HABITS" | "LIFE" | "ACTUAL"
const LANE_OF: Record<Kind, LaneId> = { fixed: "FIXED", lever: "LEVERS", habit: "HABITS", open: "LIFE", buffer: "LIFE" }
const ORDER: LaneId[] = ["FIXED", "LEVERS", "HABITS", "LIFE", "ACTUAL"]
/** Minutes per screen row, finest first. */
const SCALES = [10, 15, 20, 30]
/** The same, for zooming by hand: from a closer look to the whole day at a glance. */
export const ZOOMS = [5, 10, 15, 20, 30, 60]
/** The part of the day the lanes open on and size their scale to; the rest is a scroll away. */
export const VIEW_FROM = 7 * 60
const VIEW_TO = 23 * 60

export interface Placed {
  /** Index into the plan's sorted rows. */
  i: number
  lane: number
  /** First and last grid row, 0 = the hour the day starts. */
  y0: number
  y1: number
  /** Drawn as the block's actual-time note in the ACTUAL lane. */
  actual?: boolean
}

export interface DayGrid {
  lanes: LaneId[]
  /** Minutes since midnight of the grid's first and last hour line. */
  from: number
  to: number
  /** Minutes per row. */
  scale: number
  /** Rows the grid needs, after blocks pushed down by collisions. */
  height: number
  placed: Placed[]
}

/** The lane a block sits in. */
export const laneOf = (row: Row): LaneId => LANE_OF[row.kind] || "LIFE"

/** The grid row a time falls in. */
export const rowAt = (g: { from: number; scale: number }, min: number) => Math.floor((min - g.from) / g.scale)

/**
 * Lays a day's rows out in lanes. `rows` must be sorted. The scale is the finest of SCALES that
 * fits 07:00-23:00 in `avail` rows, else the coarsest; the grid itself always runs midnight to
 * midnight. Where two blocks in a lane would share a row, the earlier one's tail is trimmed or the
 * later one is pushed down, so no block is ever hidden. `zoom` sets the scale instead.
 */
export function layDay(rows: Row[], avail: number, zoom: number | null = null): DayGrid {
  const used = new Set<LaneId>(rows.map(laneOf))
  if (rows.some((r) => r.actual)) used.add("ACTUAL")
  const lanes = ORDER.filter((l) => used.has(l))
  // The whole day, midnight to midnight: it scrolls when it doesn't fit.
  const from = 0
  const to = 24 * 60
  if (!rows.length) return { lanes, from, to, scale: 30, height: Math.ceil((to - from) / 30), placed: [] }
  const scale = zoom ?? SCALES.find((s) => Math.ceil((VIEW_TO - VIEW_FROM) / s) <= avail) ?? SCALES[SCALES.length - 1]
  const g = { from, scale }
  const next: number[] = lanes.map(() => 0)
  const placed: Placed[] = []
  let height = Math.ceil((to - from) / scale)
  const last: (Placed | undefined)[] = []
  for (let k = 0; k < lanes.length; k++) last.push(undefined)
  rows.forEach((row, i) => {
    const lane = lanes.indexOf(laneOf(row))
    let y0 = rowAt(g, toMin(row.start))
    const prev = last[lane]
    // Overlap with the lane's previous block: trim its tail if it has one, else push this block down.
    if (prev && y0 <= prev.y1) {
      if (prev.y0 < y0) prev.y1 = y0 - 1
      else y0 = prev.y1 + 1
    }
    const y1 = Math.max(y0, Math.ceil((toMin(row.end) - from) / scale) - 1)
    next[lane] = y1 + 1
    const block: Placed = { i, lane, y0, y1 }
    last[lane] = block
    placed.push(block)
    if (row.actual) {
      const al = lanes.indexOf("ACTUAL")
      const ay = Math.max(y0, next[al])
      next[al] = ay + 1
      placed.push({ i, lane: al, y0: ay, y1: ay, actual: true })
    }
    height = Math.max(height, y1 + 1)
  })
  return { lanes, from, to, scale, height, placed }
}
