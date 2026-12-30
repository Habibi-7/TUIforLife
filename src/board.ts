// The task board: columns of cards, and one card open with its steps and comments (board-card.ts).
// The file is read when it changes; what's drawn is worked out once from that and the filter.
import { existsSync, statSync } from "node:fs"
import { createDrag, createTransition, type DragSample, type Frame, type Key, paint, type Rect, text, truncate, widthOf } from "tui"
import { type Card, createCard } from "./board-card.ts"
import { createPicker, type Pick, type Picker } from "./board-plan.ts"
import { boxOf, drawLine, type Line, lineOf, seg, type Seg, type TextBox, textLines, typeIn } from "./board-text.ts"
import { type CalEvent, hm, type Kind, nameOf, type Row, toMin, type Wall, zoned } from "./model.ts"
import { hintsFor } from "./keys.ts"
import type { Host, Hours, Part, PartMenu, Thing } from "./part.ts"
import { loadCache } from "./sources.ts"
import { dirStamp, everyBlock, loadPlan } from "./store.ts"
import { by } from "./log.ts"
import { type Column, COLUMNS, noTasks, readTasks, type Task, type Tasks, tasksPath, writeTasks } from "./tasks.ts"
import { addTask, changeTask, COLUMN_NAMES, dueWord, inColumn, instantOf, matches, moveTask, type Quick, quick, projectsOf, removeTask, toggleDone } from "./tasks-edit.ts"
import { addDays } from "./model.ts"
import { addBlock } from "./week-move.ts"
import { isLight, LAV, NOWHERE, RED, S, SEL_BG, SEL_BG_DARK, SEL_MARK_DARK, SEL_MARK_LIGHT, TXT, within } from "./theme.ts"

export interface Board extends Part {
  /** Opens one task's card. With `back`, closing it goes back to the day it was opened from. */
  open: (n: number, back?: boolean) => void
  /** Doing and next, small, for the dashboard's side panel. */
  drawSide: (frame: Frame, r: Rect) => void
}

const DONE = COLUMNS.indexOf("done")
const TODAY = COLUMNS.indexOf("today")
const DOING = COLUMNS.indexOf("in-progress")
/** How long a done card stays on the board, and how far ahead the plan is searched. */
const DONE_DAYS = 14
const AHEAD = 14
/** Later's width while it's folded. */
const STRIP = 5
const DOUBLE_CLICK_MS = 450
const EMPTY = ["Nothing new", "Nothing lined up", "Nothing started", "Nothing done lately", "Nothing put off"]

/** When a task is on the plan. */
interface Planned {
  day: string
  start: string
  end: string
  block: string
}
/** Every planned block that belongs to a task, from today on, by the task's number. */
function plannedTasks(dir: string, today: string): Map<number, Planned[]> {
  const out = new Map<number, Planned[]>()
  const last = addDays(today, AHEAD)
  for (const b of everyBlock(dir, today, today, loadCache(dir).calendar.events)) {
    const n = b.row.card
    if (n === undefined || b.day < today || b.day > last || b.row.skipped) continue
    const list = out.get(n) ?? []
    list.push({ day: b.day, start: b.row.start, end: b.row.end, block: b.row.id ?? b.row.event ?? `${b.row.start} ${b.row.title}` })
    out.set(n, list)
  }
  return out
}
/** The next time it's on: one still going or ahead, else the last one today. */
function nextTime(list: Planned[] | undefined, now: Wall): Planned | null {
  if (!list || !list.length) return null
  return list.find((p) => p.day > now.ymd || toMin(p.end) > now.min) ?? list[list.length - 1]
}
const stampOf = (path: string): string => {
  if (!existsSync(path)) return "none"
  const s = statSync(path)
  return `${s.mtimeMs}:${s.size}`
}

/** What the columns show, worked out once per change. */
interface View {
  key: string
  tasks: Tasks
  error: string
  projects: string[]
  /** Each column's cards in order, and how many of done's are too old to show. */
  cards: Task[][]
  older: number
}
/** Where a column was drawn, for the mouse. */
interface Place {
  col: number
  x: number
  w: number
  /** Where its cards start, and how many rows they have. */
  top: number
  rows: number
  folded: boolean
}
interface Shown {
  n: number
  col: number
  x: number
  y: number
  columns: number
  rows: number
}
interface Spot {
  x: number
  y: number
  columns: number
  act: string
  arg: number
}
interface Held {
  n: number
  /** Where on the card it was picked up, and where the pointer is. */
  dx: number
  dy: number
  x: number
  y: number
}

export function createBoard(host: Host): Board {
  let view: View = { key: "", tasks: noTasks(), error: "", projects: [], cards: COLUMNS.map((): Task[] => []), older: 0 }
  let planned = { key: "", by: new Map<number, Planned[]>() }
  /** The picked column and card (0 is none), and its place in the column for when the card goes away. */
  const sel = { col: -1, n: 0, at: 0 }
  const scroll = COLUMNS.map((): number => 0)
  const most = COLUMNS.map((): number => 0)
  /** The two columns that are open, the one used longest ago first. The rest stand folded at their places. */
  let open: [number, number] = [TODAY, DOING]
  let project = ""
  let filter = ""
  let finding: TextBox | null = null
  let adding: { col: number; box: TextBox } | null = null
  /** A new card's line left unfinished: it's there again next time. */
  let unsent = ""
  let held: Held | null = null
  /** The card a block on the day opened: closing it goes back there. 0 for none. */
  let backFrom = 0
  let follow = false
  /** The card the button is down on, where it was, and whether letting go opens it. */
  let pressed: { n: number; x: number; y: number; open: boolean } | null = null
  let clicked = { n: 0, at: 0 }
  let places: Place[] = []
  let shown: Shown[] = []
  let spots: Spot[] = []
  let area: Rect = NOWHERE
  let panel: Rect = NOWHERE
  let bg: `#${string}` = "#3d3b6e"
  let mark = SEL_MARK_DARK
  let scrolledAt = 0
  /** A card that just landed glows for a moment, so the eye finds it. */
  const glow = createTransition(1, { duration: 500 })
  let glowing = 0

  // ---------- data ----------
  function load(): View {
    const now = host.clock()
    const key = `${stampOf(tasksPath(host.dataDir))}|${now.ymd}|${project}|${filter}`
    if (key === view.key) return view
    let tasks = noTasks()
    let error = ""
    try {
      tasks = readTasks(host.dataDir)
    } catch (err) {
      error = (err as Error).message
    }
    const projects = projectsOf(tasks.tasks)
    // The last card of a project can go away while it's the one shown.
    if (project && !projects.includes(project)) project = ""
    const fits = tasks.tasks.filter((t) => (!project || t.project === project) && (!filter || matches(t, filter)))
    const cards = COLUMNS.map((c) => inColumn(fits, c))
    const since = addDays(now.ymd, -DONE_DAYS)
    const lately = filter ? cards[DONE] : cards[DONE].filter((t) => zoned(new Date(t.finished ?? t.created)).ymd > since)
    const older = cards[DONE].length - lately.length
    cards[DONE] = lately
    view = { key: `${stampOf(tasksPath(host.dataDir))}|${now.ymd}|${project}|${filter}`, tasks, error, projects, cards, older }
    return view
  }
  function planOfTask(n: number): Planned | null {
    const now = host.clock()
    const key = `${dirStamp(host.dataDir)}|${now.ymd}`
    if (key !== planned.key) {
      let found = new Map<number, Planned[]>()
      try {
        found = plannedTasks(host.dataDir, now.ymd)
      } catch {
        // A plan that can't be read says so on the plan itself.
      }
      planned = { key, by: found }
    }
    return nextTime(planned.by.get(n), now)
  }
  const at = (): string => instantOf(host.clock())
  /** The one way the board saves: read fresh, one step, written and logged. */
  function change(to: (t: Tasks) => Tasks, line: string): boolean {
    const ok = host.change(() => {
      writeTasks(host.dataDir, to(readTasks(host.dataDir)), by("you"))
      return line
    })
    view.key = ""
    return ok
  }
  const taskOfNumber = (n: number): Task | null => load().tasks.tasks.find((t) => t.n === n) ?? null

  // ---------- the picked card ----------
  /** The picked card, after whatever changed: the same card in its new column, or the one now in its place. */
  function picked(): Task | null {
    const v = load()
    if (sel.col < 0) {
      // First time: what's being worked on, else the first column with anything.
      const first = [DOING, TODAY].find((c) => v.cards[c].length > 0) ?? TODAY
      sel.col = first
      sel.n = v.cards[first][0]?.n ?? 0
      sel.at = 0
      unfold(first)
    }
    let i = v.cards[sel.col].findIndex((t) => t.n === sel.n)
    if (i < 0 && sel.n && pick(sel.n)) return v.cards[sel.col][sel.at]
    if (i < 0) {
      i = Math.max(0, Math.min(sel.at, v.cards[sel.col].length - 1))
      sel.n = v.cards[sel.col][i]?.n ?? 0
    }
    sel.at = i
    return v.cards[sel.col][i] ?? null
  }
  /** Opens a column. Two are open at a time, so the one used longest ago folds. */
  function unfold(col: number): void {
    if (open[1] === col) return
    open = [open[1], col]
  }
  function pick(n: number): boolean {
    const v = load()
    for (let c = 0; c < COLUMNS.length; c++) {
      const i = v.cards[c].findIndex((t) => t.n === n)
      if (i < 0) continue
      sel.col = c
      sel.n = n
      sel.at = i
      unfold(c)
      follow = true
      return true
    }
    return false
  }
  function goColumn(by: number): void {
    const to = Math.max(0, Math.min(COLUMNS.length - 1, sel.col + by))
    if (to === sel.col) return
    unfold(to)
    // The card at about the same height on the screen, so the eye moves straight across.
    const from = shown.find((s) => s.n === sel.n)
    const near = from ? shown.filter((s) => s.col === to).sort((a, b) => Math.abs(a.y - from.y) - Math.abs(b.y - from.y))[0] : undefined
    const cards = load().cards[to]
    sel.col = to
    sel.at = near ? Math.max(0, cards.findIndex((t) => t.n === near.n)) : Math.max(0, Math.min(sel.at, cards.length - 1))
    sel.n = cards[sel.at]?.n ?? 0
    follow = true
  }
  function goRow(to: number): void {
    const cards = load().cards[sel.col]
    sel.at = Math.max(0, Math.min(cards.length - 1, to))
    sel.n = cards[sel.at]?.n ?? 0
    follow = true
  }

  // ---------- changes ----------
  function land(n: number): void {
    glowing = n
    glow.set(0)
    glow.to(1)
    pick(n)
  }
  function toColumn(t: Task, col: number): void {
    if (col < 0 || col >= COLUMNS.length || COLUMNS[col] === t.column) return
    if (change((x) => moveTask(x, t.n, COLUMNS[col], 0, at()), `Moved to ${COLUMN_NAMES[COLUMNS[col]]}: ${t.title}`)) land(t.n)
  }
  /** Up or down one card. Starred ones stay on top, and done is by date. */
  function shift(t: Task, by: number): void {
    if (t.column === "done") return host.say("Done is in the order you finished things.")
    const group = load().cards[sel.col].filter((x) => !x.star === !t.star)
    const to = group.findIndex((x) => x.n === t.n) + by
    if (to < 0 || to >= group.length) {
      if (t.star ? by > 0 : by < 0) host.say("Starred cards stay on top. * stars one.")
      return
    }
    const next = by < 0 ? group[to].n : (group[to + 1]?.n ?? -1)
    if (change((x) => moveTask(x, t.n, t.column, next, at()), `Moved ${by < 0 ? "up" : "down"}: ${t.title}`)) pick(t.n)
  }
  function finish(t: Task): void {
    // The next card takes its place under the cursor, so a few can be ticked off in a row.
    const was = sel.n
    sel.n = 0
    if (!change((x) => toggleDone(x, t.n, at()), t.column === "done" ? `Back in Today: ${t.title}` : `Done: ${t.title}`)) sel.n = was
    glowing = t.n
    glow.set(0)
    glow.to(1)
    follow = true
  }
  function star(n: number): void {
    const t = taskOfNumber(n)
    if (!t) return
    change((x) => changeTask(x, n, { star: t.star ? undefined : true }), t.star ? `Star off: ${t.title}` : `Starred: ${t.title}`)
    if (sel.n === n) pick(n)
  }
  function remove(t: Task): void {
    change((x) => removeTask(x, t.n), `Deleted: ${t.title}. u brings it back.`)
    follow = true
  }
  function plan(n: number): void {
    const t = taskOfNumber(n)
    if (!t) return
    const kind: Kind = /^habits?$/i.test(t.project ?? "") ? "habit" : t.star ? "lever" : "open"
    picker.open(n, t.title, kind, lastLength(n, t.title))
  }
  /** How long a task's last block is, found by its number, else by its name; half an hour when it never had one. */
  function lastLength(n: number, title: string): number {
    const today = host.clock().ymd
    const all = everyBlock(host.dataDir, today, today, events())
    const own = all.filter((b) => b.row.card === n)
    const from = own.length ? own : all.filter((b) => nameOf(b.row.title) === nameOf(title))
    let last = ""
    let minutes = 30
    for (const b of from) {
      const at = `${b.day} ${b.row.start}`
      if (at <= last) continue
      last = at
      minutes = toMin(b.row.end) - toMin(b.row.start)
    }
    return minutes
  }
  /** The calendar's events as last saved, read once per change of the files. */
  let calendar = { key: "", events: [] as CalEvent[] }
  function events(): CalEvent[] {
    const key = `${dirStamp(host.dataDir)}`
    if (key !== calendar.key) calendar = { key, events: loadCache(host.dataDir).calendar.events }
    return calendar.events
  }
  const plannedWords = (n: number): string => {
    const p = planOfTask(n)
    return p ? `${dueWord(p.day, host.clock().ymd)} ${p.start}-${p.end}` : ""
  }
  const picker: Picker = createPicker({
    clock: host.clock,
    // A plan that can't be read says so when it's saved to.
    rows: (ymd: string): Row[] => loadPlan(host.dataDir, ymd, events()).plan.rows,
    planned: plannedWords,
    save: (p: Pick): boolean => {
      const end = p.start + p.minutes
      return host.change(() => {
        addBlock(host.dataDir, p.day, p.title, p.kind, p.start, end, events(), by("you"), p.n)
        return `Planned: ${p.title}, ${dueWord(p.day, host.clock().ymd)} ${hm(p.start)}-${hm(end)}. u takes it back.`
      })
    },
  })
  function openCard(n: number): void {
    backFrom = 0
    // Something hidden by the filter can still be asked for by number.
    if (!pick(n)) {
      if (!taskOfNumber(n)) return
      project = ""
      filter = ""
      if (!pick(n)) sel.col = Math.max(0, sel.col)
    }
    card.open(n)
  }

  const card: Card = createCard({
    task: taskOfNumber,
    change,
    clock: host.clock,
    at,
    projects: () => load().projects,
    planned: plannedWords,
    bg: () => bg,
    say: host.say,
    plan,
    goPlanned: (n: number): void => {
      const p = planOfTask(n)
      if (p) host.goBlock(p.day, p.block)
      else plan(n)
    },
    star,
    close: () => {
      const back = backFrom !== 0 && card.shown() === backFrom
      backFrom = 0
      card.shut()
      if (back) host.close()
    },
  })

  // ---------- adding ----------
  function startAdding(col: number): void {
    sel.col = col === DONE ? TODAY : col
    unfold(sel.col)
    filter = ""
    scroll[sel.col] = 0
    adding = { col: sel.col, box: boxOf(unsent, false, false) }
    unsent = ""
  }
  function stopAdding(): void {
    if (adding) unsent = adding.box.value
    adding = null
  }
  /** The project a half-typed #word could be, for Tab; "" when there's none, or it's whole. */
  function completion(line: string): string {
    const m = /(^|\s)#([^\s#]+)$/.exec(line)
    return (m && load().projects.find((p) => p.toLowerCase().startsWith(m[2].toLowerCase()) && p.length > m[2].length)) || ""
  }
  const parsed = (line: string): Quick => quick(line, load().projects, host.clock().ymd)
  function addKeys(a: { col: number; box: TextBox }, key: Key): boolean {
    if (key.name === "escape") {
      stopAdding()
      return true
    }
    if (key.name === "enter") {
      const q = parsed(a.box.value)
      if (!a.box.value.trim()) {
        stopAdding()
        return true
      }
      if (!q.title) {
        host.say("It needs a few words too.")
        return true
      }
      const column: Column = COLUMNS[a.col]
      let n = 0
      const ok = change((x) => {
        n = x.next
        return addTask(x, { title: q.title, column, project: q.project ?? (project || undefined), notes: undefined, due: q.due, star: q.star, steps: [] }, at())
      }, `Added to ${COLUMN_NAMES[column]}: ${q.title}`)
      if (ok) {
        // A card for another project than the one shown would vanish as it's made.
        if (project && q.project && q.project !== project) project = ""
        a.box = boxOf("", false, false)
        land(n)
        follow = false
      }
      return true
    }
    if (key.name === "tab") {
      // Finishes a project's name that was begun, else goes through your projects, and then none.
      const known = completion(a.box.value)
      const all = load().projects
      const now = parsed(a.box.value).project
      const i = now ? all.indexOf(now) : -1
      const to = known || (all[key.shift ? (i < 0 ? all.length - 1 : i - 1) : i + 1] ?? "")
      const rest = a.box.value.replace(/(^|\s)#[^\s#]*/g, "").trimEnd()
      a.box.value = to ? `${rest}${rest ? " " : ""}#${to.replace(/\s+/g, "-")} ` : rest
      a.box.cursor = a.box.value.length
      return true
    }
    return typeIn(a.box, key, 1000)
  }

  // ---------- drawing ----------
  /** One card as lines, `w` wide, and nothing it doesn't have. */
  function face(t: Task, w: number): Line[] {
    const now = host.clock()
    const out: Line[] = []
    const done = t.column === "done"
    const number = `${t.n}`
    const room = Math.max(4, w - number.length - 1)
    const title = (t.star ? "★ " : "") + t.title
    const rows = textLines(title, 0, room, done ? S.secondary : S.title, "", 0, null)
    if (rows.length > 2) rows[1].segs[0].s = truncate(title.slice(rows[1].from), room)
    rows.slice(0, 2).forEach((l, i) => {
      if (!i) {
        l.segs.push(seg(w - number.length, number, S.faint))
        if (t.star) l.segs.push(seg(0, "★", { fg: RED }))
      }
      out.push(l)
    })
    /** One line with something at each end; the left one gives way. */
    const ends = (left: Seg[], leftW: number, right: string, style: Seg["style"]): void => {
      const rw = widthOf(right)
      if (!left.length && !right) return
      if (left.length && right && leftW + 1 + rw > w) {
        out.push(lineOf(left), lineOf([seg(0, truncate(right, w), style)]))
        return
      }
      // Alone on its line it starts where everything else does.
      out.push(lineOf(right ? left.concat([seg(left.length ? w - rw : 0, right, style)]) : left))
    }
    const name = t.project ? truncate(t.project, w) : ""
    if (done) {
      ends(name ? [seg(0, name, S.faint)] : [], widthOf(name), dueWord(zoned(new Date(t.finished ?? t.created)).ymd, now.ymd), S.faint)
      return out
    }
    const late = t.due !== undefined && t.due < now.ymd
    const word = t.due ? dueWord(t.due, now.ymd) : ""
    const due = !word ? "" : widthOf(name) + word.length + 5 <= w ? `due ${word}` : word
    ends(name ? [seg(0, name, S.secondary)] : [], widthOf(name), due, late ? S.red : t.due === now.ymd ? S.warn : S.secondary)
    const left: Seg[] = []
    let x = 0
    if (t.steps.length) {
      const ticked = t.steps.filter((s) => s.done).length
      const bar = Math.max(3, Math.min(8, t.steps.length * 2, w - 12))
      const full = Math.round((ticked / t.steps.length) * bar)
      left.push(seg(0, "━".repeat(full), { fg: LAV }), seg(full, "─".repeat(bar - full), S.faint), seg(bar + 1, `${ticked}/${t.steps.length}`, S.faint))
      x = bar + 1 + `${ticked}/${t.steps.length}`.length
    }
    if (t.comments.length) {
      const said = `“ ${t.comments.length}`
      left.push(seg(x ? x + 2 : 0, said, S.faint))
      x = (x ? x + 2 : 0) + said.length
    }
    const p = planOfTask(t.n)
    ends(left, x, p ? `▸ ${dueWord(p.day, now.ymd)} ${p.start}` : "", { fg: LAV })
    return out
  }

  /** The held card's column and place there, from where it hangs. */
  function landing(h: Held): { col: number; index: number; before: number } | null {
    const t = taskOfNumber(h.n)
    const p = places.find((q) => h.x >= q.x - 1 && h.x < q.x + q.w + 2) ?? (h.x < area.x ? places[0] : places[places.length - 1])
    if (!t || !p) return null
    const cards = load().cards[p.col].filter((x) => x.n !== t.n)
    if (p.col === DONE || p.folded) return { col: p.col, index: 0, before: 0 }
    const top = h.y - h.dy
    let y = p.top - scroll[p.col]
    let index = 0
    for (const x of cards) {
      const rows = face(x, p.w - 3).length
      if (y + rows / 2 > top) break
      index++
      y += rows + 1
    }
    // Starred cards stay on top, so it lands with its own kind.
    const stars = cards.filter((x) => x.star).length
    index = t.star ? Math.min(index, stars) : Math.max(index, stars)
    const group = cards.filter((x) => !x.star === !t.star)
    return { col: p.col, index, before: group[t.star ? index : index - stars]?.n ?? -1 }
  }

  const cardAt = (x: number, y: number): Shown | undefined => shown.find((q) => x >= q.x && x < q.x + q.columns && y >= q.y && y < q.y + q.rows)
  const drag = createDrag({
    cancelOnEscape: true,
    onMove: (s: DragSample): void => {
      if (!held) {
        const c = pressed
        if (!c || (!s.dx && !s.dy)) return
        // Moving makes it a drag, so the press won't open the card, nor count towards the next click.
        pressed = null
        clicked = { n: 0, at: 0 }
        held = { n: c.n, dx: s.startX - c.x, dy: s.startY - c.y, x: s.x, y: s.y }
        return
      }
      held.x = s.x
      held.y = s.y
    },
    onEnd: (_s: DragSample, canceled: boolean): void => {
      const c = pressed
      pressed = null
      if (c && c.open && !canceled) openCard(c.n)
      const h = held
      const to = h && !canceled ? landing(h) : null
      held = null
      const t = h ? taskOfNumber(h.n) : null
      if (!h || !to || !t) return
      const col = COLUMNS.indexOf(t.column)
      const group = load().cards[col].filter((x) => !x.star === !t.star)
      const now = group[group.findIndex((x) => x.n === t.n) + 1]?.n ?? -1
      if (to.col === col && (col === DONE || to.before === now)) return
      const line = to.col === col ? `Moved: ${t.title}` : `Moved to ${COLUMN_NAMES[COLUMNS[to.col]]}: ${t.title}`
      if (change((x) => moveTask(x, t.n, COLUMNS[to.col], to.before, at()), line)) land(t.n)
    },
  })

  function drawHead(frame: Frame, r: Rect, v: View): void {
    const left = v.tasks.tasks.filter((t) => t.column !== "done" && t.column !== "not-now" && t.column !== "maybe").length
    let x = text(frame, r.x + 2, r.y, "Tasks", S.title, r)
    x = text(frame, x + 2, r.y, `${left} to do`, S.faint, r) + 4
    // The filter, on the right; the projects take what's left.
    const fits = v.cards.reduce((n, c) => n + c.length, 0)
    const found = `${fits} found`
    const words = finding ? finding.value : filter
    const fw = finding || filter ? Math.min(34, Math.max(12, widthOf(words) + 1)) + 2 + found.length + 2 : 6
    const fx = Math.max(x, r.x + r.columns - fw - 1)
    if (finding || filter) {
      text(frame, fx, r.y, "/", S.score, r)
      const room = Math.max(1, r.x + r.columns - 1 - fx - 4 - found.length)
      const tail = widthOf(words) > room - 1 ? words.slice(words.length - room + 1) : words
      const end = text(frame, fx + 2, r.y, tail, S.primary, r)
      if (finding) frame.cursor = { x: Math.min(end, fx + 2 + widthOf(tail) - (words.length - finding.cursor)), y: r.y, shape: "bar" }
      text(frame, r.x + r.columns - 1 - found.length, r.y, found, S.faint, r)
    } else text(frame, fx, r.y, "/ find", S.faint, r)
    spots.push({ x: fx, y: r.y, columns: r.x + r.columns - fx, act: "find", arg: 0 })
    if (!v.projects.length) return
    const names = ["All", ...v.projects]
    const on = project ? v.projects.indexOf(project) + 1 : 0
    const end = fx - 2
    // The one shown is always in sight, whatever doesn't fit.
    let first = 0
    const span = (from: number, to: number): number => names.slice(from, to + 1).reduce((n, s) => n + widthOf(s) + 2, 0)
    while (first < on && x + span(first, on) > end) first++
    for (let i = first; i < names.length; i++) {
      const w = widthOf(names[i])
      if (x + w > end) {
        if (i > on) text(frame, x, r.y, "…", S.faint, { x: r.x, y: r.y, columns: Math.max(0, end + 1 - r.x), rows: 1 })
        break
      }
      text(frame, x, r.y, names[i], i === on ? { fg: LAV, bold: true, underline: true } : S.secondary, r)
      spots.push({ x, y: r.y, columns: w + 1, act: "project", arg: i })
      x += w + 2
    }
  }

  function drawColumn(frame: Frame, p: Place, v: View, to: { col: number; index: number } | null): void {
    const lit = held ? to?.col === p.col : sel.col === p.col
    const cards = v.cards[p.col].filter((t) => !held || t.n !== held.n)
    const count = `${v.cards[p.col].length}`
    const clip: Rect = { x: p.x, y: p.top - 2, columns: p.w, rows: p.rows + 2 }
    const rule = lit ? { fg: "#4750b0" as const } : S.hourRule
    if (p.folded) {
      text(frame, p.x + 2, p.top - 2, count, lit ? S.score : S.faint, clip)
      text(frame, p.x, p.top - 1, "─".repeat(p.w), rule, clip)
      COLUMN_NAMES[COLUMNS[p.col]].toUpperCase().split("").forEach((c, i) => text(frame, p.x + 2, p.top + i, c, lit ? S.score : S.lane, clip))
      for (let y = p.top - 2; y < p.top + p.rows; y++) spots.push({ x: p.x, y, columns: p.w, act: "open", arg: p.col })
      return
    }
    const hx = text(frame, p.x + 2, p.top - 2, COLUMN_NAMES[COLUMNS[p.col]].toUpperCase(), lit ? S.score : S.section, clip)
    text(frame, hx + 2, p.top - 2, count, S.faint, clip)
    if (p.col !== DONE) {
      text(frame, p.x + p.w - 2, p.top - 2, "+", lit ? S.score : S.secondary, clip)
      spots.push({ x: p.x + p.w - 4, y: p.top - 2, columns: 4, act: "add", arg: p.col })
    }
    text(frame, p.x, p.top - 1, "─".repeat(p.w), rule, clip)

    const x = p.x + 2
    const w = p.w - 3
    let top = p.top
    let rows = p.rows
    if (adding && adding.col === p.col) {
      const b = adding.box
      const typed = textLines(b.value, 0, w, S.title, "", 0, b).slice(-3)
      const q = parsed(b.value)
      const chips: [string, Seg["style"]][] = []
      if (q.star) chips.push(["★", { fg: RED }])
      if (q.project ?? project) chips.push([q.project ?? project, { fg: LAV }])
      if (q.due) chips.push([`due ${dueWord(q.due, host.clock().ymd)}`, S.warn])
      const tall = Math.min(rows, typed.length + 1)
      paint(frame, { x: p.x, y: top, columns: p.w, rows: tall }, { bg })
      for (let k = 0; k < tall; k++) text(frame, p.x, top + k, "▌", { fg: LAV, bg }, clip)
      typed.forEach((l, k) => {
        if (k >= tall) return
        drawLine(frame, l, x, top + k, clip, { bg })
        if (l.cursor >= 0) frame.cursor = { x: x + l.cursor, y: top + k, shape: "bar" }
      })
      if (!b.value) text(frame, x, top, "What needs doing?", { fg: TXT.secondary, bg }, clip)
      let cx = x
      if (!chips.length && !completion(b.value)) text(frame, cx, top + typed.length, truncate(load().projects.length ? "tab: project   !: star   fri: due then" : "#name: project   !: star   fri: due then", w), { fg: TXT.secondary, bg }, clip)
      const whole = completion(b.value)
      if (whole) chips.push([`tab ${whole}`, { fg: TXT.secondary }])
      for (const [s, style] of chips) cx = text(frame, cx, top + typed.length, s, { ...style, bg }, clip) + 2
      top += tall + 1
      rows = Math.max(0, rows - tall - 1)
    }
    const view: Rect = { x: p.x, y: top, columns: p.w, rows }
    if (!cards.length && !(to && to.col === p.col)) {
      const why = filter || project ? "Nothing fits" : EMPTY[p.col]
      if (!adding || adding.col !== p.col) {
        text(frame, x, top, truncate(why, w), S.faint, view)
        if (!filter && p.col !== DONE && lit) text(frame, x, top + 1, "n adds one", S.faint, view)
      }
    }
    // Every card's place first, so the scroll can be settled before anything is drawn.
    const faces = cards.map((t) => face(t, w))
    const gapRows = to && to.col === p.col && held ? Math.max(3, face(taskOfNumber(held.n) ?? cards[0], w).length) : 0
    const ys: number[] = []
    let y = 0
    let gapAt = -1
    cards.forEach((_t, i) => {
      if (gapRows && to?.index === i) {
        gapAt = y
        y += gapRows + 1
      }
      ys.push(y)
      y += faces[i].length + 1
    })
    if (gapRows && gapAt < 0) {
      gapAt = y
      y += gapRows + 1
    }
    const older = p.col === DONE && v.older > 0
    const tall = y - 1 + (older ? 2 : 0)
    most[p.col] = Math.max(0, tall - rows)
    if (follow && sel.col === p.col && !held) {
      const i = cards.findIndex((t) => t.n === sel.n)
      if (i >= 0) scroll[p.col] = Math.max(ys[i] + faces[i].length - rows + (i < cards.length - 1 ? 1 : 0), Math.min(scroll[p.col], i ? ys[i] - 1 : 0))
    }
    scroll[p.col] = Math.max(0, Math.min(most[p.col], scroll[p.col]))
    const off = scroll[p.col]
    const warm = glow.update(frame)
    cards.forEach((t, i) => {
      const cy = top + ys[i] - off
      const h = faces[i].length
      if (cy + h <= top || cy >= top + rows) return
      const on = !held && !adding && sel.col === p.col && t.n === sel.n
      const fresh = glowing === t.n && warm < 1
      const back = on ? bg : fresh ? (warm < 0.5 ? "#2c3070" : "#1b1c3d") : null
      if (back) {
        const from = Math.max(top, cy)
        const box: Rect = { x: p.x, y: from, columns: p.w, rows: Math.min(top + rows, cy + h) - from }
        paint(frame, box, { bg: back })
        if (on) for (let k = 0; k < box.rows; k++) text(frame, p.x, from + k, "▌", { fg: fresh ? LAV : mark, bg: back }, view)
      }
      faces[i].forEach((l, k) => drawLine(frame, l, x, cy + k, view, back ? { bg: back } : null))
      const from = Math.max(top, cy)
      shown.push({ n: t.n, col: p.col, x: p.x, y: from, columns: p.w, rows: Math.min(top + rows, cy + h) - from })
    })
    if (gapRows) {
      const gy = top + gapAt - off
      const edge = { fg: "#4750b0" as const }
      text(frame, p.x, gy, `╭${"╌".repeat(p.w - 2)}╮`, edge, view)
      for (let k = 1; k < gapRows - 1; k++) {
        text(frame, p.x, gy + k, "╎", edge, view)
        text(frame, p.x + p.w - 1, gy + k, "╎", edge, view)
      }
      text(frame, p.x, gy + gapRows - 1, `╰${"╌".repeat(p.w - 2)}╯`, edge, view)
    }
    if (older) text(frame, x, top + Math.max(0, y) - off, truncate(`${v.older} older, / finds them`, w), S.faint, view)
    // On the column's own rule, so nothing moves when there's more to see.
    if (off > 0) text(frame, p.x + p.w - 4, p.top - 1, " ↑ ", S.secondary, clip)
    if (off < most[p.col] && rows > 2) {
      paint(frame, { x: p.x, y: top + rows - 1, columns: p.w, rows: 1 }, 0)
      const below = cards.filter((_t, i) => ys[i] - off >= rows - 1).length
      text(frame, x, top + rows - 1, below ? `↓ ${below} more` : "↓", S.secondary, view)
      for (const s of shown) if (s.col === p.col && s.y + s.rows === top + rows) s.rows--
    }
  }

  function draw(frame: Frame, r: Rect): void {
    area = r
    places = []
    shown = []
    spots = []
    panel = NOWHERE
    if (r.columns < 20 || r.rows < 4) return
    const light = isLight(frame.background)
    bg = light ? (SEL_BG as `#${string}`) : (SEL_BG_DARK as `#${string}`)
    mark = light ? SEL_MARK_LIGHT : SEL_MARK_DARK
    const v = load()
    picked()
    if (v.error) {
      text(frame, r.x + 2, r.y, "Tasks", S.title, r)
      text(frame, r.x + 2, r.y + 2, truncate(`${v.error}. Fix the file and it shows here again.`, r.columns - 3), S.warn, r)
      return
    }
    drawHead(frame, r, v)
    if (!v.tasks.tasks.length && !adding) {
      const y = r.y + Math.max(2, Math.floor(r.rows / 2) - 2)
      const lines: [string, Seg["style"]][] = [["Nothing to do yet.", S.title], ["Press n and type your first task.", S.secondary], ["Cards in Fizzy? usman task import fizzy brings them here.", S.faint]]
      lines.forEach(([s, style], i) => text(frame, r.x + Math.max(0, Math.floor((r.columns - s.length) / 2)), y + i + (i ? 1 : 0), s, style, r))
      return
    }
    const gap = r.columns < 112 ? 2 : 3
    const w = Math.floor((r.columns - (COLUMNS.length - 2) * STRIP - (COLUMNS.length - 1) * gap) / 2)
    let px = r.x
    COLUMNS.forEach((_c, i) => {
      const folded = !open.includes(i)
      places.push({ col: i, x: px, w: folded ? STRIP : w, top: r.y + 4, rows: Math.max(0, r.rows - 4), folded })
      px += (folded ? STRIP : w) + gap
    })
    const h = held
    if (h) edgeScroll(frame, h)
    const to = h ? landing(h) : null
    for (const p of places) drawColumn(frame, p, v, to)
    follow = false
    const t = h ? taskOfNumber(h.n) : null
    if (h && t) {
      const f = face(t, w - 3)
      const x = Math.max(r.x, Math.min(r.x + r.columns - w, h.x - Math.min(h.dx, w - 1)))
      const y = Math.max(r.y + 1, Math.min(r.y + r.rows - f.length, h.y - h.dy))
      paint(frame, { x, y, columns: w, rows: f.length }, { bg })
      f.forEach((l, k) => {
        text(frame, x, y + k, "▌", { fg: LAV, bg }, r)
        drawLine(frame, l, x + 2, y + k, r, { bg })
      })
    }
    if (card.shown()) {
      // It covers whole columns, so none is left cut in half beside it.
      const from = places.filter((p) => !p.folded && p.x > r.x && r.x + r.columns - p.x >= 60).map((p) => p.x - 2)
      const x = r.columns < 100 || !from.length ? r.x : from[from.length - 1]
      panel = { x, y: r.y, columns: r.x + r.columns - x, rows: r.rows }
      card.draw(frame, panel)
      if (!card.shown()) panel = NOWHERE
    }
    const planning = picker.shown()
    if (!planning) return
    // The task can go away while its time is being picked.
    if (!taskOfNumber(planning)) return picker.close()
    const from = shown.find((s) => s.n === planning)
    picker.draw(frame, r, card.shown() ? { x: panel.x, y: panel.y + 3, columns: panel.columns, rows: 1 } : from ? { x: from.x, y: from.y, columns: from.columns, rows: from.rows } : { x: r.x, y: r.y + 3, columns: 0, rows: 1 })
  }
  /** A card held at a column's top or bottom edge scrolls it, for as long as it stays there. */
  function edgeScroll(frame: Frame, h: Held): void {
    const p = places.find((q) => h.x >= q.x && h.x < q.x + q.w)
    if (!p || p.folded) return
    const by = h.y <= p.top ? -1 : h.y >= p.top + p.rows - 1 ? 1 : 0
    const to = Math.max(0, Math.min(most[p.col], scroll[p.col] + by))
    if (to === scroll[p.col]) return
    if (frame.time - scrolledAt >= 60) {
      scroll[p.col] = to
      scrolledAt = frame.time
    }
    frame.animate()
  }

  function cycle(): void {
    const names = ["", ...load().projects]
    project = names[(names.indexOf(project) + 1) % names.length]
    follow = true
  }

  function mouse(key: Key, frame: Frame): boolean {
    const m = key.mouse
    if (!m) return false
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      if (card.shown() && within(panel, m.x, m.y)) return card.keys(key, frame)
      const p = places.find((q) => m.x >= q.x && m.x < q.x + q.w)
      if (!p || p.folded) return false
      const to = Math.max(0, Math.min(most[p.col], scroll[p.col] + (m.action === "scroll-up" ? -3 : 3)))
      if (to === scroll[p.col]) return false
      scroll[p.col] = to
      return true
    }
    if (m.action !== "press" || m.button !== "left") return false
    if (card.shown() && within(panel, m.x, m.y)) return card.keys(key, frame)
    const c = cardAt(m.x, m.y)
    if (finding) {
      finding = null
    }
    if (card.shown()) {
      // Beside an open card, another one takes its place; anywhere else closes it.
      if (c) openCard(c.n)
      else card.shut()
      return true
    }
    const s = spots.find((q) => q.y === m.y && m.x >= q.x && m.x < q.x + q.columns)
    if (adding && !(s && s.act === "add")) stopAdding()
    if (c) {
      const again = clicked.n === c.n && Date.now() - clicked.at < DOUBLE_CLICK_MS
      // A second click on the picked card opens it, however slow.
      const open = again || (sel.n === c.n && sel.col === c.col && clicked.n === c.n)
      clicked = { n: open ? 0 : c.n, at: Date.now() }
      pick(c.n)
      follow = false
      pressed = { n: c.n, x: c.x, y: c.y, open }
      drag.mouse(key, frame)
      return true
    }
    clicked = { n: 0, at: 0 }
    if (s) {
      if (s.act === "add") startAdding(s.arg)
      else if (s.act === "find") finding = boxOf(filter, false, false)
      else if (s.act === "project") project = s.arg ? load().projects[s.arg - 1] : ""
      else if (s.act === "open") {
        unfold(s.arg)
        sel.col = s.arg
        sel.at = 0
        sel.n = load().cards[s.arg][0]?.n ?? 0
      }
      return true
    }
    const p = places.find((q) => m.x >= q.x && m.x < q.x + q.w && m.y >= q.top - 2)
    if (p) {
      sel.col = p.col
      sel.n = 0
      sel.at = 1e6
    }
    return true
  }

  function keys(key: Key, frame: Frame): boolean {
    if (picker.shown()) return picker.keys(key)
    if (key.name === "mouse") return mouse(key, frame)
    if (held) return true
    if (card.shown()) return card.keys(key, frame)
    if (load().error) {
      if (key.name !== "escape") return false
      host.close()
      return true
    }
    if (adding) return addKeys(adding, key)
    const f = finding
    if (f) {
      if (key.name === "escape") {
        finding = null
        filter = ""
      } else if (key.name === "enter" || key.name === "tab" || key.name === "up" || key.name === "down") {
        finding = null
        const v = load()
        // On to the first card that fits, if the picked one doesn't.
        if (filter && !v.cards[sel.col].length) {
          const col = v.cards.findIndex((c) => c.length > 0)
          if (col >= 0) pick(v.cards[col][0].n)
        }
      } else if (typeIn(f, key, 1000)) filter = f.value.trim()
      else return false
      follow = true
      return true
    }
    const t = picked()
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
    const moving = key.shift
    if (key.name === "escape") {
      if (filter || project) {
        filter = ""
        project = ""
        follow = true
      } else host.close()
    } else if (ch === "H" || (key.name === "left" && moving)) {
      if (t) toColumn(t, sel.col - 1)
    } else if (ch === "L" || (key.name === "right" && moving)) {
      if (t) toColumn(t, sel.col + 1)
    } else if (ch === "K" || (key.name === "up" && moving)) {
      if (t) shift(t, -1)
    } else if (ch === "J" || (key.name === "down" && moving)) {
      if (t) shift(t, 1)
    } else if (key.name === "left") goColumn(-1)
    else if (key.name === "right") goColumn(1)
    else if (key.name === "up" || ch === "k") goRow(sel.at - 1)
    else if (key.name === "down" || ch === "j") goRow(sel.at + 1)
    else if (key.name === "home") goRow(0)
    else if (key.name === "end") goRow(1e6)
    else if (key.name === "pageup" || key.name === "pagedown") goRow(sel.at + (key.name === "pageup" ? -5 : 5))
    else if (ch === "n") startAdding(sel.col)
    else if (ch === "/") finding = boxOf(filter, false, false)
    else if (ch === "f") cycle()
    else if (!t) return false
    else if (key.name === "enter" || ch === "e") openCard(t.n)
    else if (ch === "d") finish(t)
    else if (ch === "*") star(t.n)
    else if (ch === "p") plan(t.n)
    else if (ch === "D" || key.name === "delete" || key.name === "backspace") remove(t)
    else return false
    return true
  }

  /** One group in the side panel: its name, then a line a task. */
  function sideGroup(frame: Frame, r: Rect, name: string, tasks: Task[]): number {
    text(frame, r.x, r.y, name, S.faint, r)
    const today = host.clock().ymd
    const rows = Math.max(0, r.rows - 1)
    const fits = tasks.length > rows ? Math.max(0, rows - 1) : tasks.length
    const wide = tasks.reduce((n, t) => Math.max(n, `${t.n}`.length), 2)
    tasks.slice(0, fits).forEach((t, i) => {
      const y = r.y + 1 + i
      const due = t.due ? dueWord(t.due, today) : ""
      text(frame, r.x, y, `${t.n}`.padStart(wide), S.faint, r)
      if (t.star) text(frame, r.x + wide + 1, y, "★", { fg: RED }, r)
      text(frame, r.x + wide + 3, y, truncate(t.title, Math.max(0, r.columns - wide - 4 - due.length)), S.primary, r)
      if (due) text(frame, r.x + r.columns - due.length, y, due, t.due !== undefined && t.due < today ? S.red : t.due === today ? S.warn : S.secondary, r)
    })
    if (fits < tasks.length && rows > 0) text(frame, r.x + wide + 3, r.y + 1 + fits, `${tasks.length - fits} more`, S.faint, r)
    if (!tasks.length) text(frame, r.x + wide + 3, r.y + 1, "nothing", S.faint, r)
    return 1 + Math.max(1, fits + (fits < tasks.length ? 1 : 0))
  }

  return {
    open: (n: number, back = false): void => {
      picker.close()
      openCard(n)
      backFrom = back ? n : 0
    },
    drawSide: (frame: Frame, r: Rect): void => {
      if (r.columns < 12 || r.rows < 1) return
      text(frame, r.x, r.y, "TASKS", S.lane, r)
      const v = load()
      if (v.error) {
        text(frame, r.x, r.y + 2, truncate(v.error, r.columns), S.warn, r)
        return
      }
      // The whole board, whatever it's filtered to over there.
      const doing = inColumn(v.tasks.tasks, "in-progress")
      const next = inColumn(v.tasks.tasks, "today")
      if (!doing.length && !next.length) {
        text(frame, r.x, r.y + 2, truncate("Nothing in progress or for today. v opens the board.", r.columns), S.faint, r)
        return
      }
      const top = r.y + (r.rows > 12 ? 2 : 1)
      const rows = r.y + r.rows - top
      if (r.columns >= 76) {
        const w = Math.floor((r.columns - 4) / 2)
        sideGroup(frame, { x: r.x, y: top, columns: w, rows }, "In progress", doing)
        sideGroup(frame, { x: r.x + w + 4, y: top, columns: w, rows }, "Today", next)
        return
      }
      const used = sideGroup(frame, { x: r.x, y: top, columns: r.columns, rows: Math.min(rows, Math.max(rows - next.length - 2, Math.ceil(rows / 2))) }, "In progress", doing)
      if (rows - used - 1 > 1) sideGroup(frame, { x: r.x, y: top + used + 1, columns: r.columns, rows: rows - used - 1 }, "Today", next)
    },
    draw,
    keys,
    things: (): Thing[] => {
      const out: Thing[] = []
      const n = card.shown()
      const t = n ? taskOfNumber(n) : null
      if (t) out.push({ x: panel.x, y: panel.y, columns: panel.columns, rows: panel.rows, kind: "task", ref: `${t.n}`, text: `#${t.n} ${t.title}` })
      for (const s of shown) {
        const x = taskOfNumber(s.n)
        // What the open card covers can't be pointed at.
        if (!x || (t && s.x >= panel.x)) continue
        out.push({ x: s.x, y: s.y, columns: t ? Math.min(s.columns, panel.x - s.x) : s.columns, rows: s.rows, kind: "task", ref: `${x.n}`, text: `#${x.n} ${x.title}` })
      }
      return out
    },
    hours: (): Hours[] => [],
    menu: (): PartMenu | null => {
      const inCard = card.shown() ? card.menu() : null
      if (inCard) return inCard
      const t = picked()
      if (!t) return null
      const s = shown.find((x) => x.n === t.n)
      const lines: [string, string][] = [["e", "Open it"], ["d", t.column === "done" ? "Not done after all" : "Done"], ["p", "Plan it"], ["*", t.star ? "Take the star off" : "Star it"], ["L", "Move it a column right"], ["H", "Move it a column left"], ["D", "Delete it"]]
      return { title: t.title, lines, x: (s ? s.x : area.x) + 4, y: (s ? s.y : area.y) + 1 }
    },
    hints: (): [string, string][] => {
      if (held) return [["let go", "put it here"], ["esc", "leave it as it was"]]
      if (picker.shown()) return picker.hints()
      if (card.shown()) return card.hints()
      if (adding) return [["⏎", "add it"], ...(completion(adding.box.value) ? [["tab", `finish #${completion(adding.box.value)}`] as [string, string]] : load().projects.length ? [["tab", "next project"] as [string, string]] : []), ["#", "project by name"], ["!", "star"], ["fri", "due, at the end"], ["esc", "stop"]]
      if (finding) return [["⏎", "keep it"], ["esc", "show everything"]]
      return hintsFor("↑↓", "←→", "space", "⇧+arrows", "i", "⏎", "n", "d", "p", "*", "/", "f", "D", "u", "esc", "?")
    },
    typing: (): boolean => picker.shown() > 0 || adding !== null || finding !== null || card.typing(),
    busy: (): boolean => held !== null || picker.shown() > 0 || adding !== null || finding !== null || card.typing(),
  }
}
