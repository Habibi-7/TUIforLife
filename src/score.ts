// What the plan says about a day's score, so nothing has to be logged at night: a day's lever score
// is its lever blocks that got done out of those not skipped, and a habit is Done on a day when a
// block for it (same card, or a habit block of the same name) got done. src/happened.ts decides
// what got done. A close or habit log in an older streaks.json still wins for its day.
import { type AwDay, awStretches } from "./aw.ts"
import { gameStart } from "./compound.ts"
import { type DayMarks, judge, learn, type Trust, type Verdict } from "./happened.ts"
import { addDays, type CalEvent, type Habit, type LeverDay, nameOf, type Result, type Row, type Streaks, type Wall } from "./model.ts"
import { type Actual, loadPlan, readActual, readRules, readSeen, scoreItems, writeSeen } from "./store.ts"
export type { DayMarks } from "./happened.ts"

/** The day's lever blocks as a lever day, or null when none count (none planned, all skipped, or all still to come). */
export function leverDay(d: DayMarks, now: Wall, verdicts: Verdict[] = judge(d, now)): LeverDay | null {
  const items: { name: string; result: Result }[] = []
  d.rows.forEach((r, i) => {
    const v = verdicts[i].state
    if (r.kind === "lever" && v !== "skipped" && v !== "ahead") items.push({ name: r.title, result: v === "done" ? "Done" : "No" })
  })
  return items.length ? { date: d.date, score: scoreItems(items), items } : null
}

/** Today's levers as they stand: every one that isn't skipped, those still ahead too. */
interface LeversNow {
  day: LeverDay
  /** Not done yet, and nobody said they won't be. */
  left: number
}
function leversNow(d: DayMarks, verdicts: Verdict[]): LeversNow | null {
  const items: { name: string; result: Result }[] = []
  let left = 0
  d.rows.forEach((r, i) => {
    const v = verdicts[i].state
    if (r.kind !== "lever" || v === "skipped") return
    items.push({ name: r.title, result: v === "done" ? "Done" : "No" })
    if (v === "ahead" || v === "ask") left++
  })
  return items.length ? { day: { date: d.date, score: scoreItems(items), items }, left } : null
}

/** Whether a block is this habit: the same card, or a habit block with the same name. */
export const isHabit = (h: Habit, r: Row) => (h.card !== undefined && r.card === h.card) || (r.kind === "habit" && nameOf(r.title) === nameOf(h.name))

/** A habit's day from its blocks: Done if any is done, skipped if all were skipped, else No; null when not planned or still to come. */
function habitMark(h: Habit, d: DayMarks, now: Wall, verdicts: Verdict[] = judge(d, now)): Result | "skipped" | null {
  const marks = verdicts.filter((_v, i) => isHabit(h, d.rows[i])).map((v) => v.state)
  if (!marks.length) return null
  if (marks.includes("done")) return "Done"
  if (marks.every((m) => m === "skipped")) return "skipped"
  // Today isn't over: a block you haven't answered for doesn't break the streak yet.
  return marks.includes("missed") || (marks.includes("ask") && d.date < now.ymd) ? "No" : null
}

/**
 * The streaks with every day's plan filled in where nothing was logged by hand. Shown and scored,
 * never saved: streaks.json keeps only closes and habit logs. A day where everything counted
 * was skipped is excused: it leaves p where it was.
 */
export function withPlans(s: Streaks, days: DayMarks[], now: Wall): Streaks {
  return fill(s, days, judgeAll(days, now, new Map()), now)
}
/** Every day's verdicts, oldest first, each knowing the answers given before it. */
function judgeAll(days: DayMarks[], now: Wall, trust: Trust): Verdict[][] {
  return days.map((d) => {
    const v = judge(d, now, trust)
    learn(d, v, trust)
    return v
  })
}
function fill(s: Streaks, days: DayMarks[], verdicts: Verdict[][], now: Wall): Streaks {
  const closed = new Set(s.levers.days.map((d) => d.date))
  const leverDays = s.levers.days.slice()
  const excused: string[] = []
  days.forEach((d, i) => {
    if (closed.has(d.date)) return
    const l = leverDay(d, now, verdicts[i])
    if (l) leverDays.push(l)
    else if (d.rows.some((r) => r.skipped && (r.kind === "lever" || r.kind === "habit"))) excused.push(d.date)
  })
  leverDays.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const habits = s.habits.map((h): Habit => {
    const logged = new Set(h.days.map((x) => x.date))
    const out = h.days.slice()
    const skips: string[] = []
    days.forEach((d, i) => {
      if (logged.has(d.date)) return
      const m = habitMark(h, d, now, verdicts[i])
      if (m === "skipped") skips.push(d.date)
      else if (m) out.push({ date: d.date, result: m })
    })
    out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    return { name: h.name, card: h.card, days: out, skips }
  })
  return { levers: { days: leverDays }, habits, excused }
}

/** What one day holds, from its files. A day without a plan file reads its blocks from the calendar (`events`). */
function dayMarks(dir: string, ymd: string, events: CalEvent[]): DayMarks {
  let entries: Actual[] = []
  try {
    entries = readActual(dir, ymd).entries
  } catch {
    // A broken actual file scores as nothing written; usman doctor reports it.
  }
  return { date: ymd, rows: loadPlan(dir, ymd, events).plan.rows, entries, seen: readSeen(dir, ymd) }
}

/** Turns a day of ActivityWatch into saved stretches tied to the day's blocks. An empty answer (it wasn't running) never replaces what was saved. */
export function saveSeen(dir: string, ymd: string, aw: AwDay, now: Wall, events: CalEvent[]): void {
  if (!aw.win.length || ymd > now.ymd) return
  const entries = awStretches(aw, ymd, readRules(dir), loadPlan(dir, ymd, events).plan.rows)
  writeSeen(dir, { date: ymd, until: ymd < now.ymd ? 1440 : now.min, entries })
}

export interface History {
  /** streaks.json with every day's plan scored in, from the start to today. */
  streaks: Streaks
  /** Each scored day with its verdicts, oldest first. */
  days: { marks: DayMarks; verdicts: Verdict[] }[]
  trust: Trust
  /** Null when today has no levers, or was closed by hand in an older version. */
  today: LeversNow | null
}
/** Everything the dashboard and the CLI show about what got done. */
export function history(dir: string, streaks: Streaks, now: Wall, events: CalEvent[]): History {
  const days: DayMarks[] = []
  for (let d = gameStart(streaks, now.ymd); d <= now.ymd; d = addDays(d, 1)) {
    const marks = dayMarks(dir, d, events)
    if (marks.rows.length) days.push(marks)
  }
  const trust: Trust = new Map()
  const verdicts = judgeAll(days, now, trust)
  const at = streaks.levers.days.some((d) => d.date === now.ymd) ? -1 : days.findIndex((d) => d.date === now.ymd)
  return { streaks: fill(streaks, days, verdicts, now), days: days.map((marks, i) => ({ marks, verdicts: verdicts[i] })), trust, today: at >= 0 ? leversNow(days[at], verdicts[at]) : null }
}
/** One day's verdicts: from the history when it's in there, else judged with what the history taught. */
export function verdictsOf(h: History, dir: string, ymd: string, now: Wall, events: CalEvent[]): Verdict[] {
  const hit = h.days.find((d) => d.marks.date === ymd)
  return hit ? hit.verdicts : judge(dayMarks(dir, ymd, events), now, h.trust)
}
