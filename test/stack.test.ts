// The layers of a block, driven through the dashboard: Tab opens them, the planes float, the cards come out.
// Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import { makeClock, type Row, rowOf } from "../src/model.ts"
import { cameraAt, inside, type Plane, project, unproject } from "../src/stack-dots.ts"
import { cardsOf, listened, readingOf, songsOf, type Span } from "../src/stack-cards.ts"
import { walletPlaces } from "../src/stack.ts"
import { by } from "../src/log.ts"
import { planOf, readPlan, writePlan } from "../src/store.ts"
import { readTasks } from "../src/tasks.ts"
import { addTraces, during, readTraces, traceOf } from "../src/traces.ts"
import { createUsman } from "../src/view.ts"

const DAY = "2026-12-09"
interface Options {
  columns?: number
  rows?: number
  graphics?: boolean
  /** Changes the data folder before the dashboard opens it. */
  before?: (dir: string) => void
}
/** The layers of the block called `title`. */
function open(title: string, o: Options = {}) {
  const d = mkdtempSync(join(tmpdir(), "usman-stack-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  o.before?.(d)
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T13:30`), config: TEST_CONFIG, ...quiet, open: async () => {}, writeCache: true })
  const app = createTestApp({ columns: o.columns ?? 140, rows: o.rows ?? 45, view: usman.view, keys: usman.keys, mouse: true, graphics: o.graphics })
  const at = must(readPlan(d, DAY), "the plan").rows.findIndex((r) => r.title === title)
  assert.ok(at >= 0, title)
  usman.state.selection = { mode: "pinned", index: at }
  /** Lets everything come to rest. Returns the frames it took. */
  const rest = (): number => {
    let n = 0
    while (app.frame.animating && n < 400) {
      app.advance(16)
      n++
    }
    assert.ok(n < 400, "it comes to rest")
    return n
  }
  app.press("tab")
  const mouse = (code: number, x: number, y: number, up = false) => app.input(`\x1b[<${code};${x + 1};${y + 1}${up ? "m" : "M"}`)
  const spot = (what: string) => must(app.find(what), `${what} on screen`)
  /** Everything under the clock. */
  const screen = () => app.screen().slice(1).join("\n")
  return { d, usman, app, rest, mouse, spot, screen }
}

test("Tab floats the time kept, the block and its steps; nothing moves once they're up", () => {
  const { app, rest, screen, spot } = open("Library Job: weekly report")
  const start = screen()
  assert.ok(!start.includes("Chart returns by week"), "the steps start flat on the event")
  assert.ok(rest() > 10, "it opens in motion")
  for (const what of ["Blocked time 11:00-12:00", "2 of 4 steps done", "■ Pull the loan numbers", "□ Chart returns by week", "□ Send it to Dana"]) spot(what)
  assert.ok(spot("Pull the loan numbers").y < spot("Send it to Dana").y)
  const still = screen()
  app.advance(500)
  assert.equal(app.frame.animating, false)
  assert.equal(screen(), still)
  // The same block drawn again doesn't start over.
  app.resize(140, 45)
  assert.equal(app.frame.animating, false)
  assert.equal(screen(), still)
})

test("d ticks the picked step, the arrows pick another, a click ticks that one, and u takes it back", () => {
  const { d, app, rest, spot } = open("Library Job: weekly report")
  rest()
  const done = () => must(readTasks(d).tasks.find((t) => t.n === 33), "task 33").steps.map((s) => s.done)
  assert.deepEqual(done(), [true, true, false, false])
  app.press("d")
  rest()
  assert.deepEqual(done(), [true, true, true, false])
  assert.match(readFileSync(join(d, "log", readdirSync(join(d, "log"))[0]), "utf8").trim().split("\n").at(-1) ?? "", /"who":"you"/)
  spot("3 of 4 steps done")
  app.press("right")
  app.press("d")
  assert.deepEqual(done(), [true, true, true, true])
  app.press("u")
  app.press("u")
  assert.deepEqual(done(), [true, true, false, false])
  const at = spot("Pull the loan numbers")
  app.click(at.x + 2, at.y)
  assert.deepEqual(done(), [false, true, false, false])
})

test("a number brings its card out over the others; the same number, Esc or another one puts it back", () => {
  const { app, rest, spot, usman, screen } = open("Lunch")
  rest()
  for (const what of ["♫  Music 3 songs", "»  Workout Lunch run", "♥  Health Heart rate", "◉  Photo River", "4 cards"]) spot(what)
  const closed = screen()
  const was = spot("Workout Lunch run").y
  app.press("2")
  app.advance(16)
  app.advance(48)
  app.advance(48)
  const mid = spot("Workout Lunch run").y
  assert.ok(app.frame.animating && mid > spot("MEANWHILE").y + 2 && mid <= was, "it moves there, not jumps")
  rest()
  assert.equal(spot("Workout Lunch run").y, spot("MEANWHILE").y + 2)
  for (const what of ["Distance km", "5:23 /km", "start, finish", "128-171 bpm", "Elevation"]) spot(what)
  assert.ok(spot("Music 3 songs").y > spot("Elevation").y, "the others tuck in below")
  app.press("1")
  rest()
  for (const what of ["10m 43s listened", "Glass Harbour", "Mara Lind", "3:07"]) spot(what)
  assert.equal(app.find("Elevation"), null)
  app.press("escape")
  rest()
  assert.equal(screen(), closed)
  assert.equal(usman.state.layers, true)
  app.press("4")
  app.press("4")
  rest()
  assert.equal(screen(), closed)
  app.press("escape")
  assert.equal(usman.state.page, "plan")
})

test("a card opens with a click, and its photo is a real picture where the terminal shows them", () => {
  const { app, rest, spot } = open("Lunch", { graphics: true })
  rest()
  app.graphics()
  const at = spot("Photo River loop")
  app.click(at.x + 2, at.y)
  app.advance(16)
  app.advance(32)
  assert.equal(app.graphics(), "", "on the way out it's drawn in blocks, which can be cut off")
  rest()
  assert.match(app.graphics(), /a=t,f=32,s=160,v=107/)
  spot("12:24  Phone")
})

test("up and down go to the block before and after, and so do the arrows by its place", () => {
  const { app, rest, spot } = open("Lunch")
  rest()
  app.press("1")
  app.press("down")
  rest()
  // 17 blocks, and the tennis recorded with nothing planned.
  spot("6 of 18")
  spot("Move blocks between days")
  assert.equal(app.find("listened"), null, "the open card was the last block's")
  const at = spot("▴")
  app.click(at.x, at.y)
  rest()
  spot("5 of 18")
})

test("a drag turns the planes and two clicks set them straight", () => {
  const { app, rest, mouse, spot, screen } = open("Lunch")
  rest()
  const straight = screen()
  const from = spot("Blocked time")
  mouse(0, from.x, from.y + 1)
  mouse(32, from.x + 200, from.y - 30)
  mouse(0, from.x + 200, from.y - 30, true)
  const turned = screen()
  assert.notEqual(turned, straight)
  spot("Blocked time")
  mouse(0, 40, 20)
  mouse(0, 40, 20, true)
  mouse(0, 40, 20)
  mouse(0, 40, 20, true)
  rest()
  assert.equal(screen(), straight)
})

test("the pointer lifts the plane it rests on, once", () => {
  const { app, rest, mouse, spot, screen } = open("Lunch")
  rest()
  const flat = screen()
  const at = spot("Lunch  ")
  mouse(35, at.x + 20, at.y + 12)
  rest()
  assert.notEqual(screen(), flat)
  mouse(35, at.x + 21, at.y + 12)
  assert.equal(app.frame.animating, false)
  mouse(35, 138, 40)
  rest()
  assert.equal(screen(), flat)
})

test("time kept around a block shows its name, and sleep shows the night", () => {
  const before = (dir: string) => {
    const p = must(readPlan(dir, DAY), "the plan")
    const lunch = must(p.rows.find((r) => r.title === "Lunch"), "Lunch")
    const rows = p.rows.map((r) => (r.title === "Tennis with Alex" ? rowOf(r, { start: "05:00", end: "07:30", title: "Sleep in" }) : r))
    writePlan(dir, planOf(p, { rows: rows.concat(rowOf(lunch, { start: "04:00", end: "05:00", title: "Wind down", kind: "buffer", id: undefined })) }), by("you"))
  }
  const { app, rest, spot } = open("Sleep in", { before })
  rest()
  spot("Blocked time, Wind down 04:00-07:30")
  spot("7h 14m")
  app.press("2")
  rest()
  for (const what of ["asleep  23:42-07:04", "Awake", "REM", "Deep", "Avg SpO2"]) spot(what)
})

test("every size fits, open or closed, with a card for each hour or none, and a broken file says why", () => {
  const many = (dir: string) => {
    const iso = (min: number) => new Date(Date.parse(`${DAY}T17:05:00Z`) + min * 60000).toISOString()
    addTraces(dir, Array.from({ length: 14 }, (_, i) => traceOf({ id: `photo:${i}`, layer: "photo", start: iso(i), end: iso(i), title: `Photo with quite a long name ${i}`, photo: "missing.ppm" })))
    addTraces(dir, [traceOf({ id: "computer:1", layer: "computer", start: iso(0), end: iso(30), title: "Laptop", bands: [{ start: iso(0), end: iso(20), name: "Editor" }, { start: iso(20), end: iso(30), name: "Browser" }] })])
  }
  for (const [columns, rows] of [[80, 24], [80, 60], [91, 24], [100, 30], [120, 24], [220, 60], [80, 9], [81, 5]])
    for (const before of [undefined, many]) {
      const { app } = open("Lunch", { columns, rows, before })
      // A few frames each: on the way counts as much as at rest.
      for (const k of ["1", "2", "3", "4", "9", "9", "down", "up", "right", "0"]) {
        for (let i = 0; i < 5; i++) app.advance(64)
        app.press(k)
        app.screen().forEach((l) => assert.ok([...l].length <= columns))
      }
    }
  const { app, rest } = open("Lunch", { before: many })
  rest()
  app.press("5")
  rest()
  assert.ok(app.find("Can't show missing.ppm"))
  const broken = open("Lunch", { before: (dir: string) => writeFileSync(join(dir, `traces-${DAY}.json`), "{") })
  broken.rest()
  broken.spot("Nothing else was recorded then.")
})

test("the wallet's places: edges showing when closed; one out and the rest tucked below when open", () => {
  for (const H of [3, 6, 12, 20, 36, 60])
    for (let n = 1; n <= H - 2; n++) {
      const closed = walletPlaces(n, H, -1, 0)
      closed.forEach((p, i) => assert.ok(p.y >= 0 && p.y < H && (i === 0 || p.y > closed[i - 1].y), `${n} in ${H}`))
      assert.ok(closed[n - 1].y + closed[n - 1].rows <= H)
      for (let k = 0; k < n; k++) {
        const out = walletPlaces(n, H, k, 30)
        assert.equal(out[k].y, 0)
        out.forEach((p, i) => assert.ok(i === k || (p.y < H && p.y >= Math.min(out[k].rows, H - (n - 1)))))
      }
    }
})

test("the camera's way back is exact, and a plane knows its inside", () => {
  const c = cameraAt(70, 60, -0.3, 0.8, 900)
  for (const [x, y, z] of [[0, 0, 0], [40, -30, 12], [-55, 48, 30]]) {
    const p = project(c, x, y, z)
    const q = unproject(c, p.x, p.y, z)
    assert.ok(Math.abs(q.x - x) < 1e-6 && Math.abs(q.y - y) < 1e-6)
  }
  const plane: Plane = { x0: 0, y0: 0, x1: 20, y1: 10, z: 0, radius: 4 }
  assert.ok(inside(plane, 10, 5) > 4 && inside(plane, 0.2, 0.2) < 0 && inside(plane, 21, 5) < 0)
})

test("figures cover only the block: songs cut at its edges, heart rate from the readings inside it", () => {
  const dir = join(import.meta.dirname, "..", "examples", "data")
  const row = rowOf(must(readPlan(dir, DAY), "the plan").rows[3], {})
  const traces = during(readTraces(dir, DAY), DAY, row)
  const span: Span = { day: DAY, from: 725, to: 760 }
  assert.deepEqual(cardsOf(traces, span).map((c) => c.id).sort(), ["music", "sample:health-am", "sample:photo", "sample:run"])
  const songs = songsOf(traces.filter((t) => t.layer === "music"), DAY)
  assert.equal(Math.round(listened(songs, span) / 1000), 643)
  assert.equal(Math.round(listened(songs, { day: DAY, from: 730, to: 731 }) / 1000), 60)
  const iso = (h: number) => `${DAY}T${String(h).padStart(2, "0")}:00:00Z`
  const heart = traceOf({ id: "h", layer: "health", start: iso(14), end: iso(18), title: "Heart rate", series: [50, 60, 100, 120, 200], seriesName: "Heart rate, bpm" })
  const got = must(readingOf(heart, { day: DAY, from: 11 * 60, to: 12 * 60 }), "a reading")
  assert.deepEqual([got.low, got.mean, got.high], [100, 110, 120])
  assert.equal(readingOf(heart, { day: DAY, from: 0, to: 60 }), null)
})

/** Its name with dots on both sides. */
const ON_PLANE = /[\u2801-\u28ff] Exam prep [\u2801-\u28ff]/
/** 14:30-15:50 Statistics with something else over it. */
const during14 = (title: string, start: string, end: string, kind: Row["kind"]) => (d: string) => {
  const p = must(readPlan(d, DAY), "the plan")
  writePlan(d, planOf(p, { rows: [...p.rows, rowOf({ start, end, title, kind })] }), by("you"))
}
const STATS = "Statistics & Data Analysis"

test("a block at the same time gets its own plane under this one, and up, down or a click brings it to the top", () => {
  const { d, usman, app, rest, spot } = open("Exam prep", { before: during14("Exam prep", "14:30", "15:50", "lever") })
  rest()
  assert.equal(app.find("At the same time"), null, "it's a plane, not a line")
  const under = spot("Statistics & Data")
  assert.ok(under.y > app.screen().findIndex((l) => ON_PLANE.test(l)), "the opened one is above it")
  const row = () => must(readPlan(d, DAY), "the plan").rows[usman.state.selection.mode === "pinned" ? usman.state.selection.index : -1].title
  assert.equal(row(), "Exam prep")
  app.click(under.x + 2, under.y)
  assert.equal(row(), STATS)
  app.advance(16)
  assert.ok(app.frame.animating, "it rises")
  rest()
  spot("14:30-15:50   1h 20m")
  assert.ok(spot("Exam prep  14:30").y > 0, "and the other one is named on its plane")
  app.press("up")
  const other = row()
  app.press("down")
  assert.equal(row(), STATS)
  assert.ok(["Exam prep", "Calculus exam prep"].includes(other))
})

test("ten minutes together or less is a line, not a plane; eleven is a plane", () => {
  const ten = open(STATS, { before: during14("Call home", "15:40", "16:30", "open") })
  ten.rest()
  ten.spot("At the same time")
  const eleven = open(STATS, { before: during14("Call home", "15:39", "16:30", "open") })
  eleven.rest()
  assert.equal(eleven.app.find("At the same time"), null)
  eleven.spot("Call home")
  eleven.spot("Blocked time 14:30-16:30")
})

test("a small block hidden under a large one is still named", () => {
  const { rest, screen } = open(STATS, { before: during14("Call home", "15:00", "15:20", "open") })
  rest()
  assert.match(screen(), /Call home/)
})

test("each plane has its kind's color", () => {
  const red = (c: string) => parseInt(c.slice(1, 3), 16) - parseInt(c.slice(5, 7), 16)
  const { app, rest } = open("Exam prep", { before: during14("Exam prep", "14:30", "15:50", "lever") })
  rest()
  // Its name on the plane, not the page's heading.
  const lines = app.screen().map(String)
  const y = lines.findIndex((l) => ON_PLANE.test(l))
  const at = { x: lines[y].search(ON_PLANE) + 1, y }
  const seen: number[] = []
  for (let x = at.x + 14; x < at.x + 30; x++) {
    const fg = app.cell(x, at.y).fg
    if (typeof fg === "string" && fg.startsWith("#")) seen.push(red(fg))
  }
  assert.ok(seen.length > 5 && seen.every((v) => v > 20), `a lever is red: ${seen}`)
})

test("the planes are dots, also where the terminal shows pictures; a block with no task says nothing about it", () => {
  const { app, rest, screen } = open("Exam prep", { graphics: true, before: during14("Exam prep", "14:30", "15:50", "lever") })
  app.graphics()
  rest()
  assert.equal(app.graphics(), "")
  assert.match(screen(), ON_PLANE)
  assert.doesNotMatch(screen(), /Link this block/)
})
