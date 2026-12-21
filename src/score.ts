// What the plan says about a day's score, so nothing has to be logged at night: a day's lever score
// is its lever blocks marked done out of those not skipped, and a habit is Done on a day when a
// block for it (same card, or a habit block of the same name) is marked done. A close
// (usman close) or a habit log for a day still wins over what the plan says.
//
// Done means written: you pressed d, or someone ran usman did. ActivityWatch's guesses don't count
// toward the score; they only suggest. Skipped blocks (x, or plan edit --skip) are left out.
import { outcome } from "./aw.ts"
import { gameStart } from "./compound.ts"
import { addDays, type CalEvent, type Habit, type LeverDay, type Result, type Row, type Streaks, toMin, type Wall } from "./model.ts"
import { type Actual, loadPlan, readActual, scoreItems } from "./store.ts"

/** A day's blocks and what was written about it. */
export interface DayMarks {
  date: string
  rows: Row[]
  entries: Actual[]
}

/** Done, not done, skipped, or (today, not over yet and not done) still to come. */
type Mark = "done" | "no" | "skipped" | "pending"

function mark(r: Row, d: DayMarks, now: Wall): Mark {
  if (r.skipped) return "skipped"
  if (outcome(r, d.entries.filter((e) => e.source !== "aw")) === "done") return "done"
  return d.date === now.ymd && toMin(r.end) > now.min ? "pending" : "no"
}

/** The day's lever blocks as a lever day, or null when none count (none planned, all skipped, or all still to come). */
export function leverDay(d: DayMarks, now: Wall): LeverDay | null {
  const items: { name: string; result: Result }[] = []
  for (const r of d.rows) {
    if (r.kind !== "lever") continue
    const m = mark(r, d, now)
    if (m === "done" || m === "no") items.push({ name: r.title, result: m === "done" ? "Done" : "No" })
  }
  return items.length ? { date: d.date, score: scoreItems(items), items } : null
}

/** The blocks that are this habit: the same card, or a habit block with the same name. */
const blocksOf = (h: Habit, rows: Row[]) =>
  rows.filter((r) => (h.card !== undefined && r.card === h.card) || (r.kind === "habit" && r.title.trim().toLowerCase() === h.name.trim().toLowerCase()))

/** A habit's day from its blocks: Done if any is done, skipped if all were skipped, else No; null when not planned or still to come. */
export function habitMark(h: Habit, d: DayMarks, now: Wall): Result | "skipped" | null {
  const marks = blocksOf(h, d.rows).map((r) => mark(r, d, now))
  if (!marks.length) return null
  if (marks.includes("done")) return "Done"
  if (marks.every((m) => m === "skipped")) return "skipped"
  return marks.includes("no") ? "No" : null
}

/**
 * The streaks with every day's plan filled in where nothing was logged by hand. Shown and scored,
 * never saved: streaks.json keeps only closes and habit logs. A day where everything counted
 * was skipped is excused: it leaves p where it was.
 */
export function withPlans(s: Streaks, days: DayMarks[], now: Wall): Streaks {
  const closed = new Set(s.levers.days.map((d) => d.date))
  const leverDays = s.levers.days.slice()
  const excused: string[] = []
  for (const d of days) {
    if (closed.has(d.date)) continue
    const l = leverDay(d, now)
    if (l) leverDays.push(l)
    else if (d.rows.some((r) => r.skipped && (r.kind === "lever" || r.kind === "habit"))) excused.push(d.date)
  }
  leverDays.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const habits = s.habits.map((h): Habit => {
    const logged = new Set(h.days.map((x) => x.date))
    const out = h.days.slice()
    const skips: string[] = []
    for (const d of days) {
      if (logged.has(d.date)) continue
      const m = habitMark(h, d, now)
      if (m === "skipped") skips.push(d.date)
      else if (m) out.push({ date: d.date, result: m })
    }
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    return { name: h.name, card: h.card, days: out, skips }
  })
  return { levers: { days: leverDays }, habits, excused }
}

/**
 * The streaks as shown and scored: streaks.json plus every day's plan from the start to today.
 * A day without a plan file reads its blocks from the calendar (`events`), as the dashboard shows it.
 */
export function scored(dir: string, streaks: Streaks, now: Wall, events: CalEvent[]): Streaks {
  const days: DayMarks[] = []
  for (let d = gameStart(streaks, now.ymd); d <= now.ymd; d = addDays(d, 1)) {
    const rows = loadPlan(dir, d, events).plan.rows
    if (!rows.length) continue
    let entries: Actual[] = []
    try {
      entries = readActual(dir, d).entries
    } catch {
      // A broken actual file scores as nothing written; usman check reports it.
    }
    days.push({ date: d, rows, entries })
  }
  return withPlans(streaks, days, now)
}
