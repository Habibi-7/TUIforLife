// Walks the dashboard through every key and form on a copy of the example data and prints each
// screen. scripts/native-smoke.ts runs it under Node and compiled, and the two must match: the
// native build can crash or draw differently where Node, which the tests use, doesn't.
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestApp, type Key } from "tui"
import { fetched, heyEvent, quiet, TEST_CONFIG } from "../test/setup.ts"
import { makeClock } from "../src/model.ts"
import { createUsman } from "../src/view.ts"

/** Windows on Dec 9 (UTC; New York is five hours behind): one names a planned block, one doesn't. */
const WINDOWS = {
  win: [
    { timestamp: "2026-12-09T16:00:00Z", duration: 2400, data: { app: "Docs", title: "Library Job weekly report" } },
    { timestamp: "2026-12-09T17:45:00Z", duration: 1500, data: { app: "Rex", title: "zsh ~/code/other" } },
  ],
  afk: [],
  web: [],
}
/** Each walk starts on fresh data. "=text" types it; "@a>b" clicks twice on the text a, b cells to its right. */
const WALKS: string[][] = [
  ["n", "=Call home", "tab", "=16:00-16:30", "tab", "right", "tab", "=Promised", "enter", "a", "a", "u"],
  ["n", "=Call home", "enter", "a", "e", "tab", "right", "enter", "x", "=No signal", "enter", "w", "=Busy", "enter", "x", "D", "u", "u"],
  ["up", "l", "=12:50-13:10", "tab", "tab", "=Early", "enter", "a", "v", "a", "v", "w", "=Coffee", "enter", "d", "d"],
  ["l", "tab", "right", "enter", "l", "=nonsense", "enter", "=11:00-10:00", "enter", "escape"],
  ["up", "l", "tab", "left", "left", "enter", "a", "a", "down", "l", "up", "=", "enter", "a"],
  ["c", "n", "=Too tired", "enter", "u", "y", "u", "x", "enter", "space", "l", "enter", "c", "escape", "a"],
  ["up", "d", "a", "d", "a", ".", ",", "=", "-", "1", "2", "3", "4", "D", "u", "u", "u", "u", "u"],
  ["up", "l", "right", "=50", "up", "left", "down", "home", "up", "up", "end", "=n", "tab", "tab", "tab", "tab", "=9:05-10:15", "enter", "l", "=45m", "backspace", "=m", "enter", "n", "=Call", "tab", "=17:00", "down", "up", "enter"],
  ["m", "=Exam prep slips", "tab", "=Water the plants", "tab", "right", "enter", "s", "s", "a"],
  ["?", "escape", "g", "g", "g", "g", "f", "f", "v", "up", "up", "up", "down", "pagedown", "pageup", "v", "o", "r"],
  ["left", "c", "a", "v", "left", "n", "=Read", "right", "enter", "right", "right", "a", "n", "=Tomorrow", "enter", "e", "=+15", "enter", "d", "t"],
  ["@12:45>7", "=+15", "enter", "a", "@15:00>40", "=Early start", "enter", "a"],
]

for (const [columns, rows] of [[140, 45], [100, 30]] as [number, number][])
  for (const keys of WALKS) {
    const dataDir = mkdtempSync(join(tmpdir(), "usman-walk-"))
    cpSync(join(import.meta.dirname, "..", "examples", "data"), dataDir, { recursive: true })
    const usman = createUsman({
      dataDir,
      assetsDir: join(import.meta.dirname, "..", "assets"),
      clock: makeClock("2026-12-09T13:30"),
      config: TEST_CONFIG,
      fetchEvents: async () => fetched([heyEvent(1, "Standup", "21:00", "21:30"), heyEvent(2, "Lunch", "17:05", "17:40")]),
      fetchCards: quiet.fetchCards,
      fetchAw: async () => WINDOWS,
      open: async () => {},
    })
    const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
    usman.start(() => {}, () => {})
    await new Promise<void>((r) => setTimeout(() => r(), 150))
    const show = (after: string) => console.log(`----- ${columns}x${rows} after ${after}\n${app.screen().map((l) => l.replace(/as of \d\d:\d\d/, "as of HH:MM").replace(/\s+$/, "")).join("\n")}`)
    app.resize(columns, rows)
    show("start")
    for (const k of keys) {
      if (k.length > 1 && k.startsWith("=")) app.type(k.slice(1))
      else if (k.startsWith("@")) {
        const [what, right] = k.slice(1).split(">")
        const at = app.find(what)
        if (!at) throw new Error(`walk: no "${what}" on the screen`)
        const click: Key = { name: "mouse", text: "", ctrl: false, alt: false, shift: false, base: "", event: "press", alone: false, mouse: { action: "press", button: "left", x: at.x + Number(right), y: at.y } }
        for (let i = 0; i < 2; i++) usman.keys(click)
        app.resize(columns, rows)
      } else app.press(k)
      show(k)
    }
    rmSync(dataDir, { recursive: true, force: true })
  }
process.exit(0)
