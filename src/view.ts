// The usman screen: header, layered calendar (or a flat list), side panel, footer.
// createUsman returns the view and key handler; app.ts runs them, the test drives them headlessly.
// The look: neutral text on the terminal's own background, a soft red for levers, and
// texture from ordered dithering (src/pixels.ts) instead of filled backgrounds.
import { type Color, createDrag, createFilter, createListNavigation, createPopup, createResize, type DragSample, drawMatches, type Filter, type Frame, type Key, positionRect, type Rect, scrollIntoView, split, type StyleInput, text, truncate } from "tui"
import { join } from "node:path"
import { compound, curveNote, gameStart, ideal, pace } from "./compound.ts"
import { type ArtStyle, bayer, brailleArt, dot as putDot, dotField, drawDots, loadPpm, makeDots, type Picture } from "./pixels.ts"
import { type DayGrid, type LaneId, laneOf, layDay, type Placed, rowAt, VIEW_FROM, ZOOMS } from "./lanes.ts"
import {
  addDays,
  blockKey,
  type Cal,
  cardUrl,
  dayName,
  dayProgress,
  type Habit,
  habitStats,
  hm,
  type Kind,
  type LeverDay,
  longDate,
  nameOf,
  nowPosition,
  parseTimeEdit,
  rowOf,
  type Plan,
  shortDate,
  signalStatus,
  type Row,
  type Streaks,
  toMin,
  type Wall,
  weekday,
} from "./model.ts"
import { createAsk, type Think } from "./ask.ts"
import type { Io } from "./args.ts"
import { createBoard } from "./board.ts"
import { runCli } from "./cli.ts"
import type { Host, Part, Thing } from "./part.ts"
import { createStack, type StackData } from "./stack.ts"
import { readTasks, tasksPath, type Tasks } from "./tasks.ts"
import { addPhoto, droppedPhotos } from "./connect-photo.ts"
import { during, LAYERS, minutesOn, readTraces, type Trace, tracesPath } from "./traces.ts"
import { drawStripRow, STRIP, stripRow } from "./strip.ts"
import { createWeek } from "./week.ts"
import { type Cache, type Fetched, loadCache, mergeEvents, saveCache } from "./sources.ts"
import { calendarSetups, type Config, configSources, defaultConfig } from "./config.ts"
import type { AwDay } from "./aw.ts"
import { choiceField, type Choice, complete, type Form, formKey, setTime, textField, timeField, valueOf } from "./form.ts"
import { AWAY, blockOf, counts, type Verdict } from "./happened.ts"
import { by } from "./log.ts"
import { ASK, BOX_BG, CUR_BG, DONE, GUESS, GUESS_BG, GUESS_DIM, LAV, LEVER, MISSED, NOWHERE, RAMP, REAL, REAL_BG, REAL_DIM, RED, S, SEL_BG, SEL_BG_DARK, SEL_MARK_DARK, SEL_MARK_LIGHT, TXT, boxAt, calendarRamps, charKey, heatColor, isLight, within, wrap } from "./theme.ts"
import { type History, history, isHabit, saveSeen, verdictsOf } from "./score.ts"
import { type Actual, carve, checkActual, checkRow, dirStamp, entryOf, everyBlock, type FileChange, fileStamp, filesChanged, filesNow, known, loadPlan, newPlan, planOf, type PlanFile, putBack, readActual, readPlan, readSeen, readStreaks, stamp, syncPlanFile, writeActual, writePlan, writeStreaks } from "./store.ts"

export { ASK, CUR_BG, DONE, MISSED, SEL_BG, SEL_BG_DARK } from "./theme.ts"

interface Deps {
  dataDir: string
  clock: () => Wall
  /** The person's setup: calendars, cards, name. Defaults to none of them. */
  config?: Config
  /** Why config.json couldn't be read, shown in the footer. */
  configError?: string | null
  /** Every configured calendar's events for the week of a day (read-only). */
  fetchEvents: (ymd: string) => Promise<Fetched>
  /** The model behind asking (Ctrl+K). Left out, asking says how to set one up. */
  think?: Think | null
  /** ActivityWatch's window and AFK events around a day, read-only. Left out, there are no guesses. */
  fetchAw?: (ymd: string) => Promise<AwDay>
  open: (url: string) => Promise<void>
  /** Where hands.ppm lives. Defaults to assets/ beside the data folder. */
  assetsDir?: string
  /** Write fetched data to data/cache.json. Off in tests. */
  writeCache?: boolean
}

/** Set from the terminal's background on each draw. */
let selBg: Color = SEL_BG_DARK
let selMark: Color = SEL_MARK_DARK
const CHART_VIEWS = ["sofar", "year", "log", "month"] as const

/** A background fetch: idle until first asked, then loading, then ok or failed until asked again. */
export type Fetch = { state: "idle" } | { state: "loading" } | { state: "ok"; at: number } | { state: "failed"; message: string }
/** What ↑/↓ and Enter act on: the block under now (follow), or one the user moved to (pinned). */
type Selection = { mode: "follow" } | { mode: "pinned"; index: number }
/** A one-line message in the footer, shown until it expires. */
type Flash = { text: string; until: number } | null

/** A stretch of what happened, in its lane, with the block it was (`same`) or replaced. */
interface Happened {
  e: Actual
  lane: number
  planned: Row | null
  same: boolean
}
/**
 * A drag on the lanes: a block picked up (move), its last row pulled (end), or an empty stretch
 * marked out for a new one (new). Nothing is saved until the button is let go.
 */
interface Drag {
  what: "move" | "end" | "new"
  /** The block it's about (blockKey) and its title; "" for a new one. */
  key: string
  title: string
  start: number
  end: number
  lane: LaneId
  /** The grid row that was pressed: what counts is how far the pointer is from it, scrolled or not. */
  grab: number
  x: number
  y: number
  /** Space while dragging: the blocks after it move along, but for the fixed ones. */
  push: boolean
}
/** One line of a menu: its key, and what it does. */
interface MenuItem {
  key: string
  label: string
  run: () => void
}
/** Something on screen that says more under the pointer, and may do something when clicked. */
interface Spot {
  x: number
  y: number
  columns: number
  rows: number
  /** Lines shown beside the pointer; "" shows nothing. */
  tip: string
  press: (() => void) | null
}
/** The stretch of days the curve shows: from day `from` on, `days` long. */
interface Span {
  from: number
  days: number
  /** Moved along by a drag: zooming then stays where it was put. */
  held: boolean
}
/** A change to one block, by its blockKey. */
interface Move {
  key: string
  patch: Partial<Row>
}
interface Menu {
  title: string
  items: MenuItem[]
  at: number
  /** The cell it opened from, and where it was drawn. */
  x: number
  y: number
  rect: Rect
}
/** The finder (/): every planned block as a line, the ones that match, and the one Enter goes to. */
interface Finder {
  query: string
  lines: string[]
  blocks: { day: string; block: string }[]
  filter: Filter
  at: number
  top: number
  /** Where its results were drawn, for clicks. */
  rect: Rect
}
/** Every key, for ?. */
const HELP: [string, string][] = [
  ["↑↓  ←→  t", "select a block, change the day, back to today"],
  ["/", "find a block on any day"],
  ["Space", "everything you can do to a block (or right-click it)"],
  ["drag", "a block or its last row; Space takes the rest along"],
  ["<  >", "this block and all after it, 15 minutes earlier or later"],
  ["z Z 0", "zoom the hours (or the big curve) in, out, reset"],
  ["n", "new block (or drag over an empty spot)"],
  ["e  Enter", "change its title, time or lane (or double-click it)"],
  [",  .", "15 minutes earlier, later"],
  ["-  =", "15 minutes shorter, longer"],
  ["1 2 3 4", "put it in Fixed, Lever, Habit, Life; it's remembered"],
  ["D  Delete", "take it off the day"],
  ["u", "undo"],
  ["d", "done, or not done after all"],
  ["l", "log what really happened, and when"],
  ["c", "confirm the ? blocks one by one"],
  ["x", "skip: it couldn't happen, so it doesn't count"],
  ["w", "why: the reason, for any block (x and a \"no\" ask by themselves)"],
  ["v  W  Tab", "tasks; the week; the layers of this block"],
  ["i  Ctrl+K", "point or circle, say what should happen, and it does"],
  ["a  V", "what really happened; the flat list"],
  ["m  s", "the day's signal, reminder and mode; signal done or open"],
  ["g G f", "the curve's scale; the curve, big; tasks beside the plan"],
  ["mouse", "point, click a habit or day, wheel on hours or curve"],
  ["o", "open its task"],
  ["r  q", "refresh; quit"],
  ["✓ ≈ ✗ – ?", "done, assumed done, not done, skipped, not confirmed"],
]
const FLASH_MS = 6000
/** Two clicks on the same spot this close together open the form. */
const DOUBLE_CLICK_MS = 450
/** A dragged block lands on quarter hours. */
const SNAP = 15
/** In the actual view, columns of each lane left to the faded plan's start and title. */
const ACT_OFF = 16
/** The lanes by the number key that moves a block there, and in the form. */
const LANES: Choice[] = [
  { value: "fixed", label: "Fixed" },
  { value: "lever", label: "Lever" },
  { value: "habit", label: "Habit" },
  { value: "open", label: "Life" },
]
const KIND_OF: Record<LaneId, Kind> = { FIXED: "fixed", LEVERS: "lever", HABITS: "habit", LIFE: "open", ACTUAL: "open" }
/** How many past days ActivityWatch is read for when the dashboard opens, so days it was closed still count. */
const BACKFILL = 14
const UNDO = 50
/** How often the dashboard fetches the calendars and cards on its own. */
const POLL_MS = 5 * 60 * 1000

/**
 * How the hands are drawn. The plaster is grey and the skin warm, so red minus blue finds the
 * hands; they are filled (lit skin, lit dots; shadow left dark, pushed apart by local contrast so
 * fingers in shadow separate from lit ones), cut dark at creases, and rimmed from that mask, so the fingers'
 * shapes read even at a few dots wide. The crop keeps both hands, the gap, and the forearms coming in from the edges.
 */
const HANDS: ArtStyle = {
  // Skin is warm; skin in shadow is less warm but dark, unlike the pale plaster.
  mask: (r, g, b) => {
    const warm = r - b
    const lum = (0.3 * r + 0.59 * g + 0.11 * b) / 255
    return Math.min(1, Math.max(0, (warm - 24) / 12, lum < 0.6 ? (warm - 8) / 10 : 0))
  },
  // Lit skin lights dots and shadow stays dark, as the terminal is: the gaps between fingers show.
  shade: (lum) => Math.min(0.92, Math.max(0, (lum - 0.1) * 1.5)),
  outline: 1,
  inner: 0.2,
  contrast: 2,
  crop: [0, 0.24, 1, 0.84],
}

/** One change made here, so u can take it back if nothing else touched the day since. */
interface Step {
  day: string
  what: string
  plan: PlanFile
  actual: Actual[]
  after: string
  /** A habit's own log, when that's what changed: the file before, and after. */
  log: { before: Streaks; after: string } | null
  /** Every file it touched, when it went across files (tasks, the week, asking): undone all at once. */
  files: FileChange[]
  /** Made from the side panel, for a day that wasn't on screen: u doesn't go there. */
  apart: boolean
}
/** The kinds of place a verdict came from, for the footer. */
const HOW: Record<Verdict["how"], string> = { you: "", seen: "seen on your computer", usual: "assumed: it's your usual", "": "" }

export function createUsman(deps: Deps) {
  const cfg = deps.config ?? defaultConfig()
  /** The calendars set up: "hey", "ics:<name>". */
  const sources = configSources(cfg)
  const ramps = calendarRamps(cfg)
  const st = {
    day: deps.clock().ymd,
    /** The date when last looked, to notice midnight. */
    today: deps.clock().ymd,
    selection: { mode: "follow" } as Selection,
    /** lanes: the plan in layers; list: the flat list; actual: what happened laid over a faded plan. */
    layout: "lanes" as "lanes" | "list" | "actual",
    panel: "stats" as "stats" | "tasks",
    /** Which compounding view: a year, a year on a log scale, or the first month. */
    chart: 0,
    art: undefined as Picture | null | undefined,
    cache: loadCache(deps.dataDir) as Cache,
    /** Calendar fetches by day. */
    fetches: new Map<string, Fetch>(),
    /** What fills the space between the header and the footer. */
    page: "plan" as "plan" | "tasks" | "week" | "layers",
    /** The layers of something recorded, when no block is what's being looked into: a night's sleep. */
    look: null as Row | null,
    flash: null as Flash,
    /** The files as last read, and what they were read for, so outside edits (the CLI, an agent) show up. */
    data: null as null | { key: string; plan: Plan; planError: string | null; actual: Actual[]; written: Actual[]; actualError: string | null; streaks: Streaks; streaksError: string | null },
    /** Bumped when new calendar events arrive, so the plan built from them is rebuilt. */
    eventsVersion: 0,
    /** ActivityWatch events by day, as last read, and the version that bumps when they arrive. */
    aw: new Map<string, AwDay>(),
    awVersion: 0,
    /** When the calendars and cards were last asked, by r, a day change, or the timer. */
    lastPoll: 0,
    /** The lanes scrolled by hand (wheel, PgUp/PgDn): the minute at the top. Null: automatic. */
    scrollMin: null as number | null,
    /** The lanes' last geometry, so the wheel scrolls by what's on screen. */
    lanesView: null as null | { scale: number; rows: number; height: number; top: number; y: number; bottom: number; lanes: { id: LaneId; x: number; w: number }[] },
    /** The open form (n, e, l), and the names it completes. */
    form: null as Form | null,
    names: [] as string[],
    formSpan: ["09:00", "09:30"] as [string, string],
    /** The task a new block is for, from the board. */
    formCard: null as number | null,
    /** The questions c is going through; the first is on screen. */
    asking: null as null | { day: string; block: string }[],
    /** The full key list (?). */
    help: false,
    /** What each change made here looked like before and after, newest last. */
    undo: [] as Step[],
    /** Where each block was drawn, so a click knows which one it hit. */
    hits: [] as { x0: number; x1: number; y: number; i: number; last: boolean }[],
    lastClick: { spot: "", at: 0 },
    drag: null as Drag | null,
    menu: null as Menu | null,
    find: null as Finder | null,
    /** Where the pointer is, until a key is pressed; what's under it, as last drawn. */
    pointer: null as null | { x: number; y: number },
    spots: [] as Spot[],
    /** The curve over the whole plan area, the days it shows when zoomed, and where it's drawn. */
    big: false,
    span: null as Span | null,
    plot: null as null | { rect: Rect; from: number; days: number; last: number },
    /** The parts whose edges can be dragged, as last drawn. */
    parts: { main: NOWHERE, chart: NOWHERE, strip: NOWHERE },
    redraw: () => {},
    quit: () => {},
  }

  /** The day's plan and the streaks, re-read whenever the day, the files, or the calendar events change. */
  function data() {
    const key = `${st.day}|${stamp(deps.dataDir, st.day)}|${st.eventsVersion}|${st.awVersion}`
    if (st.data && st.data.key === key) return st.data
    const { plan, error } = loadPlan(deps.dataDir, st.day, st.cache.calendar.events)
    let streaks: Streaks = st.data ? st.data.streaks : { levers: { days: [] }, habits: [] }
    let streaksError: string | null = null
    try {
      streaks = readStreaks(deps.dataDir)
    } catch (err) {
      streaksError = (err as Error).message
    }
    let actual: Actual[] = []
    let actualError: string | null = null
    try {
      actual = readActual(deps.dataDir, st.day).entries
    } catch (err) {
      actualError = (err as Error).message
    }
    // What the computer saw fills the time nobody wrote about. It's tied to the blocks as they are now.
    const written = actual
    const raw = st.aw.get(st.day)
    if (raw) see(st.day, raw)
    actual = carve(readSeen(deps.dataDir, st.day)?.entries ?? [], written)
    // A plan that changed under the selection: go back to following now.
    if (st.data && st.data.plan.rows.length !== plan.rows.length) st.selection = { mode: "follow" }
    st.data = { key, plan, planError: error, actual, written, actualError, streaks, streaksError }
    return st.data
  }
  const plan = () => data().plan
  /** Every day scored (src/score.ts), redone when a file, the calendar or the minute changes. */
  let shown: { key: string; past: History } | null = null
  function past(): History {
    const now = deps.clock()
    const raw = data()
    const key = `${dirStamp(deps.dataDir)}|${raw.key}|${st.eventsVersion}|${now.ymd}|${now.min}`
    if (shown && shown.key === key) return shown.past
    shown = { key, past: history(deps.dataDir, raw.streaks, now, st.cache.calendar.events) }
    return shown.past
  }
  const streaks = (): Streaks => past().streaks
  /** The lever days to show. Today counts every lever on it, not only those whose time has passed. */
  function leverDays(): LeverDay[] {
    const today = past().today
    const days = streaks().levers.days
    return today ? [...days.filter((d) => d.date !== today.day.date), today.day] : days
  }
  /** Levers still to do on a day: only today has any. */
  const leversLeft = (ymd: string): number => {
    const today = past().today
    return today && today.day.date === ymd ? today.left : 0
  }
  const verdictsFor = (ymd: string): Verdict[] => verdictsOf(past(), deps.dataDir, ymd, deps.clock(), st.cache.calendar.events)
  /** Saves what the computer saw on a day; a disk that can't be written loses nothing but this copy. */
  function see(ymd: string, aw: AwDay) {
    try {
      saveSeen(deps.dataDir, ymd, aw, deps.clock(), st.cache.calendar.events)
    } catch (err) {
      say(`Couldn't save what ActivityWatch saw: ${(err as Error).message}`)
    }
  }
  /** The blocks nobody has answered for, yesterday's first. A day closed by hand has no questions. */
  function questions(): { day: string; block: string }[] {
    const today = deps.clock().ymd
    const closed = data().streaks.levers.days.map((d) => d.date)
    const out: { day: string; block: string }[] = []
    for (const d of past().days) {
      if (d.marks.date < addDays(today, -1) || closed.includes(d.marks.date)) continue
      d.marks.rows.forEach((r, i) => {
        if (counts(r) && d.verdicts[i].state === "ask") out.push({ day: d.marks.date, block: blockKey(r) })
      })
    }
    return out
  }
  function say(text: string) {
    st.flash = { text, until: Date.now() + FLASH_MS }
  }
  function persist() {
    if (deps.writeCache) saveCache(deps.dataDir, st.cache)
  }

  /**
   * Takes a fresh fetch: the cache, then the day's plan file, so the newest calendar is what shows.
   * The plan syncs only when every calendar answered, so a calendar that's down never takes blocks away.
   */
  function takeEvents(ymd: string, got: Fetched) {
    st.cache.calendar = { events: mergeEvents(st.cache.calendar.events, got, ymd), fetchedAt: Date.now() }
    st.eventsVersion++
    if (got.errors.length) return
    try {
      syncPlanFile(deps.dataDir, ymd, st.cache.calendar.events, sources, ymd === deps.clock().ymd && got.events.length > 0)
    } catch (err) {
      say(`Couldn't update the plan from the calendar: ${(err as Error).message}`)
    }
  }

  function fetchDay(ymd: string) {
    if (!sources.length) return
    if (st.fetches.get(ymd)?.state === "loading") return
    st.fetches.set(ymd, { state: "loading" })
    deps
      .fetchEvents(ymd)
      .then((got) => {
        takeEvents(ymd, got)
        st.fetches.set(ymd, got.errors.length ? { state: "failed", message: got.errors.join("; ") } : { state: "ok", at: Date.now() })
        persist()
      })
      .catch((err: Error) => st.fetches.set(ymd, { state: "failed", message: err.message }))
      .finally(() => st.redraw())
  }
  function refresh() {
    st.data = null
    st.flash = null
    st.lastPoll = Date.now()
    fetchDay(st.day)
    fetchActivity(st.day)
  }
  /** ActivityWatch for a day up to today; quietly nothing if it isn't running. */
  function fetchActivity(ymd: string) {
    if (!deps.fetchAw || ymd > deps.clock().ymd) return
    deps
      .fetchAw(ymd)
      .then((ev) => {
        st.aw.set(ymd, ev)
        st.awVersion++
      })
      .catch(() => {})
      .finally(() => st.redraw())
  }
  /** Reads the last days ActivityWatch wasn't saved for, one at a time. */
  async function backfill() {
    if (!deps.fetchAw) return
    const today = deps.clock().ymd
    for (let n = 1; n <= BACKFILL; n++) {
      const ymd = addDays(today, -n)
      if (ymd < gameStart(data().streaks, today)) return
      if ((readSeen(deps.dataDir, ymd)?.until ?? 0) >= 1440) continue
      try {
        see(ymd, await deps.fetchAw(ymd))
      } catch {
        return // Not running: the next start tries again.
      }
      st.redraw()
    }
  }
  function goto(ymd: string) {
    st.day = ymd
    st.selection = { mode: "follow" }
    st.flash = null
    if ((st.fetches.get(ymd)?.state ?? "idle") === "idle") fetchDay(ymd)
    if (!st.aw.has(ymd)) fetchActivity(ymd)
  }

  // ---------- drawing ----------
  const over = (row: Row, now: Wall) => st.day < now.ymd || (st.day === now.ymd && toMin(row.end) <= now.min)
  const posOf = (rows: Row[], now: Wall) => (st.day === now.ymd ? nowPosition(rows, now.min) : { current: -1, gapBefore: -1 })

  /**
   * Fills a rect with an ordered-dither ramp in half-block pixels. `v(u, w)` runs 0..1 over the
   * whole rect; only rows from `clipY` to `clipY + clipRows` are drawn.
   */
  function rampRect(frame: Frame, r: Rect, ramp: number[], v: (u: number, w: number) => number, clipY = r.y, clipRows = r.rows) {
    if (r.columns <= 0 || r.rows <= 0) return
    const d = makeDots(r.columns, r.rows)
    dotField(d, ramp, v, r.x, r.y)
    drawDots(frame, r, d, clipY, clipRows)
  }

  /** Line 1: date, mode, clock, lever score, and the day as a dithered bar. */
  function header(frame: Frame, r: Rect, now: Wall, p: Plan) {
    let x = text(frame, r.x + 1, r.y, longDate(st.day), S.title)
    if (st.day === now.ymd) x = text(frame, x + 2, r.y, "today", S.faint)
    else {
      const from = x + 2
      x = text(frame, from, r.y, "↩ today", S.score)
      spot({ x: from, y: r.y, columns: x - from, rows: 1 }, "", () => keys(charKey("t")))
    }
    if (p.mode) x = text(frame, x + 3, r.y, p.mode.toUpperCase(), /play/i.test(p.mode) ? S.play : S.grind)
    const clock = `${hm(now.min)}:${now.sec < 10 ? "0" + now.sec : now.sec}`
    x = text(frame, x + 3, r.y, clock, S.primary)
    if (p.source !== "plan") text(frame, x + 3, r.y, p.source === "calendar" ? "calendar only, read-only" : sources.length ? "no plan, no events" : "no plan yet", S.faint)
    // Right side: levers score, then the day bar.
    const frac = dayProgress(st.day, now)
    const pct = `${String(Math.round(frac * 100)).padStart(3)}%`
    const barW = Math.max(8, Math.min(24, Math.floor(r.columns / 6)))
    const right = r.x + r.columns - 1
    const pctX = right - pct.length
    const barX = pctX - 1 - barW
    text(frame, barX - 4, r.y, "day", S.faint)
    dayBar(frame, { x: barX, y: r.y, columns: barW, rows: 1 }, frac)
    text(frame, pctX, r.y, pct, S.secondary)
    const lv = leverDays().find((d) => d.date === st.day)?.score ?? null
    const left = leversLeft(st.day)
    const lvText = `levers ${lv === null ? "—" : Math.round(lv * 100) + "%"}${left ? `, ${left} left` : ""}`
    const lvX = barX - 7 - lvText.length
    if (lvX > x + 4) text(frame, lvX, r.y, lvText, lv === null ? S.faint : S.score)
  }

  /** Done part: lavender thickening toward now, with a red edge. Rest: a dim dithered track. */
  function dayBar(frame: Frame, r: Rect, frac: number) {
    const done = Math.round(frac * r.columns)
    if (done > 0) rampRect(frame, { x: r.x, y: r.y, columns: done, rows: 1 }, RAMP.lav, (u) => 0.3 + 0.55 * u)
    if (done < r.columns) rampRect(frame, { x: r.x + done, y: r.y, columns: r.columns - done, rows: 1 }, RAMP.dim, () => 0.55)
    if (done > 0 && done < r.columns) text(frame, r.x + done - 1, r.y, "█", { fg: RED })
  }

  /** Line 2: what is on now and what comes next. */
  function nowStrip(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    const y = r.y
    if (!rows.length) return
    if (st.day !== now.ymd) {
      const when = st.day < now.ymd ? "Past day" : "Upcoming day"
      text(frame, r.x + 1, y, `${when} · ${rows.length} blocks · press t for today`, S.secondary, clip)
      return
    }
    const nowSec = now.min * 60 + now.sec
    const minsTo = (t: string) => Math.max(0, Math.ceil((toMin(t) * 60 - nowSec) / 60))
    const pos = nowPosition(rows, now.min)
    let x = r.x + 1
    let nextIdx: number
    if (pos.current >= 0) {
      const row = rows[pos.current]
      x = text(frame, x, y, "Now", S.nowLabel, clip)
      x = text(frame, x + 2, y, row.title, row.kind === "lever" ? S.leverText : S.title, clip)
      x = text(frame, x + 2, y, `${row.start}-${row.end}`, S.secondary, clip)
      x = text(frame, x + 2, y, `${minsTo(row.end)}m left`, S.faint, clip)
      nextIdx = pos.current + 1
    } else {
      nextIdx = pos.gapBefore
      if (nextIdx >= rows.length) {
        text(frame, x, y, `Day done. Last block ended ${rows[rows.length - 1].end}.`, S.secondary, clip)
        return
      }
      x = text(frame, x, y, "Free", S.free, clip)
      x = text(frame, x + 2, y, `${minsTo(rows[nextIdx].start)}m until the next block`, S.faint, clip)
    }
    if (nextIdx >= rows.length) {
      text(frame, x + 6, y, "Last block of the day.", S.faint, clip)
      return
    }
    const next = rows[nextIdx]
    x = text(frame, x + 6, y, "Next", S.secondary, clip)
    const from = x + 2
    x = text(frame, x + 2, y, next.title, S.primary, clip)
    const end = text(frame, x + 1, y, next.start, S.secondary, clip)
    spot({ x: from, y, columns: end - from, rows: 1 }, "Select it", () => goBlock(st.day, blockKey(next)))
  }

  /** Line 3, only when the plan has one: the day's signal (its limiting factor). Its `next` action stays in the data but isn't drawn: "Next" is the next block. */
  function signalStrip(frame: Frame, r: Rect, p: Plan, now: Wall) {
    const signal = (p.signal ?? "").replace(/\s+/g, " ").trim()
    if (!signal) return
    // Open until marked done (s); a past day never marked reads missed.
    const status = signalStatus(p.signal, p.signalDone, st.day, now.ymd)
    const tag = status === "done" ? "✓ done" : status === "missed" ? "✗ missed" : "· open"
    const tagStyle: StyleInput = status === "done" ? { fg: DONE, bold: true } : status === "missed" ? { fg: MISSED, bold: true } : S.faint
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    let x = text(frame, r.x + 1, r.y, "Signal", S.signalLabel, clip)
    x = text(frame, x + 2, r.y, truncate(signal, Math.max(0, r.columns - 2 - (x + 2 - r.x) - tag.length - 2)), S.primary, clip)
    const end = text(frame, x + 2, r.y, tag, tagStyle, clip)
    spot({ x: x + 2, y: r.y, columns: end - x - 2, rows: 1 }, status === "done" ? "Open again (s)" : "Mark it done (s)", () => keys(charKey("s")))
  }

  /** The block the keys act on, or null on an empty day. */
  function focused(): Row | null {
    const rows = plan().rows
    return rows.length ? rows[selected(rows, posOf(rows, deps.clock()))] : null
  }
  /** The day's plan file as it stands; a day showing only its calendar starts one with those blocks. */
  const file = (): PlanFile => readPlan(deps.dataDir, st.day) ?? planOf(newPlan(st.day), { rows: plan().rows.map((r) => rowOf(r)) })
  const written = (): Actual[] => readActual(deps.dataDir, st.day).entries
  const state = () => JSON.stringify([readPlan(deps.dataDir, st.day), written()])
  let apart = false
  /** Does something to another day without leaving the one on screen. */
  function onDay(ymd: string, run: () => void) {
    const back = st.day
    st.day = ymd
    apart = ymd !== back
    st.data = null
    run()
    st.day = back
    apart = false
    st.data = null
  }
  /** Runs one change made here: it can be undone, it lands at once, and what it did (or why not) shows in the footer. */
  function change(run: () => string): boolean {
    try {
      const before = { plan: file(), actual: written() }
      const what = run()
      st.data = null
      st.undo.push({ day: st.day, what, plan: before.plan, actual: before.actual, after: state(), log: null, files: [], apart })
      if (st.undo.length > UNDO) st.undo.shift()
      say(what)
      return true
    } catch (err) {
      st.data = null
      say(`Nothing changed: ${(err as Error).message}`)
      return false
    }
  }
  /** u: takes the last change made here back, unless the day changed since (an agent, the calendar). */
  function undo() {
    const last = st.undo.pop()
    if (!last) return say("Nothing to undo.")
    const stale = "That day changed since, so it can't be undone."
    if (last.files.length) {
      if (!putBack(deps.dataDir, last.files)) return say("Something changed since, so it can't be undone.")
      st.data = null
      return say(`Undone: ${last.what}`)
    }
    if (last.log) {
      if (JSON.stringify(readStreaks(deps.dataDir)) !== last.log.after) return say(stale)
      writeStreaks(deps.dataDir, last.log.before, by("you", "undo"))
      st.data = null
      return say(`Undone: ${last.what}`)
    }
    if (st.day !== last.day && !last.apart) goto(last.day)
    let same = false
    onDay(last.day, () => {
      same = state() === last.after
    })
    if (!same) return say(stale)
    writePlan(deps.dataDir, last.plan, by("you", "undo"))
    writeActual(deps.dataDir, { date: last.day, entries: last.actual }, by("you", "undo"))
    st.data = null
    say(`Undone: ${last.what}`)
  }
  /** Changes one block in the file (null removes it) and returns it as saved, with its permanent id. */
  function put(row: Row, patch: Partial<Row> | null, why?: string): Row {
    const f = file()
    const key = blockKey(row)
    const i = f.rows.findIndex((r) => blockKey(r) === key)
    if (i < 0) throw new Error("that block changed meanwhile; try again")
    const next = patch ? checkRow(rowOf(f.rows[i], patch)) : null
    const rows = f.rows.slice()
    if (next) rows[i] = next
    else rows.splice(i, 1)
    // A calendar event taken off the day stays off: sync checks this list.
    const removed = !next && row.event !== undefined ? [...(f.removed ?? []), row.event] : f.removed
    const saved = writePlan(deps.dataDir, planOf(f, { rows, removed }), by("you", why))
    if (!next) return row
    return saved.rows.find((r) => (next.id !== undefined ? r.id === next.id : next.event !== undefined ? r.event === next.event : r.start === next.start && r.title === next.title)) ?? next
  }
  /** Moves several blocks at once, as one change, and returns the first one as saved. */
  function putAll(list: Move[]): Row {
    const f = file()
    let first: Row | null = null
    const rows = f.rows.map((r) => {
      const k = list.findIndex((p) => p.key === blockKey(r))
      if (k < 0) return r
      const next = checkRow(rowOf(r, list[k].patch))
      if (k === 0) first = next
      return next
    })
    const main = first as Row | null
    if (!main) throw new Error("that block changed meanwhile; try again")
    const saved = writePlan(deps.dataDir, planOf(f, { rows }), by("you"))
    return saved.rows.find((r) => (main.id !== undefined ? r.id === main.id : main.event !== undefined ? r.event === main.event : r.start === main.start && r.title === main.title)) ?? main
  }
  /** The blocks that go along when the day is pushed from a time on: all but the fixed ones, which keep theirs. */
  const following = (key: string, from: number): Row[] => plan().rows.filter((r) => blockKey(r) !== key && toMin(r.start) >= from && laneOf(r) !== "FIXED")
  /** Each of them `shift` minutes later, or a reason why not. */
  function pushed(rows: Row[], shift: number): Move[] {
    return rows.map((r): Move => {
      const start = toMin(r.start) + shift
      const end = toMin(r.end) + shift
      if (start < 0 || end > 1439) throw new Error(`${r.title} wouldn't fit in the day`)
      return { key: blockKey(r), patch: { start: hm(start), end: hm(end), moved: r.event !== undefined || undefined } }
    })
  }
  const along = (n: number): string => (n ? `, and ${n} after it` : "")
  /** < and >: running late, or early. The focused block and everything after it. */
  function pushRest(shift: number) {
    const row = focused()
    if (!row) return
    const rest = following(blockKey(row), toMin(row.start))
    change(() => {
      const saved = putAll(pushed([row, ...rest], shift))
      st.data = null
      follow(blockKey(saved))
      return `${row.title}${along(rest.length)}: ${Math.abs(shift)} minutes ${shift > 0 ? "later" : "earlier"}. Fixed blocks stay.`
    })
  }
  /** Keeps the selection on a block wherever its new time puts it. */
  function follow(key: string) {
    const i = plan().rows.findIndex((r) => blockKey(r) === key)
    if (i >= 0) st.selection = { mode: "pinned", index: i }
  }
  /** Every block name of the last weeks, with the lane and length it had last. */
  const remembered = () => [...known(deps.dataDir, addDays(st.day, 1)).values()]
  const mine = (key: string, row: Row) => (e: Actual) => e.block === key || (!e.block && blockOf(e, plan().rows) === plan().rows.findIndex((r) => blockKey(r) === blockKey(row)))

  /** When a block marked done now was done: its planned time, or, if that isn't over, the time just before now. */
  function doneSpan(row: Row): { start: string; end: string } {
    const now = deps.clock()
    if (st.day !== now.ymd || toMin(row.end) <= now.min) return { start: row.start, end: row.end }
    if (toMin(row.start) < now.min) return { start: row.start, end: hm(now.min) }
    // Done ahead of time: it ended now, and began after whatever was written last.
    const last = Math.max(0, ...written().map((e) => toMin(e.end)).filter((m) => m < now.min))
    return { start: hm(Math.max(last, now.min - (toMin(row.end) - toMin(row.start)), 0)), end: hm(Math.max(1, now.min)) }
  }
  /** What a block's answer becomes when it did happen: a "skipped" or "not done" goes, with its reason. */
  const happened = (row: Row): Partial<Row> => ({ missed: undefined, skipped: undefined, why: row.skipped || row.missed ? undefined : row.why })
  function markDone(row: Row): string {
    const saved = put(row, happened(row))
    const at = doneSpan(row)
    const add = checkActual(entryOf({ start: at.start, end: at.end, title: saved.title, source: "you" }, { block: blockKey(saved) }))
    writeActual(deps.dataDir, { date: st.day, entries: carve(written(), [add]) }, by("you"))
    return `Done: ${row.title}, ${at.start}-${at.end}. Another time? Press l.`
  }
  /** d: marks the focused block done, or takes a done back: your own mark goes, and what usman worked out by itself is overruled. */
  function toggleDone() {
    const row = focused()
    if (st.day > deps.clock().ymd) return say("That day hasn't happened yet.")
    if (!row) return
    const v = verdictsFor(st.day)[plan().rows.indexOf(row)]
    if (v?.state !== "done") return void change(() => markDone(row))
    change(() => takeBack(row, v))
    if (focused()?.missed) openWhy()
  }
  /** Your own mark goes; what usman worked out by itself is overruled. */
  function takeBack(row: Row, v: Verdict): string {
    if (v.how !== "you") return notDone(row)
    const is = mine(blockKey(row), row)
    writeActual(deps.dataDir, { date: st.day, entries: written().filter((e) => !is(e)) }, by("you"))
    return `Unmarked ${row.title}.`
  }
  function notDone(row: Row): string {
    put(row, { missed: true, skipped: undefined, why: undefined })
    return `Not done: ${row.title}.`
  }
  /**
   * x: skips the focused block, or counts it again. A skipped block couldn't happen for a reason
   * outside the plan (gym closed): the day's score leaves it out instead of counting it as not done.
   */
  function toggleSkip() {
    const row = focused()
    if (!row) return
    const skip = !row.skipped
    const ok = change(() => {
      put(row, { skipped: skip || undefined, missed: undefined, why: undefined })
      return skip ? `Skipped ${row.title}: it won't count against the day.` : `${row.title} counts again.`
    })
    if (ok && skip) openWhy()
  }
  /** D: takes the focused block off the day. */
  function remove() {
    const row = focused()
    if (!row) return
    change(() => {
      put(row, null)
      return `Removed ${row.title}${row.event !== undefined ? " from this day; your calendar still has it" : ""}. u brings it back.`
    })
  }
  /** 1-4: puts the focused block in a lane; new blocks of that name go there too. */
  function setLane(k: number) {
    const row = focused()
    if (!row) return
    change(() => {
      put(row, { kind: LANES[k].value as Kind })
      return `${row.title} is ${LANES[k].label.toLowerCase()} now, and next time too.`
    })
  }
  /** , . - =: moves the focused block or changes its length by 15 minutes. */
  function nudge(shift: number, stretch: number) {
    const row = focused()
    if (!row) return
    const start = toMin(row.start) + shift
    const end = toMin(row.end) + shift + stretch
    if (start < 0 || end > 1439 || end - start < 5) return
    change(() => {
      const saved = put(row, { start: hm(start), end: hm(end), moved: row.event !== undefined || undefined })
      st.data = null
      follow(blockKey(saved))
      return `${row.title}: ${hm(start)}-${hm(end)}`
    })
  }

  /** s: marks the shown day's signal done, or open again. */
  function toggleSignal() {
    try {
      const file = readPlan(deps.dataDir, st.day)
      if (!file?.signal) return openDay()
      const done = !file.signalDone
      writePlan(deps.dataDir, planOf(file, { signalDone: done || undefined }), by("you"))
      st.data = null
      say(done ? "Signal marked done." : "Signal open again.")
    } catch (err) {
      say(`Couldn't change the signal: ${(err as Error).message}`)
    }
  }

  // ---------- the form: n new, e edit, l log ----------
  const TIMES = "↑↓ change  ←→ part  or type 45m, +15, now"
  /** n (or a double-click on an empty spot): a new block, in the next free half hour unless a time was clicked. */
  function openNew(at: number | null = null, kind: Kind = "lever", until: number | null = null) {
    const now = deps.clock()
    st.formCard = null
    const rows = plan().rows
    let from = at ?? (st.day === now.ymd ? Math.ceil(now.min / 5) * 5 : 9 * 60)
    if (at === null) for (const r of rows) if (toMin(r.start) < from + 30 && toMin(r.end) > from) from = toMin(r.end)
    from = Math.min(from, 1409)
    st.names = remembered().map((k) => k.title)
    st.form = { what: "new", title: "New block", day: st.day, block: "", at: 0, error: "", fields: [textField("What", "", "→ takes the suggestion"), timeField("When", hm(from), hm(until ?? from + 30), true, TIMES), choiceField("Lane", LANES, kind, "←→ to change"), textField("Why", "", "optional")] }
    // A length marked out by hand stays, whatever the block's usual one is.
    if (until !== null) st.form.fields[1].fresh = false
  }
  /** e, Enter or a double-click: the focused block's title, time and lane. */
  function openEdit(row: Row) {
    st.names = []
    const lanes = row.kind === "buffer" ? [...LANES, { value: "buffer", label: "Buffer" }] : LANES
    st.form = { what: "edit", title: `Change ${row.title}`, day: st.day, block: blockKey(row), at: 1, error: "", fields: [textField("What", row.title, ""), timeField("When", row.start, row.end, false, TIMES), choiceField("Lane", lanes, row.kind, "←→ to change"), textField("Why", row.why ?? "", "optional")] }
  }
  /** l: what really happened. On a block it starts as that block; the last field ties it to another, or to none. */
  function openLog(row: Row | null) {
    const now = deps.clock()
    if (st.day > now.ymd) return say("That day hasn't happened yet.")
    const rows = plan().rows
    const v = row ? verdictsFor(st.day)[rows.indexOf(row)] : undefined
    let when = row ? doneSpan(row) : { start: hm(Math.max(0, now.min - 30)), end: hm(Math.max(1, now.min)) }
    if (v && v.state === "done" && v.start) when = { start: v.start, end: v.end }
    st.names = remembered().map((k) => k.title)
    const blocks: Choice[] = [{ value: "none", label: "nothing planned" }, ...rows.map((r) => ({ value: blockKey(r), label: `${r.start} ${r.title}` }))]
    st.form = { what: "log", title: "What really happened", day: st.day, block: row ? blockKey(row) : "none", at: 1, error: "", fields: [textField("What", row ? row.title : "", "empty clears that time"), timeField("When", when.start, when.end, false, TIMES), choiceField("Counts for", blocks, row ? blockKey(row) : "none", "←→ to change"), textField("Why", (row ? logged(row)[0]?.why : "") ?? "", "optional")] }
  }
  /** What you or an agent logged for a block. */
  const logged = (row: Row): Actual[] => written().filter(mine(blockKey(row), row))
  /** The reason that goes with a block now: of what happened if it did, else of the block. */
  const whyOf = (row: Row): string => logged(row).find((e) => e.why)?.why ?? row.why ?? ""
  /** w, and by itself after a skip or a "no": one line for the reason. Enter on an empty one leaves it out. */
  function openWhy() {
    const row = focused()
    if (!row) return
    const about = row.skipped ? "Why was it skipped?" : row.missed ? "Why didn't it happen?" : "Why?"
    st.names = []
    st.form = { what: "why", title: `${about} ${row.title}`, day: st.day, block: blockKey(row), at: 0, error: "", fields: [textField("Why", whyOf(row), "optional")] }
  }
  /** Saves the reason where it belongs. Right after a skip or a "no" it's part of that one step, for u. */
  function saveWhy(f: Form): boolean {
    const why = valueOf(f, "Why") || undefined
    const row = plan().rows.find((r) => blockKey(r) === f.block)
    if (!row || (why ?? "") === whyOf(row)) return true
    const answer = st.undo[st.undo.length - 1]
    const together = answer !== undefined && answer.day === st.day && answer.after === state() && (row.skipped || row.missed) && !row.why
    const ok = change(() => {
      const list = logged(row)
      if (list.length) writeActual(deps.dataDir, { date: st.day, entries: written().map((e) => (list.some((x) => x.start === e.start && x.block === e.block) ? entryOf(e, { why }) : e)) }, by("you", why))
      else put(row, { why }, why)
      return why ? `${row.title}: ${why}` : `No reason kept for ${row.title}.`
    })
    if (ok && together) {
      st.undo.pop()
      answer.after = state()
    }
    return ok
  }
  /** m (or s with no signal yet): the day's own lines. */
  function openDay() {
    const p = plan()
    const modes: Choice[] = [{ value: "", label: "none" }, { value: "Grind", label: "Grind" }, { value: "Play", label: "Play" }]
    st.names = []
    st.form = { what: "day", title: "This day", day: st.day, block: "", at: 0, error: "", fields: [textField("Signal", p.signal ?? "", ""), textField("Reminder", p.reminder ?? "", ""), choiceField("Mode", modes, p.mode ?? "", "←→ to change")] }
  }
  /** Enter in the form. Whatever's wrong shows in the form, which stays open. */
  function saveForm() {
    const f = st.form
    if (!f) return
    if (f.day !== st.day) return void (st.form = null)
    const now = deps.clock()
    if (f.what === "why") {
      if (saveWhy(f)) st.form = null
      return
    }
    if (f.what === "day") {
      const ok = change(() => {
        const was = file()
        const signal = valueOf(f, "Signal") || undefined
        writePlan(deps.dataDir, planOf(was, { signal, signalDone: signal === was.signal ? was.signalDone : undefined, reminder: valueOf(f, "Reminder") || undefined, mode: valueOf(f, "Mode") || undefined }), by("you"))
        return "Saved the day."
      })
      if (ok) st.form = null
      return
    }
    const title = valueOf(f, "What")
    const when = f.fields[1]
    const rows = plan().rows
    const row = rows.find((r) => blockKey(r) === f.block)
    // What the typed time is relative to: the time the form opened with.
    const [s0, e0] = f.what === "edit" && row ? [row.start, row.end] : st.formSpan
    const t = when.fresh ? { start: s0, end: e0 } : parseTimeEdit(when.text, s0, e0, st.day === now.ymd ? now.min : undefined)
    const fail = (why: string, field: number) => {
      f.error = why
      f.at = field
    }
    if (typeof t === "string") return fail(t, 1)
    if (toMin(t.end) >= 1440 || Number.isNaN(toMin(t.end))) t.end = "23:59"
    if (!title && f.what !== "log") return fail("Give it a name.", 0)
    if (f.what === "log" && st.day === now.ymd && toMin(t.end) > now.min) return fail(`That hasn't happened yet: it's ${hm(now.min)}.`, 1)
    const why = valueOf(f, "Why") || undefined
    const ok = change(() => {
      if (f.what === "log") return saveLog(title, t, valueOf(f, "Counts for"), why)
      const kind = valueOf(f, "Lane") as Kind
      if (f.what === "edit") {
        if (!row) throw new Error("that block is gone")
        const time = t.start !== row.start || t.end !== row.end
        const saved = put(row, { title, kind, start: t.start, end: t.end, moved: (row.event !== undefined && time) || row.moved, renamed: (row.event !== undefined && title !== row.title) || row.renamed, why }, why !== row.why ? why : undefined)
        st.data = null
        follow(blockKey(saved))
        return `${title}: ${t.start}-${t.end}.${row.event !== undefined && time ? " Kept here; your calendar still has the old time." : ""}`
      }
      const before = remembered().find((k) => k.title === title)
      const base = file()
      const add = checkRow({ start: t.start, end: t.end, title, kind, lever: kind === "lever" ? before?.lever : undefined, card: st.formCard ?? before?.card, why })
      const had = base.rows.map((r) => r.id)
      const saved = writePlan(deps.dataDir, planOf(base, { rows: [...base.rows, add] }), by("you", why))
      const made = saved.rows.find((r) => r.title === title && r.start === t.start && !had.includes(r.id))
      st.data = null
      if (made) follow(blockKey(made))
      return `Added ${title}, ${t.start}-${t.end}.`
    })
    if (ok) st.form = null
    else fail(st.flash ? st.flash.text : "Couldn't save it.", f.at)
  }
  function saveLog(title: string, t: { start: string; end: string }, to: string, why: string | undefined): string {
    const clear = entryOf({ start: t.start, end: t.end, title: "", source: "you" }, { block: "none" })
    if (!title) {
      writeActual(deps.dataDir, { date: st.day, entries: carve(written(), [clear]) }, by("you"))
      return `Cleared ${t.start}-${t.end}.`
    }
    const row = plan().rows.find((r) => blockKey(r) === to)
    if (!row && to !== "none") throw new Error("that block changed meanwhile; try again")
    // Logging a block again corrects it: the time it had before goes.
    const is = row ? mine(blockKey(row), row) : () => false
    const rest = written().filter((e) => !is(e))
    const block = row ? blockKey(put(row, happened(row))) : "none"
    const add = checkActual(entryOf({ start: t.start, end: t.end, title, source: "you" }, { block, why }))
    writeActual(deps.dataDir, { date: st.day, entries: carve(rest, [add]) }, by("you", why))
    return `Logged ${title}, ${t.start}-${t.end}${row ? "" : ", unplanned"}.`
  }
  /** Keys while the form is open. A known name brings its lane and length; changing what a log counts for brings its name. */
  function typeInForm(key: Key): boolean {
    const f = st.form
    if (!f) return false
    const [what, , last] = f.fields
    const titleBefore = what.text
    const pickBefore = last ? last.pick : 0
    const did = formKey(f, key, st.names, deps.clock().min)
    if (did === "cancel") st.form = null
    else if (did === "save") saveForm()
    else if (f.what === "new" && what.text !== titleBefore) {
      const k = remembered().find((x) => x.title === what.text)
      if (k) {
        if (last.fresh) last.pick = Math.max(0, LANES.findIndex((c) => c.value === k.kind))
        if (f.fields[1].fresh && k.minutes >= 5) {
          const end = hm(Math.min(1439, toMin(st.formSpan[0]) + k.minutes))
          st.formSpan = [st.formSpan[0], end]
          setTime(f.fields[1], st.formSpan[0], end)
        }
      }
    } else if (f.what === "log" && last.pick !== pickBefore && (what.fresh || !what.text)) {
      const r = plan().rows.find((x) => blockKey(x) === last.choices[last.pick].value)
      what.text = r ? r.title : ""
    }
    return true
  }

  // ---------- dragging on the lanes ----------
  /** What a press picked up; it becomes st.drag once the pointer moves. */
  let held: Drag | null = null
  /** Where a drag would land now: its quarter hours and its lane. */
  function landing(d: Drag): { start: number; end: number; lane: LaneId } {
    const v = st.lanesView
    if (!v) return { start: d.start, end: d.end, lane: d.lane }
    const row = v.top + Math.max(v.y, Math.min(d.y, v.bottom - 1)) - v.y
    const by = (row - d.grab) * v.scale
    // Zoomed in to 5 minutes a row, it lands on 5 minutes.
    const grid = Math.min(SNAP, v.scale < 10 ? v.scale : SNAP)
    const snap = (m: number) => Math.round(m / grid) * grid
    if (d.what === "new") {
      const start = Math.min(Math.min(row, d.grab) * v.scale, 1439 - grid)
      return { start, end: Math.max(start + grid, Math.min(1439, (Math.max(row, d.grab) + 1) * v.scale)), lane: d.lane }
    }
    if (d.what === "end") return { start: d.start, end: by ? Math.max(d.start + 5, Math.min(1439, snap(d.end + by))) : d.end, lane: d.lane }
    const length = d.end - d.start
    const start = by ? Math.max(0, Math.min(1439 - length, snap(d.start + by))) : d.start
    const over = v.lanes.find((k) => d.x >= k.x && d.x < k.x + k.w)
    return { start, end: start + length, lane: over && over.id !== "ACTUAL" ? over.id : d.lane }
  }
  /** The blocks a drag takes along, and how far. */
  function taken(d: Drag): { rows: Row[]; shift: number } {
    if (!d.push || d.what === "new") return { rows: [], shift: 0 }
    const to = landing(d)
    return d.what === "end" ? { rows: following(d.key, d.end), shift: to.end - d.end } : { rows: following(d.key, d.start), shift: to.start - d.start }
  }
  const drag = createDrag({
    threshold: 1,
    cancelOnEscape: true,
    onStart: () => {
      st.drag = held
      st.lastClick = { spot: "", at: 0 }
    },
    onMove: (s: DragSample) => {
      const v = st.lanesView
      if (!st.drag || !v) return
      st.drag.x = s.x
      st.drag.y = s.y
      // At the edge the lanes scroll along.
      if (s.y <= v.y - 1) scrollLanes(-1)
      else if (s.y >= v.bottom) scrollLanes(1)
    },
    onEnd: (_s: DragSample, canceled: boolean) => {
      const d = st.drag
      if (d && !canceled) drop(d)
      st.drag = null
    },
  })
  /** The button is let go: the block moves there, or the form opens on the stretch marked out. */
  function drop(d: Drag) {
    const to = landing(d)
    if (d.what === "new") {
      openAt(() => openNew(to.start, KIND_OF[to.lane], to.end))
      return
    }
    if (to.start === d.start && to.end === d.end && to.lane === d.lane) return
    // The press that started a drag is not half of a double-click.
    st.lastClick = { spot: "", at: 0 }
    const row = plan().rows.find((r) => blockKey(r) === d.key)
    if (!row) return say("Nothing changed: that block changed meanwhile; try again")
    const time = to.start !== d.start || to.end !== d.end
    change(() => {
      const kind = to.lane !== d.lane ? KIND_OF[to.lane] : row.kind
      const rest = taken(d)
      const own: Move = { key: d.key, patch: { start: hm(to.start), end: hm(to.end), kind, moved: (row.event !== undefined && time) || row.moved } }
      const saved = putAll([own, ...(rest.shift ? pushed(rest.rows, rest.shift) : [])])
      st.data = null
      follow(blockKey(saved))
      return `${row.title}: ${hm(to.start)}-${hm(to.end)}${to.lane !== d.lane ? `, ${laneName(to.lane)} now` : ""}${along(rest.shift ? rest.rows.length : 0)}. u puts it back.`
    })
  }
  const laneName = (id: LaneId): string => (LANES.find((c) => c.value === KIND_OF[id]) ?? LANES[0]).label

  // ---------- the block menu: Space or a right-click ----------
  const menuKeys = createListNavigation({ loop: true })
  const menu = createPopup({
    open: {
      get: () => st.menu !== null,
      set: (open: boolean) => {
        if (!open) st.menu = null
        return true
      },
    },
    // Not modal: a click on one of its lines comes to keys() like any other.
    modal: () => false,
    closeOnOutsidePress: () => true,
    keysFirst: (key: Key) => menuKey(key),
    placement: () => ({ side: "bottom", align: "start" }),
  })
  /** What can be done to the focused block now, most used first. Each line is a key that works without the menu too. */
  function openMenu(x: number, y: number) {
    const row = focused()
    if (!row) return say("No block here. Press n to add one.")
    const items: MenuItem[] = []
    const add = (key: string, label: string) => {
      items.push({ key, label, run: () => void keys(charKey(key)) })
    }
    add("e", "Change it")
    if (st.day <= deps.clock().ymd) {
      const v = verdictsFor(st.day)[plan().rows.indexOf(row)]
      add("d", v?.state === "done" ? "Not done after all" : "Done")
      add("l", "Log what really happened")
    }
    add("x", row.skipped ? "Count it again" : "Skip: it couldn't happen")
    add("w", "Write why")
    add(">", "Push it and the rest 15 min later")
    LANES.forEach((c, i) => {
      if (c.value !== KIND_OF[laneOf(row)]) add(`${i + 1}`, `Put it in ${c.label}`)
    })
    if (row.card) add("o", "Open its task")
    add("D", "Take it off the day")
    st.menu = { title: truncate(row.title, 28), items, at: 0, x, y, rect: NOWHERE }
  }
  function runMenu(i: number) {
    const m = st.menu
    if (!m || !m.items[i]) return
    st.menu = null
    m.items[i].run()
  }
  /** Keys while the menu is open: all but Esc, which closes it. */
  function menuKey(key: Key): boolean {
    const m = st.menu
    if (!m || key.name === "escape") return false
    const ch = key.name === "char" ? key.text : ""
    const to = menuKeys.moveIndex(m.items.length, m.at, key)
    if (to !== null) m.at = to
    else if (key.name === "enter") runMenu(m.at)
    else if (ch === " " || ch === "q") st.menu = null
    else runMenu(m.items.findIndex((it) => it.key === ch))
    return true
  }
  function menuMouse(m: { action: string; button: string; x: number; y: number }): boolean {
    const open = st.menu
    if (!open) return false
    const i = m.y - open.rect.y
    const on = i >= 0 && i < open.items.length && m.x >= open.rect.x && m.x < open.rect.x + open.rect.columns
    if (!on || (m.action === "move" && open.at === i)) return false
    if (m.action === "move") open.at = i
    else if (m.action === "press" && m.button === "left") runMenu(i)
    else return false
    return true
  }
  function drawMenu(frame: Frame, m: Menu) {
    const columns = Math.max(m.title.length + 6, ...m.items.map((it) => it.label.length + 8))
    const rows = m.items.length + 2
    const at = menu.place({ x: m.x, y: m.y }, { columns, rows }, frame.rect).rect
    m.rect = boxAt(frame, at, m.title)
    m.items.forEach((it, i) => {
      if (i >= m.rect.rows) return
      const bg = i === m.at ? SEL_BG_DARK : BOX_BG
      const y = m.rect.y + i
      text(frame, m.rect.x, y, " ".repeat(m.rect.columns), { bg })
      text(frame, m.rect.x, y, it.key, { fg: LAV, bg, bold: true })
      text(frame, m.rect.x + 3, y, truncate(it.label, m.rect.columns - 3), { fg: it.key === "D" ? RED : TXT.primary, bg })
    })
    menu.register(frame, { id: "menu", owner: "menu", rect: at })
  }

  // ---------- habits, clicked in the side panel ----------
  /** A habit's blocks on a day. */
  const habitRows = (h: Habit, ymd: string): number[] => {
    const out: number[] = []
    const rows = loadPlan(deps.dataDir, ymd, st.cache.calendar.events).plan.rows
    for (let i = 0; i < rows.length; i++) if (isHabit(h, rows[i])) out.push(i)
    return out
  }
  /**
   * A click on a habit's day: done, or not after all. It answers for that day's block, so the plan
   * says the same; a day it wasn't planned (or that was logged by hand) goes in the habit's own log.
   */
  function toggleHabit(h: Habit, ymd: string) {
    const today = deps.clock().ymd
    const first = gameStart(data().streaks, today)
    if (ymd < first) return say(`Your score starts on ${shortDate(first)}; days before it don't count.`)
    const done = h.days.some((d) => d.date === ymd && d.result === "Done")
    const planned = habitRows(h, ymd)
    const before = readStreaks(deps.dataDir)
    const mark = before.habits.find((x) => x.name === h.name)
    if (!mark) return
    if (planned.length && !mark.days.some((d) => d.date === ymd)) {
      onDay(ymd, () => {
        const rows = plan().rows
        const verdicts = verdictsFor(ymd)
        const i = planned.find((k) => (done ? verdicts[k]?.state === "done" : !rows[k].skipped)) ?? planned[0]
        const row = rows[i]
        change(() => (done ? takeBack(row, verdicts[i]) : markDone(row)))
      })
      return
    }
    try {
      const habits = before.habits.map((x): Habit => {
        if (x !== mark) return x
        const days = x.days.filter((d) => d.date !== ymd)
        if (!done) days.push({ date: ymd, result: "Done" })
        else if (planned.length) days.push({ date: ymd, result: "No" })
        days.sort((a, b) => (a.date < b.date ? -1 : 1))
        return { name: x.name, card: x.card, days, skips: x.skips }
      })
      writeStreaks(deps.dataDir, { levers: before.levers, habits, excused: before.excused }, by("you"))
      const what = `${h.name}, ${shortDate(ymd)}: ${done ? "not done" : "done"}.`
      st.data = null
      st.undo.push({ day: ymd, what, plan: newPlan(ymd), actual: [], after: "", log: { before, after: JSON.stringify(readStreaks(deps.dataDir)) }, files: [], apart: true })
      say(`${what} u undoes it.`)
    } catch (err) {
      say(`Nothing changed: ${(err as Error).message}`)
    }
  }
  /** A click on a habit's name. */
  function openHabit(h: Habit, x: number, y: number) {
    const now = deps.clock()
    const items: MenuItem[] = []
    const done = h.days.some((d) => d.date === now.ymd && d.result === "Done")
    items.push({ key: "d", label: done ? "Not done today after all" : "Done today", run: () => toggleHabit(h, now.ymd) })
    items.push({ key: "n", label: "Plan it today", run: () => planHabit(h) })
    const next = everyBlock(deps.dataDir, now.ymd, now.ymd, st.cache.calendar.events).find((b) => isHabit(h, b.row) && (b.day > now.ymd || (b.day === now.ymd && toMin(b.row.start) > now.min)))
    if (next) items.push({ key: "g", label: `Go to the next one: ${next.day === now.ymd ? "today" : shortDate(next.day)} ${next.row.start}`, run: () => goBlock(next.day, blockKey(next.row)) })
    items.push({ key: "/", label: "Every time it was planned", run: () => openFind(h.name) })
    st.menu = { title: truncate(h.name, 28), items, at: 0, x, y, rect: NOWHERE }
  }
  /** The new-block form for a habit, as long as it usually is. */
  function planHabit(h: Habit) {
    const today = deps.clock().ymd
    if (st.day !== today) goto(today)
    openAt(() => openNew(null, "habit"))
    const f = st.form as Form | null
    if (!f) return
    const usual = remembered().find((k) => nameOf(k.title) === nameOf(h.name))
    f.fields[0].text = usual ? usual.title : h.name
    f.fields[0].fresh = false
    f.at = 1
    if (usual && usual.minutes >= 5) {
      st.formSpan = [st.formSpan[0], hm(Math.min(1439, toMin(st.formSpan[0]) + usual.minutes))]
      setTime(f.fields[1], st.formSpan[0], st.formSpan[1])
    }
  }
  /** Shows a day with one of its blocks selected. */
  function goBlock(day: string, block: string) {
    st.big = false
    if (st.day !== day) goto(day)
    st.scrollMin = null
    follow(block)
  }

  // ---------- /: find a block on any day ----------
  const findKeys = createListNavigation({ page: () => Math.max(1, (st.find?.rect.rows ?? 10) - 1) })
  function openFind(query = "") {
    const f: Finder = { query, lines: [], blocks: [], filter: createFilter(), at: 0, top: 0, rect: NOWHERE }
    for (const { day, row } of everyBlock(deps.dataDir, st.day, deps.clock().ymd, st.cache.calendar.events)) {
      f.lines.push(`${`${dayName(day)} ${shortDate(day)}`.padEnd(11)}${row.start}  ${row.title}`)
      f.blocks.push({ day, block: blockKey(row) })
    }
    st.find = f
  }
  function goFind(i: number) {
    const f = st.find
    if (!f || i < 0 || i >= f.filter.count) return
    const to = f.blocks[f.filter.at(i)]
    st.find = null
    goBlock(to.day, to.block)
  }
  function findKey(key: Key): boolean {
    const f = st.find
    if (!f) return false
    if (key.name === "escape") {
      st.find = null
      return true
    }
    if (key.name === "enter") {
      goFind(f.at)
      return true
    }
    const was = f.query
    if (key.name === "backspace") f.query = key.alt || key.ctrl ? "" : f.query.slice(0, -1)
    else if (key.name === "char" && key.ctrl && key.text === "u") f.query = ""
    else if ((key.name === "char" && !key.ctrl && !key.alt) || key.name === "paste") f.query += key.text.replace(/[\r\n]+/g, " ")
    else {
      const to = findKeys.moveIndex(f.filter.count, f.at, key)
      if (to !== null) f.at = to
    }
    if (f.query !== was) {
      f.at = 0
      f.top = 0
    }
    return true
  }
  function findMouse(m: { action: string; button: string; x: number; y: number }): boolean {
    const f = st.find
    if (!f) return false
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      f.at = Math.max(0, Math.min(f.filter.count - 1, f.at + (m.action === "scroll-up" ? -1 : 1)))
      return true
    }
    if (m.action !== "press" || m.button !== "left") return false
    const i = m.y - f.rect.y
    if (i >= 0 && i < f.rect.rows && m.x >= f.rect.x && m.x < f.rect.x + f.rect.columns) goFind(f.top + i)
    return true
  }
  function drawFind(frame: Frame, f: Finder) {
    f.filter.update(f.lines, f.query)
    if (!f.filter.done) frame.animate()
    const r = box(frame, 74, Math.min(22, frame.rect.rows - 4), "Find a block")
    const bg = BOX_BG
    const x = text(frame, r.x, r.y, "/ ", { fg: LAV, bg, bold: true })
    const count = `${f.filter.count}`
    const room = r.columns - 4 - count.length
    const end = text(frame, x, r.y, f.query.length > room ? "…" + f.query.slice(1 - room) : f.query, { fg: TXT.primary, bg, bold: true })
    text(frame, end, r.y, "▏", { fg: SEL_MARK_DARK, bg })
    text(frame, r.x + r.columns - count.length, r.y, count, { fg: TXT.faint, bg })
    f.rect = { x: r.x, y: r.y + 2, columns: r.columns, rows: r.rows - 2 }
    if (!f.filter.count) text(frame, r.x, f.rect.y, "No block with that name or date.", { fg: TXT.secondary, bg })
    f.at = Math.max(0, Math.min(f.at, f.filter.count - 1))
    f.top = scrollIntoView(f.top, f.at, f.rect.rows, f.filter.count)
    for (let k = 0; k < f.rect.rows && f.top + k < f.filter.count; k++) {
      const line = f.filter.at(f.top + k)
      const on = f.top + k === f.at
      const rowBg = on ? SEL_BG_DARK : bg
      const y = f.rect.y + k
      text(frame, r.x, y, " ".repeat(r.columns), { bg: rowBg })
      const past = f.blocks[line].day < deps.clock().ymd
      drawMatches(frame, r.x, y, truncate(f.lines[line], r.columns), f.query, { fg: past && !on ? TXT.secondary : TXT.primary, bg: rowBg }, undefined, { fg: ASK, bg: rowBg, bold: true })
    }
  }

  // ---------- c: the blocks nobody answered for ----------
  /** Shows the first question that's still open, on its day; closes when none is left. */
  function ask() {
    if (!st.asking) return
    const open = questions()
    st.asking = st.asking.filter((q) => open.some((o) => o.day === q.day && o.block === q.block))
    const q = st.asking[0]
    if (!q) {
      st.asking = null
      say(open.length ? `${open.length} left for later.` : "All caught up.")
      return
    }
    if (st.day !== q.day) goto(q.day)
    follow(q.block)
    st.scrollMin = null
  }
  function startAsking() {
    if (!questions().length) return say("Nothing to confirm: every past lever and habit has an answer.")
    // The first save gives a day's blocks their permanent ids. Do it now, so an answer to one
    // question doesn't change what the others point at.
    const back = st.day
    for (const day of new Set(questions().map((q) => q.day))) {
      st.day = day
      const f = file()
      if (f.rows.some((r) => r.id === undefined)) writePlan(deps.dataDir, f, by("you"))
    }
    st.day = back
    st.data = null
    st.asking = questions()
    ask()
  }
  function answer(key: Key): boolean {
    const row = focused()
    const ch = key.name === "char" ? key.text : ""
    if (key.name === "escape" || ch === "q" || !row) st.asking = null
    else if (ch === "y" || ch === "d" || key.name === "enter") change(() => markDone(row))
    else if (ch === "n") {
      if (change(() => notDone(row))) openWhy()
    } else if (ch === "x") toggleSkip()
    else if (ch === "l") openAt(() => openLog(row))
    else if (ch === " " || key.name === "tab" || key.name === "right") st.asking?.shift()
    else if (ch === "u") {
      // The block whose answer was taken back is a question again.
      undo()
      st.asking = questions()
    }
    if (!st.form) ask()
    return true
  }
  /** Opens a form and remembers the time it starts from, which "+15" and "45m" are relative to. */
  function openAt(open: () => void) {
    st.form = null
    open()
    const f = st.form as Form | null
    if (!f) return
    const [a, b] = f.fields[1].text.split("-")
    st.formSpan = [a, b]
  }

  function rowStyle(row: Row, isPast: boolean, bg: Color | undefined, bold = false): StyleInput {
    if (isPast) return { fg: TXT.faint, bg }
    if (row.kind === "lever") return { fg: LEVER, bg, bold: true }
    if (row.kind === "habit") return { fg: LAV, bg, bold: true }
    return { fg: row.kind === "open" || row.kind === "buffer" ? TXT.secondary : TXT.primary, bg, bold }
  }

  /** A block's verdict as one sign: ✓ done, ≈ assumed done, ✗ not done, – skipped, ? nobody knows yet. Blocks that don't count only show what's known. */
  function markOf(row: Row, v: Verdict | undefined): { sign: string; fg: Color } | null {
    if (!v || v.state === "ahead") return null
    if (v.state === "done") return { sign: v.how === "usual" ? "≈" : "✓", fg: DONE }
    if (v.state === "skipped") return { sign: "–", fg: TXT.faint }
    if (v.state === "missed") return { sign: "✗", fg: MISSED }
    return counts(row) ? { sign: "?", fg: ASK } : null
  }

  /** The layered calendar: a time axis and one lane per layer. */
  function layered(frame: Frame, r: Rect, now: Wall, p: Plan, overlay = false) {
    const rows = p.rows
    if (!rows.length) {
      text(frame, r.x + 2, r.y + 1, "Nothing planned for this day.", S.secondary)
      text(frame, r.x + 2, r.y + 2, sources.length ? "Press n to add a block, or r to fetch your calendar." : "Press n to add a block, or connect a calendar: usman calendar add.", S.faint)
      return
    }
    const gridRows = r.rows - 1
    // What was recorded that day gets a thin strip on the right, when there is any.
    const traces = tracesOn(st.day)
    const whole = r
    if (traces.length) r = { x: r.x, y: r.y, columns: r.columns - STRIP, rows: r.rows }
    const g = layDay(rows, gridRows, st.cache.layout.zoom)
    const pos = posOf(rows, now)
    const sel = selected(rows, pos)
    const verdicts = verdictsFor(st.day)
    const GUT = 6
    const laneX0 = r.x + GUT
    const moving = st.drag ? [st.drag.key, ...taken(st.drag).rows.map(blockKey)] : []
    // Lane widths follow what each lane needs to show its titles whole, within what fits.
    const n = g.lanes.length
    const room = r.columns - GUT - (n - 1)
    const need = g.lanes.map(() => 12)
    for (const b of g.placed) {
      const row = rows[b.i]
      const len = b.actual ? 6 + (row.actual || "").length : 8 + row.title.length
      need[b.lane] = Math.max(need[b.lane], Math.min(36, len))
    }
    // What happened, by lane. Lane widths ignore it, so the lanes sit where they do in the plan view.
    const real = overlay ? placeActual(rows, g) : []
    const total = need.reduce((a, v) => a + v, 0)
    const widths = need.map((v) => Math.max(8, Math.floor((v / total) * room)))
    if (total <= room) for (let k = 0; k < n; k++) widths[k] = need[k] + Math.floor((room - total) / n)
    const xs: number[] = []
    let acc = laneX0
    for (let k = 0; k < n; k++) {
      xs.push(acc)
      acc += widths[k] + 1
    }
    const lx = (k: number) => xs[k]
    const lw = (k: number) => widths[k]
    // Opens on 07:00; scrolls further only to keep the selected block (or now) in view.
    // A hand scroll (wheel, PgUp/PgDn) wins until the selection or the day changes.
    const maxTop = Math.max(0, g.height - gridRows)
    let top = Math.min(rowAt(g, VIEW_FROM), maxTop)
    if (st.scrollMin !== null) top = Math.max(0, Math.min(rowAt(g, st.scrollMin), maxTop))
    else {
      const selBlock = g.placed.find((b) => b.i === sel && !b.actual)
      const focus = selBlock ? selBlock.y0 : st.day === now.ymd ? rowAt(g, now.min) : -1
      const span = selBlock ? selBlock.y1 - selBlock.y0 + 1 : 1
      if (focus >= 0 && (focus < top || focus + span > top + gridRows)) top = Math.max(0, Math.min(focus - Math.floor(gridRows / 3), maxTop))
    }
    st.lanesView = { scale: g.scale, rows: gridRows, height: g.height, top, y: r.y + 1, bottom: r.y + r.rows, lanes: g.lanes.map((id, k) => ({ id, x: xs[k], w: widths[k] })) }
    const gy = r.y + 1
    const yOf = (row: number) => gy + row - top
    const visible = (y: number) => y >= gy && y < gy + gridRows
    // Cells holding text or block edges; the now line goes around them.
    const solid = new Set<number>()
    const mark = (x: number, y: number, len: number) => {
      for (let i = 0; i < len; i++) solid.add(y * 4096 + x + i)
    }

    g.lanes.forEach((id, k) => text(frame, lx(k), r.y, truncate(id, lw(k)), S.lane))

    // Hour lines.
    for (let m = g.from; m <= g.to; m += 60) {
      const y = yOf(rowAt(g, m))
      if (!visible(y)) continue
      text(frame, r.x, y, hm(m), S.faint)
      text(frame, laneX0, y, "┄".repeat(Math.max(0, r.columns - GUT)), S.hourRule)
    }

    for (const b of g.placed) {
      const row = rows[b.i]
      const x = lx(b.lane)
      const laneW = lw(b.lane)
      if (b.actual) {
        const y = yOf(b.y0)
        if (!visible(y)) continue
        text(frame, x, y, " ".repeat(laneW), 0)
        const end = text(frame, x, y, truncate(`${row.start} ${row.actual}`, laneW), S.actual)
        mark(x, y, end - x)
        continue
      }
      const isCur = b.i === pos.current
      const isSel = b.i === sel
      const isPast = over(row, now) && !isCur
      // Picked up: it fades where it was while its outline follows the pointer.
      const away = moving.length > 0 && moving.includes(blockKey(row))
      const bg: Color | undefined = away ? undefined : isCur ? CUR_BG : isSel ? selBg : undefined
      // Past blocks keep their own colors, only a touch lighter; the ✓ says whether they happened.
      const st0 = rowStyle(row, false, undefined)
      const edge = { fg: (isPast ? TXT.secondary : st0.fg) as Color }
      // Body: an edge on the left and a dithered fill, denser for the current block.
      const bodyRows = b.y1 - b.y0
      if (bodyRows > 0) {
        const y0 = yOf(b.y0 + 1)
        const body = { x: x + 1, y: y0, columns: laneW - 1, rows: bodyRows }
        // In the actual view the plan keeps its colors, a little lighter; what happened is a solid bar over them.
        const ramp = away ? RAMP.dim : isCur && !overlay ? RAMP.red : row.kind === "lever" ? RAMP.lever : row.cal ? (ramps.get(row.cal) ?? RAMP.block) : RAMP.block
        const dens = (isCur ? 0.95 : isPast ? 0.8 : 0.9) * (overlay ? 0.75 : 1)
        // Blank the body first so the hour rules don't show through.
        for (let yy = 0; yy < bodyRows; yy++) if (visible(y0 + yy)) text(frame, x, y0 + yy, " ".repeat(laneW), 0)
        rampRect(frame, body, ramp, (u, v) => dens * (1 - 0.9 * u) ** 1.4 * (1 - 0.2 * v), gy, gridRows)
        for (let yy = 0; yy < bodyRows; yy++) {
          const y = y0 + yy
          if (!visible(y)) continue
          st.hits.push({ x0: x, x1: x + laneW, y, i: b.i, last: yy === bodyRows - 1 })
          // The focused block's edge is a bright bar, so it stands out on any background.
          if (isSel) text(frame, x, y, yy === bodyRows - 1 ? "╹" : "┃", { fg: selMark, bold: true })
          else text(frame, x, y, yy === bodyRows - 1 ? "╵" : "│", edge)
          mark(x, y, 1)
        }
      }
      const y = yOf(b.y0)
      if (!visible(y)) continue
      st.hits.push({ x0: x, x1: x + laneW, y, i: b.i, last: false })
      text(frame, x, y, " ".repeat(laneW), bg ? { bg } : 0)
      let cx = x
      cx = text(frame, cx, y, row.start + " ", { fg: isPast && !isSel ? TXT.secondary : isCur || isSel ? TXT.primary : TXT.secondary, bg, bold: isSel })
      // No card number here: the footer shows the selected block's card.
      const tst = isPast ? { ...rowStyle(row, false, bg), fg: row.kind === "lever" ? LEVER : row.kind === "habit" ? LAV : TXT.secondary, bold: false } : rowStyle(row, false, bg, isCur && !overlay)
      const m = markOf(row, verdicts[b.i])
      // In a tight lane the sign's own space goes to the title.
      if (m) cx = text(frame, cx, y, m.sign + (row.title.length + 2 <= x + laneW - cx || laneW > 20 ? " " : ""), { fg: m.fg, bg, bold: true })
      text(frame, cx, y, truncate(row.title, Math.max(1, x + laneW - cx)), row.skipped || away ? { fg: TXT.faint, bg } : tst)
      if (row.title.length > x + laneW - cx) spot({ x, y, columns: laneW, rows: 1 }, `${row.title}\n${row.start}-${row.end}`)
      mark(x, y, laneW)
    }

    if (traces.length)
      for (let y = gy; y < gy + gridRows; y++) {
        const from = g.from + (y - gy + top) * g.scale
        if (from >= 1440) break
        const x = whole.x + whole.columns - STRIP
        const s = stripRow(traces, st.day, from, from + g.scale)
        drawStripRow(frame, x, y, s)
        const t = s.trace
        if (t) spot({ x, y, columns: STRIP, rows: 1 }, `${s.tip}\nClick to look into it.`, () => lookAt(t))
      }

    if (overlay) drawActual(frame, real, g, xs, widths, yOf, visible, mark)

    // Now line: across every lane, around text and edges.
    if (st.day === now.ymd && now.min >= g.from && now.min < g.to) {
      const y = yOf(rowAt(g, now.min))
      if (visible(y)) {
        const line = `── ${hm(now.min)} ` + "─".repeat(Math.max(0, r.columns))
        for (let i = 0; i < r.columns; i++) {
          if (solid.has(y * 4096 + r.x + i)) continue
          text(frame, r.x + i, y, line[i], S.nowLine)
        }
      }
    }
    if (st.drag) drawGhost(frame, st.drag, g, xs, widths, yOf, visible)
    if (g.height > gridRows) {
      if (top > 0) text(frame, r.x + r.columns - 1, gy, "↑", S.faint)
      if (top + gridRows < g.height) text(frame, r.x + r.columns - 1, gy + gridRows - 1, "↓", S.faint)
    }
  }

  /** The block being dragged, where it would land, with its new times, and the ones it takes along. */
  function drawGhost(frame: Frame, d: Drag, g: DayGrid, xs: number[], widths: number[], yOf: (row: number) => number, visible: (y: number) => boolean) {
    const outline = (id: LaneId, start: number, end: number, title: string, main: boolean) => {
      const lane = g.lanes.indexOf(id)
      if (lane < 0) return
      const bg = main ? SEL_BG_DARK : BOX_BG
      const y0 = yOf(rowAt(g, start))
      const y1 = Math.max(y0, yOf(Math.ceil((end - g.from) / g.scale) - 1))
      for (let y = y0; y <= y1; y++) {
        if (!visible(y)) continue
        text(frame, xs[lane], y, " ".repeat(widths[lane]), { bg })
        text(frame, xs[lane], y, "┃", { fg: LAV, bg, bold: main })
      }
      const times = main ? `${hm(start)}-${hm(end)}` : hm(start)
      if (visible(y0)) text(frame, xs[lane] + 1, y0, truncate(`${times} ${title}`, widths[lane] - 1), { fg: main ? SEL_MARK_DARK : TXT.secondary, bg, bold: main })
    }
    const rest = taken(d)
    for (const r of rest.rows) {
      const start = Math.max(0, Math.min(1438, toMin(r.start) + rest.shift))
      outline(laneOf(r), start, Math.max(start + 1, Math.min(1439, toMin(r.end) + rest.shift)), r.title, false)
    }
    const to = landing(d)
    outline(to.lane, to.start, to.end, d.title || "New block", true)
  }

  /** Each stretch of what happened, with the lane of the planned block it overlaps most (else the last). */
  function placeActual(rows: Row[], g: DayGrid): Happened[] {
    return data().actual.map((e): Happened => {
      const own = blockOf(e, rows)
      const home = own >= 0 ? g.placed.find((pb) => pb.i === own && !pb.actual) : undefined
      if (home) return { e, lane: home.lane, planned: rows[own], same: true }
      const a = toMin(e.start)
      const b = toMin(e.end)
      let best: Placed | null = null
      let most = 0
      for (const pb of g.placed) {
        if (pb.actual) continue
        const row = rows[pb.i]
        const o = Math.min(b, toMin(row.end)) - Math.max(a, toMin(row.start))
        if (o > most) {
          most = o
          best = pb
        }
      }
      return { e, lane: best ? best.lane : g.lanes.length - 1, planned: best ? rows[best.i] : null, same: false }
    })
  }

  /**
   * What actually happened, over the faded plan: each stretch sits in the lane of the planned block
   * it overlaps most (or the last lane, if nothing was planned then), on the right part of the lane so
   * the plan's start and title stay readable on the left. Solid red bars against the plan's dots:
   * a heavy ┃ edge, a flat dark-red fill, and the title with how long it lasted. ✓ when it matches the
   * plan, → when it replaced it. What you or an agent wrote is red; ActivityWatch's guesses are blue.
   */
  function drawActual(
    frame: Frame,
    real: Happened[],
    g: DayGrid,
    xs: number[],
    widths: number[],
    yOf: (row: number) => number,
    visible: (y: number) => boolean,
    mark: (x: number, y: number, len: number) => void,
  ) {
    // Guesses first, so what you or an agent wrote is drawn over them where two stretches share a
    // screen row (at 20 or 30 minutes a row, 23:20-23:38 and a guess from 23:38 start on the same one).
    const ordered = [...real.filter((x) => x.e.source === "aw"), ...real.filter((x) => x.e.source !== "aw")]
    for (const { e, lane, planned, same } of ordered) {
      const a = toMin(e.start)
      const b = toMin(e.end)
      const label = `${same ? "✓" : planned ? "→" : "+"} ${e.source === "aw" && same && planned ? planned.title : e.title}`
      // The plan's title shows to the left, unless this one needs the room: then only its start time does.
      const wide = Math.min(ACT_OFF, Math.max(5, Math.floor(widths[lane] * 0.45)))
      const off = label.length + 2 > widths[lane] - wide ? Math.max(1, Math.min(5, widths[lane] - label.length - 3)) : wide
      const x = xs[lane] + off
      const w = widths[lane] - off
      if (w < 4) continue
      const y0 = yOf(rowAt(g, a))
      const y1 = Math.max(y0, yOf(rowAt(g, b)) - 1)
      const guess = e.source === "aw"
      const fg = guess ? GUESS : REAL
      const dim = guess ? GUESS_DIM : REAL_DIM
      const bgc = guess ? GUESS_BG : REAL_BG
      const mins = b - a
      const dur = mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ""}` : `${mins}m`
      for (let y = y0; y <= y1; y++) {
        if (!visible(y)) continue
        text(frame, x, y, " ".repeat(w), { bg: bgc })
        text(frame, x, y, guess ? "╏" : "┃", { fg, bg: bgc })
        mark(x, y, w)
      }
      if (visible(y0)) {
        // The title comes first; the length only shows when both fit.
        const fits = label.length + 2 + dur.length <= w - 3
        text(frame, x + 2, y0, truncate(label, Math.max(1, w - 2)), { fg, bg: bgc, bold: !guess })
        if (fits) text(frame, x + w - dur.length - 1, y0, dur, { fg: dim, bg: bgc })
      }
    }
  }

  /** The flat list, on `v`. */
  function list(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    const pos = posOf(rows, now)
    if (!rows.length) return layered(frame, r, now, p)
    const sel = selected(rows, pos)
    const verdicts = verdictsFor(st.day)
    const lines: ({ t: "row"; i: number } | { t: "now" })[] = []
    rows.forEach((_row, i) => {
      if (pos.gapBefore === i) lines.push({ t: "now" })
      lines.push({ t: "row", i })
    })
    if (pos.gapBefore === rows.length) lines.push({ t: "now" })
    const selLine = lines.findIndex((l) => l.t === "row" && l.i === sel)
    const top = Math.max(0, Math.min(selLine - Math.floor(r.rows / 3), lines.length - r.rows))
    for (let k = 0; k < r.rows && top + k < lines.length; k++) {
      const y = r.y + k
      const l = lines[top + k]
      if (l.t === "now") {
        const label = `── ${hm(now.min)} `
        text(frame, r.x, y, label + "─".repeat(Math.max(0, r.columns - label.length)), S.nowLine)
        continue
      }
      const row = rows[l.i]
      const isCur = l.i === pos.current
      const isSel = l.i === sel
      const bg: Color | undefined = isCur ? CUR_BG : isSel ? selBg : undefined
      const isPast = over(row, now) && !isCur
      st.hits.push({ x0: r.x, x1: r.x + r.columns, y, i: l.i, last: false })
      if (bg) text(frame, r.x, y, " ".repeat(r.columns), { bg })
      if (isSel) text(frame, r.x, y, "▌", { fg: selMark, bg })
      text(frame, r.x + 1, y, `${row.start}-${row.end}`, { fg: isPast && !isSel ? TXT.faint : isSel ? TXT.primary : TXT.secondary, bg, bold: isSel })
      const card = row.card ? `#${row.card}` : ""
      // The same sign as in the lanes; the title takes its color.
      const m = markOf(row, verdicts[l.i])
      if (m) text(frame, r.x + 13, y, m.sign, { fg: m.fg, bg, bold: true })
      const base = rowStyle(row, isPast, bg, isCur)
      const style = m ? { fg: m.fg, bg } : isSel && isPast ? { fg: TXT.secondary, bg } : base
      text(frame, r.x + 16, y, truncate(row.title, r.columns - 16 - 14), style)
      if (row.kind === "lever" && row.lever) text(frame, r.x + r.columns - 12, y, truncate(row.lever, 6), { fg: isPast ? TXT.faint : LEVER, bg })
      if (card) text(frame, r.x + r.columns - card.length, y, card, { fg: TXT.faint, bg })
    }
  }

  function selected(rows: Row[], pos: { current: number; gapBefore: number }): number {
    if (st.selection.mode === "pinned" && st.selection.index < rows.length) return st.selection.index
    if (pos.current >= 0) return pos.current
    if (pos.gapBefore >= 0) return Math.min(pos.gapBefore, rows.length - 1)
    return 0
  }

  // ---------- side panel ----------
  /** The hands from the Creation of Adam, Atkinson-dithered in lavender. Returns rows used. */
  function art(frame: Frame, r: Rect): number {
    if (st.art === undefined) st.art = loadPpm(join(deps.assetsDir ?? join(deps.dataDir, "..", "assets"), "hands.ppm"))
    if (!st.art || r.rows < 4) return 0
    const rows = r.rows
    brailleArt(frame, { x: r.x, y: r.y, columns: r.columns, rows }, st.art, HANDS, ["#4750b0", "#7681ea", "#9aa5ff", "#c9ceff"])
    return rows
  }

  /**
   * The compounding curve. Year view: a year of full days (1.01^t, 37.8x) against a year of missed
   * ones (0.99^t), with the real p riding near 1.00 at the start: progress that looks like nothing
   * for months. Log view: the same year where steady 1% is a straight line. Month view: the first 30 days.
   * The wheel zooms any of them and a drag moves along it; the dotted blue line is where your last two weeks lead.
   */
  function chart(frame: Frame, r: Rect, now: Wall): number {
    const pts = compound(streaks(), now.ymd)
    const view = CHART_VIEWS[st.chart % CHART_VIEWS.length]
    const head = text(frame, r.x, r.y, "COMPOUNDING", S.section)
    const zoomed = st.span !== null
    const lastT = pts.length ? pts[pts.length - 1].t : 0
    // So far: only the days you've played, on a scale where one day shows.
    const whole = view === "sofar" ? Math.max(lastT, 14) : view === "month" ? Math.max(lastT, 30) : 365
    const T0 = st.span ? st.span.from : 0
    const T = st.span ? st.span.days : whole
    const T1 = T0 + T
    const name = zoomed ? `${Math.round(T)} days${view === "log" ? ", log" : ""}` : view === "sofar" ? "so far" : view === "month" ? "first 30 days" : view === "log" ? "1 year, log" : "1 year"
    const nameEnd = text(frame, head + 2, r.y, name, S.faint)
    spot({ x: r.x, y: r.y, columns: head - r.x, rows: 1 }, st.big ? "Back to the plan (G)" : "Make it big (G)", () => keys(charKey("G")))
    spot({ x: head + 1, y: r.y, columns: nameEnd - head, rows: 1 }, zoomed ? "Zoom back out (0)" : "Another scale (g)", () => {
      if (st.span) st.span = null
      else keys(charKey("g"))
    })
    text(frame, r.x + r.columns - 3, r.y, "g", S.key)
    const plotRows = Math.max(3, r.rows - 4)
    const GUT = 6
    const plot = { x: r.x + GUT, y: r.y + 1, columns: r.columns - GUT, rows: plotRows }
    st.plot = { rect: plot, from: T0, days: T, last: lastT }
    // The days in view set the scale; there's always at least the start's 1.00.
    const ps = pts.filter((q) => q.t >= T0 - 1 && q.t <= T1 + 1).map((q) => q.p)
    if (!ps.length) ps.push(lastT ? pts[pts.length - 1].p : 1)
    const rate = pace(pts, now.ymd)
    const p1 = pts.length ? pts[pts.length - 1].p : 1
    const paced = (t: number) => p1 * (rate ?? 1) ** (t - lastT)
    if (view === "sofar" && !zoomed) ps.push(1)
    const pad = Math.max(0.01, (Math.max(...ps) - Math.min(...ps)) * 0.25)
    const hi = view === "sofar" ? Math.max(...ps) + pad : Math.max(ideal(T1), ...ps)
    const lo = view === "sofar" ? Math.min(...ps) - pad : zoomed ? Math.min(ideal(T0), ...ps) * 0.98 : view === "month" ? Math.min(0.95, ...pts.map((q) => q.p)) : view === "log" ? 0.99 ** T : 0
    const f = (v: number) => (view === "log" ? Math.log(v) : v)
    const dots = makeDots(plot.columns, plot.rows)
    const W = dots.w - 1
    const H = dots.h - 1
    const py = (v: number) => H - ((f(v) - f(lo)) / (f(hi) - f(lo))) * H
    const px = (t: number) => ((t - T0) / T) * W
    const tAt = (x: number) => T0 + (x / W) * T
    const AREA = [0x2c3070, 0x4750b0, 0x6670d6, 0x8a94f5]
    // Area under "every day full": dense just under the curve, thinning toward the axis.
    for (let x = 0; view !== "sofar" && x <= W; x++) {
      const top = py(ideal(tAt(x)))
      for (let y = Math.max(0, Math.ceil(top)); y <= H; y++) {
        const near = 1 - (y - top) / Math.max(6, H - top + 1)
        const v = 0.12 + 0.78 * near * near
        if (v > bayer(plot.x * 2 + x, plot.y * 4 + y)) putDot(dots, x, y, AREA[Math.min(3, Math.floor(v * 4))], 0)
      }
    }
    const line = (x0: number, y0: number, x1: number, y1: number, c: number, prio: number) => {
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))))
      for (let i = 0; i <= n; i++) putDot(dots, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, c, prio)
    }
    // The curve itself, solid.
    for (let x = 1; x <= W; x++) line(x - 1, py(ideal(tAt(x - 1))), x, py(ideal(tAt(x))), 0xc9ceff, 2)
    // "Every day missed" on the log view.
    if (view === "log") for (let x = 0; x <= W; x += 2) putDot(dots, x, py(0.99 ** tAt(x)), 0xa52e47, 1)
    // 1.00 baseline, every third dot.
    if (py(1) >= 0 && py(1) <= H) for (let x = 0; x <= W; x += 3) putDot(dots, x, py(1), 0x5d5a80, 1)
    // So far: the days fill in under your own curve.
    if (view === "sofar")
      for (let x = 0; x <= Math.min(W, px(lastT)); x++) {
        const t = Math.max(0, Math.min(pts.length - 1, Math.ceil(tAt(x)) - 1))
        const top = py(pts[t] ? pts[t].p : 1)
        for (let y = Math.max(0, Math.ceil(top)); y <= H; y++) if (0.7 * (1 - (y - top) / Math.max(6, H - top + 1)) > bayer(plot.x * 2 + x, plot.y * 4 + y)) putDot(dots, x, y, AREA[2], 0)
      }
    // Where the last two weeks lead, if they go on.
    if (rate !== null) for (let x = Math.max(0, Math.ceil(px(lastT)) + 3); x <= W; x += 3) putDot(dots, x, py(paced(tAt(x))), 0x4fb3ff, 2)
    // The day under the pointer.
    const at = pointedDay(plot)
    if (at !== null) for (let y = 0; y <= H; y += 2) putDot(dots, px(at), y, 0xe9e7ff, 4)
    // The real curve in red, each day a 2x2 mark.
    let prev: [number, number] = [px(0), py(1)]
    // Zoomed in, only the days in view, so nothing is drawn far off the plot.
    for (const q of pts) {
      const cur: [number, number] = [px(q.t), py(q.p)]
      if (q.t < T0 - 1 || q.t > T1 + 1) {
        prev = cur
        continue
      }
      line(prev[0], prev[1], cur[0], cur[1], 0xff4d5e, 3)
      for (const [dx, dy] of [[0, 0], [1, 0], [0, -1], [1, -1]]) putDot(dots, cur[0] + dx, cur[1] + dy, q.missed ? 0xff8a95 : 0xff4d5e, 3)
      prev = cur
    }
    drawDots(frame, plot, dots)
    // Axis labels.
    const lbl = (v: number) => (v >= 10 ? `${v.toFixed(0)}×` : v.toFixed(2))
    text(frame, r.x, plot.y, lbl(hi).padStart(5), S.faint)
    text(frame, r.x, plot.y + plot.rows - 1, lbl(lo).padStart(5), S.faint)
    const oneY = plot.y + Math.floor(py(1) / 4)
    if (oneY > plot.y && oneY < plot.y + plot.rows - 1) text(frame, r.x, oneY, " 1.00", S.secondary)
    const endLabel = view === "sofar" ? "" : view === "month" && !zoomed ? "every day full" : `1%/day → ${ideal(T1).toFixed(ideal(T1) < 10 ? 2 : 1)}×`
    text(frame, plot.x + plot.columns - endLabel.length, plot.y, endLabel, S.secondary)
    const axisY = plot.y + plot.rows
    const start = gameStart(streaks(), now.ymd)
    const dateOf = (t: number) => addDays(start, Math.max(0, Math.round(t) - 1))
    const endDate = dateOf(T1)
    text(frame, plot.x, axisY, shortDate(T0 ? dateOf(T0) : start), S.faint)
    const endTxt = view === "month" || view === "sofar" ? shortDate(endDate) : `${shortDate(endDate)} '${endDate.slice(2, 4)}`
    text(frame, plot.x + plot.columns - endTxt.length, axisY, endTxt, S.faint)
    // Summary, or the day under the pointer.
    if (at !== null) {
      const day = pts.find((q) => q.t === at)
      const date = `${dayName(dateOf(at))} ${shortDate(dateOf(at))}`
      if (day) {
        const x = text(frame, r.x, axisY + 1, `${date}  p ${day.p.toFixed(4)}`, S.red)
        text(frame, x + 2, axisY + 1, day.missed ? "missed" : `${Math.round(day.s * 100)}% of the day`, S.secondary)
        text(frame, r.x, axisY + 2, truncate("Click to go to that day.", r.columns), S.faint)
      } else {
        text(frame, r.x, axisY + 1, truncate(rate === null ? date : `${date}  ${times(paced(at))} at your pace`, r.columns), { fg: GUESS, bold: true })
        text(frame, r.x, axisY + 2, truncate(`${times(ideal(at - lastT) * p1)} if every day from now is full`, r.columns), S.secondary)
      }
      return axisY + 3 - r.y
    }
    const p = pts.length ? pts[pts.length - 1].p : 1
    const pct = (p - 1) * 100
    let x = text(frame, r.x, axisY + 1, "p ", S.faint)
    x = text(frame, x, axisY + 1, p.toFixed(4), S.red)
    text(frame, x + 2, axisY + 1, `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% since ${shortDate(start)}`, S.secondary)
    text(frame, r.x, axisY + 2, truncate(rate !== null && view !== "sofar" ? `At your pace: ${times(paced(T1))} by ${endTxt}.` : curveNote(pts), r.columns), S.faint)
    return axisY + 3 - r.y
  }

  const times = (v: number) => (v >= 10 ? `${v.toFixed(1)}×` : `${v.toFixed(2)}×`)
  /** The day of the curve under the pointer, 1 for the first; null when it's elsewhere. */
  function pointedDay(plot: Rect): number | null {
    const at = st.pointer
    const v = st.plot
    if (!at || !v || st.form || st.menu || st.find || st.help || !within(plot, at.x, at.y)) return null
    return Math.max(1, Math.round(v.from + ((at.x - plot.x + 0.5) / plot.columns) * v.days))
  }
  /**
   * Shows more or fewer days. Zooming goes around the pointer over days you've lived. Over the
   * empty time ahead it goes back toward your start, or, after a drag, stays where you put it.
   */
  function zoomCurve(by: number, share: number) {
    const v = st.plot
    if (!v) return
    const days = Math.max(5, Math.min(730, v.days * by))
    const held = st.span !== null && st.span.held
    // Everything lived fits: show it from the first day.
    if (!held && days >= v.last * 1.15) {
      st.span = { from: 0, days, held }
      return
    }
    const now = Math.max(0, Math.min(1, (v.last - v.from) / v.days))
    const at = held ? share : Math.min(share, now)
    st.span = { from: Math.max(0, v.from + at * (v.days - days)), days, held }
  }
  /** A drag moves the curve along; a plain click goes to that day. */
  let panFrom = 0
  let panned = false
  const pan = createDrag({
    cancelOnEscape: true,
    onStart: () => {
      panFrom = st.plot ? st.plot.from : 0
      panned = false
    },
    onMove: (s: DragSample) => {
      const v = st.plot
      if (!v || (!s.dx && !panned)) return
      panned = true
      st.pointer = { x: s.x, y: s.y }
      st.span = { from: Math.max(0, Math.min(3650, panFrom - (s.dx / v.rect.columns) * v.days)), days: v.days, held: true }
    },
    onEnd: (_s: DragSample, canceled: boolean) => {
      const v = st.plot
      const at = v ? pointedDay(v.rect) : null
      if (canceled || panned || !v || at === null || at > v.last) return
      goto(addDays(gameStart(streaks(), deps.clock().ymd), at - 1))
      st.scrollMin = null
    },
  })

  // ---------- edges to drag ----------
  const keepSizes = () => persist()
  /** The line between the plan and the side panel. */
  const sideEdge = createResize({
    edge: "e",
    rect: () => st.parts.main,
    min: () => ({ columns: 50, rows: 1 }),
    max: () => ({ columns: (screen ? screen.rect.columns : 140) - 38, rows: 999 }),
    cancelOnEscape: true,
    onChange: (next: Rect) => {
      if (screen) st.cache.layout.side = screen.rect.columns - next.columns - next.x - 3
    },
    onCommit: keepSizes,
  })
  /** The line under the curve. */
  const chartEdge = createResize({
    edge: "s",
    rect: () => st.parts.chart,
    min: () => ({ columns: 1, rows: 8 }),
    cancelOnEscape: true,
    onChange: (next: Rect) => {
      st.cache.layout.chart = next.rows
    },
    onCommit: keepSizes,
  })
  /** The line over the strip on a narrow screen. */
  const stripEdge = createResize({
    edge: "n",
    rect: () => st.parts.strip,
    min: () => ({ columns: 1, rows: 8 }),
    max: () => ({ columns: 999, rows: Math.max(8, (screen ? screen.rect.rows : 30) - 16) }),
    cancelOnEscape: true,
    onChange: (next: Rect) => {
      st.cache.layout.strip = next.rows
    },
    onCommit: keepSizes,
  })
  /** The edge at a cell: "side", "chart", "strip", or "" for none. */
  function edgeAt(x: number, y: number): "side" | "chart" | "strip" | "" {
    const { main, chart, strip } = st.parts
    if (main.columns && y >= main.y && y < main.y + main.rows && x >= main.x + main.columns && x <= main.x + main.columns + 1) return "side"
    if (chart.columns && y === chart.y + chart.rows && x >= chart.x && x < chart.x + chart.columns) return "chart"
    if (strip.columns && y === strip.y - 1 && x >= strip.x && x < strip.x + strip.columns) return "strip"
    return ""
  }
  function grabEdge(edge: "side" | "chart" | "strip", key: Key, again: boolean) {
    if (again) {
      // Two clicks: back to automatic.
      st.cache.layout[edge] = null
      return keepSizes()
    }
    if (!screen) return
    if (edge === "side") sideEdge.mouse(key, screen)
    else if (edge === "chart") chartEdge.mouse(key, screen)
    else stripEdge.mouse(key, screen)
  }

  // ---------- what's under the pointer ----------
  function spot(r: Rect, tip: string, press: (() => void) | null = null) {
    st.spots.push({ x: r.x, y: r.y, columns: r.columns, rows: r.rows, tip, press })
  }
  const spotAt = (x: number, y: number): Spot | null => st.spots.find((s) => x >= s.x && x < s.x + s.columns && y >= s.y && y < s.y + s.rows) ?? null
  /** The pointer moved: true when something on screen changes with it. */
  function hover(x: number, y: number): boolean {
    const was = st.pointer
    st.pointer = { x, y }
    if (st.plot && (within(st.plot.rect, x, y) || (was && within(st.plot.rect, was.x, was.y)))) return !was || was.x !== x || !within(st.plot.rect, x, y) || !within(st.plot.rect, was.x, was.y)
    if (edgeAt(x, y) !== (was ? edgeAt(was.x, was.y) : "")) return true
    return spotAt(x, y) !== (was ? spotAt(was.x, was.y) : null)
  }
  function drawTip(frame: Frame) {
    const at = st.pointer
    const s = at ? spotAt(at.x, at.y) : null
    if (!at || !s || !s.tip) return
    const lines = s.tip.split("\n")
    const columns = Math.min(frame.rect.columns, Math.max(...lines.map((l) => l.length)) + 2)
    const r = positionRect({ x: at.x, y: at.y }, { columns, rows: lines.length }, frame.rect, { side: "top", sideOffset: 0 }).rect
    lines.forEach((l, i) => {
      if (i >= r.rows) return
      text(frame, r.x, r.y + i, " ".repeat(r.columns), { bg: SEL_BG_DARK })
      text(frame, r.x + 1, r.y + i, truncate(l, r.columns - 2), { fg: i ? TXT.secondary : SEL_MARK_DARK, bg: SEL_BG_DARK, bold: i === 0 })
    })
  }

  function heatmap(frame: Frame, r: Rect, now: Wall): number {
    // Eight weeks, or as many as a wider panel holds beside the day's list.
    const weeks = Math.max(1, Math.min(8, Math.floor((r.columns - 5) / 2)), Math.min(52, Math.floor((r.columns - 29) / 2)))
    text(frame, r.x, r.y, "LEVERS", S.section)
    text(frame, r.x + 7, r.y, `last ${weeks} weeks`, S.faint)
    const today = now.ymd
    const start = addDays(today, -weekday(today) - 7 * (weeks - 1))
    const by: Record<string, LeverDay> = {}
    for (const d of leverDays()) by[d.date] = d
    const labels = ["Mon", "", "Wed", "", "Fri", "", "Sun"]
    for (let d = 0; d < 7; d++) {
      text(frame, r.x, r.y + 1 + d, labels[d], S.faint)
      for (let w = 0; w < weeks; w++) {
        const date = addDays(start, w * 7 + d)
        if (date > today) continue
        const x = r.x + 4 + w * 2
        const day = by[date]
        const items = day ? day.items.slice(0, 8).map((it) => `${it.result === "Done" ? "■" : it.result === "Partly" ? "◧" : "□"} ${it.name}`) : []
        spot({ x, y: r.y + 1 + d, columns: 2, rows: 1 }, [`${dayName(date)} ${shortDate(date)}: ${day ? `${Math.round(day.score * 100)}%` : "no levers"}`, ...items].join("\n"), () => {
          goto(date)
          st.scrollMin = null
        })
        if (!day) text(frame, x, r.y + 1 + d, "·", S.hourRule)
        else text(frame, x, r.y + 1 + d, "■", { fg: heatColor(day.score), bold: date === st.day })
      }
    }
    // Beside the grid: the latest logged day.
    const logged = leverDays().filter((d) => d.date <= today).sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    const sx = r.x + 4 + weeks * 2 + 2
    const sw = r.x + r.columns - sx
    if (sw > 10) {
      if (logged) {
        text(frame, sx, r.y + 1, `${dayName(logged.date)} ${logged.date.slice(5)}`, S.secondary)
        const left = leversLeft(logged.date)
        const px = text(frame, sx, r.y + 2, `${Math.round(logged.score * 100)}%`, S.score)
        if (left) text(frame, px + 2, r.y + 2, `${left} left`, S.secondary)
        // Five fit; with more, the last line says how many aren't shown.
        const fit = logged.items.length > 5 ? 4 : 5
        if (logged.items.length > fit) text(frame, sx + 2, r.y + 3 + fit, `+${logged.items.length - fit} more`, S.faint)
        logged.items.slice(0, fit).forEach((it, k) => {
          const mark = it.result === "Done" ? "■" : it.result === "Partly" ? "◧" : "□"
          text(frame, sx, r.y + 3 + k, mark, { fg: it.result === "Done" ? LAV : it.result === "Partly" ? "#7681ea" : TXT.faint })
          text(frame, sx + 2, r.y + 3 + k, truncate(it.name, sw - 2), S.faint)
        })
      } else text(frame, sx, r.y + 1, truncate("No lever days yet.", sw), S.faint)
    }
    return 8
  }

  /** One heat strip per habit: a square per day, newest on the right, with streaks beside the name. */
  function habits(frame: Frame, r: Rect, now: Wall): number {
    const NAME = 13
    const STAT = 9
    const days = Math.max(7, Math.min(90, Math.floor((r.columns - NAME - STAT - 1) / 2)))
    text(frame, r.x, r.y, "HABITS", S.section)
    text(frame, r.x + 7, r.y, `last ${days} days`, S.faint)
    const gx = r.x + NAME + STAT
    let y = r.y
    for (const h of streaks().habits) {
      y++
      if (y >= r.y + r.rows) break
      const s = habitStats(h, now.ymd, days)
      const row = y
      const over = st.pointer !== null && st.pointer.y === y && st.pointer.x >= r.x && st.pointer.x < r.x + NAME
      text(frame, r.x, y, truncate(s.name, NAME - 1), over ? S.score : S.primary)
      spot({ x: r.x, y, columns: NAME + STAT - 1, rows: 1 }, `${s.name}\n${s.current} in a row, best ${s.best}. Click for more.`, () => openHabit(h, r.x, row))
      text(frame, r.x + NAME, y, `${s.current}d`.padStart(3), s.current ? S.free : S.faint)
      text(frame, r.x + NAME + 4, y, `/${s.best}`, S.faint)
      s.spark.forEach((v, i) => {
        const x = gx + i * 2
        const date = addDays(now.ymd, i - days + 1)
        spot({ x, y: row, columns: 2, rows: 1 }, `${s.name}, ${date === now.ymd ? "today" : `${dayName(date)} ${shortDate(date)}`}\n${v >= 1 ? "Done. Click to take it back." : `${v > 0 ? "Partly done" : "Not done"}. Click if you did it.`}`, () => toggleHabit(h, date))
        if (v >= 1) text(frame, x, y, "■", { fg: LAV })
        else if (v > 0) text(frame, x, y, "■", { fg: "#4750b0" })
        else text(frame, x, y, "·", { fg: i === days - 1 ? TXT.faint : "#3a3860" })
      })
    }
    if (y + 1 < r.y + r.rows) {
      y++
      text(frame, gx, y, shortDate(addDays(now.ymd, -(days - 1))), S.faint)
      text(frame, gx + days * 2 - 6, y, "today", S.faint)
    }
    return y - r.y + 1
  }

  /** Art, COMPOUNDING, LEVERS, HABITS, top to bottom, one blank line apart; what doesn't fit drops from the bottom. */
  function panel(frame: Frame, r: Rect, now: Wall, stacked: boolean, reminder?: string) {
    if (stacked) {
      const half = Math.floor((r.columns - 3) / 2)
      if (st.big) habits(frame, { x: r.x, y: r.y, columns: half, rows: r.rows }, now)
      else chart(frame, { x: r.x, y: r.y, columns: half, rows: r.rows }, now)
      const hx = r.x + half + 3
      for (let y = r.y; y < r.y + r.rows; y++) text(frame, hx - 2, y, "│", S.hourRule)
      heatmap(frame, { x: hx, y: r.y, columns: r.x + r.columns - hx, rows: r.rows }, now)
      return
    }
    // The day's reminder, wrapped to two lines at most, at the bottom right under the habits.
    if (reminder) {
      const lines = wrap(reminder, r.columns - 2).slice(0, 2)
      const top = r.y + r.rows - lines.length
      text(frame, r.x, top - 1, "REMINDER", S.lane)
      lines.forEach((l, i) => {
        if (i === 0) text(frame, r.x, top, "◆ ", { fg: LAV })
        text(frame, r.x + 2, top + i, l, S.secondary)
      })
      r = { x: r.x, y: r.y, columns: r.columns, rows: r.rows - lines.length - 2 }
    }
    let y = r.y
    const left = () => r.y + r.rows - y
    // Room the sections below the art need: chart (10 at least), levers (8), habits (title, rows, dates), gaps.
    const habitRows = 2 + streaks().habits.length
    // A height set by hand holds as long as the levers and habits still fit under it.
    const own = st.cache.layout.chart
    const set = own === null ? null : Math.max(8, Math.min(own, left() - 1 - 8 - 1 - habitRows))
    const below = (st.big ? -1 : (set ?? 9)) + 1 + 8 + 1 + habitRows
    if (left() - below >= 7) {
      y += art(frame, { x: r.x, y, columns: r.columns, rows: Math.min(15, left() - below - 1) }) + 1
    }
    const chartRows = set ?? Math.min(14, Math.max(9, left() - 1 - 8 - 1 - habitRows))
    if (left() >= 6 && !st.big) {
      const top = y
      y += chart(frame, { x: r.x, y, columns: r.columns, rows: Math.min(chartRows, left()) }, now) + 1
      st.parts.chart = { x: r.x, y: top, columns: r.columns, rows: y - top - 1 }
      const on = st.pointer !== null && edgeAt(st.pointer.x, st.pointer.y) === "chart"
      if (left() > 0) text(frame, r.x + Math.floor(r.columns / 2) - 2, y - 1, on ? "━━━━" : "┄┄┄┄", { fg: on || chartEdge.isResizing() ? LAV : "#3a3860" })
    }
    if (left() >= 8) y += heatmap(frame, { x: r.x, y, columns: r.columns, rows: 8 }, now) + 1
    if (left() >= 2) habits(frame, { x: r.x, y, columns: r.columns, rows: left() }, now)
  }

  /** The selected block in full: title, times, calendar, lever, card. */
  function detail(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    if (!rows.length) return
    const row = rows[selected(rows, posOf(rows, now))]
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    let x = r.x + 1
    x = text(frame, x, r.y, row.title, row.kind === "lever" ? S.leverText : S.title, clip)
    x = text(frame, x + 2, r.y, `${row.start}-${row.end}`, S.secondary, clip)
    if (row.cal) x = text(frame, x + 2, r.y, row.cal, S.secondary, clip)
    if (row.lever) x = text(frame, x + 2, r.y, `Lever: ${row.lever}`, S.leverText, clip)
    // How it's known: the real time, and who says so.
    const v = verdictsFor(st.day)[rows.indexOf(row)]
    const m = markOf(row, v)
    if (v && m) {
      const said =
        v.state === "done"
          ? `${m.sign} ${v.start}-${v.end}${HOW[v.how] ? `, ${HOW[v.how]}` : ""}`
          : v.state === "ask"
            ? `? not confirmed${v.place ? `; you were ${v.place === AWAY ? AWAY : `on ${v.place}`}` : ""}`
            : v.state === "missed" ? "✗ not done" : "– skipped"
      x = text(frame, x + 2, r.y, said, { fg: m.fg }, clip)
    }
    const why = whyOf(row)
    if (why) x = text(frame, x + 2, r.y, `“${why}”`, S.primary, clip)
    if (row.card) text(frame, x + 2, r.y, cardUrl(row.card) ?? `card #${row.card}`, S.faint, clip)
  }

  /** The key a footer hint stands for, or null when it names several. */
  function hintKey(k: string): Key | null {
    const named: Record<string, Key["name"]> = { "⏎": "enter", esc: "escape", tab: "tab" }
    if (k === "space") return charKey(" ")
    if (named[k]) return { name: named[k], text: "", ctrl: false, alt: false, shift: false, base: named[k], event: "press", alone: false }
    return k.length === 1 && k !== "↑" ? charKey(k) : null
  }
  /** A hint clicked: the key goes where it would have, the open menu first. */
  function pressed(key: Key) {
    if (st.menu && key.name === "escape") st.menu = null
    else if (!st.menu || !menuKey(key)) keys(key)
  }

  /** Notices or the plan's reminder, then key help. `reminderInPanel`: the side panel shows the reminder, so the footer leaves it out. */
  function footer(frame: Frame, r: Rect, p: Plan, reminderInPanel: boolean) {
    const w = r.columns - 2
    const d = data()
    const calendarFetch = st.fetches.get(st.day) ?? { state: "idle" }
    const problems = [
      deps.configError ? `Settings ignored: ${deps.configError}` : "",
      d.planError ? `Plan file ignored: ${d.planError}` : "",
      d.streaksError ? `Streaks ignored: ${d.streaksError}` : "",
      d.actualError ? `What happened ignored: ${d.actualError}` : "",
      calendarFetch.state === "failed" ? `${calendarFetch.message}. Showing cached events.` : "",
    ].filter(Boolean)
    const loading = calendarFetch.state === "loading"
    // What a key just did comes first; a problem that lasts is still there when it fades.
    const status: [string, StyleInput] | null = st.flash && st.flash.until > Date.now()
      ? [st.flash.text, S.primary]
      : problems.length
        ? [problems.join("  "), S.warn]
        : loading
          ? ["Refreshing…", S.faint]
          : null
    // The reminder keeps its place while a refresh runs or a fetch fails: the status takes what's left.
    const reminder = p.reminder && !reminderInPanel ? p.reminder : ""
    let sx = r.x + 1
    if (reminder) {
      const remW = status ? Math.min(reminder.length + 2, Math.floor(w / 2)) : w
      const x = text(frame, sx, r.y, "◆ ", { fg: LAV })
      text(frame, x, r.y, truncate(reminder, remW - 2), S.faint)
      sx += remW + 3
    }
    let help: [string, string][] = [["↑↓", "select"], ["←→", "day"], ["space", "menu"], ["v", "tasks"], ["W", "week"], ["tab", "layers"], ["i", "ask"], ["/", "find"], ["n", "new"], ["e", "edit"], ["d", "done"], ["l", "log"], ["c", "confirm"], ["x", "skip"], ["D", "delete"], ["u", "undo"], ["1-4", "lane"], ["a", st.layout === "actual" ? "plan" : "actual"], ["?", "all keys"], ["q", "quit"]]
    const row = part() ? null : focused()
    if (st.form) help = st.form.what === "why" ? [["⏎", "save, or leave it empty"]] : st.form.fields[st.form.at].time ? [["↑↓", "change"], ["←→", "hour, minute"], ["0-9", "type it"], ["n", "now"], ["tab", "next field"], ["⏎", "save"], ["esc", "cancel"]] : [["⏎", "save"], ["tab", "next field"], ["←→", "change"], ["esc", "cancel"]]
    else if (st.find) help = [["↑↓", "pick"], ["⏎", "go there"], ["esc", "close"]]
    else if (st.menu) help = [["↑↓", "pick"], ["⏎", "do it"], ["esc", "close"]]
    else if (st.drag) {
      const to = landing(st.drag)
      text(frame, r.x + 1, r.y, " ".repeat(w), 0)
      text(frame, r.x + 1, r.y, truncate(`${st.drag.title || "New block"}: ${hm(to.start)}-${hm(to.end)}, ${laneName(to.lane)}`, w), S.score)
      help = st.drag.what === "new" ? [["let go", "name it"], ["esc", "never mind"]] : [["let go", "put it here"], ["space", st.drag.push ? "leave the rest" : "take the rest along"], ["esc", "leave it as it was"]]
    } else if (st.asking && row) {
      // The question takes the footer: what's asked, and where you were then.
      const v = verdictsFor(st.day)[p.rows.indexOf(row)]
      const where = v?.place ? ` You were ${v.place === AWAY ? AWAY : `on ${v.place}`}.` : ""
      text(frame, r.x + 1, r.y, " ".repeat(w), 0)
      const x = text(frame, r.x + 1, r.y, `Did you do ${truncate(row.title, 40)}, ${row.start}-${row.end}?`, { fg: ASK, bold: true })
      text(frame, x, r.y, truncate(`${where}  ${st.asking.length === 1 ? "Last one." : `${st.asking.length} to go.`}`, Math.max(0, r.x + 1 + w - x)), S.secondary)
      help = [["y", "yes"], ["n", "no"], ["l", "yes, another time"], ["x", "couldn't"], ["space", "later"], ["u", "undo"], ["esc", "stop"]]
    } else if (status && sx - r.x < w) text(frame, sx, r.y, truncate(status[0], r.x + 1 + w - sx), status[1])
    else {
      const open = questions().length
      if (open) {
        const end = text(frame, sx, r.y, truncate(`? ${open} to confirm: press c`, Math.max(0, r.x + 1 + w - sx)), { fg: ASK })
        spot({ x: sx, y: r.y, columns: end - sx, rows: 1 }, "", () => keys(charKey("c")))
      }
    }
    const page = part()
    if (page && !st.form) help = page.hints()
    // On a narrow screen the least-needed hints go first; their keys still work.
    const width = () => help.reduce((n, [k, l]) => n + k.length + 1 + l.length + 2, 0)
    for (const k of ["1-4", "D", "x", "u", "l", "/", "c", "a", "e", "d"]) if (!st.form && !st.asking && width() > r.columns - 1) help = help.filter((h) => h[0] !== k)
    const clip = { x: r.x, y: r.y + 1, columns: r.columns - 1, rows: 1 }
    let x = r.x + 1
    for (const [k, label] of help) {
      // A hint is a button too.
      const press = hintKey(k)
      if (press) spot({ x, y: r.y + 1, columns: k.length + 1 + label.length, rows: 1 }, "", () => pressed(press))
      x = text(frame, x, r.y + 1, k, S.key, clip)
      x = text(frame, x + 1, r.y + 1, label, S.faint, clip) + 2
    }
  }

  /** A box over the middle of the screen, blanked first. Returns the space inside. */
  function box(frame: Frame, columns: number, rows: number, title: string): Rect {
    const W = Math.min(columns, frame.rect.columns - 4)
    const x = Math.floor((frame.rect.columns - W) / 2)
    const y = Math.max(0, Math.floor((frame.rect.rows - rows) / 2))
    return boxAt(frame, { x, y, columns: W, rows }, title)
  }
  function drawForm(frame: Frame, f: Form) {
    const r = box(frame, 74, f.fields.length + 5, truncate(f.title, 50))
    formTop = r.y + 1
    const bg = BOX_BG
    f.fields.forEach((x, i) => {
      const y = r.y + 1 + i
      const on = i === f.at
      text(frame, r.x, y, x.name, { fg: on ? LAV : TXT.secondary, bg, bold: on })
      const vx = r.x + 12
      const room = r.columns - 12
      let end: number
      if (x.choices.length) end = text(frame, vx, y, on ? `◂ ${truncate(x.choices[x.pick].label, room - 6)} ▸` : truncate(x.choices[x.pick].label, room), { fg: TXT.primary, bg, bold: on })
      else {
        if (x.time) {
          // A time, with the part the keys change lit.
          text(frame, vx, y, x.text, { fg: TXT.primary, bg, bold: on })
          if (on) text(frame, vx + x.time.part * 3, y, x.text.slice(x.time.part * 3, x.time.part * 3 + 2), { fg: BOX_BG, bg: LAV, bold: true })
          if (on) text(frame, r.x + r.columns - x.hint.length, y, x.hint, { fg: TXT.faint, bg })
          return
        }
        // Untouched text is lit: typing replaces it.
        const shown = x.text.length > room - 2 ? "…" + x.text.slice(-(room - 3)) : x.text
        end = text(frame, vx, y, shown, on && x.fresh && shown ? { fg: TXT.primary, bg: SEL_BG_DARK, bold: true } : { fg: TXT.primary, bg, bold: on })
        if (on) {
          const whole = x.name === "What" && !x.fresh ? complete(x.text, st.names) : ""
          end = text(frame, end, y, "▏", { fg: SEL_MARK_DARK, bg })
          if (whole) end = text(frame, end, y, truncate(whole.slice(x.text.length), Math.max(0, r.x + r.columns - end)), { fg: TXT.faint, bg })
        }
      }
      if (!on && x.hint === "optional" && !x.text) text(frame, vx, y, x.hint, { fg: TXT.faint, bg })
      if (on && x.hint && end + 3 + x.hint.length <= r.x + r.columns) text(frame, r.x + r.columns - x.hint.length, y, x.hint, { fg: TXT.faint, bg })
    })
    text(frame, r.x, r.y + r.rows - 1, truncate(f.error || (f.what === "why" ? "⏎ save, or leave it empty" : "⏎ save   tab next   esc cancel"), r.columns), { fg: f.error ? RED : TXT.faint, bg })
  }
  /** In the form a click picks a field, and the wheel turns the time or the choice it's on. */
  function formMouse(key: Key, m: { action: string; button: string; x: number; y: number }): boolean {
    const f = st.form
    if (!f) return false
    const i = m.y - formTop
    const over = i >= 0 && i < f.fields.length
    if (m.action === "press" && m.button === "left") {
      if (over) f.at = i
      return over
    }
    if (m.action !== "scroll-up" && m.action !== "scroll-down") return false
    if (over) f.at = i
    const field = f.fields[f.at]
    const up = m.action === "scroll-up"
    if (!field.time && !field.choices.length) return over
    const name = field.time ? (up ? "up" : "down") : up ? "left" : "right"
    return typeInForm({ name, text: "", ctrl: false, alt: false, shift: false, base: name, event: "press", alone: key.alone })
  }
  let formTop = 0
  function drawHelpBox(frame: Frame) {
    const r = box(frame, 76, HELP.length + 4, "Keys")
    HELP.forEach(([k, what], i) => {
      text(frame, r.x, r.y + 1 + i, k, { fg: LAV, bg: BOX_BG, bold: true })
      text(frame, r.x + 13, r.y + 1 + i, truncate(what, r.columns - 13), { fg: TXT.primary, bg: BOX_BG })
    })
  }

  // ---------- the other pages, and asking ----------
  /** One change made by a part: all its files go back with one u, and none stay when it fails. */
  function changeFiles(run: () => string): boolean {
    const before = filesNow(deps.dataDir)
    let what = ""
    let failed = ""
    try {
      what = run()
    } catch (err) {
      failed = (err as Error).message
    }
    st.data = null
    const files = filesChanged(before, filesNow(deps.dataDir))
    if (failed) {
      if (files.length) putBack(deps.dataDir, files)
      say(`Nothing changed: ${failed}`)
      return false
    }
    if (files.length) {
      st.undo.push({ day: st.day, what, plan: newPlan(st.day), actual: [], after: "", log: null, files, apart: true })
      if (st.undo.length > UNDO) st.undo.shift()
    }
    say(what)
    return true
  }
  const host: Host = {
    dataDir: deps.dataDir,
    clock: deps.clock,
    say,
    redraw: () => st.redraw(),
    change: changeFiles,
    goBlock: (day: string, block: string) => {
      st.page = "plan"
      if (block) goBlock(day, block)
      else if (st.day !== day) goto(day)
    },
    planTask: (title: string, task: number, kind: Kind) => {
      st.page = "plan"
      openAt(() => openNew(null, kind))
      const f = st.form as Form | null
      if (!f) return
      f.fields[0].text = title
      f.fields[0].fresh = false
      f.at = 1
      st.formCard = task
    },
    close: () => {
      st.page = "plan"
    },
  }
  const board = createBoard(host)
  const week = createWeek({
    ...host,
    events: () => st.cache.calendar.events,
    ramps,
    past,
    fetch: (ymd: string) => {
      if ((st.fetches.get(ymd)?.state ?? "idle") === "idle") fetchDay(ymd)
    },
  })
  const stack = createStack({
    ...host,
    step: (by: number) => {
      st.look = null
      const rows = plan().rows
      if (!rows.length) return
      st.selection = { mode: "pinned", index: Math.max(0, Math.min(rows.length - 1, selected(rows, posOf(rows, deps.clock())) + by)) }
    },
  })
  const ask_ = createAsk({
    ...host,
    things: () => thingsNow(),
    day: () => st.day,
    selected: () => {
      const row = st.page === "plan" || st.page === "layers" ? focused() : null
      return row ? blockKey(row) : ""
    },
    run: (argv: string[]) => {
      const out: string[] = []
      const io: Io = { dataDir: deps.dataDir, clock: deps.clock, out: (s: string) => void out.push(s), err: (s: string) => void out.push(s), stdin: () => "", config: cfg, person: false }
      const code = runCli(argv, io)
      return { code, out: out.join("\n") }
    },
    think: deps.think ?? null,
  })
  /** The part on screen, or null when it's the plan. */
  const part = (): Part | null => (st.page === "tasks" ? board : st.page === "week" ? week : st.page === "layers" ? stack : null)
  /** What can be pointed at right now. */
  function thingsNow(): Thing[] {
    const p = part()
    if (p) return p.things()
    const rows = plan().rows
    const out: Thing[] = []
    for (const h of st.hits) {
      const row = rows[h.i]
      if (!row) continue
      const was = out.find((t) => t.ref === blockKey(row) && t.x === h.x0)
      if (was) {
        // A block's title row is drawn after its body.
        const end = Math.max(was.y + was.rows, h.y + 1)
        was.y = Math.min(was.y, h.y)
        was.rows = end - was.y
      }
      else out.push({ x: h.x0, y: h.y, columns: h.x1 - h.x0, rows: 1, kind: "block", ref: blockKey(row), text: `${row.start}-${row.end} ${row.title}` })
    }
    for (const s of st.spots) if (s.tip) out.push({ x: s.x, y: s.y, columns: s.columns, rows: s.rows, kind: "text", ref: "", text: s.tip.split("\n").join(". ") })
    return out
  }
  /** The tasks and a day's traces, read again when their file changes. A broken file is an empty one here; its own page says why. */
  let tasksRead: { key: string; tasks: Tasks } | null = null
  function tasksNow(): Tasks {
    const key = fileStamp(tasksPath(deps.dataDir))
    if (tasksRead && tasksRead.key === key) return tasksRead.tasks
    let tasks: Tasks = { next: 1, tasks: [] }
    try {
      tasks = readTasks(deps.dataDir)
    } catch (err) {
      say((err as Error).message)
    }
    tasksRead = { key, tasks }
    return tasks
  }
  let tracesRead: { key: string; traces: Trace[] } | null = null
  function tracesOn(ymd: string): Trace[] {
    const key = `${ymd}|${fileStamp(tracesPath(deps.dataDir, ymd))}`
    if (tracesRead && tracesRead.key === key) return tracesRead.traces
    let traces: Trace[] = []
    try {
      traces = readTraces(deps.dataDir, ymd)
    } catch (err) {
      say((err as Error).message)
    }
    tracesRead = { key, traces }
    return traces
  }
  /** Opens the layers on something recorded: the block it happened in, else its own stretch of the day. */
  function lookAt(t: Trace) {
    const a = Math.max(0, minutesOn(st.day, t.start))
    const b = Math.max(a, Math.min(1439, minutesOn(st.day, t.end)))
    const rows = plan().rows
    const shared = (r: Row) => Math.min(b, toMin(r.end)) - Math.max(a, toMin(r.start))
    let best = -1
    rows.forEach((r, i) => {
      if (shared(r) >= 0 && (best < 0 || shared(r) > shared(rows[best]))) best = i
    })
    // A block that holds at least half of it, or a moment inside one.
    if (best >= 0 && shared(rows[best]) * 2 >= b - a) {
      st.look = null
      st.selection = { mode: "pinned", index: best }
    } else st.look = checkRow({ start: hm(a), end: hm(b), title: t.title, kind: "open" })
    st.page = "layers"
  }
  /** The time kept around a block: a longer one it sits in, or the buffers that touch it. */
  function around(rows: Row[], row: Row): { start: string; end: string; title: string } {
    const inside = rows.find((x) => x !== row && toMin(x.start) <= toMin(row.start) && toMin(x.end) >= toMin(row.end) && toMin(x.end) - toMin(x.start) > toMin(row.end) - toMin(row.start))
    if (inside) return { start: inside.start, end: inside.end, title: inside.title }
    const before = rows.find((x) => x.kind === "buffer" && x.end === row.start)
    const after = rows.find((x) => x.kind === "buffer" && x.start === row.end)
    return { start: before ? before.start : row.start, end: after ? after.end : row.end, title: (before ?? after)?.title ?? "" }
  }
  function layersOf(row: Row, at: number, of: number): StackData {
    const traces = during(tracesOn(st.day), st.day, row)
    const kept = around(plan().rows, row)
    return {
      day: st.day,
      row,
      at,
      of,
      blockedStart: kept.start,
      blockedEnd: kept.end,
      blockedTitle: kept.title,
      task: row.card !== undefined ? (tasksNow().tasks.find((t) => t.n === row.card) ?? null) : null,
      ramp: (row.cal !== undefined ? ramps.get(row.cal) : undefined) ?? RAMP.block,
      cards: LAYERS.flatMap((l) => traces.filter((t) => t.layer === l)),
    }
  }

  /** The frame on screen: a drag follows the pointer through it. */
  let screen: Frame | null = null
  function view(frame: Frame) {
    st.hits = []
    st.spots = []
    st.plot = null
    st.parts = { main: NOWHERE, chart: NOWHERE, strip: NOWHERE }
    screen = frame
    const light = isLight(frame.background)
    selBg = light ? SEL_BG : SEL_BG_DARK
    selMark = light ? SEL_MARK_LIGHT : SEL_MARK_DARK
    const W = frame.rect.columns
    if (W < 80) {
      const msg = "Make the window wider (80+ columns)"
      text(frame, Math.max(0, Math.floor((W - msg.length) / 2)), Math.floor(frame.rect.rows / 2), truncate(msg, W), S.secondary)
      return
    }
    const now = deps.clock()
    const p = plan()
    // A signal takes one more row up top; without one the layout is as it always was.
    const hasSignal = !!p.signal?.trim()
    const [head, body, foot] = split(frame.rect, "rows", [hasSignal ? 4 : 3, -1, 4])
    header(frame, { x: head.x, y: head.y, columns: head.columns, rows: 1 }, now, p)
    nowStrip(frame, { x: head.x, y: head.y + 1, columns: head.columns, rows: 1 }, now, p)
    if (hasSignal) signalStrip(frame, { x: head.x, y: head.y + 2, columns: head.columns, rows: 1 }, p, now)
    if (st.page === "week") week.detail(frame, { x: foot.x, y: foot.y + 1, columns: foot.columns, rows: 1 })
    else detail(frame, { x: foot.x, y: foot.y + 1, columns: foot.columns, rows: 1 }, now, p)
    // The reminder sits at the bottom of the side panel when that panel is a full column of stats.
    const reminderInPanel = st.panel === "stats" && W >= 120
    footer(frame, { x: foot.x, y: foot.y + 2, columns: foot.columns, rows: 2 }, p, reminderInPanel)
    const page = part()
    if (page) {
      if (st.page === "layers") {
        const at = p.rows.length ? selected(p.rows, posOf(p.rows, now)) : -1
        if (st.look) stack.show(layersOf(st.look, 0, 1))
        else if (at >= 0) stack.show(layersOf(p.rows[at], at, p.rows.length))
      }
      page.draw(frame, { x: body.x + 1, y: body.y, columns: body.columns - 2, rows: body.rows })
      if (st.help) drawHelpBox(frame)
      ask_.draw(frame)
      return
    }
    let main: Rect
    let side: Rect
    // Every view keeps the same frame (side panel included), so switching with v or a moves nothing.
    if (W >= 120) {
      const wide = Math.max(35, Math.min(st.cache.layout.side ?? (W >= 140 ? 46 : 42), W - 53))
      ;[main, side] = split(body, "columns", [-1, wide], 3)
      st.parts.main = main
      const on = sideEdge.isResizing() || (st.pointer !== null && edgeAt(st.pointer.x, st.pointer.y) === "side")
      for (let y = body.y; y < body.y + body.rows; y++) text(frame, side.x - 2, y, on ? "┃" : "│", on ? { fg: LAV } : S.hourRule)
    } else {
      // Stacked: the chart and lever grid sit side by side in a strip under the plan.
      const strip = body.rows >= 20 ? Math.max(8, Math.min(st.cache.layout.strip ?? 10, body.rows - 9)) : 0
      ;[main, side] = split(body, "rows", [-1, strip], 1)
      side = { x: side.x + 1, y: side.y, columns: side.columns - 2, rows: side.rows }
      if (strip) {
        st.parts.strip = side
        if (stripEdge.isResizing() || (st.pointer !== null && edgeAt(st.pointer.x, st.pointer.y) === "strip")) text(frame, side.x, side.y - 1, "━".repeat(side.columns), { fg: LAV })
      }
    }
    main = { x: main.x + 1, y: main.y, columns: main.columns - 1, rows: main.rows }
    if (st.big) chart(frame, { x: main.x, y: main.y, columns: main.columns - 1, rows: main.rows }, now)
    else if (st.layout === "lanes") layered(frame, main, now, p)
    else if (st.layout === "actual") layered(frame, main, now, p, true)
    else list(frame, main, now, p)
    if (side.rows > 0) {
      if (st.panel === "tasks") board.drawSide(frame, side)
      else panel(frame, side, now, W < 120, p.reminder)
    }
    if (st.form) drawForm(frame, st.form)
    else if (st.help) drawHelpBox(frame)
    else if (st.find) drawFind(frame, st.find)
    else if (st.menu) drawMenu(frame, st.menu)
    else if (!st.drag && !ask_.isOpen()) drawTip(frame)
    ask_.draw(frame)
  }

  /** Whether the lanes are on screen: not the list, nor the big curve. */
  const lanesOn = () => st.layout !== "list" && !st.big
  /** Zooms the hours in (1) or out (-1), keeping the time at screen row `y` where it is. */
  function zoomLanes(by: number, y: number) {
    const v = st.lanesView
    if (!v || !lanesOn()) return
    const to = ZOOMS[ZOOMS.indexOf(v.scale) - by]
    if (to === undefined) return
    const row = Math.max(0, Math.min(v.rows - 1, y - v.y))
    st.cache.layout.zoom = to
    st.scrollMin = Math.max(0, (v.top + row) * v.scale - row * to)
    persist()
  }
  /** z and Z: the big curve when it's open, else the hours, around the selected block. */
  function zoom(by: number) {
    if (st.big) return zoomCurve(by > 0 ? 1 / 1.5 : 1.5, 0)
    const row = focused()
    const hit = st.hits.find((h) => h.i === (row ? plan().rows.indexOf(row) : -1))
    zoomLanes(by, hit ? hit.y : st.lanesView ? st.lanesView.y : 0)
  }
  /** Scrolls the lanes by `rows` grid rows (minus is up), from wherever they are now. */
  function scrollLanes(rows: number) {
    const v = st.lanesView
    if (!v || !lanesOn()) return
    const top = Math.max(0, Math.min(v.top + rows, Math.max(0, v.height - v.rows)))
    v.top = top
    st.scrollMin = top * v.scale
  }

  /** A left press on the lanes, on a block or an empty spot, may be the start of a drag. */
  function grab(key: Key, x: number, y: number, hit: { i: number; last: boolean } | undefined, lane: LaneId | undefined) {
    const v = st.lanesView
    const rows = plan().rows
    if (!screen || !v || !rows.length || !lanesOn()) return
    // The lanes stay put under the pointer from here on, though the press changed the selection.
    st.scrollMin = v.top * v.scale
    const row = hit ? rows[hit.i] : null
    const at = v.top + y - v.y
    if (row) held = { what: hit?.last ? "end" : "move", key: blockKey(row), title: row.title, start: toMin(row.start), end: toMin(row.end), lane: laneOf(row), grab: at, x, y, push: false }
    else if (lane && lane !== "ACTUAL") held = { what: "new", key: "", title: "", start: at * v.scale, end: at * v.scale, lane, grab: at, x, y, push: false }
    else return
    drag.mouse(key, screen)
  }

  /** Ctrl+K anywhere, or i where no text is being typed: point and say what should happen. */
  function keys(key: Key): boolean {
    if (!screen) return planKeys(key)
    if (ask_.isOpen()) return ask_.keys(key, screen)
    const page = part()
    const typing = st.form !== null || st.find !== null || (page ? page.typing() : false)
    // Photos dropped on the terminal arrive as their pasted paths.
    const photos = key.name === "paste" && !typing ? droppedPhotos(key.text) : []
    if (photos.length) {
      host.change(() => {
        const days = photos.map((p): string => addPhoto(deps.dataDir, p).day)
        return photos.length === 1 ? `Photo added on ${days[0]}.` : `${photos.length} photos added.`
      })
      return true
    }
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
    if ((key.ctrl && key.base === "k") || (ch === "i" && !typing && !st.asking && !st.help && !st.menu && !st.drag)) {
      st.pointer = null
      ask_.open()
      return true
    }
    if (st.help || typing && !page) return planKeys(key)
    if (page && !page.typing()) {
      if (ch === "q") {
        st.quit()
        return true
      }
      if (ch === "?") {
        st.help = true
        return true
      }
      if (ch === "u") {
        undo()
        return true
      }
    }
    if (!st.asking && !st.menu && !st.drag && !typing) {
      const to = ch === "v" ? "tasks" : ch === "W" ? "week" : key.name === "tab" && (st.page === "plan" || st.page === "layers") ? "layers" : ""
      if (to) {
        st.pointer = null
        if (to === "week" && st.page !== "week") week.show(st.day)
        if (to === "layers" && st.page !== "layers" && !focused()) say("No block to look into.")
        else st.page = st.page === to ? "plan" : to
        st.look = null
        return true
      }
    }
    const m = key.mouse
    // The footer's hints are buttons on every page.
    if (page && m && m.action === "press" && m.button === "left" && m.y === screen.rect.rows - 1) {
      const under = spotAt(m.x, m.y)
      if (under?.press) {
        under.press()
        return true
      }
    }
    return page ? page.keys(key, screen) : planKeys(key)
  }
  function planKeys(key: Key): boolean {
    // The pointer only passing over: nothing to do, unless the menu follows it.
    if (key.mouse && (key.mouse.action === "move" || key.mouse.action === "drag" || key.mouse.action === "release")) {
      const seen = hover(key.mouse.x, key.mouse.y)
      return menuMouse(key.mouse) || seen
    }
    // Esc puts a dragged block back; other keys wait until it's let go.
    if (st.drag && key.name !== "mouse") {
      if (key.name === "char" && key.text === " ") st.drag.push = !st.drag.push
      return true
    }
    if (key.name !== "mouse") st.pointer = null
    const ch = key.name === "char" ? key.text : ""
    const rows = plan().rows
    const now = deps.clock()
    if (key.name !== "mouse") {
      if (st.find) return findKey(key)
      if (st.help) {
        st.help = false
        return true
      }
      if (st.form) {
        typeInForm(key)
        // A log opened from a question goes on to the next one.
        if (!st.form && st.asking) ask()
        return true
      }
      if (st.asking) return answer(key)
    }
    if (key.name === "mouse") {
      const m = key.mouse
      // The footer's hints work whatever is open.
      const under = m && m.action === "press" && m.button === "left" ? spotAt(m.x, m.y) : null
      if (m && under?.press && screen && m.y === screen.rect.rows - 1) {
        under.press()
        return true
      }
      if (m && st.find) return findMouse(m)
      if (m && st.form) return formMouse(key, m)
      if (m && st.menu) return menuMouse(m)
      if (m && m.action === "press" && m.button === "right") {
        const hit = st.hits.find((h) => h.y === m.y && m.x >= h.x0 && m.x < h.x1)
        if (!hit || st.form || st.asking || st.help || st.drag) return false
        if (st.lanesView && lanesOn()) st.scrollMin = st.lanesView.top * st.lanesView.scale
        st.selection = { mode: "pinned", index: hit.i }
        openMenu(m.x, m.y)
        return true
      }
      // A click selects a block, a second one opens it; two clicks on an empty spot start a block there.
      if (m && m.action === "press" && m.button === "left") {
        if (st.asking || st.help || st.drag) return true
        if (under?.press) {
          under.press()
          return true
        }
        const edge = edgeAt(m.x, m.y)
        if (edge) {
          const again = st.lastClick.spot === edge && Date.now() - st.lastClick.at < DOUBLE_CLICK_MS
          st.lastClick = again ? { spot: "", at: 0 } : { spot: edge, at: Date.now() }
          grabEdge(edge, key, again)
          return true
        }
        if (st.plot && screen && within(st.plot.rect, m.x, m.y)) {
          st.pointer = { x: m.x, y: m.y }
          pan.mouse(key, screen)
          return true
        }
        const hit = st.hits.find((h) => h.y === m.y && m.x >= h.x0 && m.x < h.x1)
        const v = st.lanesView
        const lane = !hit && v && lanesOn() && m.y >= v.y && m.y < v.bottom ? v.lanes.find((k) => m.x >= k.x && m.x < k.x + k.w) : undefined
        if (!hit && !lane) return false
        const spot = hit ? `${hit.i}` : `${m.x},${m.y}`
        const again = st.lastClick.spot === spot && Date.now() - st.lastClick.at < DOUBLE_CLICK_MS
        st.lastClick = again ? { spot: "", at: 0 } : { spot, at: Date.now() }
        if (hit) {
          st.selection = { mode: "pinned", index: hit.i }
          if (again) openAt(() => openEdit(rows[hit.i]))
        } else if (again && v && lane) openAt(() => openNew(Math.min(1409, (v.top + m.y - v.y) * v.scale), KIND_OF[lane.id]))
        if (again) drag.cancel()
        else grab(key, m.x, m.y, hit, lane?.id)
        return true
      }
      if (!m || (m.action !== "scroll-up" && m.action !== "scroll-down")) return false
      const up = m.action === "scroll-up"
      if (st.plot && within(st.plot.rect, m.x, m.y)) {
        zoomCurve(up ? 1 / 1.12 : 1.12, (m.x - st.plot.rect.x + 0.5) / st.plot.rect.columns)
        return true
      }
      const v = st.lanesView
      // On the hours, or with Ctrl, the wheel zooms.
      if (v && !st.drag && (key.ctrl || (v.lanes.length > 0 && m.x < v.lanes[0].x)) && m.y >= v.y && m.y < v.bottom) zoomLanes(up ? 1 : -1, m.y)
      else scrollLanes(up ? -3 : 3)
      return true
    }
    // Moving the selection or the day hands scrolling back to the automatic view.
    if (["up", "down", "left", "right"].includes(key.name) || ["j", "k", "t"].includes(ch)) st.scrollMin = null
    if (key.name === "pageup" || key.name === "pagedown") scrollLanes((key.name === "pageup" ? -1 : 1) * Math.max(1, (st.lanesView?.rows ?? 10) - 2))
    else if (key.name === "left") goto(addDays(st.day, -1))
    else if (key.name === "right") goto(addDays(st.day, 1))
    else if (ch === "t") goto(now.ymd)
    else if (ch === "r") refresh()
    else if (ch === "s") toggleSignal()
    else if (ch === "d") toggleDone()
    else if (ch === "x") toggleSkip()
    else if (ch === "m") openDay()
    else if (ch === "w") openWhy()
    else if (ch === "n") openAt(() => openNew())
    else if (ch === "e" || key.name === "enter") {
      const row = focused()
      if (row) openAt(() => openEdit(row))
      else openAt(() => openNew())
    } else if (ch === "l") openAt(() => openLog(focused()))
    else if (ch === "c") startAsking()
    else if (ch === "u") undo()
    else if (ch === "D" || key.name === "delete") remove()
    else if (/^[1-4]$/.test(ch ?? "")) setLane(Number(ch) - 1)
    else if (ch === ",") nudge(-15, 0)
    else if (ch === ".") nudge(15, 0)
    else if (ch === "-") nudge(0, -15)
    else if (ch === "=" || ch === "+") nudge(0, 15)
    else if (ch === "/") openFind()
    else if (ch === ">") pushRest(15)
    else if (ch === "<") pushRest(-15)
    else if (ch === "z") zoom(1)
    else if (ch === "Z") zoom(-1)
    else if (ch === "0") {
      st.span = null
      st.scrollMin = null
      st.cache.layout.zoom = null
      persist()
    } else if (ch === "G" || (key.name === "escape" && st.big)) st.big = !st.big
    else if (ch === " ") {
      // Beside the block, or in the corner when it's out of view.
      const row = focused()
      const hit = st.hits.find((h) => h.i === (row ? rows.indexOf(row) : -1))
      openMenu(hit ? hit.x0 + 6 : 2, hit ? hit.y : 2)
    } else if (ch === "?") st.help = true
    else if (ch === "f") st.panel = st.panel === "tasks" ? "stats" : "tasks"
    else if (ch === "g") {
      st.chart = (st.chart + 1) % CHART_VIEWS.length
      st.span = null
    } else if (st.big && (ch === "V" || ch === "a")) st.big = false
    else if (ch === "V") st.layout = st.layout === "list" ? "lanes" : "list"
    else if (ch === "a") st.layout = st.layout === "actual" ? "lanes" : "actual"
    else if (key.name === "up" || ch === "k" || key.name === "down" || ch === "j") {
      if (!rows.length) return true
      const cur = selected(rows, posOf(rows, now))
      const step = key.name === "up" || ch === "k" ? -1 : 1
      st.selection = { mode: "pinned", index: Math.max(0, Math.min(rows.length - 1, cur + step)) }
    } else if (ch === "o") {
      const row = focused()
      if (!row || !row.card) say("This block has no task.")
      else {
        const has = tasksNow().tasks.some((t) => t.n === row.card)
        const url = cardUrl(row.card)
        if (has) {
          st.page = "tasks"
          board.open(row.card)
        } else if (!url) say(`There's no task ${row.card}.`)
        else {
          say(`Opening ${url}`)
          deps.open(url).catch(() => {
            say(`Could not open it. The card is at ${url}`)
            st.redraw()
          })
        }
      }
    } else if (ch === "q") st.quit()
    else return false
    return true
  }

  return {
    view,
    keys,
    state: st,
    refresh,
    /** Fetch the calendars for the shown day and the cards once, then redraw through `redraw`. */
    start(redraw: () => void, quit: () => void) {
      st.redraw = redraw
      st.quit = quit
      refresh()
      void backfill()
    },
    /** Called every second: fetches again once the last fetch is POLL_MS old, and follows today past midnight. */
    tick() {
      const today = deps.clock().ymd
      if (today !== st.today) {
        if (st.day === st.today && !st.form && !st.asking && !st.drag && !st.menu) goto(today)
        st.today = today
      }
      if (Date.now() - st.lastPoll >= POLL_MS) refresh()
    },
  }
}
