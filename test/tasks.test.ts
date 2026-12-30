// Tasks: the quick line and its dates, the commands, and the one-time copy from Fizzy, which runs
// here against made-up cards and a stand-in for its command line, never the real one.
// Run: npm test
import assert from "node:assert/strict"
import { chmodSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { must, TEST_CONFIG } from "./setup.ts"
import { runCli } from "../src/cli.ts"
import { configOf } from "../src/config.ts"
import { readLog } from "../src/log.ts"
import { makeClock } from "../src/model.ts"
import { checkTasks, readTasks, type Task } from "../src/tasks.ts"
import { dueOf, dueWord, friendly, inColumn, instantOf, moveTask, quick, stepLines } from "../src/tasks-edit.ts"
import { columnFor } from "../src/tasks-import.ts"

const TODAY = "2026-12-09"
const NOW = makeClock(`${TODAY}T13:30`)

function dir(sample = true) {
  const d = mkdtempSync(join(tmpdir(), "usman-tasks-"))
  if (sample) cpSync(join(import.meta.dirname, "..", "examples", "data"), d, { recursive: true })
  return d
}
function cli(dataDir: string, line: string[], config = TEST_CONFIG) {
  let out = ""
  const code = runCli([...line, "--json"], { dataDir, clock: NOW, config, out: (s) => (out += s), err: () => {}, stdin: () => "" })
  return { code, json: JSON.parse(out) }
}
const get = (d: string, n: number): Task => must(readTasks(d).tasks.find((t) => t.n === n), `#${n}`)

test("a quick line gives up its project, star and due date, and keeps words that only look like them", () => {
  const q = (s: string) => quick(s, ["School", "Self Study"], TODAY)
  assert.deepEqual(q("Call the bank #school ! fri"), { title: "Call the bank", project: "School", due: "2026-12-11", star: true })
  assert.deepEqual(q("Read #self-study due tomorrow"), { title: "Read", project: "Self Study", due: "2026-12-10", star: undefined })
  assert.deepEqual(q("#Garden plant bulbs 12-14"), { title: "plant bulbs", project: "Garden", due: "2026-12-14", star: undefined })
  for (const s of ["SAT prep", "Finish the Friday report", "Answer #33", "Call mom!", "today"]) assert.deepEqual(q(s), { title: s, project: undefined, due: undefined, star: undefined }, s)
})

test("due words and how dates read back", () => {
  assert.deepEqual(["today", "wed", "Sunday", "+3", "1-5", "12-01", "2027-02-01", "13-40", "soon"].map((s) => dueOf(s, TODAY)), [TODAY, "2026-12-16", "2026-12-13", "2026-12-12", "2027-01-05", "2026-12-01", "2027-02-01", "", ""])
  assert.deepEqual(["2026-12-08", TODAY, "2026-12-10", "2026-12-15", "2026-12-16", "2027-01-05"].map((s) => dueWord(s, TODAY)), ["yesterday", "today", "tomorrow", "Tue", "Dec 16", "Jan 5, 2027"])
  assert.equal(instantOf(NOW()).slice(0, 16), "2026-12-09T18:30")
  assert.deepEqual(["18:30", "18:18", "14:02"].map((t) => friendly(`2026-12-09T${t}:00Z`, NOW())), ["just now", "12 min ago", "today 09:02"])
  assert.equal(friendly("2026-12-07T15:00:00Z", NOW()), "Mon 10:00")
  assert.deepEqual(stepLines("- [ ] One\n\n2. Two\n[x] Three\n12-14 trip"), ["One", "Two", "Three", "12-14 trip"])
})

test("moving puts a task where it's asked, and only done has a finish time", () => {
  const t = readTasks(dir())
  const done = moveTask(t, 51, "done", 0, "2026-12-09T18:30:00Z")
  assert.equal(inColumn(done.tasks, "done")[0].finished, "2026-12-09T18:30:00Z")
  const back = moveTask(done, 51, "today", 56, "2026-12-09T18:31:00Z")
  assert.deepEqual(inColumn(back.tasks, "today").map((x) => x.n), [55, 37, 51, 56])
  assert.equal(must(back.tasks.find((x) => x.n === 51), "#51").finished, undefined)
  assert.deepEqual(inColumn(moveTask(t, 51, "today", -1, "").tasks, "today").map((x) => x.n), [55, 37, 56, 51])
})

test("the commands add, change, check, comment, finish and remove, and each is logged", () => {
  const d = dir()
  const add = cli(d, ["task", "add", "Call the bank", "--project", "life", "--due", "fri", "--star", "--step", "Find the number", "--step", "Call"])
  assert.equal(add.code, 0)
  const n = add.json.task.n
  assert.equal(n, 61)
  assert.deepEqual([add.json.task.project, add.json.task.due, add.json.task.star, add.json.task.column, add.json.task.steps.length], ["Life", "2026-12-11", true, "maybe", 2])
  cli(d, ["task", "edit", "61", "--star", "off", "--title", "Call the other bank", "--clear", "due"])
  assert.deepEqual([get(d, n).star, get(d, n).title, get(d, n).due], [undefined, "Call the other bank", undefined])
  cli(d, ["task", "check", "61", "find"])
  assert.deepEqual(get(d, n).steps.map((s) => s.done), [true, false])
  cli(d, ["task", "check", "61", "1"])
  assert.deepEqual(get(d, n).steps.map((s) => s.done), [false, false])
  cli(d, ["task", "comment", "61", "They", "close", "at", "five", "--by", "you"])
  cli(d, ["task", "comment", "61", "Open again Monday"])
  assert.deepEqual(get(d, n).comments.map((c) => `${c.who}: ${c.text}`), ["you: They close at five", "agent: Open again Monday"])
  cli(d, ["task", "done", "61"])
  const at = get(d, n).finished
  cli(d, ["task", "done", "61"])
  assert.equal(get(d, n).finished, at, "finishing twice changes nothing")
  assert.equal(cli(d, ["task", "show", "61"]).json.task.column, "done")
  cli(d, ["task", "rm", "61"])
  assert.equal(cli(d, ["task", "show", "61"]).code, 3)
  assert.equal(cli(d, ["task", "add", "Next one"]).json.task.n, 62, "a number is never used again")
  assert.equal(readLog(d).filter((e) => e.what === "tasks").length, 9)
})

test("the list takes words, a column and a project; wrong input says what's wrong and saves nothing", () => {
  const d = dir()
  const before = JSON.stringify(readTasks(d))
  const ns = (line: string[]) => cli(d, line).json.tasks.map((t: Task) => t.n)
  assert.deepEqual(ns(["task", "--column", "today", "--project", "school"]), [55, 51, 56])
  assert.deepEqual(ns(["task", "dana"]), [33])
  assert.equal(cli(d, ["task", "33"]).json.task.n, 33)
  for (const [line, code] of [
    [["task", "move", "33", "nowhere"], 2],
    [["task", "add"], 2],
    [["task", "add", "X", "--due", "someday"], 2],
    [["task", "edit", "33"], 2],
    [["task", "edit", "33", "--title", ""], 3],
    [["task", "check", "33", "the"], 3],
    [["task", "check", "33", "9"], 3],
    [["task", "done", "999"], 3],
    [["task", "import", "fizzy"], 2],
  ] as [string[], number][]) {
    const r = cli(d, line, configOf(TEST_CONFIG, { fizzy: undefined }))
    assert.equal(r.code, code, line.join(" "))
    assert.ok(r.json.error.message)
  }
  assert.equal(JSON.stringify(readTasks(d)), before)
})

// ---------- from Fizzy ----------
const card = (number: number, title: string, more: Record<string, unknown> = {}) => ({ number, title, description: "", closed: false, golden: false, tags: [], created_at: "2026-12-01T12:00:00Z", last_active_at: "2026-12-05T12:00:00Z", creator: { id: "u1", name: "Sam", role: "owner" }, ...more })
const CARDS = [
  card(7, "Plan the trip", { column: { id: "c1", name: "In Progress" }, golden: true, tags: [{ title: "Life" }], description: "Two days, by train.", steps: [{ content: "Tickets", completed: true }, { content: "Hotel", completed: false }], comments: [
    { body: { plain_text: "Alex is in" }, created_at: "2026-12-02T12:00:00Z", creator: { id: "u1", name: "Sam" } },
    { body: { plain_text: "I can drive" }, created_at: "2026-12-03T12:00:00Z", creator: { id: "u2", name: "Alex" } },
    { body: { plain_text: "Moved to In Progress" }, created_at: "2026-12-03T13:00:00Z", creator: { id: "s", name: "System", role: "system" } },
  ] }),
  card(9, "Fix the bike", { column: { name: "Today" } }),
  card(12, "Old thing", { closed: true }),
  card(14, "Learn to sail", { column: { name: "Ideas" } }),
]

test("cards from a file keep their number, column, star, steps and comments; a second run adds nothing", () => {
  const d = dir(false)
  const file = join(d, "cards.json")
  writeFileSync(file, JSON.stringify({ data: CARDS }))
  const run = () => cli(d, ["task", "import", "fizzy", "--file", file]).json
  assert.deepEqual(run().added, [7, 9, 12, 14])
  assert.deepEqual([7, 9, 12, 14].map((n) => get(d, n).column), ["in-progress", "today", "done", "maybe"])
  const trip = get(d, 7)
  assert.deepEqual([trip.star, trip.project, trip.notes, trip.steps.map((s) => s.done)], [true, "Life", "Two days, by train.", [true, false]])
  assert.deepEqual(trip.comments.map((c) => c.text), ["Alex is in", "Alex: I can drive"])
  assert.equal(readTasks(d).next, 15)
  const once = JSON.stringify(readTasks(d))
  const again = run()
  assert.deepEqual([again.added, again.updated, again.unchanged], [[], [], 4])
  assert.equal(JSON.stringify(readTasks(d)), once)
})

test("a later import brings what's new, but never over an edit, a deletion or another task's number", () => {
  const d = dir(false)
  const file = join(d, "cards.json")
  cli(d, ["task", "add", "Made here"])
  writeFileSync(file, JSON.stringify([...CARDS, card(1, "Same number")]))
  const run = () => cli(d, ["task", "import", "fizzy", "--file", file]).json
  assert.deepEqual(run().taken, [1])
  assert.equal(get(d, 1).title, "Made here")
  cli(d, ["task", "edit", "7", "--title", "Plan the long trip"])
  cli(d, ["task", "comment", "7", "Booked"])
  cli(d, ["task", "rm", "9"])
  const next = CARDS.map((c) => (c.number === 7 ? { ...c, title: "Plan a trip", description: "Three days.", comments: [...(c as unknown as { comments: unknown[] }).comments, { body: { plain_text: "Bring boots" }, created_at: "2026-12-06T12:00:00Z", creator: { id: "u1" } }] } : c))
  writeFileSync(file, JSON.stringify(next))
  const r = run()
  assert.deepEqual([r.added, r.updated], [[], [7]])
  assert.deepEqual([get(d, 7).title, get(d, 7).notes], ["Plan the long trip", "Three days."])
  assert.deepEqual(get(d, 7).comments.map((c) => c.text), ["Alex is in", "Alex: I can drive", "Booked", "Bring boots"])
  assert.equal(readTasks(d).tasks.some((t) => t.n === 9), false, "deleted here stays deleted")
})

test("from Fizzy itself only lists are read, and a card that hasn't changed isn't read twice", () => {
  const d = dir(false)
  const calls = join(d, "calls.txt")
  const bin = join(d, "fizzy")
  // Answers like the real one would, and writes down what it was asked.
  writeFileSync(bin, `#!${process.execPath}
const a = process.argv.slice(2)
require("node:fs").appendFileSync(${JSON.stringify(calls)}, a.join(" ") + "\\n")
const card = (number, title, more) => ({ number, title, closed: false, created_at: "2026-12-01T12:00:00Z", last_active_at: "2026-12-05T12:00:00Z", creator: { id: "u1" }, ...more })
const out = a[0] === "card" ? (a.includes("closed") ? [card(3, "Closed one")] : a.includes("not_now") ? [card(4, "Put off")] : [card(5, "Open one", { column: { name: "Doing" } })])
  : a[0] === "step" ? (a[3] === "5" ? [{ content: "First", completed: true }] : null)
  : a[3] === "5" ? [{ body: { plain_text: "Hi" }, created_at: "2026-12-02T12:00:00Z", creator: { id: "u1" } }] : []
console.log(JSON.stringify(out))
`)
  chmodSync(bin, 0o755)
  const config = configOf(TEST_CONFIG, { fizzy: { bin, board: "b1", columns: [] } })
  const r = cli(d, ["task", "import", "fizzy"], config)
  assert.deepEqual(r.json.added, [5, 4, 3])
  assert.deepEqual([5, 4, 3].map((n) => get(d, n).column), ["in-progress", "not-now", "done"])
  assert.deepEqual([get(d, 5).steps[0].text, get(d, 5).comments[0].text], ["First", "Hi"])
  cli(d, ["task", "import", "fizzy"], config)
  const asked = readFileSync(calls, "utf8").trim().split("\n")
  assert.equal(asked.length, 9 + 3)
  for (const line of asked) assert.match(line, /^(card|comment|step) list /)
  assert.equal(cli(d, ["task", "import", "fizzy"], configOf(config, { fizzy: { bin: join(d, "nope"), board: "b1", columns: [] } })).code, 1)
})

test("a column's name says where its cards go; one that isn't known is a maybe", () => {
  const to = (name: string) => columnFor({ column: { name } })
  assert.deepEqual(["In Progress", "Doing", "Today", "To do", "Not now", "Someday", "Habits", "Done", "Maybe", "Ideas", ""].map(to), ["in-progress", "in-progress", "today", "today", "not-now", "not-now", "habits", "done", "maybe", "maybe", "maybe"])
  assert.deepEqual(checkTasks({ next: 5, tasks: ["later", "inbox", "next", "doing"].map((column, i) => ({ n: i + 1, title: "x", column, steps: [], comments: [], created: "2026-12-09T12:00:00Z" })) }).tasks.map((t) => t.column), ["not-now", "maybe", "today", "in-progress"], "a file with the first names still opens")
  assert.equal(columnFor({ column: { name: "Today" }, closed: true }), "done")
})
