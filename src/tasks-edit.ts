// Changing tasks: pure steps from one Tasks to the next, shared by the board and the command line,
// so a card moved by hand and one moved by an agent land the same way. Nothing here reads or writes.
import type { AllOf } from "./model.ts"
import { addDays, dayName, hm, pad, shortDate, type Wall, weekday, zoned } from "./model.ts"
import { DataError, isDate } from "./store.ts"
import { type Column, type Comment, type Task, taskOf, type Tasks, type TaskStep } from "./tasks.ts"

export const COLUMN_NAMES: Record<Column, string> = { "not-now": "Not now", maybe: "Maybe", today: "Today", "in-progress": "In progress", habits: "Habits", done: "Done" }

/** A wall time as an instant, ISO UTC. Goes through the clock, so a faked one gives faked stamps. */
export function instantOf(w: Wall): string {
  const wanted = Date.parse(`${w.ymd}T${hm(w.min)}:${pad(w.sec)}Z`)
  let at = wanted
  // The second round settles a guess that fell on the other side of a clock change.
  for (let i = 0; i < 2; i++) {
    const z = zoned(new Date(at))
    at += wanted - Date.parse(`${z.ymd}T${hm(z.min)}:${pad(z.sec)}Z`)
  }
  return new Date(at).toISOString()
}

export function findTask(t: Tasks, n: number): Task {
  const task = t.tasks.find((x) => x.n === n)
  if (!task) throw new DataError("task", `there's no task ${n}`)
  return task
}

/** A column's tasks in the order they show: starred first, then the file's order. Done is newest first. */
export function inColumn(tasks: Task[], column: Column): Task[] {
  const all = tasks.filter((t) => t.column === column)
  if (column === "done") return all.map((t, i) => ({ t, i, at: Date.parse(t.finished ?? t.created) })).sort((a, b) => b.at - a.at || a.i - b.i).map((x) => x.t)
  return all.filter((t) => t.star).concat(all.filter((t) => !t.star))
}

/** The projects in use, by name. */
export function projectsOf(tasks: Task[]): string[] {
  const out: string[] = []
  for (const t of tasks) if (t.project && !out.includes(t.project)) out.push(t.project)
  return out.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
}

/** `to` in place of the task with its number. */
export const putTask = (t: Tasks, to: Task): Tasks => ({ next: t.next, tasks: t.tasks.map((x) => (x.n === to.n ? to : x)) })

/** Changes fields of one task. */
export function changeTask(t: Tasks, n: number, p: Partial<Task>): Tasks {
  return putTask(t, taskOf(findTask(t, n), p))
}

export interface NewTask {
  title: string
  column: Column
  project: string | undefined
  notes: string | undefined
  due: string | undefined
  star: boolean | undefined
  steps: string[]
}
/** Adds a task on top of its column. Its number is `next` of what was passed in. */
export function addTask(t: Tasks, x: NewTask, at: string): Tasks {
  const task: AllOf<Task> = {
    n: t.next,
    title: x.title,
    column: x.column,
    project: x.project,
    notes: x.notes,
    due: x.due,
    star: x.star,
    steps: x.steps.map((s): TaskStep => ({ text: s, done: false })),
    comments: [],
    created: at,
    finished: x.column === "done" ? at : undefined,
  }
  return { next: t.next + 1, tasks: [task as Task].concat(t.tasks) }
}

/** Puts a task in a column, before the task numbered `before`: 0 is on top, -1 is at the end. */
export function moveTask(t: Tasks, n: number, column: Column, before: number, at: string): Tasks {
  const was = findTask(t, n)
  const task = taskOf(was, { column, finished: column === "done" ? (was.column === "done" ? was.finished : at) : undefined })
  const rest = t.tasks.filter((x) => x.n !== n)
  const i = before === 0 ? 0 : rest.findIndex((x) => x.n === before)
  if (i < 0) return { next: t.next, tasks: rest.concat([task]) }
  return { next: t.next, tasks: rest.slice(0, i).concat([task], rest.slice(i)) }
}
/** Done, or back to Today when it already was. */
export function toggleDone(t: Tasks, n: number, at: string): Tasks {
  return moveTask(t, n, findTask(t, n).column === "done" ? "today" : "done", 0, at)
}
export function removeTask(t: Tasks, n: number): Tasks {
  findTask(t, n)
  return { next: t.next, tasks: t.tasks.filter((x) => x.n !== n) }
}

// ---------- steps and comments ----------
export function addSteps(t: Tasks, n: number, texts: string[]): Tasks {
  return changeTask(t, n, { steps: findTask(t, n).steps.concat(texts.map((s): TaskStep => ({ text: s, done: false }))) })
}
export function toggleStep(t: Tasks, n: number, i: number): Tasks {
  return changeTask(t, n, { steps: findTask(t, n).steps.map((s, k): TaskStep => (k === i ? { text: s.text, done: !s.done } : s)) })
}
/** Another text for a step; an empty one removes it. */
export function editStep(t: Tasks, n: number, i: number, to: string): Tasks {
  const steps = findTask(t, n).steps
  return changeTask(t, n, { steps: to.trim() ? steps.map((s, k): TaskStep => (k === i ? { text: to.trim(), done: s.done } : s)) : steps.filter((_s, k) => k !== i) })
}
export function moveStep(t: Tasks, n: number, from: number, to: number): Tasks {
  const steps = findTask(t, n).steps.slice()
  const [s] = steps.splice(from, 1)
  if (s) steps.splice(to, 0, s)
  return changeTask(t, n, { steps })
}
export function addComment(t: Tasks, n: number, who: "you" | "agent", said: string, at: string): Tasks {
  return changeTask(t, n, { comments: findTask(t, n).comments.concat([{ at, who, text: said }]) })
}
export const byTime = (c: Comment[]): Comment[] => c.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

/** Lines as separate steps, without the dashes, numbers and boxes a pasted list has. */
export function stepLines(s: string): string[] {
  return s.split(/\r\n|\r|\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/^\[[ xX]?\]\s*/, "").trim()).filter(Boolean)
}

// ---------- words for dates ----------
const DAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
/** today, tomorrow, a weekday (the next one), +3, 12-14 or 2026-12-14 as a date; "" when it's none of them. */
export function dueOf(word: string, today: string): string {
  const w = word.trim().toLowerCase()
  if (w === "today") return today
  if (w === "tomorrow") return addDays(today, 1)
  if (/^\+\d{1,3}$/.test(w)) return addDays(today, Number(w.slice(1)))
  if (isDate(w)) return w
  const d = DAY_WORDS.findIndex((x) => x === w || x.slice(0, 3) === w)
  if (d >= 0) return addDays(today, ((d - weekday(today) + 6) % 7) + 1)
  const m = /^(\d{1,2})[-/](\d{1,2})$/.exec(w)
  if (!m) return ""
  const year = Number(today.slice(0, 4))
  const day = `${pad(Number(m[1]))}-${pad(Number(m[2]))}`
  // A date well past is next year's; a few weeks back is more likely one that's late.
  const now = `${year}-${day}`
  if (isDate(now) && now >= addDays(today, -60)) return now
  return isDate(`${year + 1}-${day}`) ? `${year + 1}-${day}` : ""
}
/** How a due date reads from today: "today", "tomorrow", a weekday within a week, else "Dec 20". */
export function dueWord(due: string, today: string): string {
  if (due === today) return "today"
  if (due === addDays(today, 1)) return "tomorrow"
  if (due === addDays(today, -1)) return "yesterday"
  if (due > today && due < addDays(today, 7)) return dayName(due)
  return due.slice(0, 4) === today.slice(0, 4) ? shortDate(due) : `${shortDate(due)}, ${due.slice(0, 4)}`
}
/** When something was said: "just now", "5 min ago", "today 09:02", "yesterday 16:10", "Mon 16:10", "Dec 1". */
export function friendly(at: string, now: Wall): string {
  const w = zoned(new Date(at))
  const ago = now.min - w.min
  if (w.ymd === now.ymd && ago >= 0 && ago < 60) return ago < 1 ? "just now" : `${ago} min ago`
  const time = hm(w.min)
  if (w.ymd === now.ymd) return `today ${time}`
  if (w.ymd === addDays(now.ymd, -1)) return `yesterday ${time}`
  if (w.ymd < now.ymd && w.ymd > addDays(now.ymd, -7)) return `${dayName(w.ymd)} ${time}`
  return dueWord(w.ymd, now.ymd)
}

/** One quick line taken apart: "Call the bank #Life fri !". */
export interface Quick {
  title: string
  project: string | undefined
  due: string | undefined
  star: boolean | undefined
}
const plainName = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "")
/** The project a #word means: one already in use, however it's written, else the word itself. */
export function projectNamed(word: string, known: string[]): string {
  return known.find((p) => plainName(p) === plainName(word)) ?? word
}
/**
 * Takes the project, star and due date out of a line. #project and ! count anywhere. A due word
 * counts only as the last word, so "Finish the Friday report" and "SAT prep" stay whole.
 */
export function quick(line: string, known: string[], today: string): Quick {
  let project: string | undefined
  let star: boolean | undefined
  let due: string | undefined
  const words: string[] = []
  for (const w of line.split(/\s+/).filter(Boolean)) {
    if (/^#[^\d#]/.test(w)) project = projectNamed(w.slice(1), known)
    else if (w === "!") star = true
    else words.push(w)
  }
  if (words.length > 1) {
    const d = dueOf(words[words.length - 1], today)
    if (d) {
      due = d
      words.pop()
      if (words.length > 1 && /^(due|by)$/i.test(words[words.length - 1])) words.pop()
    }
  }
  return { title: words.join(" "), project, due, star }
}

/** Whether every word is somewhere in the task: its number, title, project, notes, steps or comments. */
export function matches(t: Task, words: string): boolean {
  const all = [`#${t.n}`, t.title, t.project ?? "", t.notes ?? "", t.steps.map((s) => s.text).join("\n"), t.comments.map((c) => c.text).join("\n")].join("\n").toLowerCase()
  return words.toLowerCase().split(/\s+/).filter(Boolean).every((w) => all.includes(w))
}
