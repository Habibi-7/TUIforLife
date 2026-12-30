// Picking what a request is about: the things usman drew, and stretches of its hours. Never spots
// on the screen: what's picked is a block, a task, a habit, a day, or exact times.
import { addDays, hm, type Row, shortDate, toMin } from "./model.ts"
import type { Hours, Thing } from "./part.ts"

const covers = (t: Thing, x: number, y: number): boolean => x >= t.x && x < t.x + t.columns && y >= t.y && y < t.y + t.rows
/** How big a thing counts: a block wins over the day it's on, and anything over a plain note about it. */
const size = (t: Thing): number => t.columns * t.rows + (t.kind === "text" ? 1e6 : 0)
/** What's under a point: the smallest thing there. */
export function thingAt(things: Thing[], x: number, y: number): Thing | null {
  let best: Thing | null = null
  for (const t of things) if (covers(t, x, y) && (best === null || size(t) < size(best))) best = t
  return best
}
export const sameThing = (a: Thing, b: Thing): boolean => a.kind === b.kind && a.ref === b.ref && (a.ref !== "" || a.text === b.text)

/** A stretch of time as something picked. */
export interface Span {
  day: string
  start: number
  end: number
}
/** Reads a time's `ref` back: "2026-12-09 14:00-15:30". */
export function spanOf(ref: string): Span | null {
  const m = /^(\S+) (\d\d:\d\d)-(\d\d:\d\d)$/.exec(ref)
  return m ? { day: m[1], start: toMin(m[2]), end: toMin(m[3]) } : null
}
/** Where a stretch stands on screen, or null when its day or hours aren't there. */
export function placeOf(all: Hours[], s: Span): Hours | null {
  const h = all.find((x) => x.day === s.day)
  if (!h) return null
  const a = Math.max(0, Math.floor((s.start - h.from) / h.scale))
  const b = Math.min(h.rows, Math.ceil((s.end - h.from) / h.scale))
  return b > a ? { day: h.day, x: h.x, columns: h.columns, y: h.y + a, rows: b - a, from: h.from + a * h.scale, scale: h.scale } : null
}
export function timeThing(all: Hours[], s: Span): Thing {
  const at = placeOf(all, s)
  const span = `${hm(s.start)}-${hm(s.end)}`
  return { x: at ? at.x : 0, y: at ? at.y : 0, columns: at ? at.columns : 0, rows: at ? at.rows : 0, kind: "time", ref: `${s.day} ${span}`, text: `${shortDate(s.day)} ${span}` }
}
export const hoursAt = (all: Hours[], x: number, y: number): Hours | null => all.find((h) => x >= h.x && x < h.x + h.columns && y >= h.y && y < h.y + h.rows) ?? null
/** From one row to another, both counted whole, on the column where it began. */
export function spanBetween(h: Hours, y0: number, y1: number): Span {
  const row = (y: number): number => Math.max(0, Math.min(h.rows - 1, y - h.y))
  const start = Math.max(0, h.from + Math.min(row(y0), row(y1)) * h.scale)
  return { day: h.day, start: Math.min(start, 1439 - 5), end: Math.min(1439, h.from + (Math.max(row(y0), row(y1)) + 1) * h.scale) }
}
/** The free stretches of a day that show on screen, a quarter of an hour or longer. `rows` must be sorted. */
export function freeTimes(h: Hours, rows: Row[]): Span[] {
  const out: Span[] = []
  const to = Math.min(1439, h.from + h.rows * h.scale)
  let at = h.from
  for (const r of rows) {
    if (toMin(r.start) - at >= 15) out.push({ day: h.day, start: at, end: Math.min(to, toMin(r.start)) })
    at = Math.max(at, toMin(r.end))
  }
  if (to - at >= 15) out.push({ day: h.day, start: at, end: to })
  return out.filter((s) => s.end - s.start >= 15)
}

/**
 * Whether an answer's commands keep to the time that was picked; else what's wrong, to send back.
 * Only when one stretch was picked and the request itself names no time or number.
 */
export function strays(commands: string[][], times: Span[], request: string): string {
  if (times.length !== 1 || /\d/.test(request)) return ""
  const t = times[0]
  for (const c of commands) {
    if (!["add", "did", "edit", "move"].includes(c[0]) || c[1] === "rm") continue
    // The first date says which day; for move it's the new one.
    const day = c.slice(1).find((w) => /^\d{4}-\d\d-\d\d$/.test(w)) ?? t.day
    // The block may be named by its own time: the new one is a span, or for move what follows the date.
    const word = c[0] === "move" ? c[3] : c.find((w) => /^\d?\d:\d\d-\d?\d:\d\d$/.test(w))
    const m = /^(\d?\d:\d\d)(?:-(\d?\d:\d\d))?$/.exec(word ?? "")
    if (!m) continue
    const start = toMin(m[1])
    const end = m[2] ? toMin(m[2]) : start + 5
    if (day !== t.day || start < t.start || end > t.end) return `they picked ${t.day} ${hm(t.start)}-${hm(t.end)}, and "${c.join(" ").slice(0, 80)}" is not inside it. Put it there. Only if their words clearly mean another time, give the same commands again`
  }
  return ""
}
/** Whether a stretch is over. */
export const isOver = (s: Span, today: string, min: number): boolean => s.day < today || (s.day === today && s.end <= min)
export const dayBefore = (ymd: string): string => addDays(ymd, -1)
