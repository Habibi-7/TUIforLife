// Everything the mouse does, the block menu and the finder, through the mouse reports and keys a terminal sends.
// Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import { by } from "../src/log.ts"
import { makeClock, rowOf } from "../src/model.ts"
import { compound, pace } from "../src/compound.ts"
import { loadCache } from "../src/sources.ts"
import { planOf, readActual, readPlan, readStreaks, writePlan } from "../src/store.ts"
import { createUsman } from "../src/view.ts"

const DAY = "2026-12-09"
/** The sample day at 45 rows: 30 minutes a row. Mouse codes: 0 left, 2 right, 32 a drag, 35 a move. */
function setup(now = `${DAY}T13:30`, columns = 140) {
  const d = mkdtempSync(join(tmpdir(), "usman-behaviors-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  const usman = createUsman({ dataDir: d, clock: makeClock(now), config: TEST_CONFIG, ...quiet, open: async () => {}, writeCache: true })
  const app = createTestApp({ columns, rows: 45, view: usman.view, keys: usman.keys, mouse: true })
  const mouse = (code: number, x: number, y: number, up = false) => app.input(`\x1b[<${code};${x + 1};${y + 1}${up ? "m" : "M"}`)
  const at = (what: string) => must(app.find(what), `${what} on screen`)
  const row = (title: string) => must(must(readPlan(d, DAY), "the plan").rows.find((r) => r.title === title), title)
  const file = () => JSON.stringify(readPlan(d, DAY))
  const click = (x: number, y: number) => app.click(x, y)
  const dragTo = (x: number, y: number, x1: number, y1: number) => {
    mouse(0, x, y)
    mouse(32, x1, y1)
    mouse(0, x1, y1, true)
  }
  return { d, usman, app, mouse, at, row, file, click, dragTo }
}
const STATS = "Statistics & Data Analysis"

test("dragging a block changes its time and lane when it's let go, and u puts it back", () => {
  const { app, mouse, at, row, file } = setup()
  const before = file()
  const from = at("14:30 Stat")
  const habits = at("HABITS").x + 2
  mouse(0, from.x + 3, from.y)
  mouse(32, habits, from.y + 4)
  assert.ok(app.find("16:30-17:50 S"), "it shows where it would land")
  assert.ok(app.find("esc leave it as it was"))
  assert.equal(file(), before, "nothing is saved while dragging")
  mouse(0, habits, from.y + 4, true)
  assert.deepEqual([row(STATS).start, row(STATS).end, row(STATS).kind], ["16:30", "17:50", "habit"])
  app.press("u")
  assert.deepEqual([row(STATS).start, row(STATS).end, row(STATS).kind], ["14:30", "15:50", "fixed"])
})

test("dragging a block's last row changes when it ends, and it can't end before it starts", () => {
  const { mouse, at, row } = setup()
  const from = at("14:30 Stat")
  mouse(0, from.x + 3, from.y + 2)
  mouse(32, from.x + 3, from.y + 3)
  mouse(0, from.x + 3, from.y + 3, true)
  assert.deepEqual([row(STATS).start, row(STATS).end], ["14:30", "16:15"])
  mouse(0, from.x + 3, from.y + 3)
  mouse(32, from.x + 3, from.y - 5)
  mouse(0, from.x + 3, from.y - 5, true)
  assert.deepEqual([row(STATS).start, row(STATS).end], ["14:30", "14:35"])
})

test("Esc, or letting go where it was, leaves a dragged block alone; other keys wait", () => {
  const { app, usman, mouse, at, file } = setup()
  const before = file()
  const from = at("14:30 Stat")
  mouse(0, from.x + 3, from.y)
  mouse(32, from.x + 3, from.y + 3)
  app.press("right")
  app.press("D")
  assert.equal(usman.state.day, DAY)
  app.press("escape")
  mouse(0, from.x + 3, from.y + 3, true)
  assert.equal(usman.state.drag, null)
  mouse(0, from.x + 3, from.y)
  mouse(32, from.x + 3, from.y + 3)
  mouse(32, from.x + 3, from.y)
  mouse(0, from.x + 3, from.y, true)
  assert.equal(file(), before)
  assert.equal(usman.state.undo.length, 0)
})

test("a calendar block that's dragged to another time is marked moved; only another lane isn't a move", () => {
  const { d, usman, app, mouse, at, row } = setup()
  const p = must(readPlan(d, DAY), "the plan")
  writePlan(d, planOf(p, { rows: p.rows.map((r) => (r.title === STATS ? rowOf(r, { event: "hey:9" }) : r)) }), by("you"))
  usman.tick()
  app.resize(140, 45)
  const from = at("14:30 Stat")
  mouse(0, from.x + 3, from.y)
  mouse(32, at("LEVERS").x + 2, from.y)
  mouse(0, at("LEVERS").x + 2, from.y, true)
  assert.equal(row(STATS).kind, "lever")
  assert.equal(row(STATS).moved, undefined)
  const now = at("14:30 Stat")
  mouse(0, now.x + 3, now.y)
  mouse(32, now.x + 3, now.y + 2)
  mouse(0, now.x + 3, now.y + 2, true)
  assert.equal(row(STATS).start, "15:30")
  assert.equal(row(STATS).moved, true)
})

test("dragging over an empty spot opens the form on that stretch and lane; the length stays for a known name", () => {
  const { app, mouse, at, row } = setup()
  const y = at("16:00").y
  const x = at("HABITS").x + 2
  mouse(0, x, y)
  mouse(32, x, y + 2)
  mouse(0, x, y + 2, true)
  assert.ok(app.find("16:00-17:30"))
  app.type("Reading")
  app.press("enter")
  const made = row("Reading")
  assert.ok(made)
  assert.ok(app.find("Added Reading, 16:00-17:30."))
})

test("a plain click only selects", () => {
  const { app, usman, at, file } = setup()
  const before = file()
  const from = at("14:30 Stat")
  app.click(from.x + 3, from.y)
  assert.ok(app.find(`${STATS}  14:30-15:50`), "its details are in the footer")
  assert.equal(usman.state.drag, null)
  assert.equal(file(), before)
})

test("right-click opens the block's menu; the pointer picks, a click runs it, a click outside closes it", () => {
  const { app, usman, mouse, at, row, file } = setup()
  const from = at("14:30 Stat")
  mouse(2, from.x + 3, from.y)
  mouse(2, from.x + 3, from.y, true)
  assert.ok(app.find("Take it off the day"))
  const before = file()
  mouse(0, 1, 1)
  mouse(0, 1, 1, true)
  assert.equal(usman.state.menu, null)
  assert.equal(file(), before)
  mouse(2, from.x + 3, from.y)
  const lever = at("Put it in Lever")
  mouse(35, lever.x, lever.y)
  assert.equal(must(usman.state.menu, "the menu").items[must(usman.state.menu, "the menu").at].label, "Put it in Lever")
  mouse(0, lever.x, lever.y)
  assert.equal(row(STATS).kind, "lever")
  assert.equal(usman.state.menu, null)
})

test("Space opens the menu on the selected block: arrows and Enter, or the key itself; Esc closes it", () => {
  const { app, usman, row } = setup()
  app.press("up")
  app.press("space")
  assert.ok(app.find("╭─ Usman project"))
  app.press("escape")
  assert.equal(usman.state.menu, null)
  app.press("space")
  app.press("x")
  assert.equal(row("Usman project").skipped, true)
  app.press("escape")
  app.press("space")
  assert.ok(app.find("Count it again"), "it says what the key does to this block now")
  for (let i = 0; i < 3; i++) app.press("down")
  app.press("enter")
  assert.equal(row("Usman project").skipped, undefined)
})

test("/ finds a block on any day and goes to it", () => {
  const { d, app, usman } = setup()
  const p = must(readPlan(d, DAY), "the plan")
  writePlan(d, planOf(p, { date: "2026-12-14", rows: [rowOf({ start: "09:00", end: "10:00", title: "Dentist", kind: "fixed" }), rowOf({ start: "11:00", end: "12:00", title: "Dentist follow-up", kind: "fixed" })] }), by("you"))
  app.press("/")
  assert.equal(must(usman.state.find, "the finder").filter.count, 19)
  app.type("dent")
  assert.ok(app.find("Mon Dec 14 09:00  Dentist"))
  app.press("down")
  app.press("enter")
  assert.equal(usman.state.find, null)
  assert.equal(usman.state.day, "2026-12-14")
  assert.ok(app.find("Dentist follow-up  11:00-12:00"), "it's selected")
  // Letters that are keys elsewhere are only typed here, and Esc changes nothing.
  app.press("/")
  app.type("qqq")
  assert.ok(app.find("No block with that name or date."))
  app.press("enter")
  app.press("escape")
  assert.equal(usman.state.day, "2026-12-14")
})

// ---------- the side panel ----------
/** A plan file without its block ids, which its first save adds. */
const bare = (json: string) => json.replace(/,"id":"b_\w+"/g, "")
/** The square of a habit `ago` days back: 11 days show, two cells each. */
const square = (from: { x: number; y: number }, ago: number) => ({ x: from.x + 22 + (10 - ago) * 2, y: from.y })

test("clicking a habit's square answers for that day's block, and clicking again takes it back", () => {
  const { d, usman, at, row, click } = setup()
  const today = square(at("Writing       2d"), 0)
  click(today.x, today.y)
  assert.ok(readActual(d, DAY).entries.some((e) => e.block === row("Writing").id), "the block is marked done")
  assert.ok(at("Writing       3d"))
  click(today.x, today.y)
  assert.equal(row("Writing").missed, undefined, "taken back, not answered with a no")
  assert.ok(!readActual(d, DAY).entries.some((e) => e.block === row("Writing").id))
  assert.ok(at("Writing       2d"), "the streak is as it was")
  assert.equal(usman.state.day, DAY)
})

test("a habit's day logged by hand, or with no block, changes its own log; u restores it exactly", () => {
  const { d, app, at, click } = setup()
  const before = JSON.stringify(readStreaks(d))
  const yesterday = square(at("Writing       2d"), 1)
  click(yesterday.x, yesterday.y)
  assert.ok(!must(readStreaks(d).habits.find((h) => h.name === "Writing"), "Writing").days.some((x) => x.date === "2026-12-08" && x.result === "Done"))
  assert.equal(readPlan(d, "2026-12-08"), null, "no plan is made up for that day")
  app.press("u")
  assert.equal(JSON.stringify(readStreaks(d)), before)
  assert.equal(readPlan(d, "2026-12-08"), null)
})

test("a habit's day before the score starts can't be changed", () => {
  const { d, app, at, click } = setup()
  const before = JSON.stringify(readStreaks(d))
  const early = square(at("Writing       2d"), 4)
  click(early.x, early.y)
  assert.ok(app.find("Your score starts on Dec 8"))
  assert.equal(JSON.stringify(readStreaks(d)), before)
})

test("a click answers for another day's block without leaving today, and u undoes it from there", () => {
  const { d, usman, app, at, click } = setup("2026-12-10T09:00")
  const y = square(at("Writing"), 1)
  const before = readPlan(d, DAY)
  click(y.x, y.y)
  assert.equal(usman.state.day, "2026-12-10")
  assert.ok(readActual(d, DAY).entries.some((e) => e.title === "Writing" && e.block))
  app.press("u")
  assert.equal(usman.state.day, "2026-12-10")
  assert.ok(!readActual(d, DAY).entries.some((e) => e.title === "Writing" && e.block))
  assert.equal(bare(JSON.stringify(readPlan(d, DAY))), bare(JSON.stringify(before)))
})

test("clicking a habit's name plans it, goes to its next block, or finds them all", () => {
  const { app, usman, at, click } = setup()
  const name = at("Writing       2d")
  click(name.x, name.y)
  assert.ok(app.find("Go to the next one: today 22:20"))
  app.press("g")
  assert.ok(app.find("Writing  22:20-22:40"), "selected")
  click(name.x, name.y)
  app.press("n")
  assert.equal(must(usman.state.form, "the form").fields[0].text, "Writing")
  app.press("escape")
  click(name.x, name.y)
  app.press("/")
  assert.equal(must(usman.state.find, "the finder").query, "Writing")
})

test("hovering says what's there, and any key puts it away", () => {
  const { app, mouse, at } = setup()
  const s = square(at("Writing       2d"), 1)
  mouse(35, s.x, s.y)
  assert.ok(app.find("Writing, Tue Dec 8"))
  app.press("down")
  assert.ok(!app.find("Writing, Tue Dec 8"))
  const lever = at("Mon · ")
  mouse(35, lever.x + 4 + 14, lever.y + 1)
  assert.ok(app.find("Tue Dec 8: 67%"))
})

test("clicking a square in LEVERS or a day on the curve goes to that day", () => {
  const { usman, app, at, click } = setup()
  const lever = at("Mon · ")
  click(lever.x + 4 + 14, lever.y + 1)
  assert.equal(usman.state.day, "2026-12-08")
  click(at("↩ today").x, 0)
  assert.equal(usman.state.day, DAY)
  const plot = must(usman.state.plot, "the curve").rect
  click(plot.x + 3, plot.y + 2)
  assert.equal(usman.state.day, "2026-12-08")
  // A day that hasn't come stays where it is.
  click(plot.x + plot.columns - 1, plot.y + 2)
  assert.equal(usman.state.day, "2026-12-08")
  app.press("t")
})

test("the wheel zooms the curve; from far out it always comes back to your first day", () => {
  const { usman, app, mouse, dragTo } = setup()
  app.press("g")
  const plot = () => must(usman.state.plot, "the curve")
  const p = plot().rect
  const right = p.x + p.columns - 2
  for (const x of [right, p.x + 15, p.x]) {
    for (let i = 0; i < 60; i++) mouse(65, x, p.y + 1)
    assert.ok(plot().days > 700, `${plot().days} days from ${plot().from}`)
    for (let i = 0; i < 60; i++) mouse(64, x, p.y + 1)
    assert.ok(plot().days <= 6, `in: ${plot().days} days from ${plot().from}`)
    assert.ok(plot().from < 1.5, `from the column ${x - p.x}, day ${plot().from} is at the left`)
  }
  app.press("0")
  assert.ok(app.find("COMPOUNDING  1 year"))
  // Moved along by hand, it zooms where it was put.
  dragTo(p.x + 20, p.y + 1, p.x + 5, p.y + 1)
  const from = plot().from
  assert.ok(from > 100)
  assert.equal(usman.state.day, DAY, "a drag isn't a click")
  for (let i = 0; i < 5; i++) mouse(64, p.x + 15, p.y + 1)
  assert.ok(plot().from > from)
})

test("G draws the curve over the plan, where clicks can't touch blocks; Esc brings the plan back", () => {
  const { usman, app, file, dragTo } = setup()
  const before = file()
  app.press("G")
  assert.ok(must(usman.state.plot, "the curve").rect.columns > 70)
  assert.ok(!app.find("14:30 Stat"))
  dragTo(20, 20, 20, 25)
  app.click(2, 20)
  assert.equal(file(), before)
  assert.equal(usman.state.form, null)
  app.press("escape")
  assert.ok(app.find("14:30 Stat"))
})

test("dragging the edges resizes the panel and the curve, it's remembered, and a double-click resets it", () => {
  const { d, usman, app, at, click, dragTo } = setup()
  const c = at("COMPOUNDING")
  dragTo(c.x - 2, 20, c.x - 22, 20)
  assert.equal(at("COMPOUNDING").x, c.x - 20)
  assert.equal(loadCache(d).layout.side, 66)
  const chart = usman.state.parts.chart
  dragTo(chart.x + 5, chart.y + chart.rows, chart.x + 5, chart.y + chart.rows - 2)
  assert.equal(usman.state.parts.chart.rows, chart.rows - 2)
  assert.ok(app.find("HABITS"), "the rest still fits")
  click(c.x - 22, 20)
  click(c.x - 22, 20)
  assert.equal(at("COMPOUNDING").x, c.x)
  assert.equal(loadCache(d).layout.side, null)
})

test("on a narrow screen the strip under the plan resizes", () => {
  const { usman, dragTo } = setup(undefined, 100)
  const strip = usman.state.parts.strip
  dragTo(10, strip.y - 1, 10, strip.y - 6)
  assert.equal(usman.state.parts.strip.rows, strip.rows + 5)
})

test("the pace needs three finished days", () => {
  const day = (date: string, score: number) => ({ date, score, items: [] })
  const s = (n: number) => compound({ levers: { days: [day("2026-12-08", 1), day("2026-12-09", 1), day("2026-12-10", 0.5)].slice(0, n) }, habits: [] }, `2026-12-${8 + n}`)
  assert.equal(pace(s(2), "2026-12-10"), null)
  assert.ok(Math.abs(must(pace(s(3), "2026-12-11"), "a pace") - (1.01 * 1.01) ** (1 / 3)) < 1e-12)
})

// ---------- the hours, and the rest of the day ----------
test("the wheel over the hours zooms them, keeping the time under the pointer; 0 goes back", () => {
  const { usman, app, mouse, at } = setup()
  const scale = () => must(usman.state.lanesView, "the lanes").scale
  assert.equal(scale(), 30)
  const y = at(" 16:00").y
  mouse(64, 2, y)
  mouse(64, 2, y)
  assert.equal(scale(), 15)
  assert.equal(at(" 16:00").y, y)
  app.press("Z")
  assert.equal(scale(), 20)
  app.press("0")
  assert.equal(scale(), 30)
})

test("> pushes a block and everything after it, but not fixed blocks; one u takes it all back", () => {
  const { app, file, row, at, click } = setup()
  const before = file()
  const math = at("19:05 Math")
  click(math.x + 2, math.y)
  app.press(">")
  assert.equal(row("Math").start, "19:20")
  assert.equal(row("Writing").start, "22:35")
  assert.equal(row("Volleyball").start, "19:40", "fixed")
  assert.equal(row("Dinner").start, "17:20", "before it")
  app.press("u")
  assert.equal(bare(file()), bare(before))
})

test("Space while dragging takes the rest of the day along; no room says so and changes nothing", () => {
  const { app, file, mouse, row, at } = setup()
  const before = file()
  const dinner = at("17:20 Di")
  mouse(0, dinner.x + 2, dinner.y)
  mouse(32, dinner.x + 2, dinner.y + 1)
  app.press("space")
  assert.ok(app.find("leave the rest"))
  mouse(0, dinner.x + 2, dinner.y + 1, true)
  assert.equal(row("Dinner").start, "17:45")
  assert.equal(row("Piano").start, "18:25")
  app.press("u")
  assert.equal(bare(file()), bare(before))
  mouse(0, dinner.x + 2, dinner.y)
  mouse(32, dinner.x + 2, dinner.y + 6)
  app.press("space")
  mouse(0, dinner.x + 2, dinner.y + 6, true)
  assert.ok(app.find("Nothing changed:"))
  assert.equal(bare(file()), bare(before))
})

test("the footer's hints are buttons, and the wheel turns a time in the form", () => {
  const { app, usman, mouse, at, click } = setup()
  const hint = at("n new")
  click(hint.x, hint.y)
  const form = must(usman.state.form, "n opens the form")
  const when = at("When")
  const was = form.fields[1].text
  mouse(65, when.x + 14, when.y)
  assert.equal(form.at, 1)
  assert.notEqual(form.fields[1].text, was)
  const esc = at("esc cancel  ".trimEnd())
  assert.ok(esc)
  const line = app.screen().length - 1
  click(app.screen()[line].indexOf("esc"), line)
  assert.equal(usman.state.form, null)
})
