// The cards of a body's day, whichever watch it came from: a day's heart rate, a night, a workout.
import { dayOf, evenly, hoursMinutes, isoOf, lowerBound, thousands, type Units } from "./connect-common.ts"
import { type WorkoutFacts, workoutStats } from "./connect-workout.ts"
import { zoned } from "./model.ts"
import { type Band, type Stat, type Trace, traceOf } from "./traces.ts"

const MIN = 60000
/** Heart rates in order: when (ms) and how many beats a minute. */
export interface Beats {
  t: number[]
  v: number[]
}
/** The average from start to end, or 0 with nothing recorded. */
export function averageOf(b: Beats, start: number, end: number): number {
  const from = lowerBound(b.t, start)
  const to = lowerBound(b.t, end + 1)
  let sum = 0
  for (let i = from; i < to; i++) sum += b.v[i]
  return to > from ? sum / (to - from) : 0
}

export interface DayFacts {
  id: string
  ymd: string
  source: string
  steps: number
  resting: number
}
/** A local day's heart rate and steps, or null when no heart rate was recorded on it. */
export function dayTrace(f: DayFacts, beats: Beats): Trace | null {
  let start = NaN
  let end = NaN
  for (const t of beats.t) {
    const d = dayOf(t)
    if (d > f.ymd) break
    if (d !== f.ymd) continue
    if (Number.isNaN(start)) start = t
    end = t
  }
  if (!(end > start)) return null
  const stats: Stat[] = []
  if (f.steps >= 1) stats.push({ label: "Steps", value: thousands(f.steps) })
  if (f.resting) stats.push({ label: "Resting", value: `${Math.round(f.resting)} bpm` })
  stats.push({ label: "Average", value: `${Math.round(averageOf(beats, start, end))} bpm` })
  return traceOf({ id: f.id, layer: "health", start: isoOf(start), end: isoOf(end), title: "Heart rate", detail: f.source, stats, series: evenly(beats.t, beats.v, start, end, 5 * MIN, 288), seriesName: "Heart rate, bpm" })
}

export interface NightFacts {
  id: string
  source: string
  start: number
  end: number
  /** Minutes of each; 0 leaves it out. */
  asleep: number
  deep: number
  rem: number
  awake: number
  hr: number
  oxygen: number
  /** The watch's own mark out of 100. */
  score: number
  nap: boolean
  bands: Band[]
}
export function nightTrace(f: NightFacts, beats: Beats): Trace {
  const stats: Stat[] = []
  if (f.asleep) stats.push({ label: "Asleep", value: hoursMinutes(f.asleep) })
  if (f.score) stats.push({ label: "Score", value: String(Math.round(f.score)) })
  if (f.deep) stats.push({ label: "Deep", value: hoursMinutes(f.deep) })
  if (f.rem) stats.push({ label: "REM", value: hoursMinutes(f.rem) })
  if (f.awake) stats.push({ label: "Awake", value: hoursMinutes(f.awake) })
  const hr = f.hr || averageOf(beats, f.start, f.end)
  if (hr) stats.push({ label: "Avg HR", value: `${Math.round(hr)} bpm` })
  if (f.oxygen) stats.push({ label: "Avg SpO2", value: `${Math.round(f.oxygen)}%` })
  const series = evenly(beats.t, beats.v, f.start, f.end, 5 * MIN, 120)
  return traceOf({ id: f.id, layer: "sleep", start: isoOf(f.start), end: isoOf(f.end), title: f.nap ? "Nap" : "Sleep", detail: f.source, stats, series, seriesName: series.length ? "Heart rate, bpm" : "", bands: f.bands })
}
/** Whether a sleep is a nap: under three hours, begun in the day. */
export function isNap(start: number, minutes: number): boolean {
  const hour = zoned(new Date(start)).min / 60
  return minutes < 180 && hour >= 10 && hour < 20
}

export function workoutTrace(w: { id: string; source: string; title: string; start: number; end: number }, facts: WorkoutFacts, beats: Beats, units: Units): Trace {
  const series = evenly(beats.t, beats.v, w.start, w.end, 15000, 120)
  return traceOf({ id: w.id, layer: "workout", start: isoOf(w.start), end: isoOf(w.end), title: w.title, detail: w.source, stats: workoutStats(facts, units), series, seriesName: series.length ? "Heart rate, bpm" : "" })
}
