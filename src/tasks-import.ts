// A copy of a Fizzy board's cards as tasks, with their numbers, so blocks linked to them still are.
// It only ever reads Fizzy. What each card looked like when it was copied is kept beside the tasks
// (import-fizzy.json): a field that still looks like that here follows Fizzy the next time, and one
// changed here stays as it is.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { type Io, UsageError } from "./args.ts"
import { type Config, readConfig } from "./config.ts"
import type { Change } from "./log.ts"
import { DataError, writeSecure } from "./store.ts"
import { checkTasks, type Column, type Comment, readTasks, type Task, taskOf, type TaskStep, writeTasks } from "./tasks.ts"
import { instantOf } from "./tasks-edit.ts"

/** The only things ever asked of Fizzy. */
const READS = ["card list", "comment list", "step list"]
const pastPath = (dir: string) => join(dir, "import-fizzy.json")

export interface Imported {
  added: number[]
  updated: number[]
  same: number
  /** Numbers a task made here already has. */
  taken: number[]
  /** Cards whose steps or comments couldn't be read. */
  failed: number[]
}
/** A card as it was copied, and when it last changed in Fizzy: one that hasn't isn't read again. */
interface Copied {
  active: string
  task: Task
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "")
const isTime = (s: string) => s !== "" && !Number.isNaN(Date.parse(s))
/** A list, bare or inside Fizzy's {"data": […]} envelope. */
function listOf(v: unknown): Json[] | null {
  const l = Array.isArray(v) ? v : obj(v).data
  return Array.isArray(l) ? (l as unknown[]).map((x) => obj(x)) : null
}

function read(bin: string, args: string[]): Json[] {
  if (!READS.includes(`${args[0]} ${args[1]}`)) throw new Error(`fizzy ${args[0]} ${args[1]} is not a read`)
  let out = ""
  try {
    out = String(execFileSync(bin, args, { encoding: "utf8", timeout: 60000, maxBuffer: 64 * 1024 * 1024, cwd: homedir(), stdio: ["ignore", "pipe", "ignore"] }))
  } catch (err) {
    const e = err as { code?: string | number }
    throw new Error(e.code === "ENOENT" ? `${bin} not found: install the Fizzy CLI, or pass --file` : `fizzy ${args[0]} ${args[1]} failed. Check fizzy auth status`)
  }
  // An empty list can come back as nothing at all, or as null.
  if (!out.trim() || out.trim() === "null") return []
  const list = listOf(JSON.parse(out))
  if (!list) throw new Error(`fizzy ${args[0]} ${args[1]} answered something else than a list`)
  return list
}

/** The column a card goes to, from its own column's name. */
export function columnFor(card: Json): Column {
  if (card.closed === true) return "done"
  if (card.postponed === true) return "not-now"
  const name = (str(card.column) || str(obj(card.column).name)).toLowerCase().replace(/[^a-z]+/g, " ").trim()
  if (/^(done|closed|finished|complete|completed)$/.test(name)) return "done"
  if (/^(in progress|doing|now|working on|working on it|active|started)$/.test(name)) return "in-progress"
  if (/^(today|next|next up|up next|to do|todo|ready|this week|tomorrow)$/.test(name)) return "today"
  if (/^(habit|habits|routine|routines|daily)$/.test(name)) return "habits"
  if (/^(later|not now|someday|backlog|on hold|waiting)$/.test(name)) return "not-now"
  return "maybe"
}

function stepsFrom(list: Json[]): TaskStep[] {
  return list.map((s): TaskStep => ({ text: str(s.content) || str(s.text), done: s.completed === true || s.done === true })).filter((s) => s.text !== "")
}
/** Fizzy's own notes ("moved to Done") are left out. What someone else wrote keeps their name. */
function commentsFrom(list: Json[], owner: string, created: string): Comment[] {
  const out: Comment[] = []
  for (const c of list) {
    const who = obj(c.creator)
    if (str(who.role) === "system") continue
    const said = str(c.body) || str(obj(c.body).plain_text)
    if (!said) continue
    const other = str(who.id) && owner && str(who.id) !== owner ? str(who.name) : ""
    out.push({ at: isTime(str(c.created_at)) ? str(c.created_at) : created, who: "you", text: other ? `${other}: ${said}` : said })
  }
  return out
}
function taskFrom(card: Json, n: number, steps: Json[], comments: Json[], now: string): Task {
  const created = isTime(str(card.created_at)) ? str(card.created_at) : now
  const column = columnFor(card)
  const tags = Array.isArray(card.tags) ? (card.tags as unknown[]).map((t) => str(t) || str(obj(t).title)).filter(Boolean) : []
  const finished = [str(card.closed_at), str(card.last_active_at)].find(isTime)
  // Through the same check as the file, so what's compared later is what was saved.
  return checkTasks({
    next: 1,
    tasks: [
      {
        n,
        title: str(card.title) || `Card ${n}`,
        column,
        project: tags.length ? tags[0].replace(/^#/, "") : undefined,
        notes: str(card.description) || undefined,
        due: undefined,
        star: card.golden === true ? true : undefined,
        steps: stepsFrom(steps),
        comments: commentsFrom(comments, str(obj(card.creator).id), created),
        created,
        finished: column === "done" ? (finished ?? created) : undefined,
      },
    ],
  }).tasks[0]
}

function readPast(dir: string): Map<number, Copied> {
  const out = new Map<number, Copied>()
  if (!existsSync(pastPath(dir))) return out
  let raw: Json
  try {
    raw = obj(JSON.parse(readFileSync(pastPath(dir), "utf8")))
  } catch (err) {
    throw new DataError("import-fizzy.json", `is not valid JSON (${(err as Error).message})`)
  }
  for (const c of listOf(raw.cards) ?? []) {
    const task = checkTasks({ next: 1, tasks: [c.task] }).tasks[0]
    out.set(task.n, { active: str(c.active), task })
  }
  return out
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
/** `here` with everything that's new since `was`, except where it was changed here. */
export function follow(here: Task, was: Task, now: Task): Task {
  const moved = same(here.column, was.column)
  const known = new Set(was.comments.map((c) => `${c.at} ${c.text}`))
  return taskOf(here, {
    title: same(here.title, was.title) ? now.title : here.title,
    column: moved ? now.column : here.column,
    project: same(here.project, was.project) ? now.project : here.project,
    notes: same(here.notes, was.notes) ? now.notes : here.notes,
    star: same(here.star, was.star) ? now.star : here.star,
    steps: same(here.steps, was.steps) ? now.steps : here.steps,
    // Comments are only ever added, so both sides keep theirs.
    comments: here.comments.concat(now.comments.filter((c) => !known.has(`${c.at} ${c.text}`))),
    finished: moved && now.column !== was.column ? now.finished : here.finished,
  })
}

/** One card with what was read about it. */
interface Card {
  n: number
  active: string
  raw: Json
}
function cardsOf(list: Json[], extra: Json): Card[] {
  const out: Card[] = []
  for (const c of list) {
    const n = Number(c.number)
    if (!Number.isInteger(n) || n <= 0) continue
    out.push({ n, active: str(c.last_active_at), raw: Object.keys(extra).length ? { ...c, ...extra } : c })
  }
  return out
}
function fromFile(path: string): Card[] {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new UsageError(`can't read ${path}: ${(err as Error).message}`)
  }
  const list = listOf(raw)
  if (!list) throw new UsageError(`${path} is not a list of cards`)
  return cardsOf(list, {})
}
/** Open cards come from the plain list; closed and postponed ones have to be asked for. */
function fromFizzy(bin: string, board: string): Card[] {
  const list = ["card", "list", "--board", board]
  return cardsOf(read(bin, list.concat(["--all", "--quiet"])), {}).concat(
    cardsOf(read(bin, list.concat(["--indexed-by", "not_now", "--all", "--quiet"])), { postponed: true }),
    cardsOf(read(bin, list.concat(["--indexed-by", "closed", "--all", "--quiet"])), { closed: true }),
  )
}

export function importFizzy(from: { board: string | undefined; file: string | undefined }, io: Io, change: Change): Imported {
  const c: Config = io.config ?? readConfig(io.dataDir)
  const board = from.board ?? c.fizzy?.board
  const bin = c.fizzy?.bin ?? "fizzy"
  if (from.file === undefined && !board) throw new UsageError("which board? Pass --board ID (fizzy board list shows them), or --file cards.json")
  const cards = from.file !== undefined ? fromFile(from.file) : fromFizzy(bin, board ?? "")
  const now = instantOf(io.clock())
  const t = readTasks(io.dataDir)
  const past = readPast(io.dataDir)
  const out: Imported = { added: [], updated: [], same: 0, taken: [], failed: [] }
  const tasks = t.tasks.slice()
  const seen = new Set<number>()
  for (const card of cards) {
    if (seen.has(card.n)) continue
    seen.add(card.n)
    const was = past.get(card.n)
    const i = tasks.findIndex((x) => x.n === card.n)
    if (i >= 0 && !was) {
      out.taken.push(card.n)
      continue
    }
    // Deleted here, or nothing new there.
    if (was && i < 0) {
      out.same++
      continue
    }
    let steps = listOf(card.raw.steps) ?? []
    let comments = listOf(card.raw.comments) ?? []
    let whole = true
    if (from.file === undefined) {
      if (was && card.active && was.active === card.active && was.task.column === columnFor(card.raw)) {
        out.same++
        continue
      }
      try {
        steps = read(bin, ["step", "list", "--card", `${card.n}`, "--quiet"])
        comments = read(bin, ["comment", "list", "--card", `${card.n}`, "--all", "--quiet"])
      } catch {
        whole = false
        out.failed.push(card.n)
      }
    }
    let task = taskFrom(card.raw, card.n, steps, comments, now)
    // What couldn't be read isn't gone.
    if (!whole && was) task = taskOf(task, { steps: was.task.steps, comments: was.task.comments })
    if (!was) {
      tasks.push(task)
      out.added.push(card.n)
    } else {
      const next = follow(tasks[i], was.task, task)
      if (same(next, tasks[i])) out.same++
      else {
        tasks[i] = next
        out.updated.push(card.n)
      }
    }
    past.set(card.n, { active: whole ? card.active : "", task })
  }
  if (out.added.length || out.updated.length) writeTasks(io.dataDir, { next: t.next, tasks }, change)
  if (cards.length) writeSecure(pastPath(io.dataDir), JSON.stringify({ board: board ?? "", cards: [...past.values()] }, null, 2) + "\n")
  return out
}
