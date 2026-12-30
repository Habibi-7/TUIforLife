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
/** Each walk starts on fresh data. "=text" types it; "@a>b" clicks twice on the text a, b cells to its right;
 *  "%a>b>x,y" drags from there by x,y cells, and "%a>b>x,y!" gives up with Esc; "&a>b" right-clicks there, "#a>b" clicks, "~a>b" only points;
 *  "^a>b" and "_a>b" turn the wheel up and down. A walk can start with "now=" and another time. */
const WALKS: string[][] = [
  ["up", "up", "1", "+4", "wait", "2", "+6", "wait", "2", "wait", "3", "wait", "down", "wait", "9", "1", "escape", "up", "up", "up", "up", "up", "up", "up", "up", "up", "1", "wait"],
  ["n", "=Call home", "tab", "=16:00-16:30", "tab", "right", "tab", "=Promised", "enter", "a", "a", "u"],
  ["n", "=Call home", "enter", "a", "e", "tab", "right", "enter", "x", "=No signal", "enter", "w", "=Busy", "enter", "x", "D", "u", "u"],
  ["up", "l", "=12:50-13:10", "tab", "tab", "=Early", "enter", "a", "V", "a", "V", "w", "=Coffee", "enter", "d", "d"],
  ["l", "tab", "right", "enter", "l", "=nonsense", "enter", "=11:00-10:00", "enter", "escape"],
  ["up", "l", "tab", "left", "left", "enter", "a", "a", "down", "l", "up", "=", "enter", "a"],
  ["up", "d", "d", "d", "u", "w", "=Too tired", "enter", "x", "enter", "down", "l", "enter", "a"],
  ["up", "d", "a", "d", "a", ".", ",", "=", "-", "space", "3", "space", "2", "D", "u", "u"],
  ["up", "l", "right", "=50", "up", "left", "down", "home", "up", "up", "end", "=n", "tab", "tab", "tab", "tab", "=9:05-10:15", "enter", "l", "=45m", "backspace", "=m", "enter", "n", "=Call", "tab", "=17:00", "down", "up", "enter"],
  ["up", "up", "up", "up", "up", "up", "tab", "wait", "escape", "wait", "space", "escape", "enter", "wait", "down", "wait", "up", "tab", "wait", "V", "up", "up", "tab", "tab", "wait", "V", "backspace", "e", "down", "backspace", "u"],
  ["up", "enter", "escape", "@12:05 Lunch>2", "escape", "enter", "escape", "left", "home", "up", "up", "up", "up", "up", "up"],
  ["m", "=Exam prep slips", "tab", "=Water the plants", "tab", "right", "enter", "S", "S", "a"],
  ["up", "up", "P", "space", "R", "u", "R", "u"],
  ["?", "escape", "g", "g", "g", "g", "T", "T", "V", "up", "up", "up", "down", "pagedown", "pageup", "V", "o", "r"],
  ["left", "a", "V", "left", "n", "=Read", "right", "enter", "right", "right", "a", "n", "=Tomorrow", "enter", "e", "=+15", "enter", "d", "t"],
  ["%14:30 Stat>3>30,4", "u", "%14:30 Stat>3>0,2!", "&14:30 Stat>3", "down", "down", "enter", "escape", "&14:30 Stat>3", "D", "u"],
  ["space", "down", "up", "up", "enter", "u", "space", "escape", "/", "=ma", "down", "backspace", "=qqq", "escape", "/", "=dec 8", "pagedown", "up", "enter", "space", "w", "escape", "V", "space", "x", "enter"],
  ["#HABITS>50", "u", "#HABITS>47", "u", "#HABITS>0", "down", "enter", "escape", "#HABITS>0", "/", "escape", "~HABITS>50", "h", "h", "h", "h", "h", "^HABITS>20", "_HABITS>20", "~COMPOUNDING>8", "g", "^COMPOUNDING>12", "^COMPOUNDING>12", "%COMPOUNDING>20>-8,0", "G", "^COMPOUNDING>30", "z", "Z", "0", "g", "escape"],
  ["now=2026-12-12T13:30", "% 14:00>30>0,3", "=Reading", "enter", "u"],
  ["now=2026-12-14T13:30", "g", "~COMPOUNDING>28", "g", "g", "G", "~LEVERS>50", "#LEVERS>50", "t", "0", "escape", "n", "^When>14", "_Kind>14", "escape"],
  ["^ 14:00>2", "^ 14:00>2", "_ 14:00>2", "z", "Z", "0", ">", "<", "u", "u", "%14:30 Stat>3>0,1+", "u", "%COMPOUNDING>-2>-12,3", "~COMPOUNDING>-2", "~ 14:00>30", "~ 14:00>31"],
  ["v", "down", "J", "K", "L", "u", "space", "escape", "d", "u", "*", "u", "n", "=Call the bank #li", "tab", "tab", "shift+tab", "=! fri", "enter", "=Half", "escape", "/", "=dana", "enter", "escape", "f", "f", "escape", "right", "right", "right", "left", "D", "u", "escape"],
  ["v", "enter", "=A comment", "enter", "tab", "= now", "down", "right", "down", "=scho", "right", "down", "=fri", "tab", "tab", "d", "e", "= too", "enter", "K", "space", "escape", "D", "n", "=Another", "enter", "enter", "=Draft", "escape", "p", "enter"],
  ["v", "p", "down", "=", "right", "left", "left", "up", "-", "enter", "u", "p", "escape", "enter", "tab", "down", "p", "enter", "p", "right", "#Wed Dec 9, 2026>0", "escape", "u"],
  ["v", "%Usman project>2>-24,2!", "%Usman project>2>-24,2", "u", "#Renew>2", "#Renew>2", "escape", "#Life>1", "f", "v", "T"],
  ["@12:05 Lunch>7", "=+15", "enter", "a", "@15:00>40", "=Early start", "enter", "a"],
  ["up", "up", "tab", "+9", "+8", "wait", "1", "wait", "2", "wait", "3", "wait", "4", "wait", "escape", "wait", "up", "wait", "d", "wait", "right", "d", "space", "escape", "u", "wait", "%Blocked time>-3>12,-6", "wait", "0", "wait", "down", "down", "wait", "escape", "+6", "wait"],
  ["s", "v", "n", "escape", "s", "s", "W", "tab", "tab", "s", "n", "escape", "t"],
  ["W", "down", "c", "u", "%Reading>2>-14,3c", "u", "c", "u", "down", ".", "=", "shift+right", "x", "x", "u", "u", "D", "u", "n", "=Rea", "right", "tab", "enter", "%Reading>2>-14,3", "u", "%Reading>2>0,9!", "z", "Z", "0", "left", "n", "=Stretch", "enter", "d", "d", "#Mon 7>0", "W", "@Dinner>1", "W", "t", "]", "[", "enter"],
  ["i", "=hello there", "ctrl+w", "ctrl+u", "right", "right", "tab", "tab", "escape", "ctrl+k", "#14:30 Stat>2", "% 16:00>30>0,1", "=call home at 4", "enter", "...", "=and then", "ctrl+u", "ctrl+z", "escape", "u", "i", "up", "enter", "escape", "escape"],
]
/** What asking gets back, whatever is asked: made up, so nothing leaves the machine. */
const ANSWER = '{"say":"Added a call","ask":"","commands":[["add","2026-12-09","Call home","16:45-17:10"],["edit","2026-12-09","16:45","--lane","life"]]}'

/** One size when it's named ("140x45"), so the two can be walked at the same time. */
const only = process.argv[2] ?? ""
for (const [columns, rows] of ([[140, 45], [100, 30]] as [number, number][]).filter((s) => !only || only === `${s[0]}x${s[1]}`))
  for (const walk of WALKS) {
    const at = walk[0].startsWith("now=") ? walk[0].slice(4) : ""
    const keys = at ? walk.slice(1) : walk
    const dataDir = mkdtempSync(join(tmpdir(), "usman-walk-"))
    cpSync(join(import.meta.dirname, "..", "examples", "data"), dataDir, { recursive: true })
    const usman = createUsman({
      dataDir,
      assetsDir: join(import.meta.dirname, "..", "assets"),
      clock: makeClock(at || "2026-12-09T13:30"),
      config: TEST_CONFIG,
      fetchEvents: async () => fetched([heyEvent(1, "Standup", "21:00", "21:30"), heyEvent(2, "Lunch", "17:05", "17:40")]),
      fetchAw: async () => WINDOWS,
      think: async () => ANSWER,
      open: async () => {},
    })
    const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
    usman.start(() => {}, () => {})
    await new Promise<void>((r) => setTimeout(() => r(), 150))
    const show = (after: string) => console.log(`----- ${columns}x${rows} after ${after}\n${app.screen().map((l) => l.replace(/as of \d\d:\d\d/, "as of HH:MM").replace(/\b\d\d:\d\d:\d\d\b/, "HH:MM:SS").replace(/\s+$/, "")).join("\n")}`)
    app.resize(columns, rows)
    show("start")
    for (const k of keys) {
      if (k === "...") {
        // An answer is on its way: let it come.
        await new Promise<void>((r) => setTimeout(() => r(), 50))
        app.frame.redraw()
        show(k)
        continue
      }
      if (/^\+\d+$/.test(k)) for (let i = 0; i < Number(k); i++) app.advance(16)
      else if (k === "wait") for (let i = 0; i < 150; i++) app.advance(16)
      else if (k.length > 1 && k.startsWith("=")) app.type(k.slice(1))
      else if (k.startsWith("@")) {
        const [what, right] = k.slice(1).split(">")
        const at = app.find(what)
        if (!at) throw new Error(`walk: no "${what}" on the screen`)
        const click: Key = { name: "mouse", text: "", ctrl: false, alt: false, shift: false, base: "", event: "press", alone: false, mouse: { action: "press", button: "left", x: at.x + Number(right), y: at.y } }
        for (let i = 0; i < 2; i++) usman.keys(click)
        app.resize(columns, rows)
      } else if (/^[%&#~^_]./.test(k)) {
        const [what, right, by] = k.slice(1).split(">")
        const at = app.find(what)
        // A narrow screen doesn't have room for the habits.
        if (!at && what.startsWith("HABITS") && columns < 120) continue
        if (!at) throw new Error(`walk: no "${what}" on the screen`)
        // The terminal counts cells from 1.
        const x = at.x + Number(right) + 1
        const y = at.y + 1
        // From a heading of the side panel, the pointer goes to what's under it.
        const under = what === "HABITS" ? 1 : (what === "COMPOUNDING" && Number(right) > 0) ? 2 : 0
        if (k.startsWith("&")) app.input(`\x1b[<2;${x};${y}M\x1b[<2;${x};${y}m`)
        else if (k.startsWith("#")) app.input(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`)
        else if (k.startsWith("~")) app.input(`\x1b[<35;${x};${y + under}M`)
        else if (k.startsWith("^") || k.startsWith("_")) app.input(`\x1b[<${k.startsWith("^") ? 64 : 65};${x};${y + under}M`)
        else {
          const [dx, dy] = by.replace(/[!+c]/, "").split(",").map(Number)
          app.input(`\x1b[<0;${x};${y + under}M\x1b[<32;${x + dx};${y + under + dy}M`)
          // "+" takes the rest of the day along; "c" leaves a copy.
          if (by.endsWith("+")) app.press(">")
          if (by.endsWith("c")) app.press("c")
          show(`${k} held`)
          if (by.endsWith("!")) app.press("escape")
          app.input(`\x1b[<0;${x + dx};${y + under + dy}m`)
        }
      } else app.press(k)
      show(k)
    }
    rmSync(dataDir, { recursive: true, force: true })
  }
process.exit(0)
