// usman task …: the task board from the command line, for people and agents. Every change goes
// through the same steps as the board's (tasks-edit.ts), so both leave the same file.
import { type Args, changeOf, type Command, flag, has, type Io, UsageError } from "./args.ts"
import { addDays } from "./model.ts"
import { DataError } from "./store.ts"
import { type Column, COLUMNS, readTasks, type Task, taskOf, type Tasks, writeTasks } from "./tasks.ts"
import { addComment, addSteps, addTask, byTime, COLUMN_NAMES, dueOf, dueWord, findTask, friendly, inColumn, instantOf, matches, moveTask, projectNamed, projectsOf, putTask, removeTask, toggleStep } from "./tasks-edit.ts"
import { importFizzy } from "./tasks-import.ts"

/** How long a finished task stays in the list. */
const DONE_DAYS = 14
const CLEARABLE = ["project", "notes", "due", "star", "steps"]

function columnOf(s: string): Column {
  const c = COLUMNS.find((x) => x === s.toLowerCase())
  if (!c) throw new UsageError(`"${s}" is not a column (${COLUMNS.join(", ")})`)
  return c
}
function numberOf(a: Args, usage: string): number {
  const n = Number((a.pos[0] ?? "").replace(/^#/, ""))
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`usage: ${usage}`)
  return n
}
/** Everything after the number, so a sentence needs no quotes. */
function wordsOf(a: Args, usage: string): string {
  const s = a.pos.slice(1).join(" ").trim()
  if (!s) throw new UsageError(`usage: ${usage}`)
  return s
}
function dueFlag(a: Args, io: Io): string | undefined {
  const s = flag(a, "due")
  if (!s) return undefined
  const d = dueOf(s, io.clock().ymd)
  if (!d) throw new UsageError(`"${s}" is not a due date (YYYY-MM-DD, MM-DD, today, tomorrow, fri, +N)`)
  return d
}
function lineOf(t: Task, today: string): string {
  const bits = [`#${t.n}`.padStart(5), t.star ? "★" : " ", t.title]
  const more: string[] = []
  if (t.project) more.push(t.project)
  if (t.due && t.column !== "done") more.push(`due ${dueWord(t.due, today)}${t.due < today ? " (late)" : ""}`)
  if (t.steps.length) more.push(`${t.steps.filter((s) => s.done).length}/${t.steps.length} steps`)
  if (t.comments.length) more.push(`${t.comments.length} comment${t.comments.length === 1 ? "" : "s"}`)
  return bits.join(" ") + (more.length ? `  (${more.join(", ")})` : "")
}
/** One task in full, as text. */
function whole(t: Task, io: Io): string {
  const now = io.clock()
  const out = [`#${t.n} ${t.star ? "★ " : ""}${t.title}`, [COLUMN_NAMES[t.column], t.project ?? "", t.due ? `due ${dueWord(t.due, now.ymd)}` : ""].filter(Boolean).join("  ")]
  if (t.notes) out.push("", t.notes)
  if (t.steps.length) out.push("", ...t.steps.map((s, i) => `${String(i + 1).padStart(3)}. ${s.done ? "✓" : "○"} ${s.text}`))
  for (const c of byTime(t.comments)) out.push("", `${c.who}, ${friendly(c.at, now)}`, c.text)
  return out.join("\n")
}
/** Saves, and answers with the task as it now is. */
function saved(a: Args, io: Io, t: Tasks, n: number, what: string): { data: Record<string, unknown>; text: string } {
  const task = findTask(writeTasks(io.dataDir, t, changeOf(a, io)), n)
  return { data: { task }, text: `${what}\n${lineOf(task, io.clock().ymd)}` }
}
function show(n: number, io: Io): { data: Record<string, unknown>; text: string } {
  const task = findTask(readTasks(io.dataDir), n)
  return { data: { task }, text: whole(task, io) }
}
/** Which step is meant: its number from 1, or words only one step has. */
function stepOf(t: Task, s: string): number {
  if (/^\d+$/.test(s)) {
    if (Number(s) < 1 || Number(s) > t.steps.length) throw new DataError("step", `#${t.n} has ${t.steps.length} step${t.steps.length === 1 ? "" : "s"}, not a step ${s}`)
    return Number(s) - 1
  }
  const want = s.toLowerCase()
  const exact = t.steps.findIndex((x) => x.text.toLowerCase() === want)
  if (exact >= 0) return exact
  const hits: number[] = []
  t.steps.forEach((x, i) => {
    if (x.text.toLowerCase().includes(want)) hits.push(i)
  })
  if (!hits.length) throw new DataError("step", `#${t.n} has no step like "${s}"`)
  if (hits.length > 1) throw new DataError("step", `"${s}" fits steps ${hits.map((i) => i + 1).join(" and ")}; use the number`)
  return hits[0]
}

const U = {
  list: "usman task [WORDS] [--column NAME] [--project NAME] [--all]",
  show: "usman task show N",
  add: "usman task add TITLE [--column not-now|maybe|today|in-progress|habits|done] [--project NAME] [--due DATE] [--notes TEXT] [--star] [--step TEXT]...",
  edit: "usman task edit N [--title TEXT] [--project NAME] [--due DATE] [--notes TEXT] [--star on|off] [--clear project|notes|due|star|steps]...",
  move: "usman task move N not-now|maybe|today|in-progress|habits|done",
  done: "usman task done N",
  step: "usman task step N TEXT",
  check: "usman task check N STEP",
  comment: "usman task comment N TEXT",
  rm: "usman task rm N",
  import: "usman task import fizzy [--board ID] [--file cards.json]",
}

export const TASK_COMMANDS: Record<string, Command> = {
  task: {
    usage: U.list,
    summary: "The task board: each column's tasks, starred first, with the last two weeks of done ones (--all: every one). WORDS keep only tasks that have them in the title, project, notes, steps or comments.",
    run: (a, io) => {
      const first = a.pos[0] === "list" ? a.pos.slice(1) : a.pos
      if (first.length === 1 && /^#?\d+$/.test(first[0])) return show(Number(first[0].replace("#", "")), io)
      const today = io.clock().ymd
      const t = readTasks(io.dataDir)
      const only = flag(a, "column")
      const project = flag(a, "project")
      const since = Date.parse(`${addDays(today, -DONE_DAYS)}T00:00:00Z`)
      const out: Task[] = []
      const text: string[] = []
      for (const c of only !== undefined ? [columnOf(only)] : COLUMNS) {
        const hits = inColumn(t.tasks, c).filter((x) => (project === undefined || projectNamed(project, [x.project ?? ""]) === x.project) && matches(x, first.join(" ")))
        const shown = hits.filter((x) => c !== "done" || has(a, "all") || Date.parse(x.finished ?? x.created) >= since)
        out.push(...shown)
        const older = hits.length - shown.length
        if (shown.length || older) text.push(`${COLUMN_NAMES[c]} (${shown.length})`, ...shown.map((x) => lineOf(x, today)), ...(older ? [`      ${older} older: --all shows ${older === 1 ? "it" : "them"}`] : []), "")
      }
      return { data: { tasks: out }, text: text.length ? text.join("\n").trimEnd() : t.tasks.length ? "No task fits." : 'No tasks yet. Add one: usman task add "Call the bank" --due fri' }
    },
  },
  "task show": { usage: U.show, summary: "One task in full: notes, steps and comments, oldest first.", run: (a, io) => show(numberOf(a, U.show), io) },
  "task add": {
    usage: U.add,
    summary: "Add a task, on top of Inbox unless --column says otherwise. --due takes today, tomorrow, fri, +3, 12-14 or YYYY-MM-DD. --step can repeat.",
    run: (a, io) => {
      const title = a.pos.join(" ").trim()
      if (!title) throw new UsageError(`usage: ${U.add}`)
      const t = readTasks(io.dataDir)
      const column = flag(a, "column")
      const project = flag(a, "project")
      const next = addTask(
        t,
        {
          title,
          column: column === undefined ? "maybe" : columnOf(column),
          project: project ? projectNamed(project, projectsOf(t.tasks)) : undefined,
          notes: flag(a, "notes"),
          due: dueFlag(a, io),
          star: has(a, "star") ? true : undefined,
          steps: a.flags["step"] ?? [],
        },
        instantOf(io.clock()),
      )
      return saved(a, io, next, t.next, "Added.")
    },
  },
  "task edit": {
    usage: U.edit,
    summary: "Change a task's fields; the rest stay. An empty value, or --clear, takes one off.",
    run: (a, io) => {
      const n = numberOf(a, U.edit)
      const t = readTasks(io.dataDir)
      let x = findTask(t, n)
      const title = flag(a, "title")
      const project = flag(a, "project")
      const notes = flag(a, "notes")
      // --star takes no value when it's typed alone, so "on" or "off" after it arrives as a word.
      const star = flag(a, "star") === "true" ? (a.pos[1] ?? "on") : flag(a, "star")
      if (star !== undefined && star !== "on" && star !== "off") throw new UsageError("--star takes on or off")
      if (a.pos.length > 1 && star === undefined) throw new UsageError(`usage: ${U.edit}`)
      const cleared = a.flags["clear"] ?? []
      for (const c of cleared) if (!CLEARABLE.includes(c)) throw new UsageError(`--clear takes ${CLEARABLE.join(", ")}`)
      if (title === undefined && project === undefined && notes === undefined && star === undefined && flag(a, "due") === undefined && !cleared.length) throw new UsageError(`nothing to change. usage: ${U.edit}`)
      if (title !== undefined) x = taskOf(x, { title })
      if (project !== undefined) x = taskOf(x, { project: project ? projectNamed(project, projectsOf(t.tasks)) : undefined })
      if (notes !== undefined) x = taskOf(x, { notes: notes || undefined })
      if (flag(a, "due") !== undefined) x = taskOf(x, { due: dueFlag(a, io) })
      if (star !== undefined) x = taskOf(x, { star: star === "on" ? true : undefined })
      if (cleared.includes("project")) x = taskOf(x, { project: undefined })
      if (cleared.includes("notes")) x = taskOf(x, { notes: undefined })
      if (cleared.includes("due")) x = taskOf(x, { due: undefined })
      if (cleared.includes("star")) x = taskOf(x, { star: undefined })
      if (cleared.includes("steps")) x = taskOf(x, { steps: [] })
      return saved(a, io, putTask(t, x), n, "Changed.")
    },
  },
  "task move": {
    usage: U.move,
    summary: "Put a task on top of another column. Out of done, it's open again.",
    run: (a, io) => {
      const n = numberOf(a, U.move)
      const to = columnOf(wordsOf(a, U.move))
      return saved(a, io, moveTask(readTasks(io.dataDir), n, to, 0, instantOf(io.clock())), n, `Moved to ${COLUMN_NAMES[to]}.`)
    },
  },
  "task done": {
    usage: U.done,
    summary: "Finish a task. Take it back with task move N next.",
    run: (a, io) => {
      const n = numberOf(a, U.done)
      return saved(a, io, moveTask(readTasks(io.dataDir), n, "done", 0, instantOf(io.clock())), n, "Done.")
    },
  },
  "task step": {
    usage: U.step,
    summary: "Add a step at the end of a task's list.",
    run: (a, io) => {
      const n = numberOf(a, U.step)
      return saved(a, io, addSteps(readTasks(io.dataDir), n, [wordsOf(a, U.step)]), n, "Step added.")
    },
  },
  "task check": {
    usage: U.check,
    summary: "Check a step off, or open it again: by its number, or by words only it has.",
    run: (a, io) => {
      const n = numberOf(a, U.check)
      const t = readTasks(io.dataDir)
      const i = stepOf(findTask(t, n), wordsOf(a, U.check))
      const next = toggleStep(t, n, i)
      const s = findTask(next, n).steps[i]
      return saved(a, io, next, n, `${s.done ? "✓" : "○"} ${s.text}`)
    },
  },
  "task comment": {
    usage: U.comment,
    summary: "Add a comment: what was found, decided, or is in the way. It's signed you or agent (--by).",
    run: (a, io) => {
      const n = numberOf(a, U.comment)
      const said = wordsOf(a, U.comment)
      return saved(a, io, addComment(readTasks(io.dataDir), n, changeOf(a, io).who === "agent" ? "agent" : "you", said, instantOf(io.clock())), n, "Comment added.")
    },
  },
  "task rm": {
    usage: U.rm,
    summary: "Delete a task, with its steps and comments. The change log keeps what it was.",
    run: (a, io) => {
      const n = numberOf(a, U.rm)
      const t = readTasks(io.dataDir)
      const task = findTask(t, n)
      writeTasks(io.dataDir, removeTask(t, n), changeOf(a, io))
      return { data: { removed: task }, text: `Removed #${n} ${task.title}.` }
    },
  },
  "task import": {
    usage: U.import,
    summary: "Copy the cards of a Fizzy board here, with their numbers, steps and comments. It only reads Fizzy. Run it again to bring what's new: nothing is added twice, and what you changed or deleted here stays that way.",
    run: (a, io) => {
      if (a.pos[0] !== "fizzy") throw new UsageError(`usage: ${U.import}`)
      const r = importFizzy({ board: flag(a, "board"), file: flag(a, "file") }, io, changeOf(a, io))
      const lines = [`${r.added.length} added, ${r.updated.length} updated, ${r.same} unchanged.`]
      if (r.taken.length) lines.push(`Left out, because a task here already has the number: ${r.taken.map((n) => `#${n}`).join(", ")}.`)
      if (r.failed.length) lines.push(`Steps or comments couldn't be read for ${r.failed.map((n) => `#${n}`).join(", ")}. Run it again to get them.`)
      return { data: { added: r.added, updated: r.updated, unchanged: r.same, taken: r.taken, failed: r.failed }, text: lines.join("\n") }
    },
  },
}
