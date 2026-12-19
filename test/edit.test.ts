// Changing a block's time: the parser, moved calendar blocks through sync, the CLI, and the dashboard's time field.
// Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { TEST_CONFIG, fetched, heyEvent, must } from "./setup.ts"
import { runCli } from "../src/cli.ts"
import { by } from "../src/log.ts"
import { makeClock, parseTimeEdit, type Row } from "../src/model.ts"
import { checkPlan, readPlan, syncPlan, writePlan } from "../src/store.ts"
import { createUsman } from "../src/view.ts"

const DATA = join(import.meta.dirname, "..", "examples", "data")

function dir() {
  const d = mkdtempSync(join(tmpdir(), "usman-edit-"))
  cpSync(DATA, d, { recursive: true })
  return d
}

function cli(dataDir: string, line: string[]) {
  let out = ""
  const code = runCli([...line, "--json"], { dataDir, clock: makeClock("2026-12-09T13:30"), out: (s) => (out += s), err: () => {}, stdin: () => "" })
  return { code, json: JSON.parse(out) }
}

const row = (start: string, end: string, title: string, extra: Partial<Row> = {}): Row => ({ start, end, title, kind: "fixed", cal: undefined, lever: undefined, card: undefined, actual: undefined, event: undefined, ...extra })

test("time field: a span, a start, a length, or a shift", () => {
  const p = (s: string) => parseTimeEdit(s, "15:00", "16:30")
  assert.deepEqual(p("15:30-17:00"), { start: "15:30", end: "17:00" })
  assert.deepEqual(p(" 9:15 - 10:00 "), { start: "09:15", end: "10:00" })
  assert.deepEqual(p("15:30"), { start: "15:30", end: "17:00" }, "a start keeps the length")
  assert.deepEqual(p("1530"), { start: "15:30", end: "17:00" })
  assert.deepEqual(p("45m"), { start: "15:00", end: "15:45" })
  assert.deepEqual(p("1h"), { start: "15:00", end: "16:00" })
  assert.deepEqual(p("1h30"), { start: "15:00", end: "16:30" })
  assert.deepEqual(p("90"), { start: "15:00", end: "16:30" }, "a bare number is minutes")
  assert.deepEqual(p("+15"), { start: "15:15", end: "16:45" })
  assert.deepEqual(p("-30"), { start: "14:30", end: "16:00" })
  assert.deepEqual(p("+1h"), { start: "16:00", end: "17:30" })
  assert.equal(typeof p("17:00-16:00"), "string", "end before start")
  assert.equal(typeof p("23:30"), "string", "runs past midnight")
  assert.equal(typeof p("25:00"), "string")
  assert.equal(typeof p("soon"), "string")
})

test("sync keeps a moved calendar block's time until the calendar has it, then hands it back", () => {
  const file = checkPlan({ date: "2026-12-09", rows: [row("12:05", "12:40", "Lunch", { event: "hey:2", moved: true })] }, "2026-12-09")
  // HEY still has Lunch at 12:00-12:30 (UTC-5): the moved time stays, the calendar's title still wins.
  const a = syncPlan(file, [heyEvent(2, "Lunch with Sam", "17:00", "17:30")], "2026-12-09")
  assert.equal(a.plan.rows[0].start, "12:05")
  assert.equal(a.plan.rows[0].end, "12:40")
  assert.equal(a.plan.rows[0].title, "Lunch with Sam")
  assert.equal(a.plan.rows[0].moved, true)
  // The agent moved it in the calendar too: the mark goes, and the calendar owns the time again.
  const b = syncPlan(a.plan, [heyEvent(2, "Lunch with Sam", "17:05", "17:40")], "2026-12-09")
  assert.equal(b.plan.rows[0].start, "12:05")
  assert.equal(b.plan.rows[0].moved, undefined)
  const c = syncPlan(b.plan, [heyEvent(2, "Lunch with Sam", "18:00", "18:30")], "2026-12-09")
  assert.equal(c.plan.rows[0].start, "13:00", "after that, a calendar move moves it")
})

test("plan edit: a new time on a calendar block marks it moved; --clear moved hands it back", () => {
  const d = dir()
  const p = readPlan(d, "2026-12-09")!
  const i = p.rows.findIndex((r) => r.title === "Biology Lecture")
  p.rows[i] = { ...p.rows[i], event: "hey:7" }
  writePlan(d, p, by("you"))
  const e = cli(d, ["plan", "edit", "2026-12-09", "10:00", "--start", "10:15", "--end", "11:05"])
  assert.equal(e.code, 0)
  const moved = readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Biology Lecture")!
  assert.equal(moved.start, "10:15")
  assert.equal(moved.moved, true)
  const day = cli(d, ["day", "2026-12-09"])
  assert.equal(day.json.rows.find((r: Row) => r.title === "Biology Lecture").moved, true, "agents see it in usman day")
  // A block only in the plan has no calendar to differ from.
  cli(d, ["plan", "edit", "2026-12-09", "11:00", "--end", "12:15"])
  assert.equal(readPlan(d, "2026-12-09")!.rows.find((r) => r.start === "11:00")!.moved, undefined)
  assert.equal(cli(d, ["plan", "edit", "2026-12-09", "10:15", "--clear", "moved"]).code, 0)
  assert.equal(readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Biology Lecture")!.moved, undefined)
})

test("dashboard: e opens the time field, Enter saves, Esc cancels; a double-click opens it too", () => {
  const d = dir()
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  const biology = () => readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Biology Lecture")!
  // Select Biology Lecture (10:00) with the arrows, from Calculus (13:20, current).
  for (let k = 0; k < 6 && !app.find("Time for"); k++) {
    app.press("up")
    app.press("e")
    if (app.find("Time for Biology")) break
    app.press("escape")
  }
  assert.ok(app.find("Time for Biology Lecture: 10:00-10:50"), "the field starts with the block's time")
  for (let k = 0; k < 11; k++) app.press("backspace")
  app.type("+30")
  app.press("enter")
  assert.equal(biology().start, "10:30")
  assert.equal(biology().end, "11:20")
  assert.ok(!app.find("Time for"), "the field closes")
  // Esc leaves it as it was.
  app.press("e")
  app.type("45m")
  app.press("escape")
  assert.equal(biology().end, "11:20")
  // A bad time says why and keeps the field open.
  app.press("e")
  for (let k = 0; k < 11; k++) app.press("backspace")
  app.type("12:00-11:00")
  app.press("enter")
  assert.ok(app.find("The end has to come after the start."))
  app.press("escape")
  // Double-click a block's first row.
  app.screen()
  const at = must(app.find("14:30 Stat"), "the 14:30 block")
  const click = { name: "mouse" as const, text: "", mouse: { action: "press" as const, button: "left" as const, x: at.x + 2, y: at.y } }
  usman.keys(click as never)
  usman.keys(click as never)
  assert.equal(must(usman.state.edit, "a double-click opens the field").text.split("-")[0], "14:30")
})
