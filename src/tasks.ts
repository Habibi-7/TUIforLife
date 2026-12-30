// Tasks: everything to do, in <data>/tasks.json. A block's `card` is a task's number, so a plan
// made when the cards lived elsewhere still points at the same work.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type Change, diffTasks, record } from "./log.ts"
import type { AllOf } from "./model.ts"
import { zoned } from "./model.ts"
import { DataError, isDate, writeSecure } from "./store.ts"

/** Where a task stands, in the board's order. */
export type Column = "not-now" | "maybe" | "today" | "in-progress" | "habits" | "done"
export const COLUMNS: Column[] = ["not-now", "maybe", "today", "in-progress", "habits", "done"]
/** What the columns were called at first: a file from then still opens, and is saved with the new names. */
const OLD_COLUMNS: Record<string, Column> = { later: "not-now", inbox: "maybe", next: "today", doing: "in-progress" }

export interface TaskStep {
  text: string
  done: boolean
}
export interface Comment {
  /** When, ISO UTC. */
  at: string
  who: "you" | "agent"
  text: string
}
export interface Task {
  /** Its number, never reused: what blocks call `card`. */
  n: number
  title: string
  column: Column
  /** What it belongs to, or undefined. */
  project: string | undefined
  /** Longer text, may have several lines. */
  notes: string | undefined
  /** YYYY-MM-DD, or undefined. */
  due: string | undefined
  /** True when it matters most: shown first in its column. */
  star: boolean | undefined
  steps: TaskStep[]
  comments: Comment[]
  /** ISO UTC. */
  created: string
  /** When it was finished, ISO UTC, while it's in done. */
  finished: string | undefined
}
/** The whole file. Tasks are in the order they show within their column. */
export interface Tasks {
  /** The next task's number. */
  next: number
  tasks: Task[]
}

export const tasksPath = (dir: string) => join(dir, "tasks.json")
export const noTasks = (): Tasks => ({ next: 1, tasks: [] })

/** The one way to copy a task: `t` with the fields in `p` over it, for the same reasons as rowOf in model.ts. */
export function taskOf(t: Task, p: Partial<Task> = {}): Task {
  const out: AllOf<Task> = {
    n: p.n ?? t.n,
    title: p.title ?? t.title,
    column: p.column ?? t.column,
    project: "project" in p ? p.project : t.project,
    notes: "notes" in p ? p.notes : t.notes,
    due: "due" in p ? p.due : t.due,
    star: "star" in p ? p.star : t.star,
    steps: p.steps ?? t.steps,
    comments: p.comments ?? t.comments,
    created: p.created ?? t.created,
    finished: "finished" in p ? p.finished : t.finished,
  }
  return out
}

const line = (v: unknown, field: string): string | undefined => {
  if (v === undefined || v === null) return undefined
  if (typeof v !== "string") throw new DataError(field, "must be text")
  return v.trim() || undefined
}
const need = (v: unknown, field: string): string => {
  const s = line(v, field)
  if (!s) throw new DataError(field, "is required text")
  return s
}
const list = (v: unknown, field: string): Record<string, unknown>[] => {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new DataError(field, "must be a list")
  return v as Record<string, unknown>[]
}
const instant = (v: unknown, field: string): string | undefined => {
  const s = line(v, field)
  if (s !== undefined && Number.isNaN(Date.parse(s))) throw new DataError(field, "must be a UTC time like 2026-12-09T18:30:00Z")
  return s
}

function checkTask(raw: Record<string, unknown>, where: string): Task {
  if (!raw || typeof raw !== "object") throw new DataError(where, "must be an object")
  const n = Number(raw.n)
  if (!Number.isInteger(n) || n <= 0) throw new DataError(`${where}.n`, "must be a positive number")
  const column = OLD_COLUMNS[String(raw.column)] ?? (raw.column as Column)
  if (!COLUMNS.includes(column)) throw new DataError(`${where}.column`, `must be one of ${COLUMNS.join(", ")}`)
  const due = line(raw.due, `${where}.due`)
  if (due !== undefined && !isDate(due)) throw new DataError(`${where}.due`, "must be a date, YYYY-MM-DD")
  const out: AllOf<Task> = {
    n,
    title: need(raw.title, `${where}.title`),
    column,
    project: line(raw.project, `${where}.project`),
    notes: line(raw.notes, `${where}.notes`),
    due,
    star: raw.star === true ? true : undefined,
    steps: list(raw.steps, `${where}.steps`).map((s, i): TaskStep => ({ text: need(s.text, `${where}.steps[${i}].text`), done: s.done === true })),
    comments: list(raw.comments, `${where}.comments`).map((c, i): Comment => ({ at: instant(need(c.at, `${where}.comments[${i}].at`), `${where}.comments[${i}].at`) ?? "", who: c.who === "agent" ? "agent" : "you", text: need(c.text, `${where}.comments[${i}].text`) })),
    created: instant(need(raw.created, `${where}.created`), `${where}.created`) ?? "",
    finished: column === "done" ? instant(raw.finished, `${where}.finished`) : undefined,
  }
  return out
}

export function checkTasks(raw: unknown): Tasks {
  if (!raw || typeof raw !== "object") throw new DataError("tasks", "must be an object")
  const r = raw as Record<string, unknown>
  const tasks = list(r.tasks, "tasks.tasks").map((t, i) => checkTask(t, `tasks[${i}]`))
  const seen = new Set<number>()
  let top = 0
  for (const t of tasks) {
    if (seen.has(t.n)) throw new DataError("tasks", `two tasks have the number ${t.n}`)
    seen.add(t.n)
    top = Math.max(top, t.n)
  }
  const next = Number(r.next)
  return { next: Math.max(top + 1, Number.isInteger(next) ? next : 1), tasks }
}

export function readTasks(dir: string): Tasks {
  const path = tasksPath(dir)
  if (!existsSync(path)) return noTasks()
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new DataError("tasks.json", `is not valid JSON (${(err as Error).message})`)
  }
  return checkTasks(raw)
}

/** The only code that writes tasks.json: checked, atomic, and logged. */
export function writeTasks(dir: string, t: Tasks, change: Change): Tasks {
  const checked = checkTasks(t)
  const before = existsSync(tasksPath(dir)) ? readTasks(dir) : noTasks()
  writeSecure(tasksPath(dir), JSON.stringify(checked, null, 2) + "\n")
  record(dir, "tasks", zoned(new Date()).ymd, change, diffTasks(before.tasks, checked.tasks))
  return checked
}
