// The score comes from the plan: lever blocks marked done, skips left out, a close still wins.
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestApp } from "tui"
import { TEST_CONFIG, fetched, must } from "./setup.ts"
import { compound, dayScore } from "../src/compound.ts"
import { habitStats, makeClock, rowOf, type Row, type Streaks } from "../src/model.ts"
import { type DayMarks, leverDay, withPlans } from "../src/score.ts"
import { type Actual, readPlan } from "../src/store.ts"
import { createUsman } from "../src/view.ts"

const NOON = makeClock("2026-12-09T12:00")()
const block = (start: string, end: string, title: string, kind: Row["kind"], more: Partial<Row> = {}): Row => rowOf({ start, end, title, kind }, more)
const did = (start: string, end: string, title: string, source: Actual["source"] = "you"): Actual => ({ start, end, title, source })
const empty = (): Streaks => ({ levers: { days: [] }, habits: [] })
const day = (date: string, rows: Row[], entries: Actual[] = []): DayMarks => ({ date, rows, entries })

test("a lever day is its lever blocks marked done, out of those that count", () => {
  const rows = [block("09:00", "10:00", "Report", "lever"), block("10:00", "11:00", "Study", "lever"), block("10:00", "11:00", "Gym", "fixed")]
  assert.equal(leverDay(day("2026-12-08", rows), NOON)?.score, 0, "nothing marked: 0")
  assert.equal(leverDay(day("2026-12-08", rows, [did("09:00", "10:00", "Report")]), NOON)?.score, 0.5)
  assert.equal(leverDay(day("2026-12-08", rows, [did("09:00", "10:00", "Report", "aw")]), NOON)?.score, 0, "ActivityWatch's guess doesn't count")
  const skipped = [rows[0], rowOf(rows[1], { skipped: true }), rows[2]]
  assert.equal(leverDay(day("2026-12-08", skipped, [did("09:00", "10:00", "Report")]), NOON)?.score, 1, "a skipped lever is left out")
})

test("today, a lever not over yet and not done doesn't count yet; marked done ahead it does", () => {
  const rows = [block("09:00", "10:00", "Report", "lever"), block("13:00", "14:00", "Study", "lever")]
  assert.deepEqual(leverDay(day("2026-12-09", rows), NOON)?.items.map((i) => i.name), ["Report"])
  assert.equal(leverDay(day("2026-12-09", rows, [did("13:00", "14:00", "Study")]), NOON)?.score, 0.5, "Study marked done (d) ahead, Report not")
  assert.equal(leverDay(day("2026-12-09", [rows[1]]), NOON), null, "nothing over yet: no score")
})

test("a close or a habit log still wins over the plan", () => {
  const s: Streaks = { levers: { days: [{ date: "2026-12-08", score: 0.5, items: [{ name: "Report", result: "Partly" }] }] }, habits: [] }
  const shown = withPlans(s, [day("2026-12-08", [block("09:00", "10:00", "Report", "lever")])], NOON)
  assert.equal(shown.levers.days.length, 1)
  assert.equal(shown.levers.days[0].score, 0.5)
})

test("a habit is Done when a block with its card or name is done; skipping it keeps the streak", () => {
  const s: Streaks = { levers: { days: [] }, habits: [{ name: "Writing", card: 50, days: [] }] }
  const writing = (date: string, more: Partial<Row> = {}) => day(date, [block("07:00", "07:30", "Morning pages", "habit", { card: 50, ...more })], [])
  const days = [
    { ...writing("2026-12-06"), entries: [did("07:00", "07:30", "Morning pages")] },
    writing("2026-12-07", { skipped: true }),
    { ...writing("2026-12-08"), entries: [did("07:00", "07:30", "Morning pages")] },
  ]
  const shown = withPlans(s, days, NOON)
  assert.deepEqual(shown.habits[0].days.map((d) => `${d.date} ${d.result}`), ["2026-12-06 Done", "2026-12-08 Done"])
  const st = habitStats(shown.habits[0], "2026-12-09", 7)
  assert.equal(st.current, 2, "Dec 7 was skipped: the run goes on")
  assert.equal(st.best, 2)
})

test("done late or early still counts: what you wrote by the block's name, at any time that day", () => {
  const s: Streaks = { levers: { days: [] }, habits: [{ name: "My Why", days: [] }] }
  const rows = [block("12:50", "13:05", "My Why", "habit"), block("09:00", "10:00", "Report", "lever")]
  const late = withPlans(s, [day("2026-12-08", rows, [did("13:40", "13:53", "My why"), did("15:00", "15:30", "Weekly report")])], NOON)
  assert.deepEqual(late.habits[0].days.map((d) => `${d.date} ${d.result}`), ["2026-12-08 Done"], "My Why logged 35 minutes after its block")
  assert.equal(late.levers.days[0].score, 1, "the report written up in the afternoon")
  const guess = withPlans(s, [day("2026-12-08", rows, [did("13:40", "13:53", "My Why", "aw")])], NOON)
  assert.deepEqual(guess.habits[0].days.map((d) => d.result), ["No"], "an ActivityWatch guess at another time doesn't count")
  const word = withPlans(s, [day("2026-12-08", rows, [did("15:00", "15:30", "Report card for Sam's school")])], NOON)
  assert.equal(word.levers.days[0].score, 1, "the name is in the entry's title")
  const other = withPlans(s, [day("2026-12-08", rows, [did("15:00", "15:30", "Why we read")])], NOON)
  assert.deepEqual(other.habits[0].days.map((d) => d.result), ["No"], "sharing one word at another time isn't the same thing")
})

test("a day where everything was skipped leaves p where it was; a day with nothing planned is missed", () => {
  const skippedDay = day("2026-12-08", [block("09:00", "10:00", "Run", "lever", { skipped: true })])
  const shown = withPlans(empty(), [skippedDay], NOON)
  assert.deepEqual(dayScore(shown, "2026-12-08"), { s: 0.5, missed: false })
  assert.deepEqual(dayScore(shown, "2026-12-07"), { s: 0, missed: true })
  // The test person starts on Dec 8 at p = 1.
  const pts = compound(shown, "2026-12-08")
  assert.deepEqual(pts.map((q) => [q.date, q.p]), [["2026-12-08", 1]], "the skipped day doesn't move p")
})

test("dashboard: d on a lever raises today's score at once; x skips a block and leaves it out", () => {
  const dir = mkdtempSync(join(tmpdir(), "usman-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), dir, { recursive: true })
  const usman = createUsman({ dataDir: dir, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  // Six levers today, two of them over by 13:30. All six count, so nothing is 100% while some are ahead.
  must(app.find("levers 0%, 6 left"), "all six before")
  app.press("up") // Calculus → Usman project
  app.press("d")
  must(app.find("levers 17%, 5 left"), "1 of 6 after d")
  app.press("up") // → Lunch
  app.press("up") // → Library Job: weekly report
  app.press("x")
  app.press("enter") // no reason
  must(app.find("levers 20%, 4 left"), "1 of 5 after x on the report")
  const report = must(readPlan(dir, "2026-12-09")?.rows.find((r) => r.title === "Library Job: weekly report"), "the report block")
  assert.equal(report.skipped, true)
  app.press("x")
  must(app.find("levers 17%, 5 left"), "x again counts it again")
})
