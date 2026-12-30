// Planning a task from the board: the next free time on a day, and the small picker that starts
// there. The board opens it beside a card and saves what it's left on.
import { type Color, type Frame, type Key, type Rect, text, truncate, widthOf } from "tui"
import { addDays, dayName, hm, type Kind, type Row, shortDate, toMin, type Wall } from "./model.ts"
import { BOX_BG, boxAt, LAV, LEVER, NOWHERE, SEL_BG_DARK, SEL_MARK_DARK, TXT, within } from "./theme.ts"
import { dueWord } from "./tasks-edit.ts"
import { LAST } from "./week-move.ts"

/** Times start on quarter hours, and the keys move by one. */
const STEP = 15
/** A free slot is looked for up to here, and from here on a day that hasn't begun. */
const EVENING = 22 * 60
const MORNING = 9 * 60
/** How many days ahead a free slot is looked for. */
const AHEAD = 14
const WIDTH = 48
/** Its rows inside the border: the same number whatever it says, so it never jumps. */
const ROWS = 8
/** What a planned task can be, with the key for each: the same 1, 2, 3 as in a block's menu. */
const KINDS: { kind: Kind; label: string; ink: Color }[] = [{ kind: "lever", label: "Lever", ink: LEVER }, { kind: "habit", label: "Habit", ink: LAV }, { kind: "open", label: "Life", ink: TXT.primary }]

const quarterUp = (min: number): number => Math.ceil(min / STEP) * STEP
/** What takes time on a day: a skipped block isn't happening. */
const busy = (rows: Row[]): Row[] => rows.filter((r) => !r.skipped).sort((a, b) => toMin(a.start) - toMin(b.start))

/** The first start from `from` on, on a quarter hour, with `minutes` free before `until`; -1 when there's none. */
export function freeSlot(rows: Row[], from: number, minutes: number, until: number): number {
  let at = quarterUp(from)
  for (const r of busy(rows)) {
    if (toMin(r.end) <= at) continue
    if (toMin(r.start) >= at + minutes) break
    at = quarterUp(toMin(r.end))
  }
  return at + minutes <= until ? at : -1
}
/** The latest quarter hour `minutes` can start at and still end within the day. */
const latest = (minutes: number): number => Math.max(0, Math.floor((LAST - minutes) / STEP) * STEP)
/** Where the picker starts on a day someone chose: its first free slot, a late one if need be, else over something. */
export function slotOn(rows: Row[], ymd: string, now: Wall, minutes: number): number {
  const from = ymd === now.ymd ? now.min : MORNING
  const early = freeSlot(rows, from, minutes, EVENING)
  if (early >= 0) return early
  const late = freeSlot(rows, from, minutes, LAST)
  return late >= 0 ? late : Math.min(quarterUp(from), latest(minutes))
}
export interface Slot {
  day: string
  start: number
}
/** The next free slot: today from now, else the next day with room between 09:00 and 22:00. */
export function nextSlot(rowsOf: (ymd: string) => Row[], now: Wall, minutes: number): Slot {
  for (let k = 0; k <= AHEAD; k++) {
    const day = addDays(now.ymd, k)
    const start = freeSlot(rowsOf(day), k ? MORNING : now.min, minutes, EVENING)
    if (start >= 0) return { day, start }
  }
  const day = addDays(now.ymd, 1)
  return { day, start: slotOn(rowsOf(day), day, now, minutes) }
}
/** What's around a stretch of a day: the block before it, the one after, and those it would be over. */
export function around(rows: Row[], start: number, end: number): { before: Row | null; after: Row | null; over: Row[] } {
  const list = busy(rows)
  let before: Row | null = null
  for (const r of list) if (toMin(r.end) <= start && (before === null || toMin(r.end) >= toMin(before.end))) before = r
  return { before, after: list.find((r) => toMin(r.start) >= end) ?? null, over: list.filter((r) => toMin(r.start) < end && toMin(r.end) > start) }
}

/** What's being planned, as it stands. */
export interface Pick {
  n: number
  title: string
  kind: Kind
  day: string
  start: number
  minutes: number
}
export interface PickerHost {
  clock: () => Wall
  /** A day's blocks. */
  rows: (ymd: string) => Row[]
  /** When the task is on the plan already ("today 10:45-12:15"), or "". */
  planned: (n: number) => string
  /** Saves the block. False when it couldn't be, and then the picker stays. */
  save: (p: Pick) => boolean
}
export interface Picker {
  open: (n: number, title: string, kind: Kind, minutes: number) => void
  /** The task being planned, or 0. */
  shown: () => number
  close: () => void
  /** Draws it beside `card`, inside `r`. */
  draw: (frame: Frame, r: Rect, card: Rect) => void
  /** Every key, and every press of the mouse, while it's open. */
  keys: (key: Key) => boolean
  hints: () => [string, string][]
}

export function createPicker(host: PickerHost): Picker {
  let pick: Pick | null = null
  let box: Rect = NOWHERE
  /** Where each kind was drawn, for the mouse. */
  let kindsAt: Rect[] = []

  function toDay(p: Pick, by: number): void {
    const now = host.clock()
    const to = addDays(p.day, by)
    if (to < now.ymd) return
    p.day = to
    p.start = slotOn(host.rows(to), to, now, p.minutes)
  }
  function move(p: Pick, by: number): void {
    const to = p.start + by
    if (to >= 0 && to + p.minutes <= LAST) p.start = to
  }
  function stretch(p: Pick, by: number): void {
    const to = Math.max(STEP, p.minutes + by)
    // A block shorter than a step doesn't get longer by asking for less.
    if ((by < 0 && to > p.minutes) || p.start + to > LAST) return
    p.minutes = to
  }

  return {
    open: (n: number, title: string, kind: Kind, minutes: number): void => {
      const s = nextSlot(host.rows, host.clock(), minutes)
      pick = { n, title, kind, day: s.day, start: s.start, minutes }
    },
    shown: (): number => (pick ? pick.n : 0),
    close: (): void => {
      pick = null
    },
    draw: (frame: Frame, r: Rect, card: Rect): void => {
      const p = pick
      box = NOWHERE
      kindsAt = []
      if (!p) return
      const columns = Math.min(WIDTH, r.columns)
      const rows = Math.min(ROWS + 2, r.rows)
      if (columns < 20 || rows < 3) return
      // To the right of the card, else to its left, else over it.
      const right = card.x + card.columns + 1
      const left = card.x - columns - 1
      const x = right + columns <= r.x + r.columns ? right : left >= r.x ? left : r.x + r.columns - columns
      const y = Math.max(r.y, Math.min(card.y, r.y + r.rows - rows))
      box = { x, y, columns, rows }
      const at = boxAt(frame, box, truncate(`Plan ${p.title}`, columns - 6))
      const end = p.start + p.minutes
      const today = host.clock().ymd
      const near = around(host.rows(p.day), p.start, end)
      const line = (i: number, s: string, fg: Color): void => {
        if (i < at.rows) text(frame, at.x, at.y + i, truncate(s, at.columns), { fg, bg: BOX_BG })
      }
      const blockLine = (b: Row): string => `  ${b.start}-${b.end}  ${b.title}`
      const planned = host.planned(p.n)
      line(0, planned ? `Already planned: ${planned}` : "Not planned yet", planned ? LAV : TXT.faint)
      const word = dueWord(p.day, today)
      const date = `${dayName(p.day)} ${shortDate(p.day)}`
      line(1, `${p.day > today ? "‹" : " "} ${word === "today" || word === "tomorrow" ? `${word}, ${date}` : date} ›`, TXT.primary)
      line(3, near.before ? blockLine(near.before) : "  nothing before", near.before ? TXT.secondary : TXT.faint)
      if (at.rows > 4) {
        const slot = `▸ ${hm(p.start)}-${hm(end)}  ${p.minutes} min`
        text(frame, at.x, at.y + 4, " ".repeat(at.columns), { bg: SEL_BG_DARK })
        const x1 = text(frame, at.x, at.y + 4, slot, { fg: SEL_MARK_DARK, bg: SEL_BG_DARK, bold: true })
        const over = near.over.length ? `over ${near.over.map((b) => b.title).join(", ")}` : ""
        if (over) text(frame, x1 + 2, at.y + 4, truncate(over, Math.max(0, at.columns - widthOf(slot) - 2)), { fg: "#e0b060", bg: SEL_BG_DARK })
      }
      line(5, near.after ? blockLine(near.after) : "  nothing after", near.after ? TXT.secondary : TXT.faint)
      if (at.rows <= 7) return
      let kx = at.x + 1
      kindsAt = KINDS.map((k, i): Rect => {
        const on = k.kind === p.kind
        const label = ` ${i + 1} ${k.label} `
        const spot: Rect = { x: kx, y: at.y + 7, columns: label.length, rows: 1 }
        text(frame, kx, at.y + 7, label, on ? { fg: k.ink, bg: SEL_BG_DARK, bold: true } : { fg: TXT.secondary, bg: BOX_BG })
        kx += label.length + 1
        return spot
      })
    },
    keys: (key: Key): boolean => {
      const p = pick
      if (!p) return false
      const m = key.mouse
      if (m) {
        if (m.action !== "press") return false
        const on = kindsAt.findIndex((k) => within(k, m.x, m.y))
        if (on >= 0) p.kind = KINDS[on].kind
        else if (!within(box, m.x, m.y)) pick = null
        return true
      }
      const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
      if (key.name === "escape") pick = null
      else if (key.name === "enter") {
        if (host.save(p)) pick = null
      } else if (key.name === "left" || key.name === "right") toDay(p, key.name === "left" ? -1 : 1)
      else if (key.name === "up" || key.name === "down") move(p, key.name === "up" ? -STEP : STEP)
      else if (ch === "-") stretch(p, -STEP)
      else if (ch === "=" || ch === "+") stretch(p, STEP)
      else if (key.name === "tab") p.kind = KINDS[(KINDS.findIndex((k) => k.kind === p.kind) + 1) % KINDS.length].kind
      else if (/^[1-3]$/.test(ch)) p.kind = KINDS[Number(ch) - 1].kind
      return true
    },
    hints: (): [string, string][] => [["←→", "day"], ["↑↓", "earlier, later"], ["- =", "shorter, longer"], ["1-3", "lever, habit, life"], ["⏎", "plan it"], ["esc", "close"]],
  }
}
