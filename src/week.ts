// The week: seven days side by side on one hour axis, Monday first, with blocks that move between
// them. src/week-lay.ts places the blocks, src/week-move.ts saves the changes; this file draws and
// takes the keys and the mouse.
import { type Color, createDrag, createTransition, type DragSample, type Frame, type Key, type Rect, type StyleInput, text, truncate } from "tui"
import { dayScore } from "./compound.ts"
import { complete } from "./form.ts"
import type { Verdict } from "./happened.ts"
import { VIEW_FROM, ZOOMS } from "./day-lay.ts"
import { by } from "./log.ts"
import { addDays, blockKey, type Cal, type CalEvent, dayName, hm, type Kind, nameOf, type Row, shortDate, toMin, type Wall, weekday } from "./model.ts"
import { hintsFor } from "./keys.ts"
import type { Host, Hours, Part, PartMenu, Thing } from "./part.ts"
import { dotField, drawDots, makeDots } from "./pixels.ts"
import { type History, history, verdictsOf } from "./score.ts"
import { dirStamp, known, loadPlan, readStreaks, stamp } from "./store.ts"
import { BOX_BG, CUR_BG, DONE, isLight, LAV, LEVER, MISSED, NOWHERE, RAMP, RED, S, SEL_BG, SEL_BG_DARK, SEL_MARK_DARK, SEL_MARK_LIGHT, TXT, within, wrap } from "./theme.ts"
import { busy, placeDay, type Spot } from "./week-lay.ts"
import { addBlock, cantBe, copyBlock, dayWords, LAST, moveBlock, putBlock, toggleDone, toggleSkip } from "./week-move.ts"

export interface WeekHost extends Host {
  /** Every calendar event known, for days with no plan file (loadPlan takes them). */
  events: () => CalEvent[]
  /** Each calendar's dither ramp. Left out, every block is lavender. */
  ramps?: Map<Cal, number[]>
  /** Every day scored, if the dashboard has it already. Left out, the week works it out itself. */
  past?: () => History
  /** Asks the calendars for the week of a day, once. */
  fetch?: (ymd: string) => void
  /** Where the pointer is, or null while something is open over the week. */
  pointer?: () => { x: number; y: number } | null
}
export interface Week extends Part {
  /** Opens on the week of this day, with it selected. */
  show: (ymd: string) => void
  /** The selected block in one line, for the footer. */
  detail: (frame: Frame, r: Rect) => void
  /** The selected day and block, and where the block is drawn. */
  at: () => { day: string; key: string; rect: Rect }
  /** The screen row of the hours a place is on, or -1. */
  hourRow: (at: { x: number; y: number } | null) => number
}

/** The hours' column. */
const GUT = 6
/** The hours of a day that can be planned, 07:00-23:00: what "full" is measured against. */
const AWAKE = 16 * 60
/** A dragged block lands on quarter hours. */
const SNAP = 15
const DOUBLE_CLICK_MS = 450
/** The kinds a new block can be, by what they're called. Tab goes through them. */
const LANES: Kind[] = ["open", "lever", "habit"]
const LANE_NAMES: Record<Kind, string> = { open: "life", lever: "lever", habit: "habit", buffer: "buffer" }

/** One day of the week, as read. */
interface Day {
  ymd: string
  rows: Row[]
  verdicts: Verdict[]
  /** Minutes with something planned in them, and the same for its levers. */
  planned: number
  levers: number
  /** The day's score, 0 to 1, or -1 when it has none. */
  score: number
  /** Why its plan file couldn't be read, or "". */
  error: string
}
/** The keys act on this block of this day. */
interface Selected {
  day: string
  key: string
  /** Its start, to find it again when its key changed (a first save gives it an id) or it's gone. */
  start: number
  /** The time ←→ keep to, whatever the block they land on starts at. */
  min: number
}
/** A block picked up, its last row pulled, or an empty stretch marked out. Nothing is saved until it's let go. */
interface Drag {
  what: "move" | "end" | "new"
  key: string
  title: string
  day: string
  start: number
  end: number
  /** The grid row pressed; what counts is how far the pointer is from it, scrolled or not. */
  grab: number
  x: number
  y: number
  /** Whether ⌥ (or ⇧, where the terminal passes it on) is held: a copy lands, and the block stays. */
  held: boolean
  /** The same, by c. */
  copy: boolean
}
const copies = (d: Drag): boolean => d.what === "move" && (d.held || d.copy)
/** Where a drag would land. */
interface Landing {
  day: string
  start: number
  end: number
}
/** A new block being named, right where it will be. */
interface Naming {
  day: string
  start: number
  end: number
  text: string
  kind: Kind
  /** The kind was picked with Tab, so a known name doesn't change it. */
  picked: boolean
}
/** A cell range that does something when pressed: a block, or a word of the top line. */
interface Hit {
  x: number
  y: number
  columns: number
  rows: number
  day: string
  /** The block's key, "" for a day's header. */
  key: string
  /** The row that changes its end, or -1. */
  last: number
}
/** The grid as last drawn. */
interface Grid {
  rect: Rect
  scale: number
  top: number
  /** Each day's first cell, and one past the last. */
  xs: number[]
}

const mondayOf = (ymd: string): string => addDays(ymd, -weekday(ymd))
/** "4h40", "35m" */
const hours = (min: number): string => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? (min % 60 < 10 ? "0" : "") + (min % 60) : ""}`)
/** "Dec 7-13, 2026", or "Dec 28 - Jan 3, 2027" */
function weekWords(monday: string): string {
  const to = addDays(monday, 6)
  const [a, b] = [shortDate(monday), shortDate(to)]
  return `${a}${a.slice(0, 3) === b.slice(0, 3) ? `-${b.slice(4)}` : ` - ${b}`}, ${to.slice(0, 4)}`
}
/** "this week", "next week", "3 weeks ago" */
function weekAway(monday: string, today: string): string {
  let n = 0
  const here = mondayOf(today)
  for (let d = here; d < monday && n < 60; d = addDays(d, 7)) n++
  for (let d = here; d > monday && n > -60; d = addDays(d, -7)) n--
  return n === 0 ? "this week" : n === 1 ? "next week" : n === -1 ? "last week" : n > 0 ? `in ${n} weeks` : `${-n} weeks ago`
}
/** The block whose start is nearest a time, or -1. */
function nearest(rows: Row[], min: number): number {
  let best = -1
  rows.forEach((r, i) => {
    if (best < 0 || Math.abs(toMin(r.start) - min) < Math.abs(toMin(rows[best].start) - min)) best = i
  })
  return best
}

/** A week's days from the files, with what happened and each day's score. */
function readWeek(dir: string, monday: string, now: Wall, events: CalEvent[], given: History | null): Day[] {
  let past = given
  if (!past) {
    try {
      past = history(dir, readStreaks(dir), now, events)
    } catch {
      // A broken streaks.json: the plan page says so. The week still shows, scored on plans alone.
      past = history(dir, { levers: { days: [] }, habits: [] }, now, events)
    }
  }
  const out: Day[] = []
  for (let k = 0; k < 7; k++) {
    const ymd = addDays(monday, k)
    const { plan, error } = loadPlan(dir, ymd, events)
    const s = dayScore(past.streaks, ymd)
    const rows = plan.rows
    out.push({
      ymd,
      rows,
      verdicts: verdictsOf(past, dir, ymd, now, events),
      planned: busy(rows),
      levers: busy(rows.filter((r) => r.kind === "lever" && !r.skipped)),
      score: s.missed || ymd > now.ymd ? -1 : s.s,
      error: error ?? "",
    })
  }
  return out
}

/** A dithered fill over `full`, only where it's inside `clip`. The dots stay on the screen's own grid, so neighbors line up. */
function dither(frame: Frame, full: Rect, clip: Rect, ramp: number[], v: (u: number, w: number) => number): void {
  const x0 = Math.max(full.x, clip.x)
  const y0 = Math.max(full.y, clip.y)
  const r = { x: x0, y: y0, columns: Math.min(full.x + full.columns, clip.x + clip.columns) - x0, rows: Math.min(full.y + full.rows, clip.y + clip.rows) - y0 }
  if (r.columns <= 0 || r.rows <= 0) return
  const d = makeDots(r.columns, r.rows)
  dotField(d, ramp, (u, w) => v((r.x - full.x + u * r.columns) / full.columns, (r.y - full.y + w * r.rows) / full.rows), r.x, r.y)
  drawDots(frame, r, d)
}

/** A one-line meter: `parts` of the whole, each in its ramp, over a dim track. */
function meter(frame: Frame, r: Rect, clip: Rect, parts: { of: number; ramp: number[] }[]): void {
  let from = 0
  for (const p of parts) {
    const cells = Math.min(r.columns - from, p.of > 0 ? Math.max(1, Math.round(p.of * r.columns)) : 0)
    if (cells > 0) dither(frame, { x: r.x + from, y: r.y, columns: cells, rows: 1 }, clip, p.ramp, () => 0.8)
    from += Math.max(0, cells)
  }
  if (from < r.columns) dither(frame, { x: r.x + from, y: r.y, columns: r.columns - from, rows: 1 }, clip, RAMP.dim, () => 0.3)
}

const hexOf = (c: number): Color => `#${c.toString(16).padStart(6, "0")}`
/** A name over at most `most` lines of `room` cells; what doesn't fit ends in "…". */
function nameLines(title: string, room: number, most: number): string[] {
  if (room < 3) return []
  // A word that can't fit on a line of its own is cut like a one-line name, not in the middle.
  const lines = title.split(/\s+/).some((w) => w.length > room) ? [title] : wrap(title, room)
  if (lines.length <= most) return lines.map((l) => truncate(l, room))
  return [...lines.slice(0, most - 1), truncate(lines.slice(most - 1).join(" "), room)]
}

/** A block's verdict as one sign, like on the day. Nothing when nobody said. */
function signOf(v: Verdict | undefined): { sign: string; fg: Color } | null {
  if (!v || v.state === "ahead") return null
  if (v.state === "done") return { sign: v.how === "usual" ? "≈" : "✓", fg: DONE }
  if (v.state === "skipped") return { sign: "–", fg: TXT.faint }
  if (v.state === "missed") return { sign: "✗", fg: MISSED }
  return null
}

/** Levers stand out, life is white, and buffers are quiet. */
const inkOf = (r: Row): Color => (r.skipped ? TXT.faint : r.kind === "lever" ? LEVER : r.kind === "habit" ? LAV : r.kind === "open" ? TXT.primary : TXT.faint)
const DENSITY: Record<Kind, number> = { lever: 0.95, habit: 0.7, open: 0.55, buffer: 0.25 }

export function createWeek(host: WeekHost): Week {
  const dir = host.dataDir
  const st = {
    day: host.clock().ymd,
    sel: { day: "", key: "", start: 0, min: 0 } as Selected,
    /** Minutes a row, or null for the scale that fits 07:00-23:00. */
    zoom: null as number | null,
    /** The minute at the top of the grid. */
    top: VIEW_FROM,
    /** Set when a key moved the selection: the next draw scrolls to it. */
    reveal: false,
    drag: null as Drag | null,
    naming: null as Naming | null,
    grid: null as Grid | null,
    hits: [] as Hit[],
    /** The top line's words that are keys. */
    words: [] as { x: number; y: number; columns: number; press: string }[],
    lastClick: { spot: "", at: 0 },
    data: null as null | { key: string; events: CalEvent[]; days: Day[] },
  }
  const asked = new Set<string>()
  const slide = createTransition(0, { duration: 180 })

  /** The week's days, read again when a file, the calendar or the minute changes. */
  function days(): Day[] {
    const now = host.clock()
    const monday = mondayOf(st.day)
    const events = host.events()
    let key = `${monday}|${dirStamp(dir)}|${now.ymd}|${now.min}`
    for (let k = 0; k < 7; k++) key += `|${stamp(dir, addDays(monday, k))}`
    if (st.data && st.data.key === key && st.data.events === events) return st.data.days
    const got = readWeek(dir, monday, now, events, host.past ? host.past() : null)
    st.data = { key, events, days: got }
    return got
  }
  /** A day as last drawn, without looking at the files again: for what's read many times between draws. */
  const drawnDay = (ymd: string): Day | undefined => st.data?.days.find((d) => d.ymd === ymd)
  const dayAt = (ymd: string): Day | undefined => days().find((d) => d.ymd === ymd)
  /** The selected block's place in its day, or -1: by name, else the nearest in time if it was renamed or taken away. */
  function selectedIn(d: Day | undefined): number {
    if (!d || st.sel.day !== d.ymd || !st.sel.key) return -1
    const i = d.rows.findIndex((r) => blockKey(r) === st.sel.key)
    return i >= 0 ? i : nearest(d.rows, st.sel.start)
  }
  function focused(): Row | null {
    const d = dayAt(st.day)
    const i = selectedIn(d)
    return d && i >= 0 ? d.rows[i] : null
  }
  function select(ymd: string, row: Row | null) {
    const start = row ? toMin(row.start) : st.sel.min
    st.sel = { day: ymd, key: row ? blockKey(row) : "", start, min: start }
  }
  /** Another day: the block nearest the time you were at. The week slides over when the day isn't in this one. */
  function goDay(ymd: string) {
    const was = mondayOf(st.day)
    const monday = mondayOf(ymd)
    st.day = ymd
    if (monday !== was) {
      const width = st.grid ? st.grid.rect.columns : 0
      const by = Math.min(18, Math.floor(width / 5))
      if (by) {
        slide.set(monday > was ? by : -by)
        slide.to(0)
      }
      ask(monday)
    }
    const d = dayAt(ymd)
    const min = st.sel.min
    select(ymd, d && d.rows.length ? d.rows[nearest(d.rows, min)] : null)
    st.sel.min = min
    st.reveal = true
  }
  /** The calendars, once for each week looked at. */
  function ask(ymd: string) {
    const monday = mondayOf(ymd)
    if (asked.has(monday) || !host.fetch) return
    asked.add(monday)
    host.fetch(ymd)
  }

  // ---------- changes ----------
  const you = () => by("you")
  /** Runs a change that ends with a block selected. */
  function edit(run: () => { row: Row; day: string; what: string }): void {
    let done = null as { row: Row; day: string; what: string } | null
    const ok = host.change(() => {
      done = run()
      return done.what
    })
    const to = done as { row: Row; day: string; what: string } | null
    if (!ok || !to) return
    if (to.day !== st.day) goDay(to.day)
    select(to.day, to.row)
    st.reveal = true
  }
  function move(row: Row, from: string, to: Landing) {
    if (to.day === from && hm(to.start) === row.start && hm(to.end) === row.end) return
    edit((): { row: Row; day: string; what: string } => {
      const saved = moveBlock(dir, from, blockKey(row), to.day, to.start, to.end, host.events(), you())
      const kept = row.event !== undefined ? ` Your calendar still has it ${to.day === from ? "at" : `on ${dayWords(from)},`} ${row.start}.` : ""
      return { row: saved, day: to.day, what: `${row.title}: ${to.day === from ? "" : `${dayWords(to.day)}, `}${saved.start}-${saved.end}.${kept}` }
    })
  }
  /** Leaves the block where it is and puts another like it there. */
  function copy(row: Row, from: string, to: Landing) {
    if (to.day === from && hm(to.start) === row.start) return
    edit((): { row: Row; day: string; what: string } => {
      const saved = copyBlock(dir, from, blockKey(row), to.day, to.start, to.end, host.events(), you())
      return { row: saved, day: to.day, what: `Copied ${row.title} to ${dayWords(to.day)}, ${saved.start}-${saved.end}${row.card !== undefined ? ", for the same task" : ""}.` }
    })
  }
  /** , . - = and Shift+←→: the selected block by minutes, length, or days. */
  function nudge(shift: number, stretch: number, byDays: number) {
    const row = focused()
    if (!row) return
    const start = toMin(row.start) + shift
    const end = toMin(row.end) + shift + stretch
    if (stretch && end - start < 5) return
    move(row, st.day, { day: addDays(st.day, byDays), start, end })
  }
  function toggle(what: "done" | "skip") {
    const row = focused()
    const d = dayAt(st.day)
    if (!row || !d) return
    const v = d.verdicts[d.rows.indexOf(row)]
    const key = blockKey(row)
    host.change(() => (what === "done" ? toggleDone(dir, st.day, key, v, host.clock(), host.events(), you()) : toggleSkip(dir, st.day, key, host.events(), you())))
    keep(row)
  }
  /** The first save gives a block its permanent id: the selection follows it there. */
  function keep(row: Row) {
    const now = dayAt(st.day)?.rows.find((r) => r.start === row.start && r.title === row.title)
    if (now) select(st.day, now)
  }
  function remove() {
    const row = focused()
    if (!row) return
    host.change(() => {
      putBlock(dir, st.day, blockKey(row), null, host.events(), you())
      return `Removed ${row.title}${row.event !== undefined ? " from this day; your calendar still has it" : ""}. u brings it back.`
    })
  }

  // ---------- naming a new block ----------
  function startNaming(day: string, start: number, end: number) {
    st.day = day
    select(day, null)
    st.sel.min = start
    st.naming = { day, start, end, text: "", kind: "open", picked: false }
  }
  /** n: the next free half hour, after the selected block or after now. */
  function nameNew() {
    const d = dayAt(st.day)
    if (!d) return
    const now = host.clock()
    const row = focused()
    let from = row ? toMin(row.end) : st.day === now.ymd ? now.min : 9 * 60
    from = Math.ceil(from / SNAP) * SNAP
    for (const r of d.rows) if (toMin(r.start) < from + 30 && toMin(r.end) > from) from = Math.ceil(toMin(r.end) / SNAP) * SNAP
    from = Math.min(from, LAST + 1 - 2 * SNAP)
    startNaming(st.day, from, Math.min(LAST, from + 30))
    st.reveal = true
  }
  const names = (n: Naming) => known(dir, addDays(n.day, 1))
  function saveNaming() {
    const n = st.naming
    if (!n) return
    const title = n.text.trim()
    st.naming = null
    if (!title) return
    edit((): { row: Row; day: string; what: string } => {
      const row = addBlock(dir, n.day, title, n.kind, n.start, n.end, host.events(), you())
      return { row, day: n.day, what: `Added ${title}, ${n.day === host.clock().ymd ? "" : `${dayWords(n.day)}, `}${row.start}-${row.end}.` }
    })
  }
  function typeName(n: Naming, key: Key): void {
    const whole = complete(n.text, [...names(n).values()].map((k) => k.title))
    if (key.name === "escape") st.naming = null
    else if (key.name === "enter") saveNaming()
    else if (key.name === "tab") {
      n.kind = LANES[(LANES.indexOf(n.kind) + 1) % LANES.length]
      n.picked = true
    } else if (key.name === "backspace") n.text = key.alt || key.ctrl ? "" : n.text.slice(0, -1)
    else if (key.name === "right" && whole) n.text = whole
    else if (key.name === "char" && key.ctrl) {
      if (key.text === "u") n.text = ""
    } else if (key.name === "char" || key.name === "paste") n.text += (key.text ?? "").replace(/[\r\n]+/g, " ")
    // A name you've had before gets the kind it had.
    const before = n.picked ? undefined : names(n).get(nameOf(n.text))
    if (before && n.text.trim()) n.kind = before.kind
  }

  // ---------- dragging ----------
  let held: Drag | null = null
  const gridRow = (g: Grid, y: number): number => Math.floor(g.top / g.scale) + Math.max(0, Math.min(g.rect.rows - 1, y - g.rect.y))
  function columnAt(g: Grid, x: number): number {
    for (let k = 6; k > 0; k--) if (x >= g.xs[k]) return k
    return 0
  }
  /** The time a double-click on a grid row starts a block at, and what the hours column shows there. */
  const timeAt = (g: Grid, row: number): number => Math.min(LAST + 1 - 2 * SNAP, Math.floor((row * g.scale) / SNAP) * SNAP)
  /** The screen row of the hours the pointer is on, from the times to the last day, or -1. */
  function hourRow(at: { x: number; y: number } | null): number {
    const g = st.grid
    return at && g && at.x >= g.rect.x - GUT && at.x < g.rect.x + g.rect.columns && at.y >= g.rect.y && at.y < g.rect.y + g.rect.rows && gridRow(g, at.y) * g.scale <= LAST ? at.y : -1
  }
  /** Where a drag would land now. A block keeps its length, even past midnight: then letting go says why it can't. */
  function landing(d: Drag): Landing {
    const g = st.grid
    if (!g) return { day: d.day, start: d.start, end: d.end }
    const row = gridRow(g, d.y)
    const moved = (row - d.grab) * g.scale
    const snap = (m: number) => Math.round(m / SNAP) * SNAP
    if (d.what === "new") {
      const start = Math.min(LAST + 1 - SNAP, Math.floor((Math.min(row, d.grab) * g.scale) / SNAP) * SNAP)
      return { day: d.day, start, end: Math.min(LAST, Math.max(start + SNAP, Math.ceil(((Math.max(row, d.grab) + 1) * g.scale) / SNAP) * SNAP)) }
    }
    if (d.what === "end") return { day: d.day, start: d.start, end: moved ? Math.max(d.start + 5, Math.min(LAST, snap(d.end + moved))) : d.end }
    const start = moved ? Math.max(0, snap(d.start + moved)) : d.start
    return { day: addDays(mondayOf(st.day), columnAt(g, d.x)), start, end: start + d.end - d.start }
  }
  const drag = createDrag({
    threshold: 1,
    cancelOnEscape: true,
    onStart: () => {
      st.drag = held
      st.lastClick = { spot: "", at: 0 }
    },
    onMove: (s: DragSample) => {
      const g = st.grid
      if (!st.drag || !g) return
      st.drag.x = s.x
      st.drag.y = s.y
      st.drag.held = s.key.alt || s.key.shift
      // At the edge the hours scroll along.
      if (s.y < g.rect.y) scroll(-1)
      else if (s.y >= g.rect.y + g.rect.rows) scroll(1)
    },
    onEnd: (_s: DragSample, canceled: boolean) => {
      const d = st.drag
      st.drag = null
      if (d && !canceled) drop(d)
    },
  })
  function drop(d: Drag) {
    const to = landing(d)
    if (d.what === "new") return startNaming(d.day, to.start, to.end)
    const row = dayAt(d.day)?.rows.find((r) => blockKey(r) === d.key)
    if (row && copies(d)) copy(row, d.day, to)
    else if (row) move(row, d.day, to)
    else host.say("Nothing changed: that block changed meanwhile; try again")
  }

  // ---------- scrolling ----------
  function scroll(rows: number) {
    const g = st.grid
    if (g) st.top = Math.max(0, Math.min(g.top + rows * g.scale, 24 * 60 - g.rect.rows * g.scale))
  }
  /** Closer (1) or further (-1), keeping the time at screen row `y` where it is. */
  function zoom(way: number, y: number) {
    const g = st.grid
    const to = g ? ZOOMS[ZOOMS.indexOf(g.scale) - way] : undefined
    if (!g || to === undefined) return
    const row = Math.max(0, Math.min(g.rect.rows - 1, y - g.rect.y))
    st.zoom = to
    st.top = Math.max(0, g.top + row * (g.scale - to))
  }

  // ---------- drawing ----------
  /** The week in one line, with the keys that change it on the right. */
  function summary(frame: Frame, r: Rect, list: Day[], now: Wall) {
    const monday = list[0].ymd
    let x = text(frame, r.x, r.y, weekWords(monday), S.title, r)
    x = text(frame, x + 2, r.y, weekAway(monday, now.ymd), S.faint, r)
    // Hours of levers, not how many: a long one that's done says more than a short one.
    let done = 0
    let all = 0
    let full = 0
    for (const d of list) {
      all += d.levers
      full += Math.min(AWAKE, d.planned)
      done += busy(d.rows.filter((row, i) => row.kind === "lever" && d.verdicts[i]?.state === "done"))
    }
    const nav = "‹ earlier   today   later ›"
    const right = r.x + r.columns - nav.length
    const clip = { x: r.x, y: r.y, columns: r.columns - nav.length - 2, rows: 1 }
    const bar = r.columns < 116 ? 0 : Math.min(16, Math.floor((r.columns - 92) / 4))
    x = text(frame, x + 4, r.y, "levers ", S.faint, clip)
    x = text(frame, x, r.y, all ? hours(done) : "none", { fg: LEVER, bold: true }, clip)
    if (all) x = text(frame, x, r.y, ` of ${hours(all)} done`, S.secondary, clip)
    if (bar && all) {
      meter(frame, { x: x + 1, y: r.y, columns: bar, rows: 1 }, clip, [{ of: done / all, ramp: RAMP.lever }])
      x += bar + 1
    }
    const part = full / (7 * AWAKE)
    x = text(frame, x + 4, r.y, `${Math.round(part * 100)}%`, S.score, clip)
    x = text(frame, x, r.y, " full", S.faint, clip)
    if (bar) meter(frame, { x: x + 1, y: r.y, columns: bar, rows: 1 }, clip, [{ of: part, ramp: RAMP.lav }])
    text(frame, right, r.y, nav, S.faint)
    text(frame, right + 12, r.y, "today", monday === mondayOf(now.ymd) ? S.faint : S.score)
    st.words = [{ x: right, y: r.y, columns: 9, press: "[" }, { x: right + 12, y: r.y, columns: 5, press: "t" }, { x: right + 20, y: r.y, columns: 7, press: "]" }]
  }
  /** Weekday and date, the score, and under them the hours planned: levers first, then the rest. */
  function dayHead(frame: Frame, at: Rect, clip: Rect, d: Day, now: Wall, landingHere: boolean, selBg: Color) {
    const today = d.ymd === now.ymd
    const on = d.ymd === st.day
    const bg = landingHere || (on && !st.drag) ? selBg : undefined
    if (bg) text(frame, at.x, at.y, " ".repeat(at.columns), { bg }, clip)
    const name = `${dayName(d.ymd)} ${Number(d.ymd.slice(8))}`
    let x = text(frame, at.x + 1, at.y, name, { fg: today ? RED : on ? TXT.primary : TXT.secondary, bg, bold: today || on }, clip)
    if (today && at.columns >= 19) x = text(frame, x + 1, at.y, "today", { fg: TXT.secondary, bg }, clip)
    const pct = d.score >= 0 ? `${Math.round(d.score * 100)}%` : ""
    if (pct && x + 1 + pct.length < at.x + at.columns) text(frame, at.x + at.columns - 1 - pct.length, at.y, pct, { fg: d.score >= 0.67 ? DONE : LAV, bg, bold: true }, clip)
    if (at.rows > 1) {
      const long = d.planned ? hours(d.planned) : "free"
      const w = at.columns - 2 - long.length - 1
      text(frame, at.x + at.columns - 1 - long.length, at.y + 1, long, S.faint, clip)
      const lever = Math.min(1, d.levers / AWAKE)
      if (w > 1) meter(frame, { x: at.x + 1, y: at.y + 1, columns: w, rows: 1 }, clip, [{ of: lever, ramp: RAMP.lever }, { of: Math.min(1 - lever, (d.planned - d.levers) / AWAKE), ramp: RAMP.lav }])
    }
    st.hits.push({ x: at.x, y: at.y, columns: at.columns, rows: at.rows, day: d.ymd, key: "", last: -1 })
  }

  /** One block: a colored edge, its name on as many rows as it needs and has, and the calendar's texture under it. */
  function block(frame: Frame, s: Spot, at: Rect, clip: Rect, row: Row, v: Verdict | undefined, look: { current: boolean; past: boolean; selected: boolean; away: boolean; selBg: Color; selMark: Color }, solid: Set<number>) {
    const ramp = look.away ? RAMP.dim : look.current ? RAMP.red : row.kind === "lever" ? RAMP.lever : ((row.cal !== undefined ? host.ramps?.get(row.cal) : undefined) ?? RAMP.block)
    const sign = signOf(v)
    const solidAt = (x: number, y: number, n: number) => {
      for (let k = 0; k < n; k++) solid.add(y * 4096 + x + k)
    }
    if (s.mark) {
      const fg = sign ? sign.fg : inkOf(row)
      text(frame, at.x, at.y, sign ? sign.sign : row.kind === "buffer" ? "·" : "•", look.selected ? { fg: look.selMark, bg: look.selBg, bold: true } : { fg, bold: true }, clip)
      solidAt(at.x, at.y, 1)
      return
    }
    const ink = look.away ? TXT.faint : look.selected || look.current ? TXT.primary : inkOf(row)
    const bg = look.selected && !look.away ? look.selBg : look.current ? CUR_BG : undefined
    const edgeInk = look.selected ? look.selMark : hexOf(ramp[ramp.length - (row.kind === "open" ? 2 : 1)])
    // Scrolled past its start, the name stays with the part that's still in view.
    const head = Math.min(at.rows - 1, Math.max(0, clip.y - at.y))
    for (let y = 0; y < at.rows; y++) text(frame, at.x, at.y + y, " ".repeat(at.columns), y === head && bg ? { bg } : 0, clip)
    const signed = sign && at.columns >= 5 ? 2 : 0
    const room = Math.max(0, at.columns - 1 - signed)
    // The name takes a second and third row when it needs them, but leaves one for the texture and the edge to pull.
    const show = nameLines(row.title, room, Math.max(1, Math.min(at.rows - 1 - head, 3)))
    if (at.columns > 1 && at.rows > 1) {
      const dense = DENSITY[row.kind] * (look.current ? 1.4 : look.past ? 0.7 : 1)
      dither(frame, { x: at.x + 1, y: at.y + 1, columns: at.columns - 1, rows: at.rows - 1 }, clip, ramp, (u, w) => Math.min(0.95, dense * (1 - 0.85 * u) ** 1.3 * (1 - 0.25 * w)))
    }
    for (let y = 0; y < at.rows; y++) {
      const edge = look.selected ? "┃" : at.rows > 1 && y === at.rows - 1 ? "╵" : "│"
      text(frame, at.x, at.y + y, edge, { fg: edgeInk, bg: y === head ? bg : undefined, bold: look.selected || row.kind === "lever" }, clip)
      solidAt(at.x, at.y + y, 1)
    }
    const style: StyleInput = { fg: ink, bg, bold: look.selected || look.current || (row.kind === "lever" && !look.past) }
    show.forEach((line, k) => {
      const y = at.y + head + k
      // The first row is the name's alone; on the others the texture goes on beside it.
      if (k) text(frame, at.x + 1, y, `${line} `.slice(0, at.columns - 1), { fg: ink }, clip)
      else text(frame, at.x + 1, y, line.padEnd(at.columns - 1), style, clip)
      solidAt(at.x, y, k ? line.length + 2 : at.columns)
    })
    if (signed && sign) text(frame, at.x + at.columns - 1, at.y + head, sign.sign, { fg: sign.fg, bg, bold: true }, clip)
  }

  /** The outline of a block that isn't saved yet: where a drag would land, or the one being named. */
  function ghost(frame: Frame, g: Grid, to: Landing, words: string[], late: boolean, tall: number) {
    const k = weekday(to.day)
    if (mondayOf(to.day) !== mondayOf(st.day)) return
    const x = g.xs[k]
    const w = g.xs[k + 1] - x - 1
    const first = Math.floor(to.start / g.scale) - Math.floor(g.top / g.scale)
    const last = Math.max(first + tall - 1, Math.ceil(to.end / g.scale) - 1 - Math.floor(g.top / g.scale))
    const fg = late ? RED : LAV
    for (let y = first; y <= last; y++) {
      text(frame, x, g.rect.y + y, " ".repeat(w), { bg: SEL_BG_DARK }, g.rect)
      text(frame, x, g.rect.y + y, "┃", { fg, bg: SEL_BG_DARK, bold: true }, g.rect)
      const line = words[y - first]
      if (line) text(frame, x + 1, g.rect.y + y, truncate(line, w - 1), { fg: y === first ? SEL_MARK_DARK : late ? RED : "#c9ceff", bg: SEL_BG_DARK, bold: y === first }, g.rect)
    }
  }
  function drawNaming(frame: Frame, g: Grid, n: Naming) {
    const k = weekday(n.day)
    const x = g.xs[k]
    const w = g.xs[k + 1] - x - 1
    const span = `${hm(n.start)}-${hm(n.end)} ${LANE_NAMES[n.kind]}`
    // Two rows at least, however short the block: the name, and what Tab changes.
    ghost(frame, g, { day: n.day, start: n.start, end: n.end }, ["", span.length < w ? span : `${hm(n.start)} ${LANE_NAMES[n.kind]}`], false, 2)
    const y = g.rect.y + Math.floor(n.start / g.scale) - Math.floor(g.top / g.scale)
    const shown = n.text.length > w - 3 ? "…" + n.text.slice(-(w - 4)) : n.text
    let at = text(frame, x + 1, y, shown, { fg: SEL_MARK_DARK, bg: SEL_BG_DARK, bold: true }, g.rect)
    at = text(frame, at, y, "▏", { fg: SEL_MARK_DARK, bg: SEL_BG_DARK }, g.rect)
    const whole = complete(n.text, [...names(n).values()].map((v) => v.title))
    const hint = whole ? whole.slice(n.text.length) : n.text ? "" : "name it"
    text(frame, at, y, truncate(hint, Math.max(0, x + w - at)), { fg: TXT.secondary, bg: SEL_BG_DARK }, g.rect)
  }

  function draw(frame: Frame, r: Rect) {
    st.hits = []
    st.words = []
    st.grid = null
    if (r.columns < 60 || r.rows < 7) {
      if (r.columns > 0 && r.rows > 0) text(frame, r.x, r.y, truncate("The week needs a bigger window.", r.columns), S.secondary)
      return
    }
    const now = host.clock()
    const list = days()
    const light = isLight(frame.background)
    const selBg = light ? SEL_BG : SEL_BG_DARK
    const selMark = light ? SEL_MARK_LIGHT : SEL_MARK_DARK
    const airy = r.rows >= 28 ? 1 : 0
    const bars = r.rows >= 14 ? 2 : 1
    summary(frame, { x: r.x, y: r.y, columns: r.columns, rows: 1 }, list, now)
    const headY = r.y + 1 + airy
    const gridY = headY + bars
    const rect = { x: r.x, y: gridY, columns: r.columns, rows: r.y + r.rows - gridY }

    // The scale is the finest that shows 07:00-23:00; zooming by hand sets another.
    const scale = st.zoom ?? ZOOMS.filter((s) => s >= 10).find((s) => AWAKE / s <= rect.rows) ?? 60
    const rows = Math.ceil((24 * 60) / scale)
    if (st.reveal) {
      st.reveal = false
      const f = focused()
      const span = st.naming ? { start: st.naming.start, end: st.naming.end } : f ? { start: toMin(f.start), end: toMin(f.end) } : null
      if (span && (span.start < st.top || span.end > st.top + rect.rows * scale)) st.top = span.start < st.top ? span.start - scale : Math.min(span.start, span.end + scale - rect.rows * scale)
    }
    const topRow = Math.max(0, Math.min(Math.floor(st.top / scale), rows - rect.rows))
    const room = r.columns - GUT + 1
    const xs: number[] = []
    for (let k = 0; k <= 7; k++) xs.push(r.x + GUT + Math.floor((k * room) / 7))
    const g: Grid = { rect: { x: r.x + GUT, y: rect.y, columns: r.columns - GUT, rows: rect.rows }, scale, top: topRow * scale, xs }
    st.grid = g
    const dx = Math.round(slide.update(frame))
    const yOf = (row: number) => rect.y + row - topRow
    const to = st.drag ? landing(st.drag) : null

    // The hours. At an hour a row a rule on each would be all rules, so then it's every third.
    const every = scale >= 60 ? 180 : 60
    const todayAt = list.findIndex((d) => d.ymd === now.ymd)
    const nowY = todayAt >= 0 ? yOf(Math.floor(now.min / scale)) : -1
    for (let m = 0; m < 24 * 60; m += 60) {
      const y = yOf(m / scale)
      if (y < rect.y || y >= rect.y + rect.rows) continue
      if (y !== nowY) text(frame, r.x, y, hm(m), S.faint)
      if (m % every === 0) text(frame, g.rect.x, y, "┄".repeat(g.rect.columns), S.hourRule)
    }

    const headClip = { x: g.rect.x, y: headY, columns: g.rect.columns, rows: bars }
    list.forEach((d, k) => {
      const x = xs[k] + dx
      const w = xs[k + 1] - xs[k] - 1
      const isToday = k === todayAt
      dayHead(frame, { x, y: headY, columns: w, rows: bars }, headClip, d, now, to !== null && to.day === d.ymd, selBg)
      // Today has an edge on both sides; between other days the gap is enough, with a faint line.
      for (let y = rect.y; y < rect.y + rect.rows; y++) if (k > 0) text(frame, x - 1, y, "│", isToday || k - 1 === todayAt ? { fg: "#4a4878" } : { fg: "#1d1c30" }, g.rect)
      if (d.error) text(frame, x, rect.y, truncate(d.error, w), S.warn, g.rect)
      const solid = new Set<number>()
      const sel = st.day === d.ymd ? selectedIn(d) : -1
      let above = 0
      let below = 0
      const spots = placeDay(d.rows, scale, w)
      // The selected one last, so it's never under another.
      for (const s of sel >= 0 ? [...spots.filter((o) => o.i !== sel), spots[sel]] : spots) {
        const row = d.rows[s.i]
        const at = { x: x + s.x, y: yOf(s.y0), columns: s.w, rows: s.y1 - s.y0 + 1 }
        if (at.y + at.rows <= rect.y) above++
        else if (at.y >= rect.y + rect.rows) below++
        else {
          const current = isToday && toMin(row.start) <= now.min && toMin(row.end) > now.min
          const past = d.ymd < now.ymd || (isToday && toMin(row.end) <= now.min)
          const away = st.drag !== null && !copies(st.drag) && st.drag.day === d.ymd && st.drag.key === blockKey(row)
          // One cell of air on the right, where there's room for it.
          const body = { x: at.x, y: at.y, columns: s.w >= 9 && s.x + s.w < w ? s.w - 1 : s.w, rows: at.rows }
          block(frame, s, body, g.rect, row, d.verdicts[s.i], { current, past, selected: s.i === sel && !st.drag, away, selBg, selMark }, solid)
          st.hits.push({ x: at.x, y: at.y, columns: s.w, rows: at.rows, day: d.ymd, key: blockKey(row), last: at.rows > 1 ? at.y + at.rows - 1 : -1 })
        }
      }
      // How many are out of view that way.
      const more = (n: number, arrow: string, y: number) => {
        const label = ` ${arrow}${n}`
        if (n) text(frame, x + w - label.length, y, label, S.key, g.rect)
      }
      more(above, "↑", rect.y)
      more(below, "↓", rect.y + rect.rows - 1)
      if (isToday && nowY >= rect.y && nowY < rect.y + rect.rows) for (let c = 0; c < w; c++) if (!solid.has(nowY * 4096 + x + c)) text(frame, x + c, nowY, "─", { fg: RED, bold: true }, g.rect)
    })
    if (nowY >= rect.y && nowY < rect.y + rect.rows) text(frame, r.x, nowY, hm(now.min), S.nowLabel)
    // Over the hours: the time under the pointer; during a drag, the times it would land on.
    const write = (y: number, min: number): void => {
      if (y >= rect.y && y < rect.y + rect.rows && min <= LAST) text(frame, r.x, y, hm(min), { fg: selMark, bold: true })
    }
    if (to) {
      write(yOf(Math.floor(to.end / scale)), to.end)
      write(yOf(Math.floor(to.start / scale)), to.start)
    } else if (!st.naming) {
      const y = hourRow(host.pointer ? host.pointer() : null)
      if (y >= 0) write(y, timeAt(g, gridRow(g, y)))
    }
    if (list.every((d) => !d.rows.length && !d.error) && !st.naming && !st.drag) {
      const say = " Nothing planned this week. Drag over a day, or press n, to add a block. "
      text(frame, g.rect.x + Math.max(0, Math.floor((g.rect.columns - say.length) / 2)) + dx, rect.y + Math.floor(rect.rows / 3), say, S.secondary, g.rect)
    }
    if (st.drag && to) {
      const late = to.end > LAST
      const title = `${copies(st.drag) ? "+ " : ""}${st.drag.title || "New block"}`
      const span = late ? "past midnight" : `${hm(to.start)}-${hm(to.end)}`
      const one = Math.ceil(to.end / scale) - Math.floor(to.start / scale) < 2
      ghost(frame, g, to, one ? [late ? span : `${hm(to.start)} ${title}`] : [span, title], late, 1)
    }
    if (st.naming) drawNaming(frame, g, st.naming)
  }

  function detail(frame: Frame, r: Rect) {
    const d = days().find((x) => x.ymd === st.day)
    const i = selectedIn(d)
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    let x = text(frame, r.x + 1, r.y, dayWords(st.day), S.faint, clip)
    if (!d || i < 0) return void text(frame, x + 2, r.y, d && d.error ? d.error : d && d.rows.length ? `${d.rows.length} blocks, ${hours(d.planned)} planned` : "Nothing planned. Press n to add a block.", d && d.error ? S.warn : S.secondary, clip)
    const row = d.rows[i]
    x = text(frame, x + 2, r.y, row.title, row.kind === "lever" ? S.leverText : S.title, clip)
    x = text(frame, x + 2, r.y, `${row.start}-${row.end}`, S.secondary, clip)
    if (row.cal !== undefined) x = text(frame, x + 2, r.y, row.cal, S.secondary, clip)
    if (row.lever !== undefined) x = text(frame, x + 2, r.y, `Lever: ${row.lever}`, S.leverText, clip)
    const m = signOf(d.verdicts[i])
    const state = d.verdicts[i]?.state
    if (m) x = text(frame, x + 2, r.y, `${m.sign} ${state === "done" ? "done" : state === "missed" ? "not done" : "skipped"}`, { fg: m.fg }, clip)
    if (row.why !== undefined) text(frame, x + 2, r.y, `“${row.why}”`, S.primary, clip)
  }

  // ---------- keys and the mouse ----------
  function mouse(key: Key, frame: Frame): boolean {
    const m = key.mouse
    const g = st.grid
    if (!m || !g) return false
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      const up = m.action === "scroll-up"
      if (st.naming || m.y < g.rect.y || m.y >= g.rect.y + g.rect.rows) return false
      if (key.ctrl || m.x < g.rect.x) zoom(up ? 1 : -1, m.y)
      else scroll(up ? -3 : 3)
      return true
    }
    if (m.action !== "press" || m.button !== "left") return false
    // A click anywhere else keeps the name that was typed; an empty one is dropped.
    if (st.naming) {
      saveNaming()
      return true
    }
    const word = st.words.find((w) => m.y === w.y && m.x >= w.x && m.x < w.x + w.columns)
    if (word) return act(word.press, "")
    // The last one drawn is on top.
    const hit = st.hits.filter((h) => m.x >= h.x && m.x < h.x + h.columns && m.y >= h.y && m.y < h.y + h.rows).pop()
    if (hit && !hit.key) {
      host.goBlock(hit.day, "")
      return true
    }
    if (!hit && !within(g.rect, m.x, m.y)) return false
    const day = hit ? hit.day : addDays(mondayOf(st.day), columnAt(g, m.x))
    const spot = hit ? `${day} ${hit.key}` : `${m.x},${m.y}`
    const again = st.lastClick.spot === spot && Date.now() - st.lastClick.at < DOUBLE_CLICK_MS
    st.lastClick = again ? { spot: "", at: 0 } : { spot, at: Date.now() }
    // The hours stay where they are under the pointer.
    st.top = g.top
    const row = hit ? (dayAt(day)?.rows.find((r) => blockKey(r) === hit.key) ?? null) : null
    st.day = day
    select(day, row)
    const at = gridRow(g, m.y)
    if (!row) st.sel.min = at * g.scale
    if (again && row) {
      host.goBlock(day, blockKey(row))
      return true
    }
    if (again) {
      const start = timeAt(g, at)
      startNaming(day, start, Math.min(LAST, start + 60))
      return true
    }
    held = row
      ? { what: hit && hit.last === m.y && !key.alt && !key.shift ? "end" : "move", key: blockKey(row), title: row.title, day, start: toMin(row.start), end: toMin(row.end), grab: at, x: m.x, y: m.y, held: false, copy: false }
      : { what: "new", key: "", title: "", day, start: 0, end: 0, grab: at, x: m.x, y: m.y, held: false, copy: false }
    drag.mouse(key, frame)
    return true
  }
  /** One key by its letter or its name: the words on screen press these too. */
  function act(ch: string, name: string): boolean {
    const d = dayAt(st.day)
    const i = selectedIn(d)
    if (name === "left" || name === "right") goDay(addDays(st.day, name === "left" ? -1 : 1))
    else if (name === "up" || ch === "k" || name === "down" || ch === "j") {
      if (!d || !d.rows.length) return true
      const to = i < 0 ? nearest(d.rows, st.sel.min) : Math.max(0, Math.min(d.rows.length - 1, i + (name === "up" || ch === "k" ? -1 : 1)))
      select(st.day, d.rows[to])
      st.reveal = true
    } else if (ch === "[") goDay(addDays(st.day, -7))
    else if (ch === "]") goDay(addDays(st.day, 7))
    else if (name === "pageup" || name === "pagedown") scroll((name === "pageup" ? -1 : 1) * Math.max(1, (st.grid?.rect.rows ?? 10) - 2))
    else if (ch === "t") goDay(host.clock().ymd)
    else if (name === "enter") host.goBlock(st.day, d && i >= 0 ? blockKey(d.rows[i]) : "")
    else if (ch === "e") host.editBlock(st.day, d && i >= 0 ? blockKey(d.rows[i]) : "")
    else if (ch === "n") nameNew()
    else if (ch === "c") {
      const row = focused()
      if (row) copy(row, st.day, { day: addDays(st.day, 1), start: toMin(row.start), end: toMin(row.end) })
    } else if (ch === "d") toggle("done")
    else if (ch === "x") toggle("skip")
    else if (ch === "D" || name === "delete" || name === "backspace") remove()
    else if (ch === ",") nudge(-SNAP, 0, 0)
    else if (ch === ".") nudge(SNAP, 0, 0)
    else if (ch === "-") nudge(0, -SNAP, 0)
    else if (ch === "=" || ch === "+") nudge(0, SNAP, 0)
    else if (ch === "z" || ch === "Z") {
      const hit = st.hits.find((h) => h.day === st.day && h.key !== "" && h.key === st.sel.key)
      zoom(ch === "z" ? 1 : -1, hit ? hit.y : st.grid ? st.grid.rect.y : 0)
    } else if (ch === "0") {
      st.zoom = null
      st.top = VIEW_FROM
    } else if (name === "escape") host.close()
    else return false
    return true
  }
  function keys(key: Key, frame: Frame): boolean {
    if (key.name === "mouse") return mouse(key, frame)
    // Esc puts a dragged block back; c makes it a copy; other keys wait until it's let go.
    if (st.drag) {
      if (key.name === "char" && key.text === "c") st.drag.copy = !st.drag.copy
      return true
    }
    if (st.naming) {
      typeName(st.naming, key)
      return true
    }
    if (key.shift && (key.name === "left" || key.name === "right")) {
      nudge(0, 0, key.name === "left" ? -1 : 1)
      return true
    }
    return act(key.name === "char" && !key.ctrl && !key.alt ? key.text : "", key.name === "char" ? "" : key.name)
  }

  function things(): Thing[] {
    const g = st.grid
    if (!g) return []
    const out: Thing[] = []
    for (const h of st.hits) {
      const d = drawnDay(h.day)
      const row = h.key ? d?.rows.find((r) => blockKey(r) === h.key) : undefined
      if (!h.key) out.push({ x: h.x, y: h.y, columns: h.columns, rows: h.rows, kind: "day", ref: h.day, text: `${dayWords(h.day)}, ${d && d.rows.length ? `${d.rows.length} blocks, ${hours(d.planned)} planned` : "nothing planned"}` })
      if (!row) continue
      const y = Math.max(h.y, g.rect.y)
      out.push({ x: h.x, y, columns: h.columns, rows: Math.min(h.y + h.rows, g.rect.y + g.rect.rows) - y, kind: "block", ref: blockKey(row), text: `${dayWords(h.day)} ${row.start}-${row.end} ${row.title}` })
    }
    return out
  }

  /** Where the selected block is on screen. */
  function where(): Rect {
    const h = st.hits.find((x) => x.day === st.day && x.key !== "" && x.key === st.sel.key)
    return h ? { x: h.x, y: h.y, columns: h.columns, rows: h.rows } : NOWHERE
  }
  function verdictOf(row: Row): Verdict | undefined {
    const d = dayAt(st.day)
    return d ? d.verdicts[d.rows.indexOf(row)] : undefined
  }

  function hints(): [string, string][] {
    if (st.naming) return [["⏎", "add it"], ["tab", `kind: ${LANE_NAMES[st.naming.kind]}`], ["→", "take the suggestion"], ["esc", "drop it"]]
    if (st.drag) {
      const to = landing(st.drag)
      const where = `${copies(st.drag) ? "copy " : ""}${st.drag.title || "New block"}: ${dayWords(to.day)}, ${cantBe(to.start, to.end) ? "past midnight, so it can't go here" : `${hm(to.start)}-${hm(to.end)}`}`
      const more: [string, string][] = st.drag.what === "move" ? [["c", copies(st.drag) ? "move it instead" : "copy it (or hold ⌥)"]] : []
      return [["let go", where], ...more, ["esc", st.drag.what === "new" ? "never mind" : "leave it as it was"]]
    }
    return [...hintsFor("↑↓"), ["←→", "day"], ...hintsFor("[ ]", "⇧+arrows", "space", "tab", "i", "⏎", "n", "e", "c", "d", "x", "D", "u", "t", "z", "esc", "?")]
  }

  return {
    show: (ymd: string) => {
      const now = host.clock()
      st.day = ymd
      st.naming = null
      slide.set(0)
      ask(ymd)
      const d = dayAt(ymd)
      const min = ymd === now.ymd ? now.min : 9 * 60
      // What's on now, else the nearest.
      const on = d ? d.rows.findIndex((r) => ymd === now.ymd && toMin(r.start) <= min && toMin(r.end) > min) : -1
      const i = on >= 0 ? on : d ? nearest(d.rows, min) : -1
      select(ymd, d && i >= 0 ? d.rows[i] : null)
      st.sel.min = min
      st.reveal = true
    },
    draw,
    detail,
    keys,
    things,
    hours: (): Hours[] => {
      const g = st.grid
      return g ? [0, 1, 2, 3, 4, 5, 6].map((k): Hours => ({ day: addDays(mondayOf(st.day), k), x: g.xs[k], columns: g.xs[k + 1] - g.xs[k] - 1, y: g.rect.y, rows: g.rect.rows, from: g.top, scale: g.scale })) : []
    },
    menu: (): PartMenu | null => {
      const row = focused()
      if (!row) return null
      const v = verdictOf(row)
      const at = where()
      const lines: [string, string][] = [["e", "Change it"]]
      if (st.day <= host.clock().ymd) lines.push(["d", v?.state === "done" ? "Not done after all" : "Done"])
      lines.push(["x", row.skipped ? "Count it again" : "Skip: it couldn't happen"], [".", "15 minutes later"], [",", "15 minutes earlier"], ["=", "15 minutes longer"], ["-", "15 minutes shorter"], ["c", "Copy it to the next day"], ["D", "Take it off the day"])
      return { title: row.title, lines, x: at.x + 2, y: at.y + 1 }
    },
    at: (): { day: string; key: string; rect: Rect } => {
      const row = focused()
      return { day: st.day, key: row ? blockKey(row) : "", rect: where() }
    },
    hints,
    // A drag counts too: v or q mustn't leave with a block in the air.
    hourRow,
    typing: (): boolean => st.naming !== null || st.drag !== null,
    busy: (): boolean => st.naming !== null || st.drag !== null,
  }
}
