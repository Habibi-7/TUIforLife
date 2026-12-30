// One task open: its title, column, project, due date, notes, steps and comments, with a comment
// box always ready at the bottom. A field saves when it's left, so u takes back one edit at a time.
import { createDrag, type DragSample, type Frame, type Key, paint, type Rect, text, truncate, widthOf } from "tui"
import { boxOf, clickAt, drawLine, type Line, lineOf, seg, type Seg, type TextBox, textLines, typeIn } from "./board-text.ts"
import { complete } from "./form.ts"
import { shortDate, type Wall } from "./model.ts"
import type { PartMenu } from "./part.ts"
import { LAV, S, TXT, within } from "./theme.ts"
import { type Column, COLUMNS, type Task, type Tasks } from "./tasks.ts"
import { addComment, addSteps, byTime, changeTask, COLUMN_NAMES, dueOf, dueWord, editStep, friendly, moveStep, moveTask, projectNamed, stepLines, toggleStep } from "./tasks-edit.ts"

type Field = "title" | "column" | "project" | "due" | "notes" | "steps" | "comment"
/** Down the card, for ↑↓. Tab stops only at the four with the most in them. */
const FIELDS: Field[] = ["title", "column", "project", "due", "notes", "steps", "comment"]
const STOPS: Field[] = ["title", "notes", "steps", "comment"]
const LABEL = 10
/** The most rows the comment box grows to. */
const BOX_ROWS = 6

/** What the card needs from the board around it. */
export interface CardHost {
  task: (n: number) => Task | null
  /** Saves one change to the tasks; the line says what happened. */
  change: (to: (t: Tasks) => Tasks, line: string) => boolean
  clock: () => Wall
  /** Now, as an instant. */
  at: () => string
  projects: () => string[]
  /** "today 10:45-12:15", or "" when it isn't on the plan. */
  planned: (n: number) => string
  /** The background of what's picked, for this terminal. */
  bg: () => `#${string}`
  say: (line: string) => void
  /** Opens the picker that plans it. */
  plan: (n: number) => void
  /** Goes to its block, or plans it when it has none. */
  goPlanned: (n: number) => void
  star: (n: number) => void
  close: () => void
}
export interface Card {
  open: (n: number) => void
  /** The open task's number, or 0. */
  shown: () => number
  /** Saves what's being edited and closes. */
  shut: () => void
  draw: (frame: Frame, r: Rect) => void
  keys: (key: Key, frame: Frame) => boolean
  typing: () => boolean
  hints: () => [string, string][]
  /** What Space offers on the picked step, or null elsewhere. */
  menu: () => PartMenu | null
}
interface Hit {
  x: number
  y: number
  columns: number
  act: string
  i: number
  line: Line
}

export function createCard(host: CardHost): Card {
  let n = 0
  let field: Field = "comment"
  let box: TextBox | null = null
  /** The picked step; one past the last is the line that adds one. */
  let step = 0
  let scroll = 0
  /** Whether the next draw brings what has the focus into view. */
  let follow = false
  let hits: Hit[] = []
  let area: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
  let most = 0
  let wide = 40
  let clicked = { spot: "", at: 0 }
  /** Comments not posted yet, by task: closing a card doesn't lose one. */
  const drafts = new Map<number, string>()
  /** A step on its way to another place. */
  let held: { from: number; to: number } | null = null

  const task = (): Task | null => (n ? host.task(n) : null)

  /** Saves the field being edited, if it changed. False when it can't be saved as it is. */
  function save(): boolean {
    const t = task()
    const b = box
    if (!t || !b) return true
    const v = b.value.trim()
    if (field === "comment") {
      drafts.set(n, b.value)
      return true
    }
    if (field === "steps") {
      if (step >= t.steps.length) {
        if (v) host.change((x) => addSteps(x, n, stepLines(b.value)), "Step added.")
        b.value = ""
        b.cursor = 0
        return true
      }
      if (v === b.was) return true
      // The list may have changed under the edit; the words say which step it was.
      const i = t.steps[step].text === b.was ? step : t.steps.findIndex((s) => s.text === b.was)
      if (i < 0) host.say("That step is gone.")
      else host.change((x) => editStep(x, n, i, v), v ? "Step changed." : "Step removed.")
      b.was = v
      return true
    }
    if (v === b.was.trim()) return true
    if (field === "title") {
      if (v) host.change((x) => changeTask(x, n, { title: v }), "Title changed.")
      else host.say("A task needs a title, so it kept the old one.")
    } else if (field === "notes") host.change((x) => changeTask(x, n, { notes: b.value.trimEnd() || undefined }), "Notes changed.")
    else if (field === "project") host.change((x) => changeTask(x, n, { project: v ? projectNamed(v.replace(/^#/, ""), host.projects()) : undefined }), v ? "Project changed." : "Project taken off.")
    else if (field === "due") {
      const due = v ? dueOf(v, host.clock().ymd) : ""
      if (v && !due) {
        host.say(`"${v}" isn't a date. Try fri, tomorrow, 12-14 or 2026-12-14.`)
        return false
      }
      host.change((x) => changeTask(x, n, { due: due || undefined }), due ? `Due ${dueWord(due, host.clock().ymd)}.` : "Due date taken off.")
    }
    b.was = b.value
    return true
  }
  /** Moves the focus, saving what's left behind. */
  function focus(to: Field, at = -1): void {
    if (!save()) return
    const t = task()
    if (!t) return
    field = to
    follow = true
    box = null
    if (to === "title") box = boxOf(t.title, false, false)
    else if (to === "project") box = boxOf(t.project ?? "", false, true)
    else if (to === "due") box = boxOf(t.due ?? "", false, true)
    else if (to === "notes") box = boxOf(t.notes ?? "", true, false)
    else if (to === "comment") box = boxOf(drafts.get(n) ?? "", true, false)
    else if (to === "steps") {
      const open = t.steps.findIndex((s) => !s.done)
      step = at >= 0 ? Math.min(at, t.steps.length) : open < 0 ? t.steps.length : open
      if (step === t.steps.length) box = boxOf("", false, false)
    }
  }
  function editPicked(): void {
    const t = task()
    if (t && field === "steps" && step < t.steps.length) box = boxOf(t.steps[step].text, false, false)
  }
  function neighbor(by: number): boolean {
    const i = FIELDS.indexOf(field) + by
    if (i < 0 || i >= FIELDS.length) return false
    // Coming up into the steps lands on the last line of them, going down on the first.
    if (FIELDS[i] === "steps") focus("steps", by > 0 ? 0 : 1e6)
    else focus(FIELDS[i])
    return true
  }
  function shut(): void {
    if (!save() && box) box.value = box.was
    n = 0
    box = null
    held = null
  }
  function check(i: number): void {
    const t = task()
    if (!t || i >= t.steps.length) return
    host.change((x) => toggleStep(x, n, i), `${t.steps[i].done ? "Open again" : "Checked"}: ${t.steps[i].text}`)
  }
  function drop(i: number): void {
    const t = task()
    if (!t || i >= t.steps.length) return
    box = null
    host.change((x) => editStep(x, n, i, ""), `Removed the step "${t.steps[i].text}".`)
    if (step >= t.steps.length - 1) focus("steps", Math.max(0, t.steps.length - 2))
  }
  function reorder(from: number, to: number): void {
    const t = task()
    if (!t || from === to || to < 0 || to >= t.steps.length || from >= t.steps.length) return
    if (host.change((x) => moveStep(x, n, from, to), "Step moved.")) step = to
  }
  function toColumn(c: Column): void {
    const t = task()
    if (t && t.column !== c) host.change((x) => moveTask(x, n, c, 0, host.at()), `Moved to ${COLUMN_NAMES[c]}.`)
  }

  const drag = createDrag({
    threshold: 1,
    cancelOnEscape: true,
    onStart: (s: DragSample): boolean => {
      const h = hits.find((q) => q.act === "step" && q.y === s.startY)
      if (!h) return false
      box = null
      clicked = { spot: "", at: 0 }
      held = { from: h.i, to: h.i }
      return true
    },
    onMove: (s: DragSample): void => {
      if (!held) return
      const steps = hits.filter((q) => q.act === "step")
      if (!steps.length) return
      const under = steps.find((q) => q.y === s.y) ?? (s.y < steps[0].y ? steps[0] : s.y > steps[steps.length - 1].y ? steps[steps.length - 1] : null)
      if (under) held.to = shownOrder(held, 1e6).indexOf(under.i)
    },
    onEnd: (_s: DragSample, canceled: boolean): void => {
      const was = held
      held = null
      if (was && !canceled) reorder(was.from, was.to)
    },
  })
  /** The steps' numbers in the order they show: a held one already where it would land. */
  function shownOrder(h: { from: number; to: number } | null, count: number): number[] {
    const t = task()
    const out: number[] = []
    for (let i = 0; i < Math.min(count, t ? t.steps.length : 0); i++) out.push(i)
    if (h) {
      out.splice(h.from, 1)
      out.splice(h.to, 0, h.from)
    }
    return out
  }

  /** Everything above the comment box, as lines. */
  function lines(t: Task, w: number): Line[] {
    const now = host.clock()
    const out: Line[] = []
    const gap = () => out.push(lineOf([]))
    const on = (f: Field) => field === f
    const boxFor = (f: Field): TextBox | null => (on(f) ? box : null)
    const titleBox = boxFor("title")
    out.push(...textLines(titleBox ? titleBox.value : t.title, 0, w, S.title, "title", 0, titleBox))
    gap()
    // The columns are all there, so a click moves it.
    const cols: Seg[] = [seg(0, "Column", on("column") ? S.score : S.faint)]
    let x = LABEL
    for (const c of COLUMNS) {
      const here = c === t.column
      cols.push(seg(x, COLUMN_NAMES[c], here ? S.score : S.faint))
      x += COLUMN_NAMES[c].length + 2
    }
    out.push(lineOf(cols, "column", 0, on("column")))
    const property = (f: Field, name: string, value: string, empty: string): void => {
      const b = boxFor(f)
      if (!b) {
        out.push(lineOf([seg(0, name, S.faint), seg(LABEL, truncate(value || empty, w - LABEL), value ? S.primary : S.faint)], f))
        return
      }
      const l = textLines(b.value, LABEL, w - LABEL, b.fresh ? { fg: TXT.primary, bg: host.bg() } : S.primary, f, 0, b).slice(0, 1)[0]
      l.segs.push(seg(0, name, S.score))
      const rest = f === "project" && !b.fresh ? complete(b.value, host.projects()).slice(b.value.length) : ""
      if (rest) l.segs.push(seg(LABEL + widthOf(b.value), rest, S.faint))
      if (f === "due") {
        const d = b.value.trim() ? dueOf(b.value, now.ymd) : ""
        l.segs.push(seg(LABEL + Math.max(12, widthOf(b.value) + 2), d ? `${dueWord(d, now.ymd)}, ${shortDate(d)}` : "fri, tomorrow, 12-14", S.faint))
      }
      l.cursor = Math.max(l.cursor, LABEL)
      out.push(l)
    }
    property("project", "Project", t.project ?? "", "none")
    const word = t.due ? dueWord(t.due, now.ymd) : ""
    property("due", "Due", t.due ? (word === shortDate(t.due) ? word : `${word}, ${shortDate(t.due)}`) : "", "no date")
    if (t.due && t.due < now.ymd && t.column !== "done" && !on("due")) {
      const l = out[out.length - 1]
      l.segs[1] = seg(LABEL, `${l.segs[1].s}, late`, S.red)
    }
    const planned = host.planned(n)
    out.push(lineOf([seg(0, "Planned", S.faint), planned ? seg(LABEL, truncate(planned, w - LABEL), { fg: LAV }) : seg(LABEL, "not yet, click to plan it", S.faint)], "plan"))
    gap()

    out.push(lineOf([seg(0, "NOTES", on("notes") ? S.score : S.lane)], "notes-head"))
    const notesBox = boxFor("notes")
    const notes = notesBox ? notesBox.value : (t.notes ?? "")
    const noteLines = textLines(notes, 0, w, S.primary, "notes", 0, notesBox)
    if (!notes) noteLines[0].segs.push(seg(0, "Add notes", S.faint))
    out.push(...noteLines)
    gap()

    const done = t.steps.filter((s) => s.done).length
    const head = [seg(0, "STEPS", on("steps") ? S.score : S.lane)]
    if (t.steps.length) head.push(seg(7, `${done}/${t.steps.length}`, S.faint))
    out.push(lineOf(head, "steps-head"))
    for (const i of shownOrder(held, 1e6)) {
      const s = t.steps[i]
      const picked = held ? held.from === i : on("steps") && step === i
      const b = picked && !held ? box : null
      const rows = textLines(b ? b.value : s.text, 3, w - 5, s.done && !b ? S.faint : S.primary, "step", i, b)
      rows[0].segs.push(seg(0, s.done ? "✓" : "○", s.done ? { fg: LAV } : S.secondary))
      if (picked && !held) rows[0].segs.push(seg(w - 1, "×", S.faint))
      for (const l of rows) l.on = picked
      out.push(...rows)
    }
    const adding = on("steps") && step >= t.steps.length ? box : null
    const add = textLines(adding ? adding.value : "", 3, w - 5, S.primary, "add", t.steps.length, adding)
    add[0].segs.push(seg(0, "+", adding ? S.score : S.faint))
    if (!adding || !adding.value) add[0].segs.push(seg(3, "Add a step", S.faint))
    out.push(...add)
    gap()

    const said = byTime(t.comments)
    out.push(lineOf([seg(0, "COMMENTS", S.lane), seg(10, said.length ? `${said.length}` : "", S.faint)]))
    if (!said.length) out.push(lineOf([seg(0, "None yet. Write down what you'd want to know next time.", S.faint)]))
    said.forEach((c, k) => {
      if (k) gap()
      out.push(lineOf([seg(0, c.who, c.who === "you" ? S.score : S.section), seg(c.who.length + 2, friendly(c.at, now), S.faint)]))
      out.push(...textLines(c.text, 0, w, S.primary, "", 0, null))
    })
    return out
  }

  return {
    open: (to: number): void => {
      if (to === n) return
      if (n) shut()
      if (!host.task(to)) return
      n = to
      scroll = 0
      field = "comment"
      box = null
      focus("comment")
      follow = false
    },
    shown: (): number => n,
    shut,
    typing: (): boolean => n > 0 && box !== null,
    menu: (): PartMenu | null => {
      const s = field === "steps" && !box ? task()?.steps[step] : undefined
      if (!s) return null
      return { title: s.text, lines: [["d", s.done ? "Not done after all" : "Done"], ["e", "Change it"], ["n", "Add a step"], ["K", "Move it up"], ["J", "Move it down"], ["D", "Delete it"]], x: area.x + 6, y: area.y + 4 }
    },
    hints: (): [string, string][] => {
      const tail: [string, string][] = [["tab", "next part"], ["↑↓", "field"], ["esc", "close"]]
      if (field === "comment") return [["⏎", "post"], ["⌥⏎", "new line"], ...tail]
      if (field === "column") return [["←→", "move it"], ["*", "star"], ["p", "plan"], ...tail]
      if (field === "steps" && !box) return [["d", "done"], ["space", "menu"], ["⏎", "edit"], ["n", "new"], ["D", "delete"], ["⇧+arrows", "move it"], ...tail]
      if (field === "steps") return [["⏎", step >= (task()?.steps.length ?? 0) ? "add it" : "save"], ...tail]
      if (field === "notes") return [["⏎", "new line"], ...tail]
      return [["⏎", "save"], ...tail]
    },
    draw: (frame: Frame, r: Rect): void => {
      hits = []
      area = r
      const t = task()
      if (!t) {
        n = 0
        box = null
        return
      }
      paint(frame, r, 0)
      for (let y = r.y; y < r.y + r.rows; y++) text(frame, r.x, y, "│", { fg: "#4750b0" }, r)
      const x = r.x + 3
      const w = r.columns - 5
      if (w < 12 || r.rows < 5) {
        text(frame, x, r.y, truncate(t.title, Math.max(0, w)), S.title, r)
        return
      }
      wide = w
      if (field === "steps") step = Math.min(step, t.steps.length)
      const spot = (sx: number, y: number, columns: number, act: string): void => void hits.push({ x: sx, y, columns, act, i: 0, line: lineOf([]) })
      // Across the top: its number, the star, and the way out.
      let hx = text(frame, x, r.y, `#${t.n}`, S.secondary, r)
      hx = text(frame, hx + 2, r.y, t.star ? "★ starred" : "☆ star", t.star ? S.red : S.faint, r)
      spot(x, r.y, hx - x, "star")
      text(frame, r.x + r.columns - 7, r.y, "esc ×", S.faint, r)
      spot(r.x + r.columns - 8, r.y, 8, "close")

      // The comment box keeps the bottom, growing with what's typed.
      const commenting = field === "comment" ? box : null
      const draft = commenting ? commenting.value : (drafts.get(n) ?? "")
      const typed = textLines(draft, 2, w - 2, S.primary, "comment", 0, commenting)
      const room = Math.max(1, Math.min(BOX_ROWS, typed.length, r.rows - 6))
      const at = typed.findIndex((l) => l.cursor >= 0)
      const skip = Math.max(0, Math.min(typed.length - room, at < 0 ? 0 : at - room + 1))
      const top = r.y + r.rows - room - 1
      const rule = commenting ? S.score : S.faint
      const label = commenting && draft.trim() ? " ⏎ post " : ""
      text(frame, x, top, "─".repeat(Math.max(0, w - label.length - 1)) + label + "─", commenting ? { fg: "#4750b0" } : S.hourRule, r)
      if (label) text(frame, x + w - label.length - 1, top, label, S.score, r)
      text(frame, x, top + 1, "›", rule, r)
      typed.slice(skip, skip + room).forEach((l, k) => {
        drawLine(frame, l, x, top + 1 + k, r, null)
        hits.push({ x, y: top + 1 + k, columns: w, act: "comment", i: 0, line: l })
        if (l.cursor >= 0) frame.cursor = { x: x + l.cursor, y: top + 1 + k, shape: "bar" }
      })
      if (!draft) text(frame, x + 2, top + 1, "Write a comment", S.faint, r)

      const all = lines(t, w)
      const view: Rect = { x: r.x + 1, y: r.y + 2, columns: r.columns - 1, rows: Math.max(0, top - r.y - 3) }
      area = r
      most = Math.max(0, all.length - view.rows)
      if (follow && field !== "comment") {
        const first = all.findIndex((l) => l.cursor >= 0)
        const line = first >= 0 ? first : all.findIndex((l) => l.on)
        // The title in view means the top is; anything else keeps a line above it.
        if (line >= 0) scroll = Math.max(line - view.rows + 2, Math.min(scroll, field === "title" ? 0 : Math.max(0, line - 1)))
      }
      follow = false
      scroll = Math.max(0, Math.min(most, scroll))
      all.slice(scroll, scroll + view.rows).forEach((l, k) => {
        const y = view.y + k
        const lit = l.on && (l.act === "step" || l.act === "column") && l.cursor < 0
        if (lit) paint(frame, { x: x - 1, y, columns: w + 2, rows: 1 }, { bg: host.bg() })
        drawLine(frame, l, x, y, view, lit ? { bg: host.bg() } : null)
        if (l.act) hits.push({ x: x - 1, y, columns: w + 2, act: l.act, i: l.i, line: l })
        if (l.cursor >= 0) frame.cursor = { x: x + l.cursor, y, shape: "bar" }
      })
      if (scroll > 0) text(frame, x + w - 1, view.y - 1, "↑", S.faint, r)
      if (scroll < most) text(frame, x + w - 1, view.y + view.rows, "↓", S.faint, r)
    },
    keys: (key: Key, frame: Frame): boolean => {
      const t = task()
      if (!t) return false
      const m = key.mouse
      if (m) {
        if (!within(area, m.x, m.y)) return false
        if (m.action === "scroll-up" || m.action === "scroll-down") {
          const to = Math.max(0, Math.min(most, scroll + (m.action === "scroll-up" ? -3 : 3)))
          if (to === scroll) return false
          scroll = to
          return true
        }
        if (m.action !== "press" || m.button !== "left") return false
        const h = hits.find((q) => q.y === m.y && m.x >= q.x && m.x < q.x + q.columns)
        if (!h) return true
        const col = m.x - (area.x + 3)
        const spot = `${h.act}${h.i}`
        const again = clicked.spot === spot && Date.now() - clicked.at < 450
        clicked = { spot: again ? "" : spot, at: Date.now() }
        if (h.act === "close") host.close()
        else if (h.act === "star") host.star(n)
        else if (h.act === "plan") {
          if (save()) host.goPlanned(n)
        } else if (h.act === "column") {
          focus("column")
          let cx = LABEL
          for (const c of COLUMNS) {
            if (col >= cx && col < cx + COLUMN_NAMES[c].length + 1) toColumn(c)
            cx += COLUMN_NAMES[c].length + 2
          }
        } else if (h.act === "step") {
          const editing = field === "steps" && step === h.i && box !== null
          if (editing && box && col >= 3) box.cursor = clickAt(box.value, h.line, col)
          else {
            const wasPicked = field === "steps" && step === h.i
            focus("steps", h.i)
            if (col < 2) check(h.i)
            else if (wasPicked && col >= wide - 2) drop(h.i)
            else if (again) editPicked()
            else drag.mouse(key, frame)
          }
        } else if (h.act === "add" || h.act === "steps-head") {
          if (field !== "steps" || step < t.steps.length || !box) focus("steps", t.steps.length)
        } else {
          const to: Field = h.act === "notes-head" ? "notes" : (h.act as Field)
          if (field !== to) focus(to)
          // The words were already on screen where they were clicked, so the cursor goes there.
          if (box && field === to && h.act !== "notes-head") {
            box.cursor = to === "project" || to === "due" ? box.value.length : clickAt(box.value, h.line, col)
            box.goal = -1
          }
        }
        follow = false
        return true
      }
      follow = true
      const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
      if (key.name === "escape") {
        // Out of a step's words first, then out of the card.
        if (field === "steps" && box && step < t.steps.length) {
          save()
          box = null
        } else host.close()
        return true
      }
      if (key.name === "tab") {
        const i = STOPS.indexOf(field)
        const from = i >= 0 ? i : key.shift ? 1 : 0
        focus(STOPS[(from + (key.shift ? STOPS.length - 1 : 1)) % STOPS.length])
        return true
      }
      if (key.name === "pageup" || key.name === "pagedown") {
        scroll = Math.max(0, Math.min(most, scroll + (key.name === "pageup" ? -8 : 8)))
        follow = false
        return true
      }
      const b = box
      if (b) {
        if (key.name === "enter") {
          if (field === "comment") {
            const said = b.value.trim()
            if (said && host.change((x) => addComment(x, n, "you", said, host.at()), "Comment added.")) {
              b.value = ""
              b.cursor = 0
              drafts.delete(n)
              scroll = 1e6
            }
            return true
          }
          if (field === "steps") {
            if (step < t.steps.length) {
              save()
              box = null
            } else if (b.value.trim()) {
              save()
              step = task()?.steps.length ?? 0
            } else focus("comment")
            return true
          }
          if (field !== "notes") {
            focus(field === "title" ? "notes" : "comment")
            return true
          }
        }
        // A pasted list is a step a line.
        if (field === "steps" && step >= t.steps.length && key.name === "paste" && stepLines(key.text).length > 1) {
          const list = stepLines(b.value + key.text)
          b.value = ""
          b.cursor = 0
          if (host.change((x) => addSteps(x, n, list), `${list.length} steps added.`)) step = task()?.steps.length ?? 0
          return true
        }
        if (field === "project" && !b.fresh && (key.name === "right" || key.name === "end") && b.cursor === b.value.length) {
          const known = complete(b.value, host.projects())
          if (known) b.value = known
          b.cursor = b.value.length
          return true
        }
        const room = field === "steps" ? wide - 5 : field === "comment" ? wide - 2 : field === "project" || field === "due" ? 1000 : wide
        if (typeIn(b, key, room)) return true
        if (key.name === "up" || key.name === "down") {
          const by = key.name === "up" ? -1 : 1
          if (field === "steps" && by < 0 && step > 0) focus("steps", step - 1)
          else if (field === "steps" && by > 0 && step < t.steps.length) focus("steps", step + 1)
          else neighbor(by)
          return true
        }
        return false
      }
      if (ch === "*") host.star(n)
      else if (ch === "p") host.plan(n)
      else if (field === "column") {
        const i = COLUMNS.indexOf(t.column)
        if (key.name === "left" || ch === "H") toColumn(COLUMNS[Math.max(0, i - 1)])
        else if (key.name === "right" || ch === "L") toColumn(COLUMNS[Math.min(COLUMNS.length - 1, i + 1)])
        else if (key.name === "up" || ch === "k") neighbor(-1)
        else if (key.name === "down" || ch === "j" || key.name === "enter") neighbor(1)
        else return false
      } else if (ch === "K" || (key.name === "up" && key.shift)) reorder(step, step - 1)
      else if (ch === "J" || (key.name === "down" && key.shift)) reorder(step, step + 1)
      else if (key.name === "up" || ch === "k") {
        if (step > 0) focus("steps", step - 1)
        else neighbor(-1)
      } else if (key.name === "down" || ch === "j") focus("steps", step + 1)
      else if (ch === "d") check(step)
      else if (key.name === "enter" || ch === "e") editPicked()
      else if (ch === "n") focus("steps", t.steps.length)
      else if (ch === "D" || key.name === "delete" || key.name === "backspace") drop(step)
      else return false
      return true
    },
  }
}
