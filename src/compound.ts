// The compounding curve: every day moves a position p by up to 1%.
// A full day is +1%, a half day is flat, a missed day is -1%. Small, dogged, constant progress
// over a long time frame is the whole game; the chart puts this week next to what a year of it does.
import { addDays, scoreOf, type Streaks } from "./model.ts"

let configured: string | undefined
/** The first day of the game, from the config (usman init sets it to the day you start). */
export function setGameStart(ymd: string | undefined) {
  configured = ymd
}
/**
 * The day p starts from: the configured start, else the first day anything was logged, else today.
 * Days before it never count as missed.
 */
export function gameStart(streaks: Streaks, today: string): string {
  if (configured) return configured
  let first = today
  for (const d of streaks.levers.days) if (d.date < first) first = d.date
  for (const h of streaks.habits) for (const d of h.days) if (d.date < first) first = d.date
  return first
}

interface Point {
  date: string
  /** Days since the start, 1 on the first day. */
  t: number
  /** The day's score, 0..1. */
  s: number
  p: number
  missed: boolean
}

/**
 * A day's score: 0.7 lever + 0.3 habits when it has both, else whichever it has. A day with
 * neither is missed (0), unless everything on it was skipped: then it's 0.5, which leaves p as it was.
 */
export function dayScore(streaks: Streaks, date: string): { s: number; missed: boolean } {
  const lever = streaks.levers.days.find((d) => d.date === date)
  const results: number[] = []
  for (const h of streaks.habits) {
    const e = h.days.find((d) => d.date === date)
    if (e) results.push(scoreOf(e.result))
  }
  const habits = results.length ? results.reduce((a, v) => a + v, 0) / results.length : null
  if (lever && habits !== null) return { s: 0.7 * lever.score + 0.3 * habits, missed: false }
  if (lever) return { s: lever.score, missed: false }
  if (habits !== null) return { s: habits, missed: false }
  if (streaks.excused?.includes(date)) return { s: 0.5, missed: false }
  return { s: 0, missed: true }
}

/** p for each day from the start to yesterday, plus today once anything on it counts. */
export function compound(streaks: Streaks, today: string): Point[] {
  const pts: Point[] = []
  let p = 1
  let t = 1
  for (let d = gameStart(streaks, today); d <= today; d = addDays(d, 1), t++) {
    if (d === today && dayScore(streaks, d).missed) break
    const { s, missed } = dayScore(streaks, d)
    p = p * (1 + 0.01 * (2 * s - 1))
    pts.push({ date: d, t, s, p, missed })
  }
  return pts
}

/** The "every day full" reference: 1.01^t. */
export const ideal = (t: number) => 1.01 ** t

/** Fewer days than this say nothing about where p is going. */
const PACE_FROM = 3
/**
 * What a day has multiplied p by lately: the average of the last 14 finished days (today isn't
 * over). Null until there are enough of them to go by.
 */
export function pace(pts: Point[], today: string): number | null {
  const last = pts.filter((x) => x.date !== today).slice(-14)
  if (last.length < PACE_FROM) return null
  return Math.exp(last.reduce((a, x) => a + Math.log(1 + 0.01 * (2 * x.s - 1)), 0) / last.length)
}

/** One line on where the curve is heading, from the last 7 points. */
export function curveNote(pts: Point[]): string {
  if (!pts.length) return "Starts with your first day."
  const last = pts.slice(-7)
  const before = pts.length > last.length ? pts[pts.length - last.length - 1].p : 1
  const change = last[last.length - 1].p / before - 1
  if (change > 0.005) return "Small days are stacking."
  if (change < -0.005) {
    const missed = last.filter((x) => x.missed).length
    const pct = Math.abs(change * 100).toFixed(1)
    return missed ? `Down ${pct}% this week. ${missed} missed day${missed === 1 ? "" : "s"} did it.` : `Down ${pct}% this week. Levers slipped.`
  }
  return `Flat for ${last.length} day${last.length === 1 ? "" : "s"}. Levers are happening at half strength.`
}
