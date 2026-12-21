// The CLI and the data store: what agents rely on. Runs commands in-process against a temp data dir.
import assert from "node:assert/strict"
import { cpSync, lstatSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { awStretches, cleanTitle, labelOf, outcome, sessionOf, siteOf, siteOfTitle } from "../src/aw.ts"
import { TEST_CONFIG, fetched, heyEvent, must } from "./setup.ts"
import { runCli } from "../src/cli.ts"
import { makeClock, type Row, rowOf } from "../src/model.ts"
import { readLog, firstPlanPath } from "../src/log.ts"
import { checkPlan, findDataDir, newPlan, planOf, planPath, readPlan, readRules, readStreaks, syncPlan, syncPlanFile } from "../src/store.ts"
import { createUsman, DONE, MISSED } from "../src/view.ts"

const DATA = join(import.meta.dirname, "..", "examples", "data")

function dir() {
  const d = mkdtempSync(join(tmpdir(), "usman-cli-"))
  cpSync(DATA, d, { recursive: true })
  return d
}

/** Runs one command; returns its exit code and parsed JSON (the command gets --json added). */
function cli(dataDir: string, line: string[], stdin = "") {
  let out = ""
  let err = ""
  const code = runCli([...line, "--json"], {
    dataDir,
    clock: makeClock("2026-12-09T13:30"),
    out: (s) => (out += s),
    err: (s) => (err += s),
    stdin: () => stdin,
  })
  return { code, json: JSON.parse(out), err }
}

test("now and day report the plan in JSON", () => {
  const d = dir()
  const now = cli(d, ["now"])
  assert.equal(now.code, 0)
  assert.equal(now.json.ok, true)
  assert.equal(now.json.current.title, "Calculus exam prep")
  assert.equal(now.json.next.start, "14:30")
  // Dec 8 closed at 67%; today at 13:30 counts its two levers already over, neither marked done.
  assert.equal(now.json.p, 0.994336)
  const day = cli(d, ["day", "2026-12-09"])
  assert.equal(day.json.rows.length, 17)
  assert.equal(day.json.rows[0].state, "past")
  assert.equal(day.json.rows.find((r: { state: string }) => r.state === "current").start, "13:20")
})

test("plan add, edit, rm keep the file valid and sorted", () => {
  const d = dir()
  assert.equal(cli(d, ["plan", "add", "today", "--start", "16:00", "--end", "16:40", "--title", "Run solo", "--kind", "habit", "--card", "53"]).code, 0)
  let plan = readPlan(d, "2026-12-09")!
  assert.equal(plan.rows.length, 18)
  assert.ok(plan.rows.every((r, i) => i === 0 || r.start >= plan.rows[i - 1].start))
  assert.equal(cli(d, ["plan", "edit", "today", "16:00", "--end", "16:50", "--clear", "card"]).code, 0)
  plan = readPlan(d, "2026-12-09")!
  const run = plan.rows.find((r) => r.title === "Run solo")!
  assert.equal(run.end, "16:50")
  assert.equal(run.card, undefined)
  assert.equal(cli(d, ["plan", "rm", "today", "16:00"]).code, 0)
  assert.equal(readPlan(d, "2026-12-09")!.rows.length, 17)
})

test("bad data is refused with exit 3 and nothing is written", () => {
  const d = dir()
  const before = readFileSync(planPath(d, "2026-12-09"), "utf8")
  const r = cli(d, ["plan", "add", "today", "--start", "4pm", "--end", "17:00", "--title", "x", "--kind", "open"])
  assert.equal(r.code, 3)
  assert.equal(r.json.ok, false)
  assert.equal(r.json.error.kind, "data")
  assert.equal(r.json.error.field, "row.start")
  const k = cli(d, ["plan", "add", "today", "--start", "16:00", "--end", "15:00", "--title", "x", "--kind", "open"])
  assert.match(k.json.error.message, /before start/)
  assert.equal(cli(d, ["plan", "add", "today", "--start", "16:00", "--end", "17:00", "--title", "x", "--kind", "nap"]).code, 3)
  assert.equal(readFileSync(planPath(d, "2026-12-09"), "utf8"), before)
})

test("usage errors exit 2; unknown commands say how to get help", () => {
  const d = dir()
  assert.equal(cli(d, ["plan", "rm", "today"]).code, 2)
  const u = cli(d, ["frobnicate"])
  assert.equal(u.code, 2)
  assert.match(u.json.error.message, /usman help/)
  assert.equal(cli(d, ["day", "next tuesday"]).code, 2)
})

test("plan copy starts tomorrow from today, and won't overwrite without --force", () => {
  const d = dir()
  const c = cli(d, ["plan", "copy", "today", "tomorrow"])
  assert.equal(c.code, 0)
  assert.equal(readPlan(d, "2026-12-10")!.rows.length, 17)
  assert.equal(cli(d, ["plan", "copy", "today", "tomorrow"]).code, 3)
  assert.equal(cli(d, ["plan", "copy", "today", "tomorrow", "--force"]).code, 0)
})

test("plan put replaces a day from JSON on stdin", () => {
  const d = dir()
  const body = JSON.stringify({ mode: "Play", rows: [{ start: "10:00", end: "11:00", title: "Hike", kind: "open" }] })
  assert.equal(cli(d, ["plan", "put", "2026-12-12"], body).code, 0)
  const p = readPlan(d, "2026-12-12")!
  assert.equal(p.mode, "Play")
  assert.equal(p.rows[0].title, "Hike")
  assert.equal(cli(d, ["plan", "put", "2026-12-12"], "{not json").code, 3)
})

test("close logs the levers and moves p; habit log updates a streak", () => {
  const d = dir()
  const c = cli(d, ["close", "today", "--item", "Calculus exam prep=Done", "--item", "Library Job=Partly"])
  assert.equal(c.code, 0)
  assert.equal(c.json.score, 0.75)
  const s = readStreaks(d)
  assert.equal(s.levers.days.find((x) => x.date === "2026-12-09")!.items.length, 2)
  assert.ok(c.json.p > 1.00438, "a 75% day moves p up")
  assert.equal(cli(d, ["habit", "log", "writing", "done"]).code, 0)
  const habits = cli(d, ["habits"])
  assert.equal(habits.json.habits.find((h: { name: string }) => h.name === "Writing").current, 3)
  assert.equal(cli(d, ["habit", "log", "Juggling", "Done"]).code, 3, "unknown habit")
  assert.equal(cli(d, ["habit", "add", "Juggling"]).code, 0)
  assert.equal(cli(d, ["habit", "rm", "Juggling"]).code, 2, "rm needs --force")
  assert.equal(cli(d, ["habit", "rm", "Juggling", "--force"]).code, 0)
})

test("ambiguous start times ask for a position", () => {
  const d = dir()
  cli(d, ["plan", "add", "today", "--start", "22:00", "--end", "22:05", "--title", "Stretch", "--kind", "habit"])
  const r = cli(d, ["plan", "rm", "today", "22:00"])
  assert.equal(r.code, 3)
  assert.match(r.json.error.message, /use #\d+ or #\d+/)
})

test("check passes on good data and names the broken file", () => {
  const d = dir()
  assert.equal(cli(d, ["check"]).code, 0)
  writeFileSync(planPath(d, "2026-12-11"), JSON.stringify({ rows: [{ start: "25:00", end: "26:00", title: "x", kind: "open" }] }))
  const r = cli(d, ["check"])
  assert.equal(r.code, 3)
  assert.match(r.json.error.message, /rows\[0\]\.start/)
})

test("schema lists every command", () => {
  const r = cli(dir(), ["schema"])
  const names = r.json.commands.map((c: { name: string }) => c.name)
  for (const n of ["now", "day", "did", "did rm", "actual", "sync", "plan add", "plan edit", "plan rm", "plan copy", "plan put", "close", "habit log", "score", "check"]) assert.ok(names.includes(n), n)
})

test("the dashboard picks up a change made through the CLI", () => {
  const d = dir()
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  assert.ok(!app.find("Run solo"))
  cli(d, ["plan", "add", "today", "--start", "16:00", "--end", "16:40", "--title", "Run solo", "--kind", "habit"])
  // Make sure the file's time differs from the first read, even on a coarse clock.
  const t = new Date(Date.now() + 5000)
  utimesSync(planPath(d, "2026-12-09"), t, t)
  app.resize(140, 45)
  assert.ok(app.find("16:00 Run solo"))
})

test("a reminder set through the CLI shows after r, even while refreshing or after a failed fetch", async () => {
  const d = dir()
  const fail = async () => {
    throw new Error("Fizzy: command not found")
  }
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: fail, open: async () => {} })
  // Under 120 columns the reminder shares the footer line with notices.
  const app = createTestApp({ columns: 100, rows: 30, view: usman.view, keys: usman.keys })
  assert.equal(cli(d, ["plan", "set", "today", "--reminder", "Do laundry"]).code, 0)
  const bump = () => {
    const t = new Date(Date.now() + 5000 + Math.random() * 1000)
    utimesSync(planPath(d, "2026-12-09"), t, t)
  }
  bump()
  app.resize(100, 30)
  assert.ok(app.find("◆ Do laundry"))
  assert.equal(cli(d, ["plan", "set", "today", "--reminder", "Do laundry, shave"]).code, 0)
  bump()
  app.press("r")
  assert.ok(app.find("◆ Do laundry, shave"), "shows at once, beside the refresh status")
  assert.ok(app.find("Refreshing…"))
  await new Promise((r) => setTimeout(r, 20))
  app.resize(100, 30)
  assert.ok(app.find("◆ Do laundry, shave"), "a failed fetch doesn't hide it")
  assert.ok(app.find("Fizzy: command not found"))
})

test("a broken plan file is ignored with a footer notice, not a crash", () => {
  const d = dir()
  writeFileSync(planPath(d, "2026-12-09"), "{oops")
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  assert.ok(app.find("Plan file ignored: plan-2026-12-09.json: is not valid JSON"))
})

test("every copy shares one data folder; an older data/ beside the app moves there once", () => {
  const root = mkdtempSync(join(tmpdir(), "usman-home-"))
  const app1 = join(root, "code", "usman-tui")
  const app2 = join(root, "agent-copy")
  cpSync(DATA, join(app1, "data"), { recursive: true })
  const first = findDataDir({ home: root, appDirs: [app1] })
  const shared = join(root, ".local", "share", "usman")
  assert.equal(first.dir, shared)
  assert.equal(first.movedFrom, join(app1, "data"))
  assert.ok(lstatSync(join(app1, "data")).isSymbolicLink(), "a link stays at the old path")
  assert.ok(readPlan(shared, "2026-12-09"))
  // A second copy, and the first one again, find the same folder and move nothing.
  assert.deepEqual(findDataDir({ home: root, appDirs: [app2] }), { dir: shared, movedFrom: null, stray: [] })
  assert.deepEqual(findDataDir({ home: root, appDirs: [app1] }), { dir: shared, movedFrom: null, stray: [] })
  // A copy that grew its own data/ later is reported, not read.
  cpSync(DATA, join(app2, "data"), { recursive: true })
  const later = findDataDir({ home: root, appDirs: [app2] })
  assert.deepEqual(later.stray, [join(app2, "data")])
  let out = ""
  const code = runCli(["check", "--json"], { dataDir: later.dir, stray: later.stray, clock: makeClock("2026-12-09T13:30"), out: (s) => (out += s), err: () => {}, stdin: () => "" })
  assert.equal(code, 3)
  assert.match(JSON.parse(out).error.message, /no longer reads/)
  // USMAN_DATA and XDG_DATA_HOME still win.
  assert.equal(findDataDir({ env: "/x/y", home: root, appDirs: [app1] }).dir, "/x/y")
  assert.equal(findDataDir({ xdg: join(root, "xdg"), home: root, appDirs: [] }).dir, join(root, "xdg", "usman"))
})

test("a fetch makes the plan match HEY: moves, renames, new and deleted events", () => {
  const ev = heyEvent
  const row = (start: string, end: string, title: string, extra: Partial<Row> = {}): Row => ({ start, end, title, kind: "open", cal: undefined, lever: undefined, card: undefined, actual: undefined, event: undefined, ...extra })
  const file = checkPlan({
    date: "2026-12-09",
    mode: "Grind",
    rows: [
      row("11:00", "12:00", "Library Job", { kind: "lever", lever: "Build", card: 33 }),
      row("12:05", "12:40", "Lunch"),
      row("15:00", "15:30", "Gone from HEY", { event: "hey:999" }),
      row("21:10", "21:50", "Library Job", { kind: "lever", lever: "Build", card: 33 }),
      row("22:00", "22:10", "Only in the plan", { kind: "habit" }),
    ],
  }, "2026-12-09")
  // Times are UTC; New York is UTC-5 in December.
  const first = [
    ev(1, "Library Job (Fizzy card 33)", "16:00", "17:00"), // 11:00: ties to the nearer Library Job
    ev(2, "Lunch", "17:05", "17:40"),
    ev(3, "Improve the dashboard", "16:00", "17:00"), // new
  ]
  const a = syncPlan(file, first, "2026-12-09")
  assert.ok(a.changed)
  const show = (rows: Row[]) => rows.map((r) => `${r.start} ${r.title}${r.event ? ` @${r.event}` : ""}${r.lever ? ` [${r.lever}]` : ""}`)
  assert.deepEqual(show(a.plan.rows), ["11:00 Library Job @hey:1 [Build]", "11:00 Improve the dashboard @hey:3", "12:05 Lunch @hey:2", "21:10 Library Job [Build]", "22:00 Only in the plan"])
  // Later: Lunch moves to 13:00 and is renamed, the new event is deleted. The id keeps Lunch's block.
  const second = [ev(1, "Library Job (Fizzy card 33)", "16:00", "17:00"), ev(2, "Lunch with Sam", "18:00", "18:45")]
  const b = syncPlan(a.plan, second, "2026-12-09")
  assert.deepEqual(show(b.plan.rows), ["11:00 Library Job @hey:1 [Build]", "13:00 Lunch with Sam @hey:2", "21:10 Library Job [Build]", "22:00 Only in the plan"])
  assert.equal(syncPlan(b.plan, second, "2026-12-09").changed, false, "nothing new, nothing written")
})

test("usman sync fetches the calendars and rewrites the plan file", () => {
  const d = dir()
  let out = ""
  const events = [heyEvent(7, "Tennis with Alex", "14:00", "15:30")]
  const code = runCli(["sync", "--json"], { dataDir: d, clock: makeClock("2026-12-09T13:30"), out: (s) => (out += s), err: () => {}, stdin: () => "", config: TEST_CONFIG, fetchEvents: () => fetched(events) })
  assert.equal(code, 0)
  assert.equal(JSON.parse(out).changed, true)
  const pb = readPlan(d, "2026-12-09")!.rows.find((r) => r.event === "hey:7")!
  assert.equal(pb.start, "09:00", "HEY's new time wins")
  assert.equal(pb.end, "10:30")
})

test("did records what happened; newer entries carve older ones; actual compares with the plan", () => {
  const d = dir()
  const r = cli(d, ["did", "11:00-12:00", "Library Job"])
  assert.equal(r.code, 0)
  // Later the truth: half campus job, half lunch.
  assert.equal(cli(d, ["did", "today", "11:30-12:00", "Lunch", "12:00-now", "Usman dashboard", "--source", "you"]).code, 0)
  const a = cli(d, ["actual"])
  assert.deepEqual(
    a.json.entries.map((e: { start: string; end: string; title: string; source: string }) => `${e.start}-${e.end} ${e.title} ${e.source}`),
    ["11:00-11:30 Library Job agent", "11:30-12:00 Lunch you", "12:00-13:30 Usman dashboard you"],
  )
  const campus = a.json.blocks.find((b: { start: string }) => b.start === "11:00")
  assert.deepEqual(campus.happened.map((e: { title: string }) => e.title), ["Library Job", "Lunch"])
  assert.equal(cli(d, ["did", "rm", "11:15-11:45"]).code, 0)
  assert.deepEqual(cli(d, ["actual"]).json.entries.map((e: { start: string; end: string }) => `${e.start}-${e.end}`), ["11:00-11:15", "11:45-12:00", "12:00-13:30"])
  assert.equal(cli(d, ["did", "11:00", "x"]).code, 2, "a span needs an end")
  assert.equal(cli(d, ["did", "12:00-11:00", "x"]).code, 3, "end before start")
  assert.equal(cli(d, ["did", "11:00-12:00"]).code, 2, "span without title")
  assert.equal(cli(d, ["check"]).code, 0)
})

test("a lays what happened over the plan; a CLI write shows up live", () => {
  const d = dir()
  const clock = makeClock("2026-12-09T13:30")
  const usman = createUsman({ dataDir: d, clock, config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  app.press("a")
  assert.ok(app.find("a plan"), "footer offers the way back")
  cli(d, ["did", "11:00-11:30", "Library Job", "11:30-12:15", "Lunch"])
  const t = new Date(Date.now() + 5000)
  utimesSync(join(d, "actual-2026-12-09.json"), t, t)
  app.resize(140, 45)
  const hit = must(app.find("✓ Library"), "a stretch that matches its block gets ✓")
  assert.equal(app.cell(hit.x - 2, hit.y).text, "┃", "solid edge, apart from the plan's │")
  assert.ok(app.find("→ Lunch"), "a stretch that replaced the plan gets →")
  app.press("a")
  assert.ok(!app.find("→ Lunch"), "a again: back to the plan")
})

test("ActivityWatch: windows become named stretches; journals stay private; written entries win", () => {
  const w = (t: string, mins: number, app: string, title: string) => ({ timestamp: `2026-12-09T${t}:00Z`, duration: mins * 60, data: { app, title } })
  // UTC; New York is UTC-5, so 16:00Z is 11:00.
  const win = [
    w("16:00", 20, "Rex", "usman ~/code/usman-tui"),
    w("16:20", 2, "Aside", "X"), // a blip, folded into the stretch before it
    w("16:22", 18, "Rex", "usman ~/code/usman-tui"),
    w("16:40", 10, "loginwindow", ""), // locked: away
    w("16:50", 15, "Obsidian", "J44 - Obsidian Vault"),
  ]
  const rules = [{ label: "Usman project", app: "Rex", title: "usman" }]
  const s = awStretches({ win, afk: [], web: [] }, "2026-12-09", rules)
  assert.deepEqual(s.map((e) => `${e.start}-${e.end} ${e.title}`), ["11:00-11:40 Usman project", "11:50-12:05 Journal"])
  assert.equal(cleanTitle("J44 - Obsidian Vault"), "Journal")
  assert.equal(cleanTitle("notes/journals/today.md"), "Journal")
  assert.equal(cleanTitle("JSON parser"), "JSON parser")
  // Through the CLI: rules are validated; a written entry beats the guess.
  const d = dir()
  assert.equal(cli(d, ["rule", "add", "Usman project", "--app", "Rex", "--title", "usman"]).code, 0)
  assert.equal(cli(d, ["rule", "add", "Bad", "--title", "(oops"]).code, 3)
  cli(d, ["did", "11:30-11:40", "Lunch"])
  let out = ""
  runCli(["actual", "--json"], { dataDir: d, clock: makeClock("2026-12-09T13:30"), out: (x) => (out += x), err: () => {}, stdin: () => "", fetchAw: () => ({ win, afk: [], web: [] }) })
  const entries = JSON.parse(out).entries.map((e: { start: string; end: string; title: string; source: string }) => `${e.start}-${e.end} ${e.title} ${e.source}`)
  assert.deepEqual(entries, ["11:00-11:30 Usman project aw", "11:30-11:40 Lunch agent", "11:50-12:05 Journal aw"])
})

test("plan set --signal and --next: set, read back, clear each with ''", () => {
  const d = dir()
  const before = readFileSync(planPath(d, "2026-12-09"), "utf8")
  const set = cli(d, ["plan", "set", "today", "--signal", "  Exam prep keeps slipping  ", "--next", "Book 90 minutes for Calculus"])
  assert.equal(set.code, 0)
  assert.equal(set.json.change, "Set signal and next.")
  let plan = readPlan(d, "2026-12-09")!
  assert.equal(plan.signal, "Exam prep keeps slipping", "trimmed")
  assert.equal(plan.next, "Book 90 minutes for Calculus")
  assert.equal(plan.mode, "Grind", "mode untouched")
  assert.equal(cli(d, ["plan", "set", "today", "--signal", ""]).code, 0)
  plan = readPlan(d, "2026-12-09")!
  assert.equal(plan.signal, undefined)
  assert.equal(plan.next, "Book 90 minutes for Calculus", "clearing signal keeps next")
  assert.equal(cli(d, ["plan", "set", "today", "--next", ""]).code, 0)
  const raw = JSON.parse(readFileSync(planPath(d, "2026-12-09"), "utf8"))
  assert.ok(!("signal" in raw) && !("next" in raw), "both fields gone from the file")
  // Apart from the permanent block ids the first save gives every block.
  assert.ok(raw.rows.every((r: { id?: string }) => /^b_[a-z0-9]{10}$/.test(r.id ?? "")))
  for (const r of raw.rows) delete r.id
  assert.deepEqual(raw, JSON.parse(before), "the file is otherwise as it was")
  const none = cli(d, ["plan", "set", "today"])
  assert.equal(none.code, 2)
  assert.match(none.json.error.message, /give --mode, --reminder, --signal, --next or --signal-status/)
})

test("plan set --signal works with no plan file yet; plan copy and plan put carry both fields", () => {
  const d = dir()
  assert.equal(readPlan(d, "2026-12-20"), null)
  assert.equal(cli(d, ["plan", "set", "2026-12-20", "--signal", "Sleep", "--next", "Lights out 23:00"]).code, 0)
  const p = readPlan(d, "2026-12-20")!
  assert.deepEqual([p.signal, p.next, p.rows.length], ["Sleep", "Lights out 23:00", 0])
  cli(d, ["plan", "set", "today", "--signal", "Focus", "--next", "Close Slack"])
  assert.equal(cli(d, ["plan", "copy", "today", "2026-12-21"]).code, 0)
  const c = readPlan(d, "2026-12-21")!
  assert.deepEqual([c.signal, c.next], ["Focus", "Close Slack"])
  const put = cli(d, ["plan", "put", "2026-12-22"], JSON.stringify({ mode: "Play", signal: " Rest ", next: "", rows: [] }))
  assert.equal(put.code, 0)
  assert.equal(put.json.plan.signal, "Rest")
  assert.ok(!("next" in put.json.plan), "an empty next is dropped")
})

test("calendar sync keeps signal and next", () => {
  const d = dir()
  cli(d, ["plan", "set", "today", "--signal", "Focus", "--next", "Close Slack"])
  const events = [heyEvent(7, "Tennis with Alex", "14:00", "15:30")]
  const code = runCli(["sync", "--json"], { dataDir: d, clock: makeClock("2026-12-09T13:30"), out: () => {}, err: () => {}, stdin: () => "", config: TEST_CONFIG, fetchEvents: () => fetched(events) })
  assert.equal(code, 0)
  const p = readPlan(d, "2026-12-09")!
  assert.equal(p.rows.find((r) => r.event === "hey:7")!.start, "09:00", "the sync did rewrite the plan")
  assert.deepEqual([p.signal, p.next], ["Focus", "Close Slack"])
  const s = syncPlan(checkPlan({ date: "2026-12-09", signal: "A", next: "B", rows: [] }, "2026-12-09"), events, "2026-12-09")
  assert.deepEqual([s.plan.signal, s.plan.next], ["A", "B"])
})

test("now --json and day --json give signal and next, null when unset; schema documents them", () => {
  const d = dir()
  let now = cli(d, ["now"]).json
  let day = cli(d, ["day", "today"]).json
  assert.equal(now.signal, null)
  assert.equal(now.nextAction, null)
  assert.equal(now.next.start, "14:30", "now's next is still the next block")
  assert.equal(day.signal, null)
  assert.equal(day.next, null)
  cli(d, ["plan", "set", "today", "--signal", "Focus", "--next", "Close Slack"])
  now = cli(d, ["now"]).json
  day = cli(d, ["day", "today"]).json
  assert.deepEqual([now.signal, now.nextAction], ["Focus", "Close Slack"])
  assert.deepEqual([day.signal, day.next], ["Focus", "Close Slack"])
  const schema = cli(d, ["schema"]).json
  assert.ok(schema.plan.signal && schema.plan.next)
  assert.match(schema.commands.find((c: { name: string }) => c.name === "plan set").usage, /--signal TEXT\] \[--next TEXT\]/)
})

test("check: a plan without signal loads; a non-string signal is a data error", () => {
  const d = dir()
  writeFileSync(planPath(d, "2026-12-12"), JSON.stringify({ mode: "Play", rows: [] }))
  assert.equal(cli(d, ["check"]).code, 0)
  writeFileSync(planPath(d, "2026-12-13"), JSON.stringify({ rows: [], signal: 42 }))
  const r = cli(d, ["check"])
  assert.equal(r.code, 3)
  assert.match(r.json.error.message, /plan\.signal: must be text/)
  writeFileSync(planPath(d, "2026-12-13"), JSON.stringify({ rows: [], next: ["x"] }))
  assert.match(cli(d, ["check"]).json.error.message, /plan\.next: must be text/)
  // Through plan put the field itself is named, and nothing is written.
  const put = cli(d, ["plan", "put", "2026-12-14"], JSON.stringify({ rows: [], signal: 1 }))
  assert.deepEqual([put.code, put.json.error.field], [3, "plan.signal"])
  assert.equal(readPlan(d, "2026-12-14"), null)
})

test("dashboard: the signal line sits under Now/Next and pushes the lanes down one row; none, no line", () => {
  const render = (d: string, columns = 140, rows = 45, keys: string[] = []) => {
    const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
    const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
    for (const k of keys) app.press(k)
    return app
  }
  const plain = render(dir())
  assert.ok(!plain.find("Signal"))
  const d = dir()
  cli(d, ["plan", "set", "today", "--signal", "Exam prep keeps slipping behind library job shifts", "--next", "Book 90 minutes for Calculus"])
  for (const [c, r] of [
    [140, 45],
    [120, 40],
    [100, 30],
  ]) {
    for (const keys of [[], ["v"], ["m"]]) {
      const app = render(d, c, r, keys)
      const screen = app.screen()
      const where = `${c}x${r} ${keys.join("") || "lanes"}`
      assert.match(screen[1], /^ Now /, `${where}: Now/Next stays on line 2`)
      assert.match(screen[2], /^ Signal  Exam prep keeps slipping behind library job shifts  · open$/, `${where}: signal on line 3 with its status, without its next action`)
      assert.equal(screen[3].trim(), "", `${where}: a blank line before the lanes`)
      assert.equal(screen.length, r)
      for (const l of screen) assert.ok(l.length <= c, `${where}: a line is ${l.length} wide`)
      assert.ok(app.find("q quit"), `${where}: key help shows`)
    }
  }
  // The lanes start one row lower than without a signal.
  const withSig = render(d).find("FIXED")!
  assert.equal(withSig.y, plain.find("FIXED")!.y + 1)
  // Long text is cut with … and never runs past the screen.
  cli(d, ["plan", "set", "today", "--signal", "x".repeat(300)])
  const long = render(d, 100, 30).screen()[2]
  assert.ok(long.endsWith("…  · open") && long.length <= 100, "the text is cut, the status stays: " + long)
  // A next action alone draws no line: the only "Next" on screen is the next block.
  cli(d, ["plan", "set", "today", "--signal", "", "--next", "Close Slack"])
  const nextOnly = render(d)
  assert.ok(!nextOnly.find("Close Slack"))
  assert.equal(nextOnly.find("FIXED")!.y, plain.find("FIXED")!.y)
})

test("ActivityWatch names: sites from URLs or tab titles, terminal sessions, and the planned block a stretch was about", () => {
  assert.equal(siteOf("https://x.com/home"), "X")
  assert.equal(siteOf("https://canvas.example.edu/courses/1"), "Example")
  assert.equal(siteOf("https://www.nytimes.com/x"), "Nytimes")
  assert.equal(siteOfTitle("(3) Home / X - Aside - Sam Lee (School)"), "X")
  assert.equal(siteOfTitle("(3) Home / X - Audio playing - Aside - Sam Lee (S"), "X")
  assert.equal(siteOfTitle("Sam | Sam's Fizzy | Fizzy - Pinned - Aside - Sam Lee (S"), "Fizzy")
  assert.equal(sessionOf("zsh ~/code/usman-tui - crisp-atoll"), "usman-tui")
  assert.equal(sessionOf("Building a personal calendar app - crisp-atoll"), "Building a personal calendar app")
  assert.equal(labelOf("Aside", "Home / X - Aside - Sam Lee (School)", []), "X")
  assert.equal(labelOf("Aside", "whatever", [], "https://www.youtube.com/watch?v=1"), "YouTube")
  const w = (t: string, mins: number, app: string, title: string) => ({ timestamp: `2026-12-09T${t}:00Z`, duration: mins * 60, data: { app, title } })
  // 11:00-11:30 in a browser tab the web watcher saw on x.com; 11:30-12:00 in the usman-tui folder.
  const win = [w("16:00", 30, "Aside", "Home - Aside - Sam Lee"), w("16:30", 30, "Rex", "zsh ~/code/usman-tui - crisp-atoll")]
  const web = [{ timestamp: "2026-12-09T16:00:00Z", duration: 1800, data: { url: "https://x.com/home", title: "Home / X" } }]
  const plan = [{ start: "11:30", end: "12:30", title: "Usman project", kind: "lever" as const, cal: undefined, lever: "Build", card: 13, actual: undefined, event: undefined }]
  const s = awStretches({ win, afk: [], web }, "2026-12-09", [], plan)
  assert.deepEqual(s.map((e) => `${e.start}-${e.end} ${e.title}`), ["11:00-11:30 X", "11:30-12:00 Usman project"])
})

test("rule add --first puts a rule ahead; title patterns see the tab's URL", () => {
  const d = dir()
  assert.equal(cli(d, ["rule", "add", "Scrolling X", "--title", "x\\.com/home"]).code, 0)
  const r = cli(d, ["rule", "add", "Reading on X", "--title", "x\\.com/[^/]+/status", "--first"])
  assert.equal(r.code, 0)
  assert.deepEqual(r.json.rules.map((x: { label: string }) => x.label), ["Reading on X", "Scrolling X"])
  const rules = readRules(d)
  assert.equal(labelOf("Aside", "Post - Aside", rules, "https://x.com/someone/status/123"), "Reading on X")
  assert.equal(labelOf("Aside", "Home / X - Aside", rules, "https://x.com/home"), "Scrolling X")
})

test("in the actual view, written stretches are red and ActivityWatch guesses blue", () => {
  const d = dir()
  cli(d, ["did", "11:00-11:30", "Library Job"])
  const w = (t: string, mins: number, app: string, title: string) => ({ timestamp: `2026-12-09T${t}:00Z`, duration: mins * 60, data: { app, title } })
  const aw = { win: [w("19:20", 40, "Rex", "zsh ~/x/thesis - a-b")], afk: [], web: [] } // 14:20-15:00
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T15:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], fetchAw: async () => aw, open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  usman.start(() => app.resize(140, 45), () => {})
  return new Promise<void>((done) =>
    setTimeout(() => {
      app.press("a")
      const red = must(app.find("Library"), "what you wrote")
      const blue = must(app.find("thesis"), "ActivityWatch's guess")
      assert.equal(app.cell(red.x - 2, red.y).fg, "#ff4d5e")
      assert.equal(app.cell(blue.x - 2, blue.y).fg, "#4fb3ff")
      done()
    }, 20),
  )
})

test("list view: past blocks go green ✓ when what happened matches, red ✗ when it didn't", () => {
  const d = dir()
  // 08:00 Tennis and 10:00 Biology Lecture happened; 11:00 Library Job was spent on something else.
  assert.equal(cli(d, ["did", "today", "08:00-10:00", "Tennis with Alex", "10:00-10:50", "Biology Lecture (also dashboard)", "11:00-12:00", "Usman dashboard"]).code, 0)
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  app.press("v")
  const mark = (range: string) => {
    const at = must(app.find(range), range)
    return { mark: app.cell(at.x + 12, at.y), title: app.cell(at.x + 15, at.y) }
  }
  const pickle = mark("08:00-10:00")
  assert.deepEqual([pickle.mark.text, pickle.mark.fg, pickle.title.fg], ["✓", DONE, DONE])
  assert.equal(mark("10:00-10:50").mark.text, "✓", "a longer title that contains the block's counts")
  const job = mark("11:00-12:00")
  assert.deepEqual([job.mark.text, job.mark.fg, job.title.fg], ["✗", MISSED, MISSED])
  assert.equal(mark("12:05-12:40").mark.text, "✗", "nothing recorded is missed")
  // The current block and later ones get no verdict.
  assert.equal(mark("13:20-14:20").mark.text, " ")
  assert.equal(mark("14:30-15:50").mark.text, " ")
  // ActivityWatch's guesses must cover half the block: 20 of 60 minutes isn't enough, 30 is.
  const row = { start: "11:00", end: "12:00", title: "Library Job", kind: "lever" as const }
  assert.equal(outcome(row, [{ start: "11:00", end: "11:20", title: "Library Job", source: "aw" }]), "missed")
  assert.equal(outcome(row, [{ start: "11:00", end: "11:30", title: "library job: report", source: "aw" }]), "done")
  // What you or an agent wrote counts however short: you said you did it.
  assert.equal(outcome(row, [{ start: "11:00", end: "11:20", title: "Library Job", source: "you" }]), "done")
  // A task done in 4 minutes of a 35-minute block, written down: done. The same from ActivityWatch: not enough.
  const task: Row = { start: "16:50", end: "17:25", title: "Send the game to Sam", kind: "open", cal: undefined, lever: undefined, card: undefined, actual: undefined, event: undefined, id: undefined }
  assert.equal(outcome(task, [{ start: "16:50", end: "16:54", title: "Sent the game to Sam", source: "you" }]), "done")
  assert.equal(outcome(task, [{ start: "16:54", end: "16:56", title: "Send the game to Sam", source: "aw" }]), "missed")
})

test("signal status: open, s marks it done (green), a past day never marked reads missed (red); copy starts open", () => {
  const d = dir()
  cli(d, ["plan", "set", "today", "--signal", "Weekly report unwritten"])
  assert.equal(cli(d, ["now"]).json.signalStatus, "open")
  const render = (clock = "2026-12-09T13:30") => {
    const usman = createUsman({ dataDir: d, clock: makeClock(clock), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
    return createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  }
  const app = render()
  assert.ok(app.find("Weekly report unwritten  · open"))
  app.press("s")
  const done = must(app.find("✓ done"), "s marks it done")
  assert.equal(app.cell(done.x, done.y).fg, DONE)
  assert.ok(app.find("Signal marked done."))
  assert.equal(cli(d, ["day", "today"]).json.signalStatus, "done", "saved to the plan file")
  app.press("s")
  assert.ok(app.find("· open"), "s again opens it")
  // The next day, an unmarked signal on Dec 9 reads missed, in red, and stays on screen.
  const later = render("2026-12-10T09:00")
  later.press("left")
  const missed = must(later.find("✗ missed"), "✗ missed")
  assert.equal(later.cell(missed.x, missed.y).fg, MISSED)
  assert.equal(cli(d, ["day", "2026-12-09"]).json.signalStatus, "open", "the CLI's today is still Dec 9")
  // The CLI marks it too; a new signal text starts open; copying a day starts the signal open.
  assert.equal(cli(d, ["plan", "set", "today", "--signal-status", "done"]).code, 0)
  assert.equal(cli(d, ["day", "today"]).json.signalStatus, "done")
  assert.equal(cli(d, ["plan", "copy", "today", "tomorrow"]).code, 0)
  assert.equal(cli(d, ["day", "tomorrow"]).json.signalStatus, "open")
  assert.equal(cli(d, ["plan", "set", "today", "--signal", "Something else now"]).code, 0)
  assert.equal(cli(d, ["day", "today"]).json.signalStatus, "open")
  assert.equal(cli(d, ["plan", "set", "today", "--signal-status", "maybe"]).code, 2)
  cli(d, ["plan", "set", "+3", "--mode", "Play"])
  assert.equal(cli(d, ["plan", "set", "+3", "--signal-status", "done"]).code, 3, "no signal to mark")
})

test("d marks the focused block done (green ✓, saved like usman did); d again takes it back", () => {
  const d = dir()
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  app.press("v")
  // From the current block (Calculus), up once to Usman project, which nothing recorded: red ✗.
  app.press("up")
  const at = () => app.find("12:45-13:20")!
  assert.equal(app.cell(at().x + 12, at().y).text, "✗")
  app.press("d")
  assert.ok(app.find("Marked done: Usman project."))
  assert.deepEqual([app.cell(at().x + 12, at().y).text, app.cell(at().x + 12, at().y).fg], ["✓", DONE])
  const blocks = cli(d, ["actual", "today"]).json.blocks
  assert.deepEqual(blocks.find((b: { start: string }) => b.start === "12:45").happened, [{ start: "12:45", end: "13:20", title: "Usman project", source: "you" }])
  // The current block can be marked done early; it shows ✓ before it ends.
  app.press("down")
  app.press("d")
  assert.ok(app.screen().some((l) => l.includes("13:20-14:20 ✓  Calculus")), "the list row, not the Now line above it")
  // The lanes show the same check.
  app.press("v")
  assert.ok(app.screen().some((l) => l.includes("12:45 ✓ Usman")))
  // d again on a block you marked takes it back.
  app.press("up")
  app.press("d")
  assert.ok(app.find("Unmarked Usman project."))
  assert.ok(!app.screen().some((l) => l.includes("12:45 ✓ Usman")))
  assert.deepEqual(cli(d, ["actual", "today"]).json.blocks.find((b: { start: string }) => b.start === "12:45").happened, [])
  // A future day can't be marked.
  app.press("right")
  app.press("d")
  assert.ok(app.find("That day hasn't happened yet."))
})

// ---------- the change log ----------
test("log: every change is an event with who, why, real time, and raw before/after; blocks keep a permanent id", () => {
  const d = dir()
  const t0 = Date.now()
  // An agent adds a block, saying why.
  assert.equal(cli(d, ["plan", "add", "today", "--start", "16:00", "--end", "16:40", "--title", "Run solo", "--kind", "habit", "--why", "Felt restless after class"]).code, 0)
  const added = readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Run solo")!
  assert.match(added.id!, /^b_[a-z0-9]{10}$/)
  let log = readLog(d)
  assert.equal(log.length, 1)
  const e = log[0]
  assert.deepEqual([e.who, e.why, e.what, e.day], ["agent", "Felt restless after class", "plan", "2026-12-09"])
  assert.ok(Date.parse(e.at) >= t0 - 1000 && Date.parse(e.at) <= Date.now() + 1000, "real time, not the faked clock")
  assert.match(e.local, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  // Only the new block is a change: the ids the first save gave the old blocks aren't.
  assert.equal(e.changes.length, 1)
  const add = e.changes[0]
  assert.equal((add.after as Row).title, "Run solo")
  assert.equal(add.key, added.id)

  // A move keeps the id, and the event holds both states.
  cli(d, ["plan", "edit", "today", "16:00", "--start", "17:00", "--end", "17:40", "--by", "you", "--why", "Class ran late"])
  log = readLog(d)
  const moved = log[1]
  assert.deepEqual([moved.who, moved.why], ["you", "Class ran late"])
  assert.equal(moved.changes.length, 1)
  assert.equal(moved.changes[0].key, added.id)
  assert.deepEqual([(moved.changes[0].before as Row).start, (moved.changes[0].after as Row).start], ["16:00", "17:00"])
  assert.equal(readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Run solo")!.id, added.id)

  // A save that changes nothing logs nothing.
  cli(d, ["plan", "edit", "today", "17:00", "--start", "17:00"])
  assert.equal(readLog(d).length, 2)

  // A whole-day put without ids keeps each block's id (matched by title and start).
  const put = { mode: "Grind", rows: readPlan(d, "2026-12-09")!.rows.map((r) => ({ start: r.start, end: r.end, title: r.title, kind: r.kind })) }
  cli(d, ["plan", "put", "today"], JSON.stringify(put))
  assert.equal(readPlan(d, "2026-12-09")!.rows.find((r) => r.title === "Run solo")!.id, added.id)

  // usman did logs who and the entries; the text view describes it.
  cli(d, ["did", "today", "11:00-11:30", "Library Job", "--source", "you", "--why", "Only had half an hour"])
  const did = readLog(d).at(-1)!
  assert.deepEqual([did.who, did.what, did.why], ["you", "actual", "Only had half an hour"])
  assert.deepEqual(did.changes[0].after, { start: "11:00", end: "11:30", title: "Library Job", source: "you" })
  const text = cli(d, ["log", "today"]).json.events.length
  assert.equal(text, readLog(d).filter((x) => x.day === "2026-12-09").length)

  // Streaks: the close and habits are logged too (seen with --all).
  cli(d, ["close", "today", "--item", "Report update=Partly", "--why", "Started it, didn't finish"])
  const close = readLog(d).at(-1)!
  assert.deepEqual([close.what, close.changes[0].item, close.changes[0].key], ["streaks", "lever-day", "2026-12-09"])
  assert.equal(cli(d, ["log", "today"]).json.events.some((x: { what: string }) => x.what === "streaks"), false)
  assert.equal(cli(d, ["log", "--all"]).json.events.some((x: { what: string }) => x.what === "streaks"), true)

  // --by only takes you or agent.
  assert.equal(cli(d, ["plan", "set", "today", "--mode", "Play", "--by", "boss"]).code, 2)
})

test("log: the first saved plan is kept; HEY syncs log as sync and keep ids; dashboard keys log as you", () => {
  const d = dir()
  const original = JSON.parse(readFileSync(planPath(d, "2026-12-09"), "utf8"))
  cli(d, ["plan", "set", "today", "--reminder", "Water the plants"])
  cli(d, ["plan", "set", "today", "--reminder", "Water the plants twice"])
  const first = JSON.parse(readFileSync(firstPlanPath(d, "2026-12-09"), "utf8"))
  assert.deepEqual(first, original, "the version before the first logged change, untouched by later ones")
  // A new day's first version is the one that created it.
  cli(d, ["plan", "copy", "today", "tomorrow"])
  assert.equal(JSON.parse(readFileSync(firstPlanPath(d, "2026-12-10"), "utf8")).rows.length, 17)

  // HEY renames a block it mirrors: logged as sync, same id.
  const raw = JSON.parse(readFileSync(planPath(d, "2026-12-09"), "utf8"))
  raw.rows[0].event = 777 // as if an earlier sync had tied it to HEY event 777
  writeFileSync(planPath(d, "2026-12-09"), JSON.stringify(raw))
  const row = raw.rows[0]
  const id = row.id
  syncPlanFile(d, "2026-12-09", [heyEvent(777, "Tennis (doubles)", "13:00", "15:00")])
  const sync = readLog(d).at(-1)!
  assert.equal(sync.who, "sync")
  const renamed = sync.changes.find((c) => c.key === id)!
  assert.deepEqual([(renamed.before as Row).title, (renamed.after as Row).title], [row.title, "Tennis (doubles)"])

  // The dashboard's d and s keys log as you.
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  app.press("up")
  app.press("d")
  const done = readLog(d).at(-1)!
  assert.deepEqual([done.who, done.what], ["you", "actual"])
  cli(d, ["plan", "set", "today", "--signal", "Weekly report"])
  app.press("s")
  const sig = readLog(d).at(-1)!
  assert.deepEqual([sig.who, sig.changes[0].key, sig.changes[0].after], ["you", "signalDone", true])
  assert.equal(sig.simulated, undefined, "no NOW in the environment: real")
})

test("rowOf and planOf copy every field in file order; a patch replaces, and undefined clears", () => {
  const r: Row = { start: "09:00", end: "10:00", title: "Deep work", kind: "lever", lever: "Build", card: 33, event: "hey:1", moved: true, id: "b_abc" }
  const ROW_ORDER = ["start", "end", "title", "kind", "cal", "lever", "card", "actual", "event", "moved", "skipped", "id"]
  const same = rowOf(r)
  assert.notEqual(same, r, "a new object")
  assert.deepEqual(Object.keys(same), ROW_ORDER)
  assert.deepEqual(JSON.parse(JSON.stringify(same)), r)
  const moved = rowOf(r, { start: "09:30", end: "10:30", card: undefined, moved: undefined })
  assert.deepEqual([moved.start, moved.end, moved.title, moved.card, moved.moved, moved.id], ["09:30", "10:30", "Deep work", undefined, undefined, "b_abc"])
  const p = planOf(newPlan("2026-12-09"), { rows: [r], mode: "Grind" })
  assert.deepEqual(Object.keys(p), ["date", "rows", "mode", "reminder", "signal", "next", "signalDone"])
  assert.deepEqual([p.date, p.rows.length, p.mode, p.signal], ["2026-12-09", 1, "Grind", undefined])
  assert.equal(planOf(p, { mode: undefined }).mode, undefined)
})
