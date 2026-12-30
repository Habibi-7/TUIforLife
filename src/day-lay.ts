// The day view's geometry: the time scale, where each planned block lands, and where what really
// happened lands beside it. Pure: no drawing, so tests can check placement directly.
import { type Row, toMin } from "./model.ts"
import type { Actual } from "./store.ts"
import { placeDay, type Spot } from "./week-lay.ts"

/** Minutes per screen row, finest first. */
const SCALES = [10, 15, 20, 30]
/** The same, for zooming by hand: from a closer look to the whole day at a glance. */
export const ZOOMS = [5, 10, 15, 20, 30, 60]
/** The part of the day the view opens on and sizes its scale to; the rest is a scroll away. */
export const VIEW_FROM = 7 * 60
const VIEW_TO = 23 * 60
const DAY = 24 * 60

export interface DayGrid {
  /** Minutes per row. The first row is midnight. */
  scale: number
  /** Rows from midnight to midnight. */
  height: number
  placed: Spot[]
}
/** Something that happened: the rows of the day it has to itself. */
export interface Stretch {
  /** Index into the entries. */
  i: number
  y0: number
  y1: number
  /** Whether it starts in the second half of its first row, and ends in the first half of its last. */
  late: boolean
  early: boolean
  /** Shorter ones that share its rows and have none of their own. */
  also: number[]
}

/** The grid row a time falls in. */
export const rowAt = (scale: number, min: number): number => Math.floor(min / scale)

/** The finest scale that fits 07:00-23:00 in `avail` rows, else the coarsest. */
export const scaleFor = (avail: number): number => SCALES.find((s) => Math.ceil((VIEW_TO - VIEW_FROM) / s) <= avail) ?? SCALES[SCALES.length - 1]

/** A day's blocks in one column `width` cells wide; ones at the same time stand side by side. `rows` must be sorted. */
export function layDay(rows: Row[], avail: number, width: number, zoom: number | null = null): DayGrid {
  const scale = zoom ?? scaleFor(avail)
  return { scale, height: Math.ceil(DAY / scale), placed: placeDay(rows, scale, width) }
}

/**
 * What happened, a row of the day at a time: each row goes to the entry that took most of it, so a
 * few minutes here and there never cover an hour of something. What gets no row of its own is
 * counted with the one that has it.
 */
export function layHappened(entries: Actual[], scale: number): Stretch[] {
  const out: Stretch[] = []
  const span = entries.map((e): [number, number] => [toMin(e.start), toMin(e.end)])
  const shared = (i: number, y: number): number => Math.min(span[i][1], (y + 1) * scale) - Math.max(span[i][0], y * scale)
  for (let y = 0; y * scale < DAY; y++) {
    let best = -1
    for (let i = 0; i < entries.length; i++) if (shared(i, y) > 0 && (best < 0 || shared(i, y) > shared(best, y))) best = i
    if (best < 0) continue
    const last = out[out.length - 1]
    if (last && last.i === best && last.y1 === y - 1) last.y1 = y
    else out.push({ i: best, y0: y, y1: y, late: false, early: false, also: [] })
  }
  for (const s of out) {
    s.late = span[s.i][0] >= (s.y0 + 0.5) * scale
    s.early = span[s.i][1] <= (s.y1 + 0.5) * scale
  }
  for (let i = 0; i < entries.length; i++) {
    if (out.some((s) => s.i === i)) continue
    const y = rowAt(scale, (span[i][0] + span[i][1]) / 2)
    out.find((s) => y >= s.y0 && y <= s.y1)?.also.push(i)
  }
  return out
}
