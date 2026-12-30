// The task board through the dashboard: the keys and mouse reports a terminal sends, and what's saved.
// Run: npm test
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import { by } from "../src/log.ts"
import { around, freeSlot, nextSlot, slotOn } from "../src/board-plan.ts"
import { makeClock, type Row, toMin, type Wall } from "../src/model.ts"
import { checkRow, readPlan } from "../src/store.ts"
import { type Column, readTasks, type Task, taskOf, writeTasks } from "../src/tasks.ts"
import { addTask, inColumn } from "../src/tasks-edit.ts"
import { namePixels } from "../src/names.ts"
import { createUsman } from "../src/view.ts"

const DAY = "2026-12-09"
function setup(columns = 140, rows = 45, prepare: (d: string) => void = () => {}) {
  const d = mkdtempSync(join(tmpdir(), "usman-board-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  prepare(d)
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T13:30`), config: TEST_CONFIG, ...quiet, open: async () => {} })
  const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys, mouse: true })
  const mouse = (code: number, x: number, y: number, up = false) => app.input(`\x1b[<${code};${x + 1};${y + 1}${up ? "m" : "M"}`)
  const at = (what: string) => must(app.find(what), `${what} on screen`)
  const press = (...keys: string[]) => {
    for (const k of keys) app.press(k)
  }
  const paste = (s: string) => app.input(`\x1b[200~${s}\x1b[201~`)
  const task = (n: number): Task => must(readTasks(d).tasks.find((t) => t.n === n), `#${n}`)
  const column = (c: Column) => inColumn(readTasks(d).tasks, c).map((t) => t.n)
  const file = () => readFileSync(join(d, "tasks.json"), "utf8")
  app.press("v")
  return { d, usman, app, mouse, at, press, paste, task, column, file }
}
const SHIFT = { left: "\x1b[1;2D", right: "\x1b[1;2C", up: "\x1b[1;2A", down: "\x1b[1;2B" }

test("the board shows its columns, what's planned, and only the last two weeks of done", () => {
  const { app, at, press } = setup(140, 45, (d) => {
    const t = readTasks(d)
    writeTasks(d, { next: t.next, tasks: t.tasks.map((x) => (x.n === 32 ? taskOf(x, { finished: "2026-11-01T12:00:00Z" }) : x)) }, by("you"))
  })
  for (const s of ["TODAY  4", "IN PROGRESS  2", "due today", "due Mon", "due Dec 20", "2/4", "“ 2"]) at(s)
  // The next block of #13 is today at 12:45.
  at("▸ today 12:45")
  assert.ok(at("★ Calculus exam prep").y < at("Math problem set 9").y)
  // Done is folded; opening it folds the one used longest ago.
  press("right", "right")
  for (const s of ["DONE  1", "1 older", "HABITS  2"]) at(s)
  assert.equal(app.find("Book the dentist"), null)
  assert.equal(app.find("TODAY  4"), null)
})

test("arrows and letters move the pick; shift moves the card, u puts it back", () => {
  const { app, press, column, file } = setup()
  const before = file()
  press("left", "down")
  app.input(SHIFT.right)
  assert.deepEqual(column("in-progress"), [33, 51, 13])
  press("u")
  assert.equal(file(), before)
  press("K", "J")
  assert.deepEqual(column("today"), [55, 37, 51, 56])
  press("J", "J")
  assert.deepEqual(column("today"), [55, 37, 56, 51], "the end is the end")
  press("K", "K", "K")
  assert.deepEqual(column("today"), [55, 51, 37, 56], "a starred card stays on top")
})

test("d finishes and picks the next one; * stars; D deletes and u brings it back", () => {
  const { app, press, task, column, at } = setup()
  press("down", "d")
  assert.deepEqual(column("in-progress"), [33])
  assert.equal(column("done")[0], 13)
  assert.equal(must(task(13).finished, "a finish time").slice(0, 10), DAY)
  press("*")
  assert.equal(task(33).star, undefined)
  press("*", "D")
  assert.deepEqual(column("in-progress"), [])
  at("u brings it back")
  press("u")
  assert.deepEqual(column("in-progress"), [33])
  press("right", "right", "d")
  assert.ok(app.find("Back in Today"))
})

test("n adds cards in a row, understanding project, star and due, and keeps an unfinished line", () => {
  const { app, press, task, column, at, usman } = setup()
  press("left", "left", "n")
  app.type("Quit vim? #sch")
  at("tab finish #School")
  press("tab")
  assert.ok(app.find("#School"))
  // Without a name begun, Tab goes through the projects one by one, then none.
  press("tab")
  at("#Usman")
  press("shift+tab")
  app.type("! fri")
  at("★  School  due Fri")
  press("enter")
  assert.deepEqual([task(61).title, task(61).project, task(61).due, task(61).star, task(61).column], ["Quit vim?", "School", "2026-12-11", true, "maybe"])
  app.type("Second")
  press("enter")
  app.type("Half a th")
  press("escape")
  assert.deepEqual(column("maybe"), [61, 62, 57, 58, 59])
  assert.equal(usman.state.page, "tasks")
  press("n")
  at("Half a th")
  app.type("ought")
  press("enter", "enter")
  assert.equal(task(63).title, "Half a thought")
  // Done typing: the letters are keys again.
  press("v")
  assert.equal(usman.state.page, "plan")
})

test("/ filters as it's typed, in comments too; f goes through the projects; Esc clears, then leaves", () => {
  const { app, press, at, usman } = setup()
  press("/")
  app.type("dana")
  at("1 found")
  assert.equal(app.find("Usman project"), null)
  press("enter", "escape")
  at("Usman project")
  press("f", "f")
  at("Renew passport")
  assert.equal(app.find("Usman project"), null)
  press("escape")
  assert.equal(usman.state.page, "tasks")
  press("escape")
  assert.equal(usman.state.page, "plan")
})

test("dragging a card to another column drops it where the gap opened; Esc leaves it", () => {
  const { app, mouse, at, column, file, press } = setup()
  const before = file()
  const from = at("Usman project")
  const to = at("Renew passport")
  mouse(0, from.x + 2, from.y)
  mouse(32, to.x + 6, to.y)
  at("╭╌")
  at("put it here")
  assert.equal(file(), before, "nothing is saved while it hangs")
  press("escape")
  mouse(0, to.x + 6, to.y, true)
  assert.equal(file(), before)
  mouse(0, from.x + 2, from.y)
  mouse(32, to.x + 6, to.y)
  mouse(0, to.x + 6, to.y, true)
  assert.deepEqual(column("today"), [55, 51, 13, 37, 56])
  assert.equal(app.find("╭╌"), null)
  press("u")
  assert.equal(file(), before)
})

test("dragging within a column reorders it, never above a starred card; over a folded column it goes there and opens it", () => {
  const { mouse, at, column, press } = setup()
  const drag = (what: string, dx: number, dy: number) => {
    const p = at(what)
    mouse(0, p.x + 2, p.y)
    mouse(32, p.x + 2 + dx, p.y + dy)
    mouse(0, p.x + 2 + dx, p.y + dy, true)
  }
  drag("Statistics project", 0, 8 - at("Statistics project").y)
  assert.deepEqual(column("today"), [55, 56, 51, 37])
  drag("Statistics project", 0, 20)
  assert.deepEqual(column("today"), [55, 51, 37, 56])
  press("left")
  const p = at("New running shoes")
  drag("New running shoes", 4 - p.x - 2, 1)
  assert.deepEqual(column("not-now"), [58, 52, 54, 48])
  at("NOT NOW  4")
})

test("a click picks, a second opens; + adds there; the wheel scrolls one column", () => {
  const { app, at, task } = setup(140, 23)
  const p = at("Math problem set 9")
  app.click(p.x, p.y)
  assert.equal(app.find("Write a comment"), null)
  app.click(p.x, p.y)
  assert.equal(app.find("#51"), null, "a task's number is for the CLI")
  at("Write a comment")
  app.press("escape")
  at("more")
  app.wheel(p.x, p.y, "down")
  assert.equal(app.find("★ Calculus exam prep"), null)
  at("Library Job")
  const next = at("TODAY  4")
  app.click(at("+").x, next.y)
  app.type("Here")
  app.press("enter")
  assert.equal(task(61).column, "today")
})

test("the open card: a comment posts with Enter, Alt+Enter is a new line, and a draft waits", () => {
  const { app, press, task, at, usman } = setup()
  press("enter")
  app.type("very quick ?")
  assert.equal(usman.state.page, "tasks", "letters are text here")
  app.input("\x1b\r")
  app.type("second line")
  press("enter")
  const c = task(33).comments
  assert.deepEqual([c.length, c[2].who, c[2].text], [3, "you", "very quick ?\nsecond line"])
  at("just now")
  app.type("not yet")
  press("escape")
  assert.equal(app.find("not yet"), null)
  press("enter")
  at("not yet")
})

test("fields save when they're left, once each, and u takes them back one by one", () => {
  const { app, press, task, file, usman, paste } = setup()
  const before = file()
  press("enter", "tab")
  app.type(" for Dana")
  assert.equal(file(), before, "nothing is saved while typing")
  press("tab")
  assert.equal(task(33).title, "Library Job: weekly report for Dana")
  paste("First line\nsecond line")
  press("escape")
  assert.equal(task(33).notes, "First line\nsecond line")
  assert.equal(usman.state.undo.length, 2)
  press("u", "u")
  assert.equal(file(), before)
  press("enter", "tab", "down", "down")
  app.type("scho")
  press("right", "down")
  app.type("nonsense")
  press("down")
  assert.ok(app.find("isn't a date"))
  press("ctrl+u")
  app.type("fri")
  press("down")
  assert.deepEqual([task(33).project, task(33).due], ["School", "2026-12-11"])
})

test("steps: check, add, edit, reorder and remove", () => {
  const { app, press, task, paste, at, usman } = setup()
  const steps = () => task(33).steps.map((s) => `${s.done ? "x" : "-"} ${s.text}`)
  press("enter", "tab", "tab", "tab")
  press("d")
  assert.equal(steps()[2], "x Chart returns by week")
  app.input(SHIFT.down)
  assert.equal(steps()[3], "x Chart returns by week")
  press("up", "enter")
  app.type(" today")
  press("enter")
  assert.equal(steps()[2], "- Send it to Dana today")
  press("D")
  assert.equal(steps().length, 3)
  assert.equal(usman.state.page, "tasks")
  press("n")
  app.type("One more")
  press("enter")
  paste("- [ ] Two\n- [ ] Three")
  assert.deepEqual(steps().slice(3), ["- One more", "- Two", "- Three"])
  const s = at("○  Two")
  app.click(s.x, s.y)
  assert.equal(steps()[4], "x Two")
})

test("a click moves an open card to another column and stars it; its plan is a click away", () => {
  const { app, press, task, at, usman, d } = setup()
  press("enter")
  app.click(at("Today  In progress").x, at("Column").y)
  assert.equal(task(33).column, "today")
  app.click(at("★ starred").x, at("★ starred").y)
  assert.equal(task(33).star, undefined)
  app.click(at("Planned").x + 12, at("Planned").y)
  assert.equal(usman.state.page, "plan")
  const row = must(readPlan(d, DAY), "the plan").rows[(usman.state.selection as { index: number }).index]
  assert.equal(row.card, 33)
})

test("p plans a card without leaving the board, as one step u takes back", () => {
  const { press, d, usman, at, app } = setup()
  const plan = () => readFileSync(join(d, `plan-${DAY}.json`), "utf8")
  const before = plan()
  press("left", "down", "down", "p")
  // Its last block was 20 minutes; the first gap from 13:30 on is after Statistics.
  for (const s of ["Plan Renew passport", "Already planned: today 18:40-19:00", "today, Wed Dec 9", "14:30-15:50  Statistics", "▸ 16:00-16:20  20 min", "17:20-17:50  Dinner"]) at(s)
  at("shorter, longer")
  press("enter")
  assert.equal(usman.state.page, "tasks")
  at("Planned: Renew passport, today 16:00-16:20. u takes it back.")
  at("▸ today 16:00")
  assert.equal(app.find("Already planned"), null)
  const mine = must(readPlan(d, DAY), "the plan").rows.filter((r) => r.card === 37)
  assert.deepEqual(mine.map((r) => [r.start, r.end, r.title, r.kind]), [["16:00", "16:20", "Renew passport", "open"], ["18:40", "19:00", "Passport", "open"]])
  press("u")
  assert.equal(plan(), before)
  at("▸ today 18:40")
})

test("the picker's keys change the day, the time and the length, and say what it would be over", () => {
  const { press, d, at, app } = setup()
  press("left", "down", "down", "p", "left")
  at("today, Wed Dec 9")
  press("down", "down", "down", "down", "=")
  at("▸ 17:00-17:35  35 min  over Dinner")
  // Dinner is what it's over, so Piano comes next.
  at("18:00-18:30  Piano")
  press("up", "-", "-")
  at("▸ 16:45-17:00  15 min")
  press("right")
  at("tomorrow, Thu Dec 10")
  press("right")
  at("Fri Dec 11")
  // None of these leave the picker or change anything.
  press("u", "s", "v", "q", "space", "tab")
  at("Fri Dec 11")
  press("escape")
  assert.equal(app.find("Plan Renew passport"), null)
  assert.equal(must(readPlan(d, DAY), "the plan").rows.filter((r) => r.card === 37).length, 1)
})

test("an open card is planned with p too, and stays open; a click outside closes the picker", () => {
  const { press, d, at, app, usman } = setup()
  press("enter", "tab", "down", "p")
  at("Plan Library Job: weekly report")
  at("Already planned: today 21:10-21:50")
  app.click(1, 40)
  assert.equal(app.find("Plan Library Job"), null)
  at("Write a comment")
  press("p", "enter")
  assert.equal(usman.state.page, "tasks")
  at("Write a comment")
  at("today 16:00-16:40")
  const row = must(must(readPlan(d, DAY), "the plan").rows.find((r) => r.start === "16:00"), "the new block")
  assert.deepEqual([row.card, row.kind], [33, "lever"])
})

test("a task never planned gets half an hour, on another day when one is chosen", () => {
  const { press, d, at, app, usman } = setup()
  press("left", "down", "down", "down", "p")
  at("Not planned yet")
  at("▸ 16:00-16:30  30 min")
  press("right", "enter")
  const row = must(must(readPlan(d, "2026-12-10"), "tomorrow's plan").rows.find((r) => r.card === 56), "the block")
  assert.equal(toMin(row.end) - toMin(row.start), 30)
  // Its planned line on the card goes to the block.
  press("enter")
  app.click(at("Planned").x + 12, at("Planned").y)
  assert.equal(usman.state.page, "plan")
  at("Statistics project outline")
})

const block = (start: string, end: string, skipped = false): Row => checkRow({ start, end, title: `Block ${start}`, kind: "open", ...(skipped ? { skipped: true } : {}) })
const NOW: Wall = { ymd: DAY, min: 13 * 60 + 31, sec: 0 }

test("the next free slot starts on a quarter hour, long enough, over nothing planned", () => {
  const rows = [block("08:00", "09:00"), block("14:00", "15:05"), block("15:30", "17:00")]
  assert.equal(freeSlot(rows, 13 * 60 + 31, 15, 1320), 13 * 60 + 45, "from now, rounded up")
  assert.equal(freeSlot(rows, 13 * 60 + 31, 30, 1320), 17 * 60, "too long for either gap")
  assert.equal(freeSlot(rows, 14 * 60, 15, 1320), 15 * 60 + 15, "after a block that ends between quarters")
  assert.equal(freeSlot([block("13:00", "18:00", true)], 14 * 60, 60, 1320), 14 * 60, "a skipped block isn't in the way")
  assert.equal(freeSlot([block("09:00", "18:00"), block("10:00", "11:00")], 540, 30, 1320), 18 * 60, "a block inside another")
  assert.equal(freeSlot([], 0, 90, 1320), 0)
})

test("a day with no room before 22:00 gives the next one with room, from 09:00", () => {
  const full = [block("00:00", "21:45")]
  const on = (days: Record<string, Row[]>) => (ymd: string): Row[] => days[ymd] ?? []
  assert.deepEqual(nextSlot(on({}), NOW, 30), { day: DAY, start: 825 })
  assert.deepEqual(nextSlot(on({ [DAY]: full }), NOW, 30), { day: "2026-12-10", start: 540 })
  assert.deepEqual(nextSlot(on({ [DAY]: full }), NOW, 15), { day: DAY, start: 1305 }, "a short one still fits")
  assert.deepEqual(nextSlot(on({ [DAY]: full, "2026-12-10": full, "2026-12-11": [block("08:30", "09:20")] }), NOW, 45), { day: "2026-12-11", start: 570 })
  assert.deepEqual(nextSlot(on({}), { ymd: DAY, min: 21 * 60 + 40, sec: 0 }, 30), { day: "2026-12-10", start: 540 }, "late in the evening")
  assert.deepEqual(nextSlot(on({}), NOW, 9 * 60), { day: "2026-12-10", start: 540 }, "a long one needs a whole day")
})

test("a day chosen by hand always gives a time that ends within it", () => {
  assert.equal(slotOn([], DAY, { ymd: DAY, min: 22 * 60 + 5, sec: 0 }, 30), 22 * 60 + 15)
  assert.equal(slotOn([], DAY, { ymd: DAY, min: 23 * 60 + 50, sec: 0 }, 30), 23 * 60 + 15)
  assert.equal(slotOn([block("00:00", "23:59")], "2026-12-10", NOW, 60), 540, "a full day: over what's there")
  const rows = [block("09:00", "10:00"), block("10:30", "11:00"), block("12:00", "13:00")]
  const near = around(rows, 615, 645)
  assert.deepEqual([near.before?.start, near.over.map((r) => r.start), near.after?.start], ["09:00", ["10:30"], "12:00"])
})

test("it fits every size, empty, broken, and with long words", () => {
  for (const [w, h] of [[80, 24], [100, 30], [120, 40], [200, 60], [80, 10], [80, 8]])
    for (const keys of [[], ["enter"], ["n"], ["right", "right"], ["enter", "tab", "tab"]]) {
      const { app, press } = setup(w, h, (d) => {
        const t = readTasks(d)
        writeTasks(d, addTask(t, { title: "Donaudampfschifffahrtsgesellschaft".repeat(4), column: "in-progress", project: "A project with a very long name indeed", notes: "日本語のメモ".repeat(30), due: DAY, star: true, steps: ["x".repeat(300)] }, "2026-12-09T12:00:00Z"), by("you"))
      })
      press(...keys)
      for (const l of app.screen()) assert.ok([...l].length <= w)
    }
  const empty = setup(100, 30, (d) => writeFileSync(join(d, "tasks.json"), '{"next":1,"tasks":[]}'))
  empty.at("Press n and type your first task")
  empty.press("j", "k", "enter", "space", "D", "J", "n")
  empty.app.type("First")
  empty.press("enter", "escape")
  assert.equal(empty.task(1).title, "First")
  const broken = setup(100, 30, (d) => writeFileSync(join(d, "tasks.json"), "{"))
  broken.at("is not valid JSON")
  broken.press("n", "enter", "space", "escape")
  assert.equal(broken.usman.state.page, "plan")
  assert.equal(broken.file(), "{")
})

test("a card changed or removed by an agent while it's open is redrawn, and typing isn't lost", () => {
  const { app, press, d, at } = setup()
  press("enter")
  app.type("My words")
  const t = readTasks(d)
  writeTasks(d, { next: t.next, tasks: t.tasks.map((x) => (x.n === 33 ? taskOf(x, { title: "Renamed by an agent" }) : x)) }, by("agent"))
  app.resize(140, 45)
  at("Renamed by an agent")
  at("My words")
  writeTasks(d, { next: t.next, tasks: t.tasks.filter((x) => x.n !== 33) }, by("agent"))
  app.resize(140, 45)
  assert.equal(app.find("Write a comment"), null)
  press("j", "enter")
})

test("the side panel lists what's in progress and for today, and what's on the board can be pointed at", () => {
  const { app, press, at, usman } = setup()
  press("v", "T")
  at("TASKS")
  at("★ Library Job")
  press("v", "i")
  assert.equal(usman.state.page, "tasks")
  assert.ok(app.screen().length)
})

test("nothing asks for frames once a moved card has settled", () => {
  const { app } = setup()
  app.input(SHIFT.left)
  assert.equal(app.frame.animating, true)
  for (let i = 0; i < 12; i++) app.advance(60)
  assert.equal(app.frame.animating, false)
})

test("a picked card can be dragged: only letting go without moving opens it", () => {
  const { app, mouse, at, column } = setup()
  const from = at("Usman project")
  app.click(from.x, from.y)
  mouse(0, from.x, from.y)
  assert.equal(app.find("Write a comment"), null)
  // Maybe is folded, the second strip from the left.
  mouse(32, 11, 20)
  mouse(0, 11, 20, true)
  assert.equal(app.find("Write a comment"), null)
  assert.ok(column("maybe").includes(13))
})

test("steps are dragged into another order", () => {
  const { mouse, at, press, task } = setup()
  press("enter")
  const from = at("Send it to Dana")
  mouse(0, from.x, from.y)
  mouse(32, from.x, from.y - 3)
  assert.equal(at("Send it to Dana").y, from.y - 3)
  mouse(0, from.x, from.y - 3, true)
  assert.equal(task(33).steps[0].text, "Send it to Dana")
})

test("two columns are open at a time, wherever you go; a click opens a folded one", () => {
  const { app, press, usman } = setup()
  const names = ["NOT NOW  ", "MAYBE  ", "TODAY  ", "IN PROGRESS  ", "HABITS  ", "DONE  "]
  const open = () => names.filter((n) => app.find(n)).map((n) => n.trim())
  assert.deepEqual(open(), ["TODAY", "IN PROGRESS"])
  for (let i = 0; i < 12; i++) {
    press(i < 6 ? "left" : "right")
    assert.equal(open().length, 2, `after ${i + 1}`)
  }
  assert.deepEqual(open(), ["HABITS", "DONE"])
  app.click(3, 12)
  assert.deepEqual(open(), ["NOT NOW", "DONE"])
  assert.equal(usman.state.page, "tasks")
})

test("Space opens the picked card's menu, and never changes anything by itself", () => {
  const { app, press, at, file, column } = setup()
  const before = file()
  press("space")
  at("╭─ Library Job")
  assert.equal(file(), before)
  press("d")
  assert.equal(column("done")[0], 33)
})

test("no task shows its number: it's for the CLI", () => {
  const { app, press, d } = setup()
  const numbers = readTasks(d).tasks.map((t) => `${t.n}`)
  const shown = () => app.screen().join("\n").split(/\s+/).filter((w) => numbers.includes(w.replace("#", "")) && w.length > 1)
  assert.deepEqual(shown(), [])
  press("enter")
  assert.deepEqual(shown(), [])
})

test("a folded column's name lies on its side where the terminal shows pictures", () => {
  const { d } = setup()
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T13:30`), config: TEST_CONFIG, ...quiet, open: async () => {} })
  const app = createTestApp({ columns: 140, rows: 45, view: usman.view, keys: usman.keys, mouse: true, graphics: true })
  app.press("v")
  assert.match(app.graphics(), /a=t,f=32/)
  // On its side a name takes fewer rows than letters under each other, and it's whole.
  const p = namePixels("NOT NOW", "#5d5a80", { width: 16, height: 34 }, 7)
  assert.ok(p.rows < 7, `${p.rows} rows`)
  assert.equal(p.pixels.length, p.w * p.h * 4)
  // Too little room cuts it instead of running over.
  assert.equal(namePixels("IN PROGRESS", "#5d5a80", { width: 16, height: 34 }, 3).rows, 3)
  app.click(3, 12)
  assert.ok(app.find("NOT NOW  "), "a click still opens it")
})

test("a planned task is a lever, a habit or life: 1-3, Tab or a click, and the next time starts there", () => {
  const { press, d, at, app } = setup()
  press("left", "down", "down", "down", "p")
  at("1 Lever")
  const kind = () => must(must(readPlan(d, DAY), "the plan").rows.find((r) => r.card === 56), "the block").kind
  press("2", "enter")
  assert.equal(kind(), "habit")
  press("u")
  press("p", "2", "tab", "tab", "enter")
  assert.equal(kind(), "lever", "Tab goes round")
  press("u", "p")
  const life = at("3 Life")
  app.click(at("1 Lever").x, life.y)
  app.click(at("2 Habit").x, life.y)
  press("enter")
  assert.equal(kind(), "habit")
  // Planned again, it starts as what it was.
  press("p", "enter")
  assert.deepEqual(must(readPlan(d, DAY), "the plan").rows.filter((r) => r.card === 56).map((r) => r.kind), ["habit", "habit"])
})
