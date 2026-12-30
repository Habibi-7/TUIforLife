// Using it by hand and knowing by itself: adding, changing, removing and logging from the
// screen, undo, marking any day, and what counts as proof that a block happened.
import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestApp } from "tui"
import { TEST_CONFIG, fetched, heyEvent, must } from "./setup.ts"
import { runCli } from "../src/cli.ts"
import { AWAY, blockOf, judge, learn, type Trust } from "../src/happened.ts"
import { makeClock, rowOf, type Row } from "../src/model.ts"
import { by } from "../src/log.ts"
import { type Actual, newPlan, planOf, readActual, readPlan, type SeenFile, syncPlanFile, writePlan, writeSeen } from "../src/store.ts"
import { createUsman } from "../src/view.ts"

const DAY = "2026-12-09"
function open(clock = `${DAY}T13:30`) {
  const d = mkdtempSync(join(tmpdir(), "usman-hands-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  const usman = createUsman({ dataDir: d, clock: makeClock(clock), config: TEST_CONFIG, fetchEvents: async () => fetched(), open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  return { d, usman, app, row: (title: string) => readPlan(d, DAY)!.rows.find((r) => r.title === title) }
}
function cli(d: string, line: string[]) {
  let out = ""
  const code = runCli([...line, "--json"], { dataDir: d, clock: makeClock(`${DAY}T13:30`), out: (s) => (out += s), err: () => {}, stdin: () => "" })
  return { code, json: JSON.parse(out) }
}

test("n adds a block by hand; u takes it back", () => {
  const { app, row } = open()
  app.press("n")
  assert.ok(app.find("New block"))
  app.type("Call home")
  app.press("tab")
  app.type("16:00-16:30")
  app.press("enter")
  assert.deepEqual([row("Call home")?.start, row("Call home")?.end], ["16:00", "16:30"])
  assert.ok(app.find("Call home  16:00-16:30"), "it's selected")
  app.press("u")
  assert.equal(row("Call home"), undefined)
})

test("a time is changed part by part: arrows step, digits overwrite, the rest stays", () => {
  const { d, app, usman } = open()
  const when = () => must(usman.state.form, "the form").fields[1].text
  const press = (...keys: string[]) => keys.forEach((k) => app.press(k))
  app.press("up") // Usman project, 12:45-13:20
  app.press("l")
  assert.equal(when(), "12:45-13:20")
  press("right")
  app.type("50")
  assert.equal(when(), "12:50-13:20", "only the start's minutes")
  app.type("14")
  assert.equal(when(), "12:50-14:20", "typing goes on to the end's hour")
  press("up")
  assert.equal(when(), "12:50-14:25", "then its minutes, 5 at a time")
  press("left", "down")
  assert.equal(when(), "12:50-13:25", "the hour")
  press("down")
  assert.equal(when(), "12:50-13:25", "the end can't go before the start")
  press("home", "up", "up")
  assert.equal(when(), "14:50-15:25", "a start past the end pushes it, keeping the length")
  press("down", "down")
  assert.equal(when(), "12:50-13:25", "and back")
  press("end")
  app.type("n")
  assert.equal(when(), "12:50-13:30", "n is now")
  press("tab", "tab", "tab", "tab")
  app.type("9:05-10:15")
  assert.equal(when().slice(6), "10:15", "a whole time can still be typed")
  app.press("escape")
  // A new block's end follows its start until the end is set.
  app.press("n")
  app.type("Call home")
  app.press("tab")
  app.type("17:00")
  assert.equal(when(), "17:00-17:30")
  press("right", "up")
  assert.equal(when(), "17:00-17:35")
  press("home", "down")
  assert.equal(when(), "16:00-17:35")
  app.press("escape")
  app.press("l")
  app.type("45m")
  assert.equal(when(), "45m", "lengths and shifts still work")
  app.press("enter")
  assert.equal(readActual(d, DAY).entries.length, 1)
})

test("a lever is red wherever it came from; a habit is bright blue", () => {
  const { app } = open()
  const color = () => {
    const at = must(app.find("Call home"), "the block")
    return app.cell(at.x, at.y).fg
  }
  app.press("n")
  app.type("Call home")
  app.press("enter")
  assert.equal(color(), "#ff8a95")
  app.press("space")
  app.press("2")
  assert.equal(color(), "#9aa5ff")
})

test("one key each: move, resize, delete, and the kind from the menu, and undo in order", () => {
  const { app, row } = open()
  const t = "Calculus exam prep"
  app.press(".")
  assert.deepEqual([row(t)!.start, row(t)!.end], ["13:35", "14:35"])
  app.press("=")
  assert.equal(row(t)!.end, "14:50")
  app.press("space")
  app.press("2")
  assert.equal(row(t)!.kind, "habit")
  app.press("D")
  assert.equal(row(t), undefined)
  for (let k = 0; k < 4; k++) app.press("u")
  assert.deepEqual([row(t)!.start, row(t)!.end, row(t)!.kind], ["13:20", "14:20", "lever"])
})

test("l logs the real time of a block, whatever it was called; logging again corrects it", () => {
  const { d, app, row } = open()
  app.press("up")
  assert.ok(app.find("Usman project  12:45-13:20"))
  for (const time of ["09:00-09:40", "09:10-09:50"]) {
    app.press("l")
    app.type(time)
    app.press("enter")
  }
  const mine = readActual(d, DAY).entries
  assert.deepEqual(mine.map((e) => [e.start, e.end, e.block]), [["09:10", "09:50", row("Usman project")!.id]])
  const seen = cli(d, ["day"]).json.rows.find((r: Row) => r.title === "Usman project")
  assert.deepEqual([seen.outcome, seen.happened[0].start], ["done", "09:10"], "the plan keeps 12:45, the log says when")
})

/** Windows that name the Report block for 40 of its 60 minutes: the computer saw it happen. */
const sawReport = (date: string): SeenFile => ({ date, until: 1440, entries: [{ start: "10:00", end: "10:40", title: "Report", source: "aw", block: "b_report" }] })

test("d on an earlier day: done, not done, done again, whoever said so before, on every page; u takes each back", () => {
  const TUE = "2026-12-08"
  for (const keys of [[], ["V"], ["tab"], ["W"]]) {
    for (const seen of [false, true]) {
      const { d, app } = open()
      writePlan(d, planOf(newPlan(TUE), { rows: [rowOf({ start: "10:00", end: "11:00", title: "Report", kind: "lever" }, { id: "b_report" })] }), by("you"))
      if (seen) writeSeen(d, sawReport(TUE))
      const outcome = () => cli(d, ["day", TUE]).json.rows[0].outcome
      const where = `${keys.join("") || "day"}, ${seen ? "seen by the computer" : "nobody said"}`
      if (keys[0] === "W") {
        app.press("W")
        app.press("left")
      } else {
        app.press("left")
        for (const k of keys) app.press(k)
      }
      const first = seen ? "done" : "ask"
      assert.equal(outcome(), first, where)
      const after = seen ? ["missed", "done", "missed"] : ["done", "missed", "done"]
      for (const [i, want] of after.entries()) {
        app.press("d")
        assert.equal(outcome(), want, `${where}: press ${i + 1}`)
      }
      for (const want of [after[1], after[0], first]) {
        app.press("u")
        assert.equal(outcome(), want, `${where}: undone`)
      }
    }
  }
})

test("nobody is asked about a past block: no sign, no line about it", () => {
  const { app } = open()
  const screen = app.screen().join("\n")
  assert.ok(!screen.includes("confirm") && !screen.includes("? Usman project"))
})

test("why: on a new block, on a log, and asked for after a skip", () => {
  const { d, app, row } = open()
  const say = (...parts: string[]) => {
    for (const p of parts) p === "tab" || p === "enter" ? app.press(p) : app.type(p)
  }
  app.press("n")
  say("Call home", "tab", "16:00-16:30", "tab", "tab", "Mum's birthday", "enter")
  assert.equal(row("Call home")?.why, "Mum's birthday")
  assert.ok(app.find("“Mum's birthday”"), "it shows with the block")
  // x skips at once, then asks; what it was planned for isn't why it was skipped.
  app.press("x")
  assert.ok(app.find("Why was it skipped? Call home"))
  assert.equal(row("Call home")?.skipped, true, "saved before you answer")
  say("No signal", "enter")
  assert.deepEqual([row("Call home")?.skipped, row("Call home")?.why], [true, "No signal"])
  app.press("u")
  assert.deepEqual([row("Call home")?.skipped, row("Call home")?.why], [undefined, "Mum's birthday"], "one u takes back the skip and its reason")
  // Enter on an empty line leaves it out.
  app.press("x")
  app.press("enter")
  assert.deepEqual([row("Call home")?.skipped, row("Call home")?.why, app.find("Why was it")], [true, undefined, null])
  // Not done says so at once; w says why.
  const select = (what: string) => {
    for (let k = 0; k < 20; k++) app.press("up")
    for (let k = 0; k < 20 && !app.find(what); k++) app.press("down")
    assert.ok(app.find(what), what)
  }
  select("Library Job: weekly report  11:00-12:00")
  app.press("d")
  app.press("d")
  app.press("w")
  assert.ok(app.find("Why didn't it happen?"))
  say("Too tired", "enter")
  select("Usman project  12:45-13:20")
  app.press("d")
  const rows = cli(d, ["day"]).json.rows
  assert.deepEqual(rows.filter((r: Row) => r.missed).map((r: Row) => r.why), ["Too tired"])
  // A log keeps its own reason; w changes it later.
  const done = rows.find((r: { kind: string; outcome: string }) => r.kind === "lever" && r.outcome === "done")
  for (let k = 0; k < 20 && !app.find(` ${done.title}  ${done.start}-`); k++) app.press("up")
  app.press("l")
  say("tab", "tab", "Easier in the morning", "enter")
  assert.equal(readActual(d, DAY).entries[0].why, "Easier in the morning")
  app.press("w")
  say("Coffee", "enter")
  assert.equal(readActual(d, DAY).entries[0].why, "Coffee")
  assert.equal(cli(d, ["log"]).json.events.at(-1).why, "Coffee", "the change log has it too")
})

test("why from the command line stays with the block and the log", () => {
  const { d } = open()
  assert.equal(cli(d, ["add", "Run", "16:00-16:40", "--why", "Restless"]).json.plan.rows.find((r: Row) => r.title === "Run").why, "Restless")
  cli(d, ["edit", "Run", "17:00-17:40"])
  assert.equal(readPlan(d, DAY)!.rows.find((r) => r.title === "Run")!.why, "Restless", "a move keeps it")
  cli(d, ["edit", "Run", "--skip"])
  assert.equal(readPlan(d, DAY)!.rows.find((r) => r.title === "Run")!.why, undefined, "a skip without a reason has none")
  cli(d, ["did", "11:00-11:30", "Helped a friend", "--for", "none", "--why", "She moved house"])
  assert.equal(cli(d, ["day"]).json.unplanned[0].why, "She moved house")
})

test("a log stays with its block through a rename and a move", () => {
  const { d } = open()
  assert.equal(cli(d, ["did", "Usman project", "09:00-09:30"]).code, 0)
  assert.equal(cli(d, ["edit", "Usman project", "13:00-13:20", "--title", "Dashboard"]).code, 0)
  const r = cli(d, ["day"]).json.rows.find((x: Row) => x.title === "Dashboard")
  assert.deepEqual([r.outcome, r.happened.length], ["done", 1])
  // --missed overrules it.
  assert.equal(cli(d, ["edit", "Dashboard", "--missed"]).code, 0)
  assert.equal(cli(d, ["day"]).json.rows.find((x: Row) => x.title === "Dashboard").outcome, "missed")
})

test("two blocks of one name: a log answers only for the nearest", () => {
  const rows = [rowOf({ start: "09:00", end: "10:00", title: "Report", kind: "lever" }), rowOf({ start: "18:00", end: "19:00", title: "Report", kind: "lever" })]
  assert.equal(blockOf({ start: "17:30", end: "18:10", title: "Report", source: "you" }, rows), 1)
  assert.equal(blockOf({ start: "09:00", end: "10:00", title: "Report", source: "you", block: "none" }, rows), -1, "said to be unplanned")
})

// A day where the computer was on until 17:00 and again from 18:00.
const saw = (more: Actual[] = []): SeenFile => ({ date: DAY, until: 1440, entries: [{ start: "16:00", end: "17:00", title: "Mail", source: "aw" }, ...more, { start: "18:00", end: "19:00", title: "Mail", source: "aw" }] })
const LATE = makeClock("2026-12-10T09:00")()

test("the computer settles a block only when it saw at least half of it", () => {
  const rows = [rowOf({ start: "17:00", end: "18:00", title: "Report", kind: "lever" })]
  const at = (end: string) => judge({ date: DAY, rows, entries: [], seen: saw([{ start: "17:00", end, title: "Docs", source: "aw", block: "17:00 Report" }]) }, LATE)[0]
  assert.deepEqual([at("17:30").state, at("17:30").how], ["done", "seen"])
  assert.equal(at("17:20").state, "ask", "too little is a question, not a no")
})

test("after three yeses in the same place a block is assumed done; one no brings the question back", () => {
  const rows = [rowOf({ start: "17:00", end: "18:00", title: "Run", kind: "habit" })]
  const trust: Trust = new Map()
  const day = { date: DAY, rows, entries: [] as Actual[], seen: saw() }
  const yes = { ...day, entries: [{ start: "17:00", end: "18:00", title: "Run", source: "you" as const }] }
  for (let k = 0; k < 3; k++) {
    assert.equal(judge(day, LATE, trust)[0].state, "ask")
    learn(yes, judge(yes, LATE, trust), trust)
  }
  const v = judge(day, LATE, trust)[0]
  assert.deepEqual([v.state, v.how, v.place], ["done", "usual", AWAY])
  const no = { ...day, rows: [rowOf(rows[0], { missed: true })] }
  learn(no, judge(no, LATE, trust), trust)
  assert.equal(judge(day, LATE, trust)[0].state, "ask")
})

test("a calendar block taken off the day stays off; a renamed one keeps its name", () => {
  const events = [heyEvent(1, "Standup", "14:00", "14:30"), heyEvent(2, "Lunch", "17:00", "17:30")]
  const { d } = open()
  syncPlanFile(d, DAY, events)
  assert.equal(cli(d, ["rm", "Standup"]).code, 0)
  const lunch = readPlan(d, DAY)!.rows.find((r) => r.event === "hey:2")!
  assert.equal(cli(d, ["edit", lunch.start, "--title", "Lunch with Kim"]).code, lunch.start === "12:05" ? 3 : 0)
  syncPlanFile(d, DAY, events)
  const after = readPlan(d, DAY)!
  assert.ok(!after.rows.some((r) => r.event === "hey:1"))
  assert.equal(after.rows.find((r) => r.event === "hey:2")!.title, "Lunch with Kim")
})

test("a new calendar block goes to the lane that name had before", () => {
  const { d } = open()
  assert.equal(cli(d, ["add", "Guitar", "15:55-16:20", "--lane", "habit"]).code, 0)
  const next = { ...heyEvent(9, "Guitar", "21:00", "21:30"), starts_at: "2026-12-10T21:00:00Z", ends_at: "2026-12-10T21:30:00Z" }
  syncPlanFile(d, "2026-12-10", [next], undefined, true)
  assert.equal(must(readPlan(d, "2026-12-10"), "the new day").rows[0].kind, "habit")
})

test("r asks every connector too, once at a time, and says when one fails", async () => {
  const d = mkdtempSync(join(tmpdir(), "usman-hands-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  const asked: string[] = []
  let answer: (problem: string) => void = () => {}
  const syncAll = (ymd: string) => {
    asked.push(ymd)
    return new Promise<string>((r) => (answer = r))
  }
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T13:30`), config: TEST_CONFIG, fetchEvents: async () => fetched(), syncAll, open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  const settle = () => new Promise<void>((r) => setTimeout(r, 5))
  app.press("r")
  app.press("r")
  await settle()
  app.resize(140, 45)
  assert.deepEqual(asked, [DAY], "a second r waits for the first")
  assert.ok(app.find("Refreshing…"))
  answer("")
  await settle()
  app.resize(140, 45)
  assert.ok(app.find("Synced"))
  app.press("left")
  app.press("r")
  answer("Garmin: no answer")
  await settle()
  app.resize(140, 45)
  assert.deepEqual(asked, [DAY, "2026-12-08"], "the day on the screen")
  assert.ok(app.find("Garmin: no answer"))
})
