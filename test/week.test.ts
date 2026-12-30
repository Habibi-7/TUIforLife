// The week: where blocks land, moving them between days, and every key and mouse action, driven
// through the dashboard the way a terminal would. Run: npm test
import assert from "node:assert/strict"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { heyEvent, must, quiet, TEST_CONFIG } from "./setup.ts"
import { weekData } from "./week-data.ts"
import { by } from "../src/log.ts"
import { blockKey, type CalEvent, makeClock, type Row, rowOf, toMin } from "../src/model.ts"
import { checkRow, planOf, planPath, readActual, readPlan, syncPlan, writePlan } from "../src/store.ts"
import { createUsman } from "../src/view.ts"
import { busy, placeDay } from "../src/week-lay.ts"
import { addBlock, copyBlock, moveBlock } from "../src/week-move.ts"
import { createWeek } from "../src/week.ts"

const [MON, TUE, WED, THU, FRI, SAT, SUN] = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]
const block = (start: string, end: string, title: string, kind = "open", event?: string): Row => checkRow({ start, end, title, kind, event })
const titles = (d: string, day: string) => (readPlan(d, day)?.rows ?? []).map((r) => `${r.start}-${r.end} ${r.title}`)

/** The dashboard on the week, at 45 rows: 30 minutes a row, 07:00 on top. */
function setup(columns = 140, rows = 45, d = weekData(), events: CalEvent[] = []) {
  const usman = createUsman({ dataDir: d, clock: makeClock(`${WED}T13:30`), config: TEST_CONFIG, ...quiet, open: async () => {} })
  usman.state.cache.calendar.events = events
  const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys, mouse: true })
  app.press("W")
  const rest = () => {
    app.advance(16)
    app.advance(400)
  }
  const mouse = (code: number, x: number, y: number, up = false) => app.input(`\x1b[<${code};${x + 1};${y + 1}${up ? "m" : "M"}`)
  const at = (what: string) => must(app.find(what), `${what} on screen`)
  const x = (day: string) => at(day).x
  const y = (time: string) => at(` ${time}`).y
  const dragTo = (x0: number, y0: number, x1: number, y1: number) => {
    mouse(0, x0, y0)
    mouse(32, x1, y1)
    mouse(0, x1, y1, true)
  }
  const row = (day: string, title: string) => must(must(readPlan(d, day), "the plan").rows.find((r) => r.title === title), title)
  return { d, usman, app, mouse, at, x, y, dragTo, row, rest }
}

test("placeDay: overlaps share the width, neighbors that only meet in a row don't, and a lone block has it all", () => {
  const rows = [block("09:00", "11:00", "Shift"), block("10:00", "10:30", "Call"), block("12:00", "13:20", "A"), block("13:20", "14:00", "B")]
  const s = placeDay(rows, 30, 18)
  assert.deepEqual(s.map((p) => [p.x, p.w, p.y0, p.y1]), [[0, 9, 18, 21], [9, 9, 20, 20], [0, 18, 24, 25], [0, 18, 26, 27]])
})

test("placeDay: habits in the way shrink to marks when there's no room, and only then", () => {
  const rows = [block("10:00", "12:00", "Thesis", "lever"), block("10:00", "10:30", "Writing", "habit"), block("10:00", "10:20", "Stretch", "habit")]
  const tight = placeDay(rows, 30, 12)
  assert.deepEqual(tight.map((p) => [p.mark, p.x, p.w]), [[false, 0, 10], [true, 11, 1], [true, 10, 1]])
  assert.ok(placeDay(rows, 30, 27).every((p) => !p.mark))
})

test("placeDay on random days: every block is inside the column and none covers another", () => {
  let seed = 7
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let k = 0; k < 400; k++) {
    const rows = Array.from({ length: rnd(9) }, (_v, i) => {
      const start = rnd(280) * 5
      const end = Math.min(1439, start + 5 + rnd(30) * 5)
      const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
      return block(hm(start), hm(end), `b${i}`, ["open", "lever", "habit"][rnd(3)])
    }).sort((a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end))
    const width = 20 + rnd(12)
    const s = placeDay(rows, [5, 15, 30, 60][rnd(4)], width)
    const cells = new Set<number>()
    for (const p of s) {
      assert.ok(p.x >= 0 && p.w >= 1 && p.x + p.w <= width && p.y1 >= p.y0, JSON.stringify(p))
      for (let y = p.y0; y <= p.y1; y++)
        for (let x = p.x; x < p.x + p.w; x++) {
          assert.ok(!cells.has(y * 100 + x), `two blocks at ${x},${y} (day ${k})`)
          cells.add(y * 100 + x)
        }
    }
  }
})

test("busy counts an overlap once", () => {
  assert.equal(busy([block("09:00", "11:00", "a"), block("10:00", "10:30", "b"), block("10:30", "12:00", "c")]), 180)
})

test("moving a block across days keeps its fields and id, and leaves its calendar event behind for good", () => {
  const d = weekData()
  const lunch = { ...heyEvent(42, "Lunch with Priya", "17:00", "18:00"), starts_at: `${THU}T17:00:00Z`, ends_at: `${THU}T18:00:00Z` }
  const was = must(readPlan(d, THU)?.rows.find((r) => r.event === "hey:42"), "lunch")
  writePlan(d, planOf(must(readPlan(d, THU), "thu"), { rows: must(readPlan(d, THU), "thu").rows.map((r) => (r.event === "hey:42" ? rowOf(r, { card: 9, why: "birthday", moved: true }) : r)) }), by("you"))
  const saved = moveBlock(d, THU, must(was.id, "an id"), FRI, 15 * 60, 16 * 60, [lunch], by("you"))
  assert.deepEqual([saved.id, saved.start, saved.end, saved.card, saved.why, saved.cal, saved.event, saved.moved], [was.id, "15:00", "16:00", 9, "birthday", "Personal", undefined, undefined])
  const thu = must(readPlan(d, THU), "thursday")
  assert.deepEqual(thu.removed, ["hey:42"])
  // The calendar syncs both days: it comes back on neither.
  assert.ok(!syncPlan(thu, [lunch], THU, ["hey"]).plan.rows.some((r) => r.title === "Lunch with Priya"))
  assert.equal(syncPlan(must(readPlan(d, FRI), "friday"), [lunch], FRI, ["hey"]).plan.rows.filter((r) => r.title === "Lunch with Priya").length, 1)
})

test("a block moved to a day with its own event of that name stays a block of its own after a sync", () => {
  const d = weekData()
  const algebra = { ...heyEvent(77, "Linear Algebra", "14:00", "15:15"), starts_at: `${FRI}T14:00:00Z`, ends_at: `${FRI}T15:15:00Z` }
  const id = must(readPlan(d, THU)?.rows.find((r) => r.title === "Linear Algebra")?.id, "an id")
  moveBlock(d, THU, id, FRI, 16 * 60, 17 * 60, [algebra], by("you"))
  const synced = syncPlan(must(readPlan(d, FRI), "friday"), [algebra], FRI, ["hey"]).plan.rows.filter((r) => r.title === "Linear Algebra")
  assert.deepEqual(synced.map((r) => [r.start, r.event]), [["09:00", "hey:77"], ["16:00", undefined]])
})

test("days without a plan file keep their calendar's blocks when one moves out or in", () => {
  const d = weekData()
  const [mon, tue] = ["2026-12-14", "2026-12-15"]
  const ev = (id: number, title: string, day: string, h: number): CalEvent => ({ id: `hey:${id}`, title, starts_at: `${day}T${h}:00:00Z`, ends_at: `${day}T${h + 1}:00:00Z`, calendar: { id: "hey:101", name: "" } })
  const events = [ev(1, "Physics", mon, 14), ev(2, "Chess", mon, 16), ev(3, "Seminar", tue, 15)]
  moveBlock(d, mon, "hey:1", tue, 13 * 60, 14 * 60, events, by("you"))
  assert.deepEqual(titles(d, mon), ["11:00-12:00 Chess"])
  assert.deepEqual(titles(d, tue), ["10:00-11:00 Seminar", "13:00-14:00 Physics"])
  assert.deepEqual(readPlan(d, mon)?.removed, ["hey:1"])
  assert.equal(must(readPlan(d, tue), "tuesday").rows[0].event, "hey:3")
  addBlock(d, "2026-12-16", "Thesis chapter two", "lever", 600, 660, events, by("you"))
  assert.deepEqual(titles(d, "2026-12-16"), ["10:00-11:00 Thesis chapter two"])
})

test("a move that can't be is refused with a reason, and changes nothing", () => {
  const d = weekData()
  const before = [WED, TUE, MON, SUN].map((x) => JSON.stringify(readPlan(d, x)))
  const id = (day: string, title: string) => must(readPlan(d, day)?.rows.find((r) => r.title === title)?.id, title)
  assert.throws(() => moveBlock(d, TUE, id(TUE, "Reading"), SUN, 23 * 60 + 30, 24 * 60 + 30, [], by("you")), /past midnight/)
  assert.throws(() => moveBlock(d, MON, id(MON, "Run"), SUN, 600, 645, [], by("you")), /marked done on Mon Dec 7/)
  assert.throws(() => moveBlock(d, TUE, "b_gone", SUN, 600, 645, [], by("you")), /changed meanwhile/)
  assert.deepEqual([WED, TUE, MON, SUN].map((x) => JSON.stringify(readPlan(d, x))), before)
})

test("a skip or a no stays with the day it was about", () => {
  const d = weekData()
  const mon = must(readPlan(d, MON), "monday")
  writePlan(d, planOf(mon, { rows: mon.rows.map((r) => (r.title === "Lunch" ? rowOf(r, { missed: true, why: "overslept" }) : r)) }), by("you"))
  const id = must(mon.rows.find((r) => r.title === "Lunch")?.id, "an id")
  const saved = moveBlock(d, MON, id, SAT, 780, 820, [], by("you"))
  assert.deepEqual([saved.missed, saved.why], [undefined, undefined])
})

test("the week shows seven days, the numbers, the verdicts, and red now on today", () => {
  const { app, at, y } = setup()
  const head = app.screen()[at("Mon 7").y]
  for (const day of ["Mon 7", "Tue 8", "Wed 9", "Thu 10", "Fri 11", "Sat 12", "Sun 13"]) assert.ok(head.includes(day), day)
  const top = app.screen()[at("Dec 7-13, 2026").y]
  assert.match(top, /this week +levers 4h of 18h done .* 41% full/)
  assert.match(app.screen()[at("Mon 7").y + 1], /7h40.*free/)
  assert.match(app.screen()[at("Thesis chapter").y], /Thesis chapter +✓/)
  assert.match(app.screen()[at("Report update").y], /Report update +(│|$)/, "no sign when nobody said")
  assert.equal(app.cell(at("Wed 9").x, at("Wed 9").y).fg, "#ff4d5e")
  const now = app.screen().findIndex((l) => l.startsWith(" 13:30"))
  assert.ok(now > y("13:00"))
  assert.equal(app.cell(1, now).fg, "#ff4d5e")
})

test("dragging a block to another day shows where it lands, saves both days, and one u takes it all back", () => {
  const { d, app, mouse, at, x, row, usman } = setup()
  const from = at("Usman project")
  const sat = app.screen().findIndex((l) => l.lastIndexOf("Usman project") > x("Sat 12") - 2)
  assert.ok(from && sat > 0)
  const before = [JSON.stringify(readPlan(d, SAT)), existsSync(planPath(d, SUN))]
  mouse(0, x("Sat 12") + 2, sat)
  mouse(32, x("Sun 13") + 2, sat + 4)
  assert.ok(app.find("12:00-15:00"), "the ghost has the new times")
  assert.ok(app.find("Usman project: Sun Dec 13, 12:00-15:00"))
  app.press("v")
  assert.equal(usman.state.page, "week", "keys wait while a block is in the air")
  assert.equal(JSON.stringify(readPlan(d, SAT)), before[0], "nothing is saved while dragging")
  mouse(0, x("Sun 13") + 2, sat + 4, true)
  assert.deepEqual(titles(d, SAT), ["15:00-16:30 Tennis with Alex"])
  assert.equal(row(SUN, "Usman project").start, "12:00")
  assert.ok(app.find("Sun Dec 13  Usman project  12:00-15:00"), "it stays selected")
  app.press("u")
  assert.deepEqual([JSON.stringify(readPlan(d, SAT)), existsSync(planPath(d, SUN))], before)
})

test("⌥ while dragging, or c, leaves a copy there: same task, its own block, and u takes it off", () => {
  const { d, app, mouse, x, row, usman } = setup()
  const sat = app.screen().findIndex((l) => l.lastIndexOf("Usman project") > x("Sat 12") - 2)
  const first = row(SAT, "Usman project")
  const drop = (code: number, key: string) => {
    mouse(code, x("Sat 12") + 2, sat)
    mouse(32 + code, x("Sun 13") + 2, sat + 4)
    if (key) app.press(key)
    assert.ok(app.find("+ Usman project"), "it says it's a copy")
    mouse(code, x("Sun 13") + 2, sat + 4, true)
  }
  for (const [code, key] of [[8, ""], [4, ""], [0, "c"]] as [number, string][]) {
    drop(code, key)
    const copy = row(SUN, "Usman project")
    assert.equal(copy.start, "12:00")
    assert.deepEqual([copy.kind, copy.lever, copy.card], [first.kind, first.lever, first.card])
    assert.equal(row(SAT, "Usman project").start, first.start, "the first one stays")
    assert.ok(copy.id && copy.id !== row(SAT, "Usman project").id, "it's a block of its own")
    assert.equal(usman.state.drag, null)
    app.press("u")
    assert.equal(existsSync(planPath(d, SUN)), false)
  }
  // c twice in one drag moves it after all.
  mouse(0, x("Sat 12") + 2, sat)
  mouse(32, x("Sun 13") + 2, sat + 4)
  app.press("c")
  app.press("c")
  mouse(0, x("Sun 13") + 2, sat + 4, true)
  assert.ok(!titles(d, SAT).some((t) => t.includes("Usman project")))
})

test("a copy leaves the calendar event, done, skipped and why with the first; c won't put the same block there twice", () => {
  const d = weekData()
  const plan = must(readPlan(d, SAT), "the plan")
  const at = plan.rows.findIndex((r) => r.title === "Usman project")
  const rows = plan.rows.map((r, i) => (i === at ? rowOf(r, { card: 7, event: "hey:1", moved: true, skipped: true, why: "No signal" }) : r))
  writePlan(d, planOf(plan, { rows }), by("you"))
  const was = must(readPlan(d, SAT), "the plan").rows[at]
  const start = toMin(was.start)
  const got = copyBlock(d, SAT, blockKey(was), SUN, start, start + 60, [], by("you"))
  assert.deepEqual([got.card, got.event, got.moved, got.skipped, got.why], [7, undefined, undefined, undefined, undefined])
  assert.deepEqual(must(readPlan(d, SAT), "the plan").rows[at], was)
  assert.throws(() => copyBlock(d, SAT, blockKey(was), SUN, start, start + 60, [], by("you")), /already there/)
  assert.throws(() => copyBlock(d, SAT, blockKey(was), SUN, 1400, 1460, [], by("you")), /past midnight/)
})

test("dragging a calendar block says the calendar still has the old time; its last row changes the end", () => {
  const { d, app, at, x, y, dragTo, row } = setup()
  dragTo(x("Thu 10") + 2, y("12:00"), x("Sun 13") + 2, y("12:00"))
  assert.equal(row(SUN, "Lunch with Priya").start, "12:00")
  assert.ok(app.find("Your calendar still has it on Thu Dec 10, 12:00."))
  assert.deepEqual(readPlan(d, THU)?.removed, ["hey:42"])
  const bottom = at("Tennis with Alex").x < x("Sat 12") - 2 ? y("16:00") : 0
  dragTo(x("Sat 12") + 2, bottom, x("Sat 12") + 2, bottom + 2)
  assert.deepEqual([row(SAT, "Tennis with Alex").start, row(SAT, "Tennis with Alex").end], ["15:00", "17:30"])
  // Within its day a calendar block is only marked moved, as on the day page.
  dragTo(x("Thu 10") + 2, y("09:00"), x("Thu 10") + 2, y("08:00"))
  assert.deepEqual([row(THU, "Linear Algebra").event, row(THU, "Linear Algebra").moved], ["hey:41", true])
})

test("a drop past midnight is refused; Esc and letting go where it was leave the block alone", () => {
  const { d, app, mouse, x, y, usman } = setup()
  const before = JSON.stringify(readPlan(d, FRI))
  const dinner = y("19:00")
  mouse(0, x("Fri 11") + 2, dinner)
  mouse(32, x("Fri 11") + 2, dinner + 8)
  assert.ok(app.find("past midnight"))
  mouse(0, x("Fri 11") + 2, dinner + 8, true)
  assert.ok(app.find("Nothing changed: it would run past midnight"))
  mouse(0, x("Fri 11") + 2, dinner)
  mouse(32, x("Sun 13") + 2, dinner)
  app.press("escape")
  mouse(0, x("Sun 13") + 2, dinner, true)
  mouse(0, x("Fri 11") + 2, dinner)
  mouse(32, x("Sun 13") + 2, dinner)
  mouse(32, x("Fri 11") + 2, dinner)
  mouse(0, x("Fri 11") + 2, dinner, true)
  assert.equal(JSON.stringify(readPlan(d, FRI)), before)
  assert.equal(usman.state.undo.length, 0)
  assert.equal(usman.state.page, "week")
})

test("dragging over an empty stretch names a block in place; Enter saves it, Esc drops it", () => {
  const { d, app, x, y, dragTo, row } = setup()
  dragTo(x("Sun 13") + 2, y("10:00"), x("Sun 13") + 2, y("11:00"))
  assert.ok(app.find("name it"))
  app.type("Quit v")
  assert.ok(app.find("Quit v"), "letters go in the name, not to the dashboard")
  app.press("escape")
  assert.equal(readPlan(d, SUN), null)
  dragTo(x("Sun 13") + 2, y("10:00"), x("Sun 13") + 2, y("11:00"))
  app.type("Thesis")
  app.press("right")
  app.press("enter")
  const made = row(SUN, "Thesis chapter two")
  assert.deepEqual([made.start, made.end, made.kind], ["10:00", "11:30", "lever"], "a known name brings its lane")
  app.press("n")
  app.type("Walk")
  app.press("tab")
  app.press("tab")
  app.press("tab")
  app.press("enter")
  assert.deepEqual([row(SUN, "Walk").start, row(SUN, "Walk").kind], ["11:30", "open"])
})

test("keys: arrows select, Shift+arrows and , . - = move, d x D mean what they do on the day page", () => {
  const { d, app, row } = setup()
  app.press("right")
  assert.ok(app.find("Thu Dec 10  Library shift"), "the block nearest the same time")
  app.press("down")
  assert.ok(app.find("Thu Dec 10  Weekly report  15:00-16:00"))
  app.press(".")
  app.press("=")
  assert.deepEqual([row(THU, "Weekly report").start, row(THU, "Weekly report").end], ["15:15", "16:30"])
  app.press("shift+right")
  assert.deepEqual([row(FRI, "Weekly report").start, row(FRI, "Weekly report").end], ["15:15", "16:30"])
  assert.ok(app.find("Fri Dec 11  Weekly report"), "the selection goes with it")
  app.press("d")
  assert.ok(app.find("Nothing changed: that day hasn't happened yet"))
  app.press("x")
  assert.equal(row(FRI, "Weekly report").skipped, true)
  app.press("D")
  assert.ok(!titles(d, FRI).some((t) => t.includes("Weekly report")))
  for (let k = 0; k < 5; k++) app.press("u")
  assert.equal(row(THU, "Weekly report").start, "15:00")
})

test("d marks a past block done, and d again not done", () => {
  const { d, app, row } = setup()
  app.press("left")
  for (let k = 0; k < 8; k++) app.press("up")
  app.press("down")
  app.press("down")
  assert.ok(app.find("Tue Dec 8  Report update"))
  app.press("d")
  assert.ok(readActual(d, TUE).entries.some((e) => e.title === "Report update" && e.start === "11:00"))
  assert.ok(app.find("✓ done"))
  app.press("d")
  assert.ok(!readActual(d, TUE).entries.some((e) => e.title === "Report update"))
  assert.equal(row(TUE, "Report update").missed, true)
  assert.ok(app.find("✗ not done"))
  app.press("u")
  assert.ok(app.find("✓ done"), "one u takes back the whole press")
  assert.equal(row(TUE, "Report update").missed, undefined)
})

test("[ ] and the words up top change the week, which slides over and comes to rest", () => {
  const { app, at, rest } = setup()
  app.press("]")
  assert.ok(app.frame.animating, "it slides")
  rest()
  assert.ok(!app.frame.animating, "and rests")
  assert.ok(app.find("Dec 14-20, 2026"))
  assert.ok(app.find("next week"))
  assert.ok(app.find("Nothing planned this week."))
  app.click(at("‹ earlier").x, at("‹ earlier").y)
  app.press("[")
  rest()
  assert.ok(app.find("last week"))
  app.press("t")
  rest()
  assert.ok(app.find("Dec 7-13, 2026"))
})

test("a double-click or Enter opens the day on that block; a day's header opens the day; Esc goes back", () => {
  const one = setup()
  const tennis = one.y("15:00")
  one.app.click(one.x("Sat 12") + 2, tennis)
  one.app.click(one.x("Sat 12") + 2, tennis)
  assert.deepEqual([one.usman.state.page, one.usman.state.day], ["plan", SAT])
  assert.ok(one.app.find("Tennis with Alex  15:00-16:30"))
  const two = setup()
  two.app.click(two.at("Mon 7").x, two.at("Mon 7").y)
  assert.deepEqual([two.usman.state.page, two.usman.state.day], ["plan", MON])
  two.app.press("W")
  two.app.press("escape")
  assert.equal(two.usman.state.page, "plan")
})

test("the wheel scrolls the hours; over them, or with z and Z, it zooms; 0 resets", () => {
  const { app, at, y } = setup()
  app.wheel(at("Thu 10").x, y("12:00"), "up")
  assert.ok(app.find(" 06:00"))
  app.press("0")
  assert.ok(!app.find(" 06:00"))
  app.press("z")
  app.press("z")
  app.wheel(at("Thu 10").x, at("Mon 7").y + 8, "down")
  const top = app.screen()[at("Mon 7").y + 2]
  assert.match(top, /│Thesis chapter/)
  assert.match(top, /↑1/, "a name stays with the part in view, and what's above is counted")
  app.press("0")
  const noon = y("12:00")
  app.wheel(2, noon, "up")
  assert.ok(Math.abs(y("12:00") - noon) <= 1, "the hour under the pointer stays")
  assert.ok(!app.find(" 23:00"))
  app.press("Z")
  app.press("Z")
  assert.ok(app.find(" 00:00") || app.find(" 23:00"))
  app.press("0")
  assert.ok(app.find(" 07:00") && app.find(" 23:00"))
})

test("asking can point at blocks and days", () => {
  const d = weekData()
  const week = createWeek({ dataDir: d, clock: makeClock(`${WED}T13:30`), say: () => {}, redraw: () => {}, change: () => true, goBlock: () => {}, editBlock: () => {}, close: () => {}, events: () => [] })
  week.show(FRI)
  createTestApp({ columns: 140, rows: 40, view: (f) => week.draw(f, f.rect), keys: () => false })
  const things = week.things()
  assert.equal(things.filter((t) => t.kind === "day").length, 7)
  const exam = must(things.find((t) => t.text.includes("11:00-13:30 Calculus")), "the exam prep")
  assert.deepEqual([exam.kind, exam.text], ["block", "Fri Dec 11 11:00-13:30 Calculus exam prep"])
  for (const t of things) assert.ok(t.x >= 0 && t.rows > 0 && t.x + t.columns <= 140 && t.y + t.rows <= 40, JSON.stringify(t))
})

test("any size, no data, and a broken file draw without a crash; a broken day says why and isn't overwritten", () => {
  const d = weekData()
  writeFileSync(planPath(d, THU), "{ nope")
  for (const [c, r] of [[80, 24], [100, 30], [200, 60], [80, 9], [120, 40]]) {
    const { app } = setup(c, r, d)
    for (const k of ["down", "z", "z", "Z", "]", "[", "right", "n", "escape"]) app.press(k)
    assert.ok(app.screen().every((l) => l.length <= c))
  }
  const { app, x } = setup(140, 45, d)
  assert.match(app.screen().join("\n"), /plan-2026-12-10/)
  app.click(x("Fri 11") + 2, 14)
  app.press("shift+left")
  assert.ok(app.find("Nothing changed: plan-2026-12-10.json"))
  assert.ok(titles(d, FRI).length === 4)
  const empty = setup(100, 30, join(d, "none"))
  assert.ok(empty.app.find("Nothing planned this week."))
})

test("pointing at the week shows that row's time in the hours column, and a double-click there starts at it", () => {
  const { app, mouse, x, y } = setup()
  const column = () => app.screen().map((l) => l.slice(0, 6).trim())
  const sat = x("Sat 12") + 3
  const row = y("16:00") + 1
  const before = app.screen()
  mouse(35, sat, row)
  assert.equal(column()[row], "16:30")
  assert.equal(app.cell(1, row).fg, "#ffffff")
  assert.deepEqual(app.screen().map((l) => l.slice(6)), before.map((l) => l.slice(6)), "nothing else moves")
  mouse(35, sat, y("13:00") + 1)
  assert.equal(column()[y("13:00") + 1], "13:30", "over the now row")
  mouse(35, sat, 0)
  assert.deepEqual(app.screen(), before, "off the grid")
  // Zoomed in, rows are finer than the quarter hours a new block starts on: the time shown is still the one used.
  app.press("z")
  app.press("z")
  const fine = y("14:00") + 2
  mouse(35, sat, fine)
  const shown = column()[fine]
  assert.match(shown, /^14:(15|30)$/)
  app.click(sat, fine)
  app.click(sat, fine)
  assert.ok(app.find(`${shown}-`), `it starts at ${shown}`)
})
