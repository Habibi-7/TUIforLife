// What was recorded while nothing was planned: the stretches of a day between its events that have
// something in them, for the tube.
import { type Row, toMin } from "./model.ts"
import { minutesOn, type Trace } from "./traces.ts"

/** A stretch without an event, in minutes, and what was recorded in it. */
export interface Loose {
  from: number
  to: number
  traces: Trace[]
}
/** Things this close, in minutes, are one stretch. */
const TOGETHER = 45
/** Heart rate alone, all day long, is only worth a card where nothing was planned for this long. */
const LONG = 30

/**
 * The stretches with something in them, earliest first. A song, workout, nap or photo is in the one its
 * middle falls in, and stands at its own time. Heart rate runs all day: it joins what's there, or
 * has a long empty stretch to itself. `busy` are the times taken: the events, and the night.
 */
export function looseOn(traces: Trace[], busy: { from: number; to: number }[], ymd: string): Loose[] {
  const taken = busy.filter((b) => b.to > b.from).sort((a, b) => a.from - b.from)
  const gaps: { from: number; to: number }[] = []
  let free = 0
  for (const b of taken) {
    if (b.from > free) gaps.push({ from: free, to: b.from })
    free = Math.max(free, b.to)
  }
  if (free < 1440) gaps.push({ from: free, to: 1440 })

  const spans = traces.map((t): Loose => ({ from: minutesOn(ymd, t.start), to: minutesOn(ymd, t.end), traces: [t] })).sort((a, b) => a.from - b.from)
  const heart = spans.filter((s) => s.traces[0].layer === "health")
  const things = spans.filter((s) => s.traces[0].layer !== "health" && !s.traces[0].block)
  const out: Loose[] = []
  for (const g of gaps) {
    const found: Loose[] = []
    for (const s of things) {
      const middle = (s.from + s.to) / 2
      if (middle < g.from || middle >= g.to) continue
      const from = Math.max(g.from, s.from)
      const to = Math.max(from + 1, Math.min(g.to, s.to))
      const last = found[found.length - 1]
      if (last && from - last.to <= TOGETHER) {
        last.traces.push(s.traces[0])
        last.to = Math.max(last.to, to)
      } else found.push({ from, to, traces: [s.traces[0]] })
    }
    for (const f of found) for (const h of heart) if (Math.min(h.to, f.to) - Math.max(h.from, f.from) >= 1) f.traces.push(h.traces[0])
    if (!found.length)
      for (const h of heart) {
        const from = Math.max(g.from, h.from)
        const to = Math.min(g.to, h.to)
        const last = found[found.length - 1]
        if (to - from < LONG) continue
        if (last && from < last.to) last.traces.push(h.traces[0])
        else found.push({ from, to, traces: [h.traces[0]] })
      }
    for (const f of found) out.push(f)
  }
  return out
}
/** The stretches that are events: what looseOn leaves out. */
export const busyOf = (rows: Row[]): { from: number; to: number }[] => rows.map((r): { from: number; to: number } => ({ from: toMin(r.start), to: toMin(r.end) }))
