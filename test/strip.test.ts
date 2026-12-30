// The tube beside the hours, and the cards 1-9 slide out of it. Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import { type IconName, iconPixels } from "../src/icons.ts"
import { makeClock } from "../src/model.ts"
import { cardsOf } from "../src/stack-cards.ts"
import { fitted, spell, upright } from "../src/letters.ts"
import { looseOn } from "../src/loose.ts"
import { layAll, type Laid, layWallet, STRIP, type Wallet } from "../src/strip.ts"
import { addTraces, readTraces, traceOf } from "../src/traces.ts"
import { createUsman } from "../src/view.ts"

const DAY = "2026-12-09"
const DATA = join(import.meta.dirname, "..", "examples", "data")
function setup() {
  const d = mkdtempSync(join(tmpdir(), "usman-strip-"))
  cpSync(DATA, d, { recursive: true })
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T13:30`), config: TEST_CONFIG, ...quiet, open: async () => {} })
  const app = createTestApp({ columns: 160, rows: 50, view: usman.view, keys: usman.keys, mouse: true })
  const rest = () => {
    for (let i = 0; i < 40; i++) app.advance(16)
  }
  /** What the tube says. */
  const tube = () => {
    const v = usman.state.grid
    return v ? app.screen().slice(v.y, v.bottom).map((l) => [...l].slice(v.right - STRIP, v.right).join("")).join("\n") : ""
  }
  return { usman, app, rest, tube, dir: d }
}

const CARDS = cardsOf(readTraces(DATA, DAY).filter((t) => t.layer !== "sleep"), { day: DAY, from: 12 * 60 + 5, to: 13 * 60 + 5 }).slice(0, 4)
const wallet = (first: number): Wallet => ({ key: "own", cards: CARDS, first, day: DAY, from: 12 * 60 + 5 })
const tall = (l: Laid): number => l.heights.reduce((a, b) => a + b, 0)

test("the wallet stands at its block, each card only its icon's row, and moves up only to fit", () => {
  const l = layWallet(wallet(3), [], 60)
  assert.equal(l.y, 3)
  assert.ok(l.heights.every((h) => h >= 1 && h < 1.3))
  const low = layWallet(wallet(55), [], 60)
  assert.ok(low.y + tall(low) <= 60 && low.y + tall(low) > 58)
  const short = layWallet(wallet(0), [], 3)
  assert.ok(tall(short) <= 3.001, "too little room: they share it")
})

test("an open card grows down and pushes what's under it, only as long as it's open", () => {
  const shut = layWallet(wallet(3), [], 60)
  let was = tall(shut)
  for (const t of [0.3, 0.6, 1]) {
    const l = layWallet(wallet(3), [{ key: "own", id: CARDS[1].id, t }], 60)
    assert.equal(l.y, 3, "its top stays")
    assert.equal(l.heights[0], shut.heights[0])
    assert.ok(l.heights[1] > shut.heights[1] && l.heights[2] === shut.heights[2])
    assert.ok(tall(l) > was)
    was = tall(l)
  }
})

test("a wallet below is pushed down while one above it is open, and none overlap", () => {
  const three = [wallet(3), { ...wallet(10), key: "b" }, { ...wallet(58), key: "c" }]
  const tops = (open: number) => layAll(three, open ? [{ key: "own", id: CARDS[0].id, t: open }] : [], 60, "own").map((l) => must(l, "shown"))
  const shut = tops(0)
  assert.deepEqual([shut[0].y, shut[1].y], [3, 10], "each at its time")
  for (const t of [0, 0.5, 1]) {
    const l = tops(t)
    for (let i = 1; i < 3; i++) assert.ok(l[i].y >= l[i - 1].y + tall(l[i - 1]) - 0.001)
    assert.ok(l[2].y + tall(l[2]) <= 60.001)
  }
  assert.ok(tops(1)[1].y > 10)
  const small = layAll(three, [], 6, "b")
  assert.deepEqual(small.map((l) => l !== null), [false, true, false], "no room for all: the selected block's stays")
})

test("what was recorded without an event stands at its own time", () => {
  const at = (id: string, layer: "music" | "health" | "photo", a: string, b: string, block = "") => traceOf({ id, layer, start: `${DAY}T${a}:00Z`, end: `${DAY}T${b}:00Z`, title: id, block })
  // The test's zone is five hours behind.
  const all = [at("heart", "health", "05:00", "23:00"), at("one", "music", "15:10", "15:14"), at("two", "music", "15:20", "15:24"), at("late", "music", "20:00", "20:04"), at("lunch", "music", "17:10", "17:14"), at("photo", "photo", "15:30", "15:30", "b_1")]
  const got = looseOn(all, [{ from: 540, to: 600 }, { from: 720, to: 780 }, { from: 790, to: 840 }], DAY)
  assert.deepEqual(got.map((g) => [g.from, g.to, g.traces.map((t) => t.id).join()]), [[0, 540, "heart"], [610, 624, "one,two,heart"], [900, 904, "late,heart"]], "not lunch's song, the photo on an event, or ten minutes of heart rate")
})

test("a song with no event has its card in the tube, and its number opens it", () => {
  const { app, usman, rest, dir } = setup()
  // 16:30 to 16:34, between the made-up day's events.
  const cards = () => usman.state.spots.filter((s) => s.columns === STRIP - 2 && s.tip.includes("Late Song"))
  addTraces(dir, [traceOf({ id: "late", layer: "music", start: `${DAY}T21:30:00Z`, end: `${DAY}T21:34:00Z`, title: "Late Song", detail: "Nobody" })])
  // Another event selected: drawn again, and the song isn't that one's.
  app.press("up")
  rest()
  const shut = must(cards()[0], "its card")
  const n = must(/press (\d)/.exec(shut.tip), "its number")[1]
  app.press(n as "1")
  rest()
  assert.ok(must(cards()[0], "still there").rows > shut.rows)
  assert.match(cards()[0].tip, /Click to look into it/)
})

test("words are drawn turned on their side, and ones in another script are left out", () => {
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:-/'()!?+%#·…") {
    const line = upright(ch, 1.4, true)
    assert.ok(line.mask.some((v) => v > 200), ch)
  }
  assert.ok(upright("Heart rate", 1.4, true).h > upright("Heart", 1.4, true).h)
  assert.equal(spell("Café – سلام & Müller"), "Cafe - + Muller")
  assert.ok(fitted("A very long name for a run", 1.4, 100).endsWith("…"))
})

test("1-9 open the selected block's cards first", () => {
  const { app, usman, rest } = setup()
  // The selected block's stand together; what was recorded between events is further down or up.
  const all = () => usman.state.spots.filter((s) => /Click to (open it|look into it\.)/.test(s.tip) && s.columns === STRIP - 2)
  const cards = () => {
    const i = all().findIndex((s) => s.tip.startsWith("Music"))
    return all().slice(i, i + 4)
  }
  app.press("up")
  app.press("up")
  app.advance(16)
  const shut = cards()
  assert.deepEqual(shut.map((s) => s.tip.split(":")[0]), ["Music", "Workout", "Health", "Photo"])
  assert.deepEqual(shut.map((s) => /press (\d)/.exec(s.tip)?.[1]), ["1", "2", "3", "4"])
  app.press("1")
  assert.ok(app.find("3 songs"), "without pictures its words go in the line below")
  rest()
  assert.ok(cards()[0].rows > shut[0].rows && cards()[1].y > shut[1].y)
  app.press("2")
  rest()
  assert.equal(cards()[0].rows, shut[0].rows, "another takes its place")
  assert.ok(cards()[1].rows > shut[1].rows)
  app.press("escape")
  rest()
  assert.deepEqual(cards().map((s) => [s.y, s.rows]), shut.map((s) => [s.y, s.rows]))
  app.press("9")
  assert.ok(app.find(`There are ${all().length} cards here: 1-${all().length}.`))
})

test("every icon is drawn, with see-through around it", () => {
  const names: IconName[] = ["music", "heart", "moon", "camera", "computer", "run", "ride", "swim", "strength", "racket"]
  for (const name of names) {
    const px = iconPixels(name, 0xffffff, 32, 34)
    let on = 0
    for (let i = 3; i < px.length; i += 4) if (px[i] > 127) on++
    assert.ok(on > 80 && on < 32 * 34 * 0.7, `${name}: ${on}`)
    assert.equal(px[3], 0, `${name}: its corner is see-through`)
  }
})

test("a day with nothing recorded still has the tube, empty", () => {
  const { app, usman, tube } = setup()
  app.press("right")
  assert.ok(usman.state.grid)
  assert.equal(tube().replace(/[▗▖▝▘\s]/g, ""), "")
  const v = usman.state.grid
  assert.ok(v && app.cell(v.right - STRIP + 1, v.y + 3).bg === "#1b1a2e")
})

test("clicking a card opens it, and once more looks into it", () => {
  const { app, usman, rest } = setup()
  app.press("up")
  app.press("up")
  const click = () => {
    app.advance(16)
    const s = must(usman.state.spots.find((x) => x.tip.startsWith("Workout: Lunch run")), "the run's card")
    app.input(`\x1b[<0;${s.x + 1};${s.y + 1}M\x1b[<0;${s.x + 1};${s.y + 1}m`)
    rest()
    return s.rows
  }
  const rows = click()
  assert.ok(must(usman.state.spots.find((x) => x.tip.startsWith("Workout: Lunch run")), "it").rows > rows)
  assert.equal(usman.state.layers, false)
  click()
  assert.equal(usman.state.layers, true)
})

test("Tab opens what was recorded even with nothing planned, and the arrows go through it", () => {
  const { app, usman, rest, dir } = setup()
  const song = (id: string, a: string, b: string) => traceOf({ id, layer: "music", start: `2026-12-07T${a}:00Z`, end: `2026-12-07T${b}:00Z`, title: id, detail: "Nobody" })
  writeFileSync(join(dir, "plan-2026-12-07.json"), JSON.stringify({ date: "2026-12-07", rows: [] }))
  addTraces(dir, [song("Early Song", "15:00", "15:04"), song("Later Song", "21:00", "21:04")])
  app.press("left")
  app.press("left")
  assert.equal(usman.state.day, "2026-12-07")
  app.press("tab")
  rest()
  assert.ok(usman.state.layers)
  const has = (s: string) => assert.ok(app.find(s), `${s}\n${app.screen().join("\n")}`)
  has("nothing planned")
  has("Early Song")
  app.press("down")
  rest()
  has("16:00-16:04")
  // Nothing here is a block: what changes one says so.
  app.press("d")
  has("Nothing was planned here")
  app.press("tab")
  rest()
  assert.ok(!usman.state.layers)
})

test("Tab looks into the card that's out of the tube, not the selected block", () => {
  const { app, usman, rest, dir } = setup()
  addTraces(dir, [traceOf({ id: "late", layer: "music", start: `${DAY}T21:30:00Z`, end: `${DAY}T21:34:00Z`, title: "Late Song", detail: "Nobody" })])
  app.press("up")
  rest()
  const n = must(/press (\d)/.exec(must(usman.state.spots.find((s) => s.tip.includes("Late Song")), "its card").tip), "its number")[1]
  app.press(n as "1")
  rest()
  app.press("tab")
  rest()
  assert.ok(app.find("16:30-16:34   nothing planned"))
  // The next block after it, and back.
  app.press("down")
  rest()
  assert.equal(app.find("nothing planned"), null)
  app.press("up")
  rest()
  assert.ok(app.find("16:30-16:34   nothing planned"))
})
