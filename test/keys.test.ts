// A key means one thing on every page. Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import { genie } from "../src/cells.ts"
import { hint } from "../src/keys.ts"
import { filesNow } from "../src/store.ts"
import { makeClock } from "../src/model.ts"
import { createUsman } from "../src/view.ts"

function open(...keys: string[]) {
  const d = mkdtempSync(join(tmpdir(), "usman-keys-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, ...quiet, open: async () => {} })
  const app = createTestApp({ columns: 160, rows: 45, view: usman.view, keys: usman.keys, mouse: true })
  const rest = () => {
    for (let i = 0; i < 80; i++) app.advance(16)
  }
  for (const k of keys) app.press(k)
  rest()
  return { d, usman, app, rest }
}
const PAGES: [string, string[]][] = [["the plan", []], ["the list", ["V"]], ["the board", ["v"]], ["the week", ["W"]], ["the layers", ["tab"]]]

test("Space opens a menu on every page, changes nothing, and Esc closes it", () => {
  for (const [page, keys] of PAGES) {
    const { d, usman, app } = open(...keys)
    const before = JSON.stringify([...filesNow(d)])
    app.press("space")
    assert.ok(usman.state.menu, page)
    app.press("escape")
    assert.equal(usman.state.menu, null, page)
    assert.equal(JSON.stringify([...filesNow(d)]), before, page)
  }
})

test("the footer calls a key by the same name on every page", () => {
  for (const [page, keys] of PAGES) {
    const { app } = open("s", ...keys)
    const foot = app.screen().slice(-2).join("  ")
    for (const k of ["space", "d", "i"]) {
      const [name, label] = hint(k)
      assert.ok(foot.includes(`${name} ${label}`), `${page}: ${name} ${label} in ${foot}`)
    }
  }
})

test("the key hints are hidden until s, on every page, and the page has their row", () => {
  for (const [page, keys] of PAGES) {
    const { usman, app, rest } = open(...keys)
    const last = () => app.screen()[44]
    const hidden = app.screen().join("\n")
    assert.ok(!hidden.includes("? all keys"), page)
    const detail = () => app.screen().findIndex((l) => l.includes("Calculus exam prep  13:20-14:20  School"))
    assert.equal(detail(), 43, `${page}: only the status line is under it`)
    app.press("s")
    rest()
    assert.ok(last().includes("? all keys"), page)
    assert.equal(detail(), 42, page)
    // A click on a hint works while it's there, and does nothing once it's gone.
    const x = last().indexOf("? all keys")
    app.press("s")
    rest()
    assert.equal(app.screen().join("\n"), hidden, page)
    app.click(x, 44)
    assert.equal(usman.state.help, false, page)
  }
})

test("the page takes the hidden hints' row", () => {
  const { usman, app } = open()
  const rows = () => must(usman.state.grid, "the hours").rows
  const more = rows()
  app.press("s")
  assert.equal(rows(), more - 1)
})

test("whether the hints show is remembered; an old cache without it means hidden", () => {
  const d = mkdtempSync(join(tmpdir(), "usman-keys-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  const start = () => {
    const usman = createUsman({ dataDir: d, clock: makeClock("2026-12-09T13:30"), config: TEST_CONFIG, ...quiet, open: async () => {}, writeCache: true })
    return createTestApp({ columns: 160, rows: 45, view: usman.view, keys: usman.keys })
  }
  writeFileSync(join(d, "cache.json"), '{"layout":{"side":50}}')
  const first = start()
  assert.ok(!first.find("? all keys"))
  first.press("s")
  assert.ok(start().find("? all keys"))
  first.press("s")
  assert.ok(!start().find("? all keys"))
})

test("hidden, what needs its keys still shows them, and nothing moves", () => {
  const cases: [string, string[], string[], string][] = [
    ["a form", [], ["n"], "esc cancel"],
    ["the menu", [], ["space"], "⏎ do it"],
    ["the finder", [], ["/"], "⏎ go there"],
    ["a new card", ["v"], ["n"], "⏎ add it"],
    ["naming in the week", ["W"], ["n"], "esc drop it"],
  ]
  for (const [what, page, keys, hint] of cases) {
    const { usman, app } = open(...page)
    const before = app.screen()
    for (const k of keys) app.press(k)
    const now = app.screen()
    assert.ok(now[42].includes(hint), `${what}: ${now[42]}`)
    assert.deepEqual([now[0], now[1], now[44]], [before[0], before[1], before[44]], what)
    // s is a letter here, or nothing: it never shows the rest.
    app.press("s")
    assert.equal(usman.state.cache.layout.hints, false, what)
    app.press("escape")
    if (what === "a new card") app.press("escape")
    assert.equal(app.screen()[42].trim(), "", what)
  }
  // They're buttons there too.
  const { usman, app } = open("n")
  app.click(app.screen()[42].indexOf("esc cancel"), 42)
  assert.equal(usman.state.form, null)
})

test("Tab grows the layers out of the block over the dimmed plan, and back to the same screen", () => {
  const { usman, app, rest } = open()
  const plan = app.screen().join("\n")
  const head = app.screen()[3]
  const ink = app.cell(8, 3).fg
  app.press("tab")
  for (let i = 0; i < 12; i++) app.advance(16)
  assert.equal(app.screen()[3].slice(0, 10), head.slice(0, 10), "the plan is there while it moves")
  rest()
  assert.equal(usman.state.page, "plan")
  assert.ok(app.find("MEANWHILE"))
  assert.equal(app.screen()[3].slice(0, 10), head.slice(0, 10), "and behind it")
  assert.notEqual(app.cell(8, 3).fg, ink, "in the shade")
  app.press("tab")
  rest()
  assert.equal(app.screen().join("\n"), plan)
  assert.equal(app.frame.animating, false)
})

test("the panel leaves the block and ends as itself, inside both on the way", () => {
  const from = { x: 8, y: 20, columns: 40, rows: 3 }
  const to = { x: 20, y: 4, columns: 100, rows: 36 }
  assert.deepEqual(genie(from, to, 0), [])
  const end = genie(from, to, 1)
  assert.equal(end.length, to.rows)
  for (const [i, s] of end.entries()) assert.deepEqual(s, { y: to.y + i, x0: to.x, x1: to.x + to.columns, row: i })
  for (let t = 0.05; t < 1; t += 0.05) for (const s of genie(from, to, t)) assert.ok(s.x0 >= 8 && s.x1 <= 120 && s.x0 < s.x1 && s.y >= 4 && s.y < 40 && s.row >= 0 && s.row < 36, `${t}`)
})
