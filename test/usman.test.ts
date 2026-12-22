// Renders usman headlessly with tui's createTestApp. The calendars and cards are stubbed, so no CLI runs.
// Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { compound, dayScore } from "../src/compound.ts"
import { layDay } from "../src/lanes.ts"
import { TEST_CONFIG, fetched, heyEvent, must } from "./setup.ts"
import { eventRows, makeClock, type Row, type Streaks, sortRows } from "../src/model.ts"
import { CUR_BG, createUsman, SEL_BG, SEL_BG_DARK } from "../src/view.ts"

const DATA = join(import.meta.dirname, "..", "examples", "data")
const PLAN = JSON.parse(readFileSync(join(DATA, "plan-2026-12-09.json"), "utf8"))
const PLAN_ROWS: Row[] = PLAN.rows
const STREAKS: Streaks = JSON.parse(readFileSync(join(DATA, "streaks.json"), "utf8"))

/** A copy of data/ whose Dec 9 plan rows are stored in reverse order, to prove the app sorts them. */
function dataDir(rows: Row[] = PLAN_ROWS): string {
  const dir = mkdtempSync(join(tmpdir(), "usman-"))
  cpSync(join(DATA, "streaks.json"), join(dir, "streaks.json"))
  writeFileSync(join(dir, "plan-2026-12-09.json"), JSON.stringify({ ...PLAN, rows: [...rows].reverse() }))
  return dir
}

function setup(columns = 140, rows = 45, plan?: Row[]) {
  const opened: string[] = []
  const usman = createUsman({
    dataDir: dataDir(plan),
    clock: makeClock("2026-12-09T13:30"),
    config: TEST_CONFIG,
    fetchEvents: async () => fetched(),
    fetchCards: async () => [{ number: 33, title: "Library Job", column: "Today" }],
    open: async (url) => {
      opened.push(url)
    },
  })
  const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
  return { app, opened }
}

/** Where a block's first row says "HH:MM Title…". */
function block(app: ReturnType<typeof setup>["app"], start: string, title: string) {
  return must(app.find(`${start} ${title.slice(0, 4)}`), `${start} ${title} on screen`)
}

// ---------- compounding ----------
test("compounding: Dec 8 is p = 1.00438; a missed day is x0.99, a full day x1.01", () => {
  assert.equal(PLAN_ROWS.length, 17)
  const pts = compound(STREAKS, "2026-12-09")
  assert.equal(pts.length, 1, "today has no close yet, so only Dec 8 counts")
  assert.ok(Math.abs(pts[0].p - 1.00438) < 0.00001, `p = ${pts[0].p}`)
  assert.ok(Math.abs(dayScore(STREAKS, "2026-12-08").s - 0.719) < 0.0005)
  // Dec 9 has no lever entry, so once Dec 10 comes it's a missed day.
  const missed = compound(STREAKS, "2026-12-10")
  assert.ok(Math.abs(missed[1].p - pts[0].p * 0.99) < 1e-12)
  assert.equal(missed[1].missed, true)
  // A full day on Dec 9: lever 1 and every habit Done.
  const full: Streaks = {
    levers: { days: [...STREAKS.levers.days, { date: "2026-12-09", score: 1, items: [] }] },
    habits: STREAKS.habits.map((h) => ({ ...h, days: [...h.days, { date: "2026-12-09", result: "Done" as const }] })),
  }
  const f = compound(full, "2026-12-09")
  assert.ok(Math.abs(f[1].p - pts[0].p * 1.01) < 1e-12)
})

test("compounding panel shows p and the note; g cycles so far, year, log, month", () => {
  const { app } = setup()
  assert.ok(app.find("COMPOUNDING  so far"))
  // Dec 8's close (67%), then today so far: two levers over and not marked done.
  assert.ok(app.find("p 0.9943  -0.57% since Dec 8"))
  assert.ok(app.find("Down 0.6% this week."))
  app.press("g")
  assert.ok(app.find("COMPOUNDING  1 year"))
  app.press("g")
  assert.ok(app.find("1 year, log"))
  app.press("g")
  assert.ok(app.find("first 30 days"))
})

// ---------- layered calendar ----------
test("lanes: Calculus in LEVERS and Biology Lecture in FIXED, each on its start time's row", () => {
  const { app } = setup()
  const levers = app.find("LEVERS")!
  const fixed = app.find("FIXED")!
  const habits = app.find("HABITS")!
  const cs = block(app, "13:20", "Calculus exam prep")
  const hd = block(app, "10:00", "Biology Lecture")
  assert.ok(cs.x >= levers.x && cs.x < habits.x, "Calculus is in the LEVERS column")
  assert.ok(hd.x >= fixed.x && hd.x < levers.x, "Biology Lecture is in the FIXED column")
  // 30 minutes a row from 08:00: 10:00 is on the 10:00 line, 13:20 in the 13:00 row.
  assert.ok(app.screen()[hd.y].startsWith(" 10:00"))
  assert.ok(app.screen()[cs.y].startsWith(" 13:00"))
})

test("the lanes start scrolled to now when no block is current", () => {
  // 16:30 falls in the gap after Statistics (ends 15:50) and before Dinner (17:20).
  const usman = createUsman({ dataDir: dataDir(), clock: makeClock("2026-12-09T16:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  assert.ok(app.find("17:20 Dinner"), "the evening is in view")
  assert.ok(!app.find("00:00"), "midnight has scrolled off the top")
})

test("the lanes open on 07:00-23:00; the wheel and PgUp/PgDn scroll the rest of the day", () => {
  const usman = createUsman({ dataDir: dataDir(), clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys, mouse: { motion: false } })
  const axis = (hh: string) => app.screen().some((l) => l.startsWith(` ${hh}:00`) || l.includes(`── ${hh}:00`))
  assert.ok(axis("07") && axis("23"), "07:00 to 23:00 in view")
  assert.ok(!axis("03"), "the small hours wait for a scroll")
  for (let i = 0; i < 5; i++) app.wheel(20, 20, "up")
  assert.ok(axis("00"), "the wheel scrolls up to midnight")
  app.press("down")
  assert.ok(!axis("03"), "moving the selection goes back to the usual view")
  app.press("pageup")
  assert.ok(axis("01"), "PgUp scrolls a page up")
})

test("rows are sorted and laid out in time order", () => {
  const sorted = sortRows([...PLAN_ROWS].reverse())
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].start >= sorted[i - 1].start)
  const g = layDay(sorted, 37)
  assert.equal(g.scale, 30)
  assert.equal(g.from, 0, "the day starts at midnight, not at the first block")
  assert.equal(g.to, 24 * 60)
  assert.deepEqual(g.lanes, ["FIXED", "LEVERS", "HABITS", "LIFE"])
})

test("no overlap: Writing, Speak to camera and Reading all show at 30-min scale", () => {
  const { app } = setup()
  const w = block(app, "22:20", "Writing")
  const s = block(app, "22:50", "Speak to camera")
  block(app, "23:10", "Reading")
  assert.notEqual(w.y, s.y, "Speak to camera was pushed below Writing, not drawn over it")
  const screen = app.screen().join("\n")
  for (const row of PLAN_ROWS) assert.ok(screen.includes(`${row.start} `), `${row.start} ${row.title} shows`)
})

test("no colored backgrounds except the current and selected rows and dither pixels", () => {
  const { app } = setup()
  for (let y = 0; y < 45; y++)
    for (let x = 0; x < 140; x++) {
      const c = app.cell(x, y)
      if (c.bg === undefined || c.bg === "default") continue
      // A half block's background is its lower pixel: texture, not a fill.
      if (c.text === "▀") continue
      assert.ok(c.bg === CUR_BG || c.bg === SEL_BG || c.bg === SEL_BG_DARK, `cell ${x},${y} "${c.text}" has bg ${c.bg}`)
    }
  const cs = block(app, "13:20", "Calculus exam prep")
  assert.equal(app.cell(cs.x, cs.y).bg, CUR_BG)
  assert.ok(app.find("Now  Calculus exam prep  13:20-14:20  50m left"))
})

test("now line: red, on the 13:30 row, and not over block text", () => {
  const { app } = setup()
  const line = must(app.find("── 13:30 "), "the now line")
  assert.equal(app.cell(line.x, line.y).fg, "#ff4d5e")
  assert.ok(app.screen()[line.y - 1].startsWith(" 13:00"), "13:30 is the row under the 13:00 line")
  for (const row of PLAN_ROWS) {
    const at = app.find(`${row.start} ${row.title.slice(0, 6)}`)
    if (at) assert.notEqual(at.y, line.y, `${row.title} is not under the now line`)
  }
})

test("sizes: 140x45, 120x40, 100x30 render inside the screen; 70 columns asks for more room", () => {
  for (const [c, r] of [
    [140, 45],
    [120, 40],
    [100, 30],
  ]) {
    const { app } = setup(c, r)
    const screen = app.screen()
    assert.equal(screen.length, r)
    for (const l of screen) assert.ok(l.length <= c, `${c}x${r}: a line is ${l.length} wide`)
    assert.ok(app.find("COMPOUNDING"), `${c}x${r}: chart shows`)
    assert.ok(app.find("q quit"), `${c}x${r}: key help shows`)
  }
  const { app } = setup(70, 24)
  assert.ok(app.find("Make the window wider (80+ columns)"))
})

test("an empty lane is hidden: no habits, no HABITS lane", () => {
  const { app } = setup(140, 45, PLAN_ROWS.filter((r) => r.kind !== "habit"))
  const header = app.screen().find((l) => l.includes("FIXED"))!
  assert.ok(!header.includes("HABITS"))
  assert.ok(header.includes("LIFE"))
})

// ---------- kept from v1 ----------
test("calendar-only rows take their calendar and lane from the config", () => {
  const ev = (id: number, cal: number, at: string, title = "x") => heyEvent(id, title, at, `${at.slice(0, 2)}:30`, cal)
  const rows = eventRows([ev(1, 101, "14", "Exam (card 7)"), ev(2, 102, "15", "Study (card 8)"), ev(3, 103, "16"), ev(4, 104, "17"), ev(5, 1, "18")], "2026-12-09")
  assert.deepEqual(
    rows.map((r) => `${r.cal} ${r.kind} ${r.card ?? "-"} ${r.title}`),
    ["School fixed - Exam (card 7)", "Self-Study lever 8 Study", "Work fixed - x", "Personal open - x", "undefined fixed - x"],
  )
  assert.equal(rows[0].start, "09:00", "times stay 24-hour, zero padded")
})

test("header: mode, clock and day progress", () => {
  const { app } = setup()
  const grind = must(app.find("GRIND"), "GRIND")
  assert.equal(app.cell(grind.x, grind.y).fg, "#ff4d5e")
  assert.ok(app.find("13:30:00"))
  // Midnight to midnight: 13:30 is 56% of the day, whatever is planned.
  assert.ok(app.find(" 56%"))
})

test("reminder sits under the habits at the bottom right; narrow screens keep it in the footer", () => {
  const { app } = setup()
  const rem = must(app.find("Crunches + push-ups in breaks"), "the reminder")
  const habits = must(app.find("HABITS"), "HABITS")
  assert.ok(rem.y > habits.y, "below the habit strips")
  assert.ok(rem.x > 90, "in the right column")
  assert.ok(app.find("REMINDER"))
  assert.ok(app.find("Calculus exam prep  13:20-14:20  School  Lever: Learn"))
  app.resize(100, 30)
  const help = must(app.find("n new"), "the key help")
  const low = must(app.find("Crunches + push-ups in breaks"), "the reminder")
  assert.equal(help.y, low.y + 1, "in the footer, above the key help")
})

test("heat map shows the Dec 8 cell; habit streaks count Done, Partly breaks", () => {
  const { app } = setup()
  const head = must(app.find("LEVERS last 8 weeks"), "the heat map")
  // Dec 8, 2026 is a Tuesday (row 2) in the current, last column (week 8).
  assert.equal(app.cell(head.x + 4 + 7 * 2, head.y + 2).text, "■")
  assert.equal(app.cell(head.x + 4 + 7 * 2, head.y + 1).text, "·", "Dec 7 has no lever day")
  assert.equal(app.cell(head.x + 4 + 7 * 2, head.y + 3).text, "■", "today counts from the plan: Dec 9 has a cell")
  assert.ok(app.find("Wed 12-09"), "the latest lever day is today's, from the plan")
  const panel = app.screen().map((l) => l.slice(head.x))
  const line = (name: string) => panel.find((l) => l.startsWith(name)) || ""
  assert.match(line("Writing"), /Writing\s+2d \/2/)
  assert.match(line("Reading "), /0d \/0/)
  // Writing's strip: Dec 7 and Dec 8 Done, today (Dec 9) not logged yet.
  const w = app.find("Writing       2d /2")!
  const right = app.screen()[w.y].trimEnd()
  assert.ok(right.endsWith("■ ■ ·"), right)
})

test("keys: days, today, selection, o opens a card; v lists, no calendar dots", () => {
  const { app, opened } = setup()
  app.press("right")
  assert.ok(app.find("Thu Dec 10, 2026"))
  app.press("t")
  assert.ok(app.find("Wed Dec 9, 2026"))
  // From Calculus, down reaches Statistics & Data, which has no card.
  app.press("down")
  app.press("o")
  assert.ok(app.find("This block has no card."))
  assert.deepEqual(opened, [])
  // Up twice reaches Usman project, card 13.
  app.press("up")
  app.press("up")
  assert.ok(app.find("Usman project  12:45-13:20"))
  app.press("o")
  assert.deepEqual(opened, ["https://cards.example.com/c/13"])
  app.press("v")
  assert.ok(app.find("12:45-13:20 "), "the list shows time ranges")
  assert.ok(!app.screen().some((l) => l.includes("●")), "no calendar dots")
})

test("a failing CLI shows a footer notice and the app keeps running", async () => {
  const usman = createUsman({
    dataDir: dataDir(),
    clock: makeClock("2026-12-09T13:30"),
    config: TEST_CONFIG,
    fetchEvents: async () => ({ events: [], sources: [], errors: ["HEY: timed out"] }),
    fetchCards: async () => {
      throw new Error("Fizzy: command not found")
    },
    open: async () => {},
  })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys })
  // The real app redraws through runApp's app.redraw(); a test app redraws on resize.
  usman.start(
    () => {},
    () => {},
  )
  await new Promise((r) => setTimeout(r, 20))
  app.resize(140, 45)
  assert.ok(app.find("HEY: timed out. Showing cached events."))
  assert.ok(app.find("Fizzy: command not found. Showing cached cards."))
  assert.ok(app.find("13:20 Calculus"), "the plan still shows")
})

test("focus shows on dark and light terminals: lighter shade + bright bar on dark, dark shade on light", () => {
  for (const [background, bg, bar] of [
    ["#1e1e2e", SEL_BG_DARK, "#ffffff"],
    [undefined, SEL_BG_DARK, "#ffffff"], // unknown counts as dark
    ["#ffffff", SEL_BG, "#4750b0"],
  ] as const) {
    const usman = createUsman({ dataDir: dataDir(), clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
    const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys, background })
    // Lanes: from the current block, down to 14:30 Statistics & Data (an 80-minute block with a body).
    app.press("down")
    const sys = block(app, "14:30", "Statistics & Data")
    assert.equal(app.cell(sys.x, sys.y).bg, bg, `${background}: title line shaded`)
    assert.equal(app.cell(sys.x, sys.y + 1).text, "┃", `${background}: bright edge`)
    assert.equal(app.cell(sys.x, sys.y + 1).fg, bar)
    // List: the focused row is shaded and starts with a bar.
    app.press("v")
    const row = app.find("14:30-15:50")!
    assert.equal(app.cell(row.x - 1, row.y).text, "▌")
    assert.equal(app.cell(row.x - 1, row.y).fg, bar)
    assert.equal(app.cell(row.x, row.y).bg, bg)
  }
})

test("actual view: what you wrote is drawn over a guess that starts on the same screen row", () => {
  const dir = dataDir()
  // Nothing is planned before 08:00, so both land in the last lane. At 140x60 a row is 20 minutes:
  // 06:20-06:38 and the guess from 06:38 both start on the 06:20 row.
  writeFileSync(join(dir, "actual-2026-12-09.json"), JSON.stringify({ date: "2026-12-09", entries: [
    { start: "06:20", end: "06:38", title: "Mine", source: "you" },
    { start: "06:38", end: "06:47", title: "Guess", source: "aw" },
  ] }))
  const usman = createUsman({ dataDir: dir, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, fetchEvents: async () => fetched(), fetchCards: async () => [], open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 60, view: usman.view, keys: usman.keys })
  app.press("a")
  for (let i = 0; i < 10; i++) app.press("pageup")
  must(app.find("06:00"), "the 06:00 row on screen")
  // A written entry has a solid ┃ edge, a guess a dashed ╏; the lane is narrow, so the title is cut.
  assert.ok(app.find("┃ + M"), "your entry is hidden under the guess")
})
