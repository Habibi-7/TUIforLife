// The usman screen: header, layered calendar (or a flat list), side panel, footer.
// createUsman returns the view and key handler; app.ts runs them, the test drives them headlessly.
// The look: neutral text on the terminal's own background, a soft red for levers, and
// texture from ordered dithering (src/pixels.ts) instead of filled backgrounds.
import { type Color, createDrag, createFilter, createTransition, createListNavigation, createPopup, createResize, type DragSample, drawMatches, easeOut, type Filter, type Frame, type Key, positionRect, type Rect, scrollIntoView, split, type StyleInput, text, truncate, widthOf } from "tui"
import { join } from "node:path"
import { compound, gameStart, ideal, pace } from "./compound.ts"
import { type ArtStyle, bayer, brailleArt, dot as putDot, dotField, drawDots, loadPpm, makeDots, type Picture } from "./pixels.ts"
import { type DayGrid, layDay, layHappened, rowAt, VIEW_FROM, ZOOMS } from "./day-lay.ts"
import {
  addDays,
  blockKey,
  type Cal,
  cardUrl,
  dayName,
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
  withoutCard,
  type Row,
  type Streaks,
  toMin,
  type Wall,
  weekday,
} from "./model.ts"
import { createAsk, type Think } from "./ask.ts"
import { dim, genie, pour, restore, shoot } from "./cells.ts"
import { HELP, hintsFor } from "./keys.ts"
import { createSquares } from "./squares.ts"
import { copyBlock, moveBlock } from "./week-move.ts"
import type { Io } from "./args.ts"
import { createBoard } from "./board.ts"
import { runCli } from "./cli.ts"
import type { Host, Hours, Part, Thing } from "./part.ts"
import { besideOf, createStack, type StackData } from "./stack.ts"
import { readTasks, tasksPath, type Tasks } from "./tasks.ts"
import { addPhoto, droppedPhotos, sweepPhotos } from "./connect-photo.ts"
import { during, LAYERS, minutesOn, readTraces, removeTrace, type Trace, tracesPath } from "./traces.ts"
import { type Card, cardsOf, cardText } from "./stack-cards.ts"
import { busyOf, looseOn } from "./loose.ts"
import { createTube, type Opening, STRIP, type Wallet } from "./strip.ts"
import { createWeek } from "./week.ts"
import { type Cache, type Fetched, loadCache, mergeEvents, saveCache } from "./sources.ts"
import { calendarSetups, type Config, configSources, defaultConfig } from "./config.ts"
import type { AwDay } from "./aw.ts"
import { choiceField, type Choice, complete, type Form, formKey, setTime, textField, timeField, valueOf } from "./form.ts"
import { blockOf, type Verdict } from "./happened.ts"
import { by } from "./log.ts"
import { BOX_BG, CUR_BG, DONE, GUESS, LAV, LEVER, MATCH, MISSED, NOWHERE, RAMP, RED, S, SEL_BG, SEL_BG_DARK, SEL_MARK_DARK, SEL_MARK_LIGHT, TXT, boxAt, calendarRamps, charKey, heatColor, isLight, within, wrap } from "./theme.ts"
import { type History, history, isHabit, saveSeen, verdictsOf } from "./score.ts"
import { type Actual, carve, checkActual, checkRow, dirStamp, entryOf, everyBlock, type FileChange, fileStamp, filesChanged, filesNow, known, loadPlan, newPlan, planOf, type PlanFile, putBack, readActual, readPlan, readSeen, readStreaks, stamp, syncPlanFile, writeActual, writePlan, writeStreaks } from "./store.ts"

export { CUR_BG, DONE, MISSED, SEL_BG, SEL_BG_DARK } from "./theme.ts"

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
  /** Where asking sends the questions, when it isn't the claude command. */
  asks?: string
  /** ActivityWatch's window and AFK events around a day, read-only. Left out, there are no guesses. */
  fetchAw?: (ymd: string) => Promise<AwDay>
  /** Brings in what the connectors recorded, for r; answers with what went wrong, or "". Left out, there are none. */
  syncAll?: (ymd: string) => Promise<string>
  open: (url: string) => Promise<void>
  /** Asks for picture files in a window. Left out, photos are only dropped on the dashboard. */
  pickPictures?: () => Promise<string[]>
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
/** What ↑/↓ and Return act on: the block under now (follow), one the user moved to (pinned), or the night above the first block. */
type Selection = { mode: "follow" } | { mode: "pinned"; index: number } | { mode: "night" }
/** A one-line message in the footer, shown until it expires. */
type Flash = { text: string; until: number } | null
/** A stretch of the day without an event, in minutes, and the cards of what was recorded in it. */
interface Free {
  key: string
  cards: Card[]
  from: number
  to: number
}
/** A place the open layers go through: a block, by its index, or a stretch without one (-1). */
interface Stop {
  row: Row
  i: number
}

/**
 * A drag on the day: a block picked up (move), its last row pulled (end), or an empty stretch
 * marked out for a new one (new). Nothing is saved until the button is let go.
 */
interface Drag {
  what: "move" | "end" | "new"
  /** The block it's about (blockKey) and its title; "" for a new one. */
  key: string
  title: string
  start: number
  end: number
  /** The grid row that was pressed: what counts is how far the pointer is from it, scrolled or not. */
  grab: number
  x: number
  y: number
  /** > while dragging: the blocks after it move along, but for the ones that stay (stays). */
  push: boolean
  /** Whether ⌥ (or ⇧, where the terminal passes it on) is held: a copy lands, and the block stays. */
  held: boolean
  /** The same, by c. */
  copy: boolean
}
const copies = (d: Drag): boolean => d.what === "move" && (d.held || d.copy)
/** One line of a menu: its key, and what it does. */
interface MenuItem {
  key: string
  label: string
  run: () => void
}
/** What a spot is to someone asking about it. */
interface About {
  kind: "day" | "habit"
  ref: string
  text: string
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
  /** The thing it is, when it's one that can be asked about by name. */
  about: About | null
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
const FLASH_MS = 6000
/** Two clicks on the same spot this close together open the form. */
const DOUBLE_CLICK_MS = 450
/** A dragged block lands on quarter hours. */
const SNAP = 15
/** Behind what happened. */
const DID_BG: Color = "#1a1c38"
/** How many days the levers and habits show, and the choices. */
const HEAT_DAYS = 28
const HEAT_CHOICES = [7, 14, 28, 60, 90]
/** The square of a day with nothing done. */
const NO_DAY: Color = "#23223f"
/** How the levers' and habits' squares are laid out. */
interface HeatPlan {
  days: number
  /** Columns from one day to the next: two are about as wide as a row is tall, so squares are as far apart both ways. */
  pitch: number
  /** Rows from one habit to the next. */
  per: number
  /** Whether a name stands over its squares instead of beside them. */
  above: boolean
  /** The columns for names beside them. */
  name: number
  height: number
  /** Whether there's a row left for a blank line under the levers. */
  air: boolean
}
/** A night's sleep on the day: the blue of its card. */
const NIGHT: Color = "#9aa5ff"
const NIGHT_BG: Color = "#12143a"
/** The kinds a block can be, in the menu and the form. */
const KIND_WORDS = ["a lever", "a habit", "just life"]
const LANES: Choice[] = [
  { value: "lever", label: "Lever" },
  { value: "habit", label: "Habit" },
  { value: "open", label: "Life" },
]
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

/** The widest the panel starts out: at its tallest (15 rows) the picture of the hands is no wider, and past that its cut edges show. */
const ART_WIDE = 74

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

/** "35m", "2h", "2h05". */
const spell = (min: number): string => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? String(min % 60).padStart(2, "0") : ""}`)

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
    /** The day on its hours, or the flat list. */
    layout: "day" as "day" | "list",
    /** Whether what happened stands beside the plan. */
    happened: true,
    panel: "stats" as "stats" | "tasks",
    /** Which compounding view: a year, a year on a log scale, or the first month. */
    chart: 0,
    art: undefined as Picture | null | undefined,
    cache: loadCache(deps.dataDir) as Cache,
    /** Calendar fetches by day. */
    fetches: new Map<string, Fetch>(),
    /** What fills the space between the header and the footer. */
    page: "plan" as "plan" | "tasks" | "week",
    /** The selected block's layers, open over the page. */
    layers: false,
    /** The layers of something recorded, when no block is what's being looked into: a night's sleep. */
    look: null as Row | null,
    /** Where the night's sleep was drawn. */
    nightAt: NOWHERE as Rect,
    flash: null as Flash,
    /** r asked the connectors and they haven't all answered. */
    syncing: false,
    /** The files as last read, and what they were read for, so outside edits (the CLI, an agent) show up. */
    data: null as null | { key: string; plan: Plan; planError: string | null; actual: Actual[]; written: Actual[]; actualError: string | null; streaks: Streaks; streaksError: string | null },
    /** Bumped when new calendar events arrive, so the plan built from them is rebuilt. */
    eventsVersion: 0,
    /** ActivityWatch events by day, as last read, and the version that bumps when they arrive. */
    aw: new Map<string, AwDay>(),
    awVersion: 0,
    /** When the calendars and cards were last asked, by r, a day change, or the timer. */
    lastPoll: 0,
    /** The hours scrolled by hand (wheel, PgUp/PgDn): the minute at the top. Null: automatic. */
    scrollMin: null as number | null,
    /** The day view as last drawn: its hours, the plan's column, and the one beside it (0 wide when it's not there). */
    grid: null as null | { scale: number; rows: number; height: number; top: number; y: number; bottom: number; x: number; w: number; sideX: number; sideW: number; left: number; right: number },
    /** Where the open layers are: a click beside them closes them. */
    layersAt: NOWHERE as Rect,
    /** Where each stretch of what happened was drawn, by its place in the day's entries. */
    did: [] as { rect: Rect; i: number }[],
    /** The open form (n, e, l), and the names it completes. */
    form: null as Form | null,
    names: [] as string[],
    formSpan: ["09:00", "09:30"] as [string, string],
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
    /** The row the key hints were drawn on, or -1. */
    hintsAt: -1,
    /** The curve over the whole plan area, the days it shows when zoomed, and where it's drawn. */
    big: false,
    span: null as Span | null,
    plot: null as null | { rect: Rect; from: number; days: number; last: number },
    /** The parts whose edges can be dragged, as last drawn. */
    parts: { main: NOWHERE, chart: NOWHERE, strip: NOWHERE },
    /** The levers' and habits' squares, as last drawn: the wheel there shows more or fewer days. */
    heatAt: NOWHERE,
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
  const verdictsFor = (ymd: string): Verdict[] => verdictsOf(past(), deps.dataDir, ymd, deps.clock(), st.cache.calendar.events)
  /** Saves what the computer saw on a day; a disk that can't be written loses nothing but this copy. */
  function see(ymd: string, aw: AwDay) {
    try {
      saveSeen(deps.dataDir, ymd, aw, deps.clock(), st.cache.calendar.events)
    } catch (err) {
      say(`Couldn't save what ActivityWatch saw: ${(err as Error).message}`)
    }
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

  async function fetchDay(ymd: string): Promise<void> {
    if (!sources.length) return
    if (st.fetches.get(ymd)?.state === "loading") return
    st.fetches.set(ymd, { state: "loading" })
    await deps
      .fetchEvents(ymd)
      .then((got) => {
        takeEvents(ymd, got)
        st.fetches.set(ymd, got.errors.length ? { state: "failed", message: got.errors.join("; ") } : { state: "ok", at: Date.now() })
        persist()
      })
      .catch((err: Error) => st.fetches.set(ymd, { state: "failed", message: err.message }))
      .finally(() => st.redraw())
  }
  function refresh(): Promise<void> {
    st.data = null
    st.flash = null
    st.lastPoll = Date.now()
    fetchActivity(st.day)
    return fetchDay(st.day)
  }
  /** r: the calendars and ActivityWatch again, and every connector. */
  async function syncAll(): Promise<void> {
    const ymd = st.day
    const calendars = refresh()
    if (!deps.syncAll || st.syncing) return
    st.syncing = true
    try {
      const problem = await deps.syncAll(ymd)
      await calendars
      // A calendar that failed says so itself, and stays.
      if (problem) say(`Couldn't sync everything: ${problem}`)
      else if (st.fetches.get(ymd)?.state !== "failed") say("Synced")
    } catch (err) {
      say(`Couldn't sync everything: ${(err as Error).message}`)
    }
    st.syncing = false
    st.data = null
    st.redraw()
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
    if ((st.fetches.get(ymd)?.state ?? "idle") === "idle") void fetchDay(ymd)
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

  /** Line 1: the date, how much of the day's levers got done, and the clock. */
  function header(frame: Frame, r: Rect, now: Wall, p: Plan) {
    // The board is about no day in particular, so today's.
    const ymd = st.page === "tasks" ? now.ymd : st.day
    let x = text(frame, r.x + 1, r.y, longDate(ymd), S.title)
    const levers = leverDays().find((d) => d.date === ymd)
    if (levers) {
      const from = x + 3
      x = text(frame, from, r.y, `${Math.round(levers.score * 100)}%`, S.red)
      const done = levers.items.filter((it) => it.result === "Done").length
      spot({ x: from, y: r.y, columns: x - from, rows: 1 }, `${done} of ${levers.items.length} levers done`)
    }
    const clock = `${hm(now.min)}:${now.sec < 10 ? "0" + now.sec : now.sec}`
    x = text(frame, x + 3, r.y, clock, S.primary)
    if (p.source !== "plan" && st.page !== "tasks") text(frame, x + 3, r.y, p.source === "calendar" ? "calendar only, read-only" : sources.length ? "no plan, no events" : "no plan yet", S.faint)
  }

  /** Line 2: what is on now, or how long until the next block. */
  function nowStrip(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    const y = r.y
    if (!rows.length) return
    if (st.day !== now.ymd) {
      if (st.page !== "tasks") text(frame, r.x + 1, y, `${st.day < now.ymd ? "Past day" : "Upcoming day"} · ${rows.length} blocks`, S.secondary, clip)
      return
    }
    const nowSec = now.min * 60 + now.sec
    const minsTo = (t: string) => Math.max(0, Math.ceil((toMin(t) * 60 - nowSec) / 60))
    const pos = nowPosition(rows, now.min)
    let x = r.x + 1
    if (pos.current >= 0) {
      const row = rows[pos.current]
      x = text(frame, x, y, "Now", S.nowLabel, clip)
      x = text(frame, x + 2, y, row.title, row.kind === "lever" ? S.leverText : S.title, clip)
      x = text(frame, x + 2, y, `${minsTo(row.end)}m left`, S.faint, clip)
      if (pos.current === rows.length - 1) text(frame, x + 6, y, "Last block of the day.", S.faint, clip)
    } else if (pos.gapBefore >= rows.length) text(frame, x, y, `Day done. Last block ended ${rows[rows.length - 1].end}.`, S.secondary, clip)
    else {
      x = text(frame, x, y, "Free", S.free, clip)
      text(frame, x + 2, y, `${minsTo(rows[pos.gapBefore].start)}m until the next block`, S.faint, clip)
    }
  }

  /** Line 3, only when the plan has one: the day's signal (its limiting factor). Its `next` action stays in the data but isn't drawn. */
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
    spot({ x: x + 2, y: r.y, columns: end - x - 2, rows: 1 }, status === "done" ? "Open again (S)" : "Mark it done (S)", () => keys(charKey("S")))
  }

  /** The block the keys act on, or null on an empty day. */
  function focused(): Row | null {
    const rows = plan().rows
    const i = rows.length ? selected(rows, posOf(rows, deps.clock())) : -1
    return i >= 0 ? rows[i] : null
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
  /** Life from a calendar, like a class or a meeting: its time isn't yours to push. */
  const stays = (r: Row): boolean => r.event !== undefined && r.kind === "open"
  /** The blocks that go along when the day is pushed from a time on: all but the ones that stay. */
  const following = (key: string, from: number): Row[] => plan().rows.filter((r) => blockKey(r) !== key && toMin(r.start) >= from && !stays(r))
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
      return `${row.title}${along(rest.length)}: ${Math.abs(shift)} minutes ${shift > 0 ? "later" : "earlier"}.${plan().rows.some((r) => stays(r) && toMin(r.start) >= toMin(row.start) && blockKey(r) !== blockKey(saved)) ? " Calendar events stay." : ""}`
    })
  }
  /** Keeps the selection on a block wherever its new time puts it. */
  function follow(key: string) {
    const i = plan().rows.findIndex((r) => blockKey(r) === key)
    if (i >= 0) st.selection = { mode: "pinned", index: i }
  }
  /** Every block name of the last weeks, with the kind and length it had last. */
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
  /** d: marks the focused block done, or not done after all. */
  function toggleDone() {
    const row = focused()
    if (st.day > deps.clock().ymd) return say("That day hasn't happened yet.")
    if (!row) return
    const v = verdictsFor(st.day)[plan().rows.indexOf(row)]
    if (v?.state !== "done") return void change(() => markDone(row))
    change(() => takeBack(row, v))
  }
  /** Your own mark goes, and what usman worked out by itself is overruled. A block that isn't over yet is ahead again, not missed. */
  function takeBack(row: Row, v: Verdict): string {
    if (v.how !== "you") return notDone(row)
    const is = mine(blockKey(row), row)
    writeActual(deps.dataDir, { date: st.day, entries: written().filter((e) => !is(e)) }, by("you"))
    if (over(row, deps.clock())) return notDone(row)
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
  /** Makes the focused block another kind; new blocks of that name are that too. */
  function setKind(k: number) {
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

  /** S: marks the shown day's signal done, or open again. */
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
    const rows = plan().rows
    let from = at ?? (st.day === now.ymd ? Math.ceil(now.min / 5) * 5 : 9 * 60)
    if (at === null) for (const r of rows) if (toMin(r.start) < from + 30 && toMin(r.end) > from) from = toMin(r.end)
    from = Math.min(from, 1409)
    st.names = remembered().map((k) => k.title)
    st.form = { what: "new", title: "New block", day: st.day, block: "", at: 0, error: "", fields: [textField("What", "", "→ takes the suggestion"), timeField("When", hm(from), hm(until ?? from + 30), true, TIMES), choiceField("Kind", LANES, kind, "←→ to change"), textField("Why", "", "optional")] }
    // A length marked out by hand stays, whatever the block's usual one is.
    if (until !== null) st.form.fields[1].fresh = false
  }
  /** e, Enter or a double-click: the focused block's title, time and kind. */
  function openEdit(row: Row) {
    st.names = []
    const lanes = row.kind === "buffer" ? [...LANES, { value: "buffer", label: "Buffer" }] : LANES
    st.form = { what: "edit", title: `Change ${row.title}`, day: st.day, block: blockKey(row), at: 1, error: "", fields: [textField("What", row.title, ""), timeField("When", row.start, row.end, false, TIMES), choiceField("Kind", lanes, row.kind, "←→ to change"), textField("Why", row.why ?? "", "optional")] }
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
    st.names = []
    st.form = { what: "day", title: "This day", day: st.day, block: "", at: 0, error: "", fields: [textField("Signal", p.signal ?? "", ""), textField("Reminder", p.reminder ?? "", "")] }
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
        writePlan(deps.dataDir, planOf(was, { signal, signalDone: signal === was.signal ? was.signalDone : undefined, reminder: valueOf(f, "Reminder") || undefined }), by("you"))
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
      const kind = valueOf(f, "Kind") as Kind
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
      const add = checkRow({ start: t.start, end: t.end, title, kind, lever: kind === "lever" ? before?.lever : undefined, card: before?.card, why })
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
  /** Keys while the form is open. A known name brings its kind and length; changing what a log counts for brings its name. */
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

  // ---------- dragging on the hours ----------
  /** What a press picked up; it becomes st.drag once the pointer moves. */
  let held: Drag | null = null
  /** Where a drag would land now, on quarter hours. */
  function landing(d: Drag): { start: number; end: number } {
    const v = st.grid
    if (!v) return { start: d.start, end: d.end }
    const row = v.top + Math.max(v.y, Math.min(d.y, v.bottom - 1)) - v.y
    const by = (row - d.grab) * v.scale
    // Zoomed in to 5 minutes a row, it lands on 5 minutes.
    const grid = Math.min(SNAP, v.scale < 10 ? v.scale : SNAP)
    const snap = (m: number) => Math.round(m / grid) * grid
    if (d.what === "new") {
      const start = Math.min(Math.min(row, d.grab) * v.scale, 1439 - grid)
      return { start, end: Math.max(start + grid, Math.min(1439, (Math.max(row, d.grab) + 1) * v.scale)) }
    }
    if (d.what === "end") return { start: d.start, end: by ? Math.max(d.start + 5, Math.min(1439, snap(d.end + by))) : d.end }
    const length = d.end - d.start
    const start = by ? Math.max(0, Math.min(1439 - length, snap(d.start + by))) : d.start
    return { start, end: start + length }
  }
  /** The blocks a drag takes along, and how far. */
  function taken(d: Drag): { rows: Row[]; shift: number } {
    if (!d.push || d.what === "new" || copies(d)) return { rows: [], shift: 0 }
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
      const v = st.grid
      if (!st.drag || !v) return
      st.drag.x = s.x
      st.drag.y = s.y
      st.drag.held = s.key.alt || s.key.shift
      // At the edge the hours scroll along.
      if (s.y <= v.y - 1) scrollHours(-1)
      else if (s.y >= v.bottom) scrollHours(1)
    },
    onEnd: (_s: DragSample, canceled: boolean) => {
      const d = st.drag
      if (d && !canceled) drop(d)
      st.drag = null
    },
  })
  /** Puts another block like this one there; on the day that's open it's selected. */
  function copyTo(row: Row, day: string, start: number, end: number) {
    let key = ""
    const ok = changeFiles(() => {
      const saved = copyBlock(deps.dataDir, st.day, blockKey(row), day, start, end, st.cache.calendar.events, by("you"))
      key = blockKey(saved)
      return `Copied ${row.title} to ${day === st.day ? "" : `${dayName(day)} ${shortDate(day)}, `}${saved.start}-${saved.end}${row.card !== undefined ? ", for the same task" : ""}. u takes it off.`
    })
    if (ok && day === st.day) follow(key)
  }
  /** The button is let go: the block moves there, or the form opens on the stretch marked out. */
  function drop(d: Drag) {
    const to = landing(d)
    if (d.what === "new") {
      openAt(() => openNew(to.start, "lever", to.end))
      return
    }
    if (to.start === d.start && to.end === d.end) return
    // The press that started a drag is not half of a double-click.
    st.lastClick = { spot: "", at: 0 }
    const row = plan().rows.find((r) => blockKey(r) === d.key)
    if (!row) return say("Nothing changed: that block changed meanwhile; try again")
    if (copies(d)) return copyTo(row, st.day, to.start, to.end)
    change(() => {
      const rest = taken(d)
      const own: Move = { key: d.key, patch: { start: hm(to.start), end: hm(to.end), moved: row.event !== undefined || row.moved } }
      const saved = putAll([own, ...(rest.shift ? pushed(rest.rows, rest.shift) : [])])
      st.data = null
      follow(blockKey(saved))
      return `${row.title}: ${hm(to.start)}-${hm(to.end)}${along(rest.shift ? rest.rows.length : 0)}. u puts it back.`
    })
  }

  // ---------- the menu: Space or a right-click, on every page ----------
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
    const page = st.layers ? null : part()
    const theirs = page ? page.menu() : null
    if (page) {
      if (theirs) st.menu = { title: truncate(theirs.title, 28), items: theirs.lines.map(([key, label]): MenuItem => ({ key, label, run: () => void keys(charKey(key)) })), at: 0, x: theirs.x, y: theirs.y, rect: NOWHERE }
      else say("Nothing is selected. Press n to add something.")
      return
    }
    if (unplanned()) return say("Nothing was planned here. n adds a block.")
    const night = st.selection.mode === "night" ? nightNow() : null
    if (night) {
      st.menu = { title: night.title, items: [{ key: "tab", label: "Look into it", run: () => openLayers() }], at: 0, x, y, rect: NOWHERE }
      return
    }
    const row = focused()
    if (!row) return say("No block here. Press n to add one.")
    const items: MenuItem[] = []
    const add = (key: string, label: string) => {
      items.push({ key, label, run: () => void keys(charKey(key)) })
    }
    add("e", "Change it")
    if (st.day <= deps.clock().ymd) {
      const v = verdictsFor(st.day)[plan().rows.indexOf(row)]
      const step = st.layers ? stack.picked() : ""
      add("d", step ? `Step done, or open again: ${truncate(step, 24)}` : v?.state === "done" ? "Not done after all" : "Done")
      add("l", "Log what really happened")
    }
    add("x", row.skipped ? "Count it again" : "Skip: it couldn't happen")
    add("w", "Write why")
    add("c", "Copy it to the next day")
    add(">", "Push it and the rest 15 min later")
    LANES.forEach((c, i) => {
      if (c.value !== row.kind) items.push({ key: `${i + 1}`, label: `Make it ${KIND_WORDS[i]}`, run: () => setKind(i) })
    })
    if (row.card) add("o", "Open its task")
    items.push({ key: "P", label: deps.pickPictures ? "Add a photo" : "Add a photo: drop it on this window", run: () => askPhotos() })
    const photos = photosOn(row).length
    if (photos) items.push({ key: "R", label: photos === 1 ? "Remove its photo" : "Remove a photo", run: () => removePhotos() })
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
      drawMatches(frame, r.x, y, truncate(f.lines[line], r.columns), f.query, { fg: past && !on ? TXT.secondary : TXT.primary, bg: rowBg }, undefined, { fg: MATCH, bg: rowBg, bold: true })
    }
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

  /** A kind's own color: red for levers, lavender for habits, white for life, grey for buffers. */
  function kindStyle(kind: Kind): { fg: Color; bold: boolean } {
    const fg: Color = kind === "lever" ? LEVER : kind === "habit" ? LAV : kind === "open" ? TXT.primary : TXT.secondary
    return { fg, bold: kind === "lever" || kind === "habit" }
  }
  function rowStyle(row: Row, isPast: boolean, bg: Color | undefined, bold = false): StyleInput {
    if (isPast) return { fg: TXT.faint, bg }
    if (row.kind === "lever") return { fg: LEVER, bg, bold: true }
    if (row.kind === "habit") return { fg: LAV, bg, bold: true }
    return { fg: row.kind === "buffer" ? TXT.secondary : TXT.primary, bg, bold }
  }

  /** A block's verdict as one sign: ✓ done, ≈ assumed done, ✗ not done, – skipped; nothing when nobody said. */
  function markOf(v: Verdict | undefined): { sign: string; fg: Color } | null {
    if (!v || v.state === "ahead") return null
    if (v.state === "done") return { sign: v.how === "usual" ? "≈" : "✓", fg: DONE }
    if (v.state === "skipped") return { sign: "–", fg: TXT.faint }
    if (v.state === "missed") return { sign: "✗", fg: MISSED }
    return null
  }

  /** Whether what happened stands beside the plan: asked for, and there's something to show. */
  const showsHappened = (): boolean => st.happened && (data().actual.length > 0 || plan().rows.some((r) => (r.actual ?? "") !== ""))
  /**
   * The day: one time axis, the plan on the left and what really happened on the right, on the same
   * rows. Blocks at the same time stand side by side; a block's color says what kind it is.
   */
  function dayView(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    const beside = showsHappened()
    const gy = r.y
    const gridRows = r.rows
    // What was recorded that day has a tube on the right.
    const traces = tracesOn(st.day)
    const whole = r
    r = { x: r.x, y: r.y, columns: r.columns - STRIP, rows: r.rows }
    const GUT = 6
    const planX = r.x + GUT
    const room = r.columns - GUT
    const sideW = beside ? Math.max(24, Math.min(46, Math.floor(room * 0.42))) : 0
    const planW = room - (beside ? sideW + 2 : 0)
    const sideX = planX + planW + 2
    const g = layDay(rows, gridRows, planW, st.cache.layout.zoom)
    const night = nightNow()
    const pos = posOf(rows, now)
    const sel = rows.length ? selected(rows, pos) : -1
    const verdicts = verdictsFor(st.day)
    const moving = st.drag && !copies(st.drag) ? [st.drag.key, ...taken(st.drag).rows.map(blockKey)] : []
    // Opens on 07:00; scrolls further only to keep the selected block (or now) in view.
    // A hand scroll (wheel, PgUp/PgDn) wins until the selection or the day changes.
    const maxTop = Math.max(0, g.height - gridRows)
    let top = Math.min(rowAt(g.scale, VIEW_FROM), maxTop)
    if (st.scrollMin !== null) top = Math.max(0, Math.min(rowAt(g.scale, st.scrollMin), maxTop))
    else {
      const b = g.placed.find((s) => s.i === sel)
      const span = b ? b.y1 - b.y0 + 1 : 1
      const woke = night && st.selection.mode === "night" ? rowAt(g.scale, toMin(nightRow(night).end)) : -1
      const focus = woke >= 0 ? woke : b ? b.y0 : st.day === now.ymd ? rowAt(g.scale, now.min) : -1
      if (focus >= 0 && (focus < top || focus + span > top + gridRows)) top = Math.max(0, Math.min(focus - Math.floor(gridRows / 3), maxTop))
    }
    st.grid = { scale: g.scale, rows: gridRows, height: g.height, top, y: gy, bottom: r.y + r.rows, x: planX, w: planW, sideX, sideW, left: r.x, right: whole.x + whole.columns }
    const yOf = (row: number) => gy + row - top
    const visible = (y: number) => y >= gy && y < gy + gridRows
    // Cells holding text or block edges; the now line goes around them.
    const solid = new Set<number>()
    const mark = (x: number, y: number, len: number) => {
      for (let i = 0; i < len; i++) solid.add(y * 4096 + x + i)
    }

    // Hour lines.
    for (let m = 0; m <= 1440; m += 60) {
      const y = yOf(rowAt(g.scale, m))
      if (!visible(y)) continue
      text(frame, r.x, y, hm(m), S.faint)
      text(frame, planX, y, "┄".repeat(Math.max(0, room)), S.hourRule)
    }

    // An empty day says so over its hour lines, between their labels and the edge.
    if (!rows.length && !beside) {
      const most = Math.max(0, room - 1)
      text(frame, planX, gy, truncate(" Nothing planned for this day. ", most), S.secondary)
      text(frame, planX, gy + 1, truncate(sources.length ? " Press n to add a block, or r to fetch your calendar. " : " Press n to add a block, or connect a calendar: usman calendar add. ", most), S.faint)
    }

    // The night's sleep at its hours, under the blocks: with what happened when that's on screen.
    if (night) {
      const own = nightRow(night)
      const from = Math.max(gy, yOf(rowAt(g.scale, toMin(own.start))))
      const to = Math.min(gy + gridRows - 1, yOf(rowAt(g.scale, Math.max(toMin(own.start), toMin(own.end) - 1))))
      if (to >= from) drawNight(frame, { x: beside ? sideX : planX, y: from, columns: beside ? sideW : planW, rows: to - from + 1 }, night, mark)
    }

    for (const b of g.placed) {
      const row = rows[b.i]
      const x = planX + b.x
      // A cell of air between two at the same time.
      const w = b.x + b.w < planW && b.w > 8 ? b.w - 1 : b.w
      const isCur = b.i === pos.current
      const isSel = b.i === sel
      const isPast = over(row, now) && !isCur
      // Picked up: it fades where it was while its outline follows the pointer.
      const away = moving.length > 0 && moving.includes(blockKey(row))
      const bg: Color | undefined = away ? undefined : isCur ? CUR_BG : isSel ? selBg : undefined
      const own = kindStyle(row.kind)
      // Body: an edge on the left and a dithered fill, denser for the current block.
      const bodyRows = b.y1 - b.y0
      if (bodyRows > 0) {
        const y0 = yOf(b.y0 + 1)
        const ramp = away ? RAMP.dim : isCur ? RAMP.red : row.kind === "lever" ? RAMP.lever : row.cal ? (ramps.get(row.cal) ?? RAMP.block) : RAMP.block
        const dens = isCur ? 0.95 : isPast ? 0.8 : 0.9
        // Blank the body first so the hour rules don't show through.
        for (let yy = 0; yy < bodyRows; yy++) if (visible(y0 + yy)) text(frame, x, y0 + yy, " ".repeat(w), 0)
        if (w > 1) rampRect(frame, { x: x + 1, y: y0, columns: w - 1, rows: bodyRows }, ramp, (u, v) => dens * (1 - 0.9 * u) ** 1.4 * (1 - 0.2 * v), gy, gridRows)
        for (let yy = 0; yy < bodyRows; yy++) {
          const y = y0 + yy
          if (!visible(y)) continue
          st.hits.push({ x0: x, x1: x + w, y, i: b.i, last: yy === bodyRows - 1 })
          // The focused block's edge is a bright bar, so it stands out on any background.
          if (isSel) text(frame, x, y, yy === bodyRows - 1 ? "╹" : "┃", { fg: selMark, bold: true })
          else text(frame, x, y, yy === bodyRows - 1 ? "╵" : "│", { fg: own.fg })
          mark(x, y, 1)
        }
      }
      const y = yOf(b.y0)
      if (!visible(y)) continue
      st.hits.push({ x0: x, x1: x + w, y, i: b.i, last: false })
      text(frame, x, y, " ".repeat(w), bg ? { bg } : 0)
      let cx = x
      if (w >= 14) cx = text(frame, cx, y, row.start + " ", { fg: isCur || isSel ? TXT.primary : TXT.secondary, bg, bold: isSel })
      const m = markOf(verdicts[b.i])
      if (m) cx = text(frame, cx, y, m.sign + (row.title.length + 2 <= x + w - cx || w > 20 ? " " : ""), { fg: m.fg, bg, bold: true })
      // Past blocks keep their own colors, only a touch lighter; the ✓ says whether they happened.
      const fg = row.skipped || away ? TXT.faint : isPast && row.kind === "open" ? TXT.secondary : own.fg
      text(frame, cx, y, truncate(row.title, Math.max(1, x + w - cx)), { fg, bg, bold: !row.skipped && !away && (own.bold || isCur) && !isPast })
      if (row.title.length > x + w - cx) spot({ x, y, columns: w, rows: 1 }, `${row.title}\n${row.start}-${row.end}`)
      mark(x, y, w)
    }

    if (beside) drawHappened(frame, rows, g.scale, sideX, sideW, yOf, visible, mark)
    const n = Math.max(0, Math.min(gridRows, Math.ceil(1440 / g.scale) - top))
    drawWallets(frame, { x: whole.x + whole.columns - STRIP, y: gy, columns: STRIP, rows: n }, walletsNow(g.scale, top, n))

    // Last, so what's drawn over it answers the pointer first.
    if (night && st.nightAt.rows) spot(st.nightAt, `${night.title} ${nightWords(night)}\nClick to look into it.`)

    // Now line: across both columns, around text and edges.
    if (st.day === now.ymd) {
      const y = yOf(rowAt(g.scale, now.min))
      if (visible(y)) {
        const line = `${hm(now.min)} ` + "─".repeat(Math.max(0, r.columns))
        for (let i = 0; i < r.columns; i++) {
          if (solid.has(y * 4096 + r.x + i)) continue
          text(frame, r.x + i, y, line[i], S.nowLine)
        }
      }
    }
    if (st.drag) drawGhost(frame, st.drag, g, yOf, visible)
    if (g.height > gridRows) {
      if (top > 0) text(frame, r.x + r.columns - 1, gy, "↑", S.faint)
      if (top + gridRows < g.height) text(frame, r.x + r.columns - 1, gy + gridRows - 1, "↓", S.faint)
    }
  }

  /** A night's sleep: one quiet blue stretch with its hours on the first row in view. */
  function drawNight(frame: Frame, r: Rect, t: Trace, mark: (x: number, y: number, len: number) => void) {
    const on = st.selection.mode === "night"
    const bg = on ? selBg : NIGHT_BG
    for (let y = r.y; y < r.y + r.rows; y++) {
      text(frame, r.x, y, " ".repeat(r.columns), { bg })
      text(frame, r.x, y, on ? "┃" : "│", { fg: on ? selMark : NIGHT, bg, bold: on })
      mark(r.x, y, r.columns)
    }
    const end = text(frame, r.x + 2, r.y, truncate(t.title, r.columns - 3), { fg: NIGHT, bg, bold: true })
    text(frame, end + 2, r.y, truncate(nightWords(t), Math.max(0, r.x + r.columns - end - 3)), { fg: TXT.secondary, bg })
    st.nightAt = r
  }

  /** a: what happened beside the plan, or the plan alone. */
  function toggleHappened() {
    st.happened = !st.happened
    st.layout = "day"
    if (st.happened && !showsHappened()) say(st.day > deps.clock().ymd ? "That day hasn't happened yet." : "Nothing was recorded this day. Press l to say what happened.")
  }

  /** The block being dragged, where it would land, with its new times, and the ones it takes along. */
  function drawGhost(frame: Frame, d: Drag, g: DayGrid, yOf: (row: number) => number, visible: (y: number) => boolean) {
    const v = st.grid
    if (!v) return
    const rows = plan().rows
    /** Where in the column a block stands now; a new one takes the whole width. */
    const placeFor = (key: string): { x: number; w: number } => {
      const at = g.placed.find((s) => blockKey(rows[s.i]) === key)
      return at ? { x: v.x + at.x, w: at.w } : { x: v.x, w: v.w }
    }
    const outline = (key: string, start: number, end: number, title: string, main: boolean) => {
      const at = placeFor(key)
      const bg = main ? SEL_BG_DARK : BOX_BG
      const y0 = yOf(rowAt(g.scale, start))
      const y1 = Math.max(y0, yOf(Math.ceil(end / g.scale) - 1))
      for (let y = y0; y <= y1; y++) {
        if (!visible(y)) continue
        text(frame, at.x, y, " ".repeat(at.w), { bg })
        text(frame, at.x, y, "┃", { fg: LAV, bg, bold: main })
      }
      const times = main ? `${hm(start)}-${hm(end)}` : hm(start)
      if (visible(y0)) text(frame, at.x + 1, y0, truncate(`${times} ${title}`, at.w - 1), { fg: main ? SEL_MARK_DARK : TXT.secondary, bg, bold: main })
    }
    const rest = taken(d)
    for (const r of rest.rows) {
      const start = Math.max(0, Math.min(1438, toMin(r.start) + rest.shift))
      outline(blockKey(r), start, Math.max(start + 1, Math.min(1439, toMin(r.end) + rest.shift)), r.title, false)
    }
    const to = landing(d)
    outline(d.key, to.start, to.end, `${copies(d) ? "+ " : ""}${d.title || "New block"}`, true)
  }

  /**
   * What really happened, in its own column on the plan's rows. A ✓ went to a planned
   * block, a + to anything else. A solid edge is what you or an agent wrote, a dotted one is
   * what the computer saw.
   */
  function drawHappened(frame: Frame, rows: Row[], scale: number, x: number, w: number, yOf: (row: number) => number, visible: (y: number) => boolean, mark: (x: number, y: number, len: number) => void) {
    const all = data().actual
    const named = (e: Actual): string => {
      const own = blockOf(e, rows)
      return own >= 0 && e.source === "aw" ? rows[own].title : e.title
    }
    const taken: number[] = []
    for (const s of layHappened(all, scale)) {
      const e = all[s.i]
      const own = blockOf(e, rows)
      const fg: Color = LAV
      const bg: Color = DID_BG
      const thick = e.source !== "aw"
      const lines = [s.i, ...s.also].map((i) => `${all[i].start}-${all[i].end} ${named(all[i])}`)
      const planned = own < 0 ? "Not planned." : `Counts for ${rows[own].start} ${rows[own].title}.`
      for (let y = s.y0; y <= s.y1; y++) {
        taken.push(y)
        const at = yOf(y)
        if (!visible(at)) continue
        text(frame, x, at, " ".repeat(w), { bg })
        // Half an edge where it began or ended halfway through the row.
        const half = y === s.y0 && s.late ? "╻" : y === s.y1 && s.early ? "╹" : ""
        text(frame, x, at, half || (thick ? "┃" : "╏"), { fg, bg: half ? undefined : bg })
        mark(x, at, w)
      }
      const y = Math.max(yOf(s.y0), yOf(rowAt(scale, 0)))
      const box: Rect = { x, y: yOf(s.y0), columns: w, rows: s.y1 - s.y0 + 1 }
      st.did.push({ rect: box, i: s.i })
      spot(box, [...lines, `${thick ? "Written down" : "Seen on your computer"}. ${planned}`].join("\n"), own >= 0 ? () => goBlock(st.day, blockKey(rows[own])) : null)
      if (!visible(y)) continue
      const more = s.also.length ? ` +${s.also.length}` : ""
      const label = `${own >= 0 ? "✓" : "+"} ${named(e)}`
      const times = [`${e.start}-${e.end}`, spell(toMin(e.end) - toMin(e.start))].find((t) => label.length + more.length + t.length + 4 <= w) ?? ""
      const end = text(frame, x + 2, y, truncate(label, Math.max(1, w - 3 - more.length)), { fg, bg, bold: own >= 0 })
      if (more) text(frame, end, y, more, { fg: TXT.faint, bg })
      if (times) text(frame, x + w - times.length - 1, y, times, { fg: TXT.faint, bg })
    }
    // A block's own note of what happened, where nothing was recorded.
    for (const row of rows) {
      const y = rowAt(scale, toMin(row.start))
      if (!row.actual || taken.includes(y) || !visible(yOf(y))) continue
      taken.push(y)
      const end = text(frame, x + 2, yOf(y), truncate(row.actual, w - 3), S.actual)
      mark(x + 2, yOf(y), end - x - 2)
    }
  }

  /** The flat list, on `v`. */
  function list(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    const pos = posOf(rows, now)
    if (!rows.length) return dayView(frame, r, now, p)
    const sel = selected(rows, pos)
    const verdicts = verdictsFor(st.day)
    const lines: ({ t: "row"; i: number } | { t: "now" } | { t: "night" })[] = []
    const night = nightNow()
    if (night) lines.push({ t: "night" })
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
      if (l.t === "night") {
        if (night) drawNight(frame, { x: r.x, y, columns: r.columns, rows: 1 }, night, () => {})
        continue
      }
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
      // The same sign as beside the hours; the title takes its color.
      const m = markOf(verdicts[l.i])
      if (m) text(frame, r.x + 13, y, m.sign, { fg: m.fg, bg, bold: true })
      const base = rowStyle(row, isPast, bg, isCur)
      const style = m ? { fg: m.fg, bg } : isSel && isPast ? { fg: TXT.secondary, bg } : base
      text(frame, r.x + 16, y, truncate(row.title, r.columns - 16 - 9), style)
      if (row.kind === "lever" && row.lever) text(frame, r.x + r.columns - 7, y, truncate(row.lever, 6), { fg: isPast ? TXT.faint : LEVER, bg })
    }
  }

  /** The block the selection is on; -1 while it's on the night. */
  function selected(rows: Row[], pos: { current: number; gapBefore: number }): number {
    if (st.selection.mode === "night" && nightNow()) return -1
    if (st.selection.mode === "pinned" && st.selection.index < rows.length) return st.selection.index
    if (pos.current >= 0) return pos.current
    if (pos.gapBefore >= 0) return Math.min(pos.gapBefore, rows.length - 1)
    return 0
  }

  // ---------- the tube ----------
  const tube = createTube()
  /** The selected block, or the night as one. */
  function chosen(): { key: string; row: Row; night: boolean } | null {
    const night = st.selection.mode === "night" ? nightNow() : null
    const row = night ? nightRow(night) : focused()
    return row ? { key: `${st.day} ${blockKey(row)}`, row, night: night !== null } : null
  }
  /** What was recorded during the selected block, as Tab's cards and in their order. */
  function cardsNow(): Card[] {
    const own = chosen()
    const night = own?.night ? nightNow() : null
    if (!own) return []
    if (night) return cardsOf([night], { day: st.day, from: 0, to: toMin(own.row.end) })
    const mine = during(tracesOn(st.day), st.day, own.row)
    const from = toMin(own.row.start)
    return cardsOf(LAYERS.flatMap((l) => mine.filter((t) => t.layer === l)), { day: st.day, from, to: Math.max(from + 1, toMin(own.row.end)) })
  }
  /** The stretches where something was recorded with nothing planned, earliest first, and their cards. */
  function freeNow(): Free[] {
    const night = nightNow()
    const rows = plan().rows.concat(night ? [nightRow(night)] : [])
    const mine = tracesOn(st.day).filter((t) => !night || t.id !== night.id)
    return looseOn(mine, busyOf(rows), st.day).map((s): Free => {
      const cards = cardsOf(LAYERS.flatMap((l) => s.traces.filter((t) => t.layer === l)), { day: st.day, from: s.from, to: s.to })
      return { key: `${st.day} free ${s.from}-${s.to}`, cards, from: s.from, to: s.to }
    })
  }
  /** Every wallet in the tube, from the top down: the selected block's, and the ones without an event in view. */
  function walletsNow(scale: number, top: number, shown: number): Wallet[] {
    const own = chosen()
    const cards = cardsNow()
    const out = freeNow().map((f): Wallet => ({ key: f.key, cards: f.cards, first: rowAt(scale, f.from) - top, day: st.day, from: f.from })).filter((w) => w.first >= 0 && w.first < shown)
    if (own && cards.length) {
      const first = own.night ? st.nightAt.y - (st.grid?.y ?? 0) : rowAt(scale, toMin(own.row.start)) - top
      out.push({ key: own.key, cards, first, day: st.day, from: own.night ? 0 : toMin(own.row.start) })
    }
    return out.sort((x, y) => x.first - y.first || x.from - y.from)
  }
  /** A stretch without an event as a block: its own time, not all of what's in it (heart rate runs all day). */
  function freeRow(f: Free): Row {
    const from = Math.min(1438, f.from)
    return checkRow({ start: hm(from), end: hm(Math.max(from + 1, Math.min(1439, f.to))), title: f.cards[0].title, kind: "open" })
  }
  function lookFree(f: Free): void {
    // The night has its own layers: it's let go of first.
    if (st.selection.mode === "night") st.selection = { mode: "follow" }
    st.look = freeRow(f)
    openLayers()
  }
  /** Whether the open layers are of something recorded with nothing planned: there's no block to change. */
  const unplanned = (): boolean => st.layers && st.look !== null && st.selection.mode !== "night"
  /** Every place the layers go through with ↑↓, in the day's order: the blocks (`i` is which), and what was recorded between them (-1). */
  function stopsNow(): Stop[] {
    const out = plan().rows.map((row, i): Stop => ({ row, i }))
    // Each goes before the first block that starts later, so the blocks keep their own order.
    for (const f of freeNow()) {
      const row = freeRow(f)
      const before = out.findIndex((s) => toMin(s.row.start) > f.from)
      out.splice(before < 0 ? out.length : before, 0, { row, i: -1 })
    }
    return out
  }
  /** Where the layers are in that order; -1 is the night. */
  function stopNow(stops: Stop[]): number {
    if (st.selection.mode === "night" && nightNow()) return -1
    const look = st.look
    if (look) {
      const own = stops.findIndex((s) => s.i < 0 && s.row.start === look.start)
      return own >= 0 ? own : Math.max(0, stops.filter((s) => s.row.start <= look.start).length - 1)
    }
    const rows = plan().rows
    const at = rows.length ? selected(rows, posOf(rows, deps.clock())) : -1
    return stops.findIndex((s) => s.i === at)
  }
  /**
   * Tab on the day: the card that's out of the tube, or the selected block. With no block, or in a gap
   * on the plan, it's what was recorded nearest to now.
   */
  function tabLayers(): void {
    if (st.page !== "plan" || st.look) return openLayers()
    const free = freeNow()
    const out = outNow() ? free.find((f) => f.key === outs[front].key) : undefined
    if (out) return lookFree(out)
    if (st.selection.mode !== "follow") return openLayers()
    const rows = plan().rows
    const now = deps.clock()
    const min = st.day === now.ymd ? now.min : 0
    if (rows.length && (st.day !== now.ymd || posOf(rows, now).current >= 0)) return openLayers()
    const away = (f: Free): number => Math.max(0, f.from - min, min - f.to)
    const near = free.length ? free.reduce((a, b) => (away(b) <= away(a) ? b : a)) : null
    // In a gap the next block is selected: only what was just recorded comes before it.
    if (near && (!rows.length || away(near) <= 45)) return lookFree(near)
    if (rows.length) return openLayers()
    if (!nightNow()) return say("Nothing is planned or recorded to look into.")
    st.selection = { mode: "night" }
    openLayers()
  }
  /** Two at most: the card being opened, and the one it takes the place of, closing. */
  const slides = [createTransition(0, { duration: 340, easing: easeOut }), createTransition(0, { duration: 340, easing: easeOut })]
  const outs: { key: string; id: string }[] = [{ key: "", id: "" }, { key: "", id: "" }]
  let front = 0
  /** Whether the terminal shows pictures; a card's words are one. */
  let pictured = false
  /** The photos' cards as last drawn. */
  let tubePhotos: { at: Rect; trace: Trace }[] = []
  const outNow = (): boolean => slides[front].target === 1
  function tuck(): void {
    for (const s of slides) s.to(0)
  }
  /** The wallets as last drawn, the selected block's first: what 1-9 count through. */
  let inTube: Wallet[] = []
  function drawWallets(frame: Frame, at: Rect, wallets: Wallet[]): void {
    if (at.rows <= 0) return
    pictured = frame.graphics
    tubePhotos = []
    const key = chosen()?.key ?? ""
    // Its wallet is gone (another block selected, another day): what was open is closed.
    slides.forEach((s, k) => {
      if (!wallets.some((w) => w.key === outs[k].key)) s.set(0)
    })
    const open = slides.map((s, k): Opening => ({ key: outs[k].key, id: outs[k].id, t: s.update(frame) }))
    const places = tube.draw(frame, { at, wallets, own: key, open, plain: st.layers })
    const seen = wallets.filter((_w, i) => places[i].length > 0)
    inTube = seen.filter((w) => w.key === key).concat(seen.filter((w) => w.key !== key))
    wallets.forEach((wallet, n) => {
      const before = inTube.slice(0, Math.max(0, inTube.indexOf(wallet))).reduce((sum, w) => sum + w.cards.length, 0)
      places[n].forEach((r, i) => {
        const card = wallet.cards[i]
        if (!card || !r.rows) return
        const isOpen = outNow() && outs[front].key === wallet.key && outs[front].id === card.id
        if (card.layer === "photo") tubePhotos.push({ at: r, trace: card.traces[0] })
        spot(r, `${cardText(card)}\n${isOpen ? "Click to look into it." : `Click to open it${before + i < 9 ? `, or press ${before + i + 1}` : ""}.`}${card.layer === "photo" ? " Right-click to remove it." : ""}`, () => {
          if (!isOpen) openCard(wallet.key, card)
          else {
            const free = freeNow().find((f) => f.key === wallet.key)
            if (free) lookFree(free)
            else lookAt(card.traces[0])
          }
        })
      })
    })
  }
  function openCard(key: string, card: Card): void {
    const same = outNow() && outs[front].key === key && outs[front].id === card.id
    tuck()
    if (same) return
    front = 1 - front
    outs[front] = { key, id: card.id }
    slides[front].set(0)
    slides[front].to(1)
    if (!pictured) say(cardText(card))
  }
  /** 1-9 on the day: opens that card in the tube, or closes it. The selected block's come first, then the ones without an event. */
  function pickCard(i: number): void {
    const own = chosen()
    if (st.layout !== "day" || st.big) return
    let all = 0
    for (const w of inTube) {
      if (i < all + w.cards.length) return openCard(w.key, w.cards[i - all])
      all += w.cards.length
    }
    if (!all) return say(own ? `Nothing was recorded during ${own.row.title}.` : "Nothing was recorded.")
    say(all === 1 ? "There's one card here: press 1." : `There are ${all} cards here: 1-${Math.min(9, all)}.`)
  }

  // ---------- photos on a block ----------
  /** The block a photo goes on: the selected one, on the day or in its layers. */
  const photoBlock = (): Row | null => ((st.page === "plan" || st.layers) && st.selection.mode !== "night" && !unplanned() ? focused() : null)
  function putPhotos(paths: string[], day: string, row: Row | null): void {
    if (!row) return say("Select an event on the day first, then add the photo.")
    let last = ""
    const ok = host.change(() => {
      for (const p of paths) last = addPhoto(deps.dataDir, p, { at: `${day} ${row.start}`, block: blockKey(row) }).trace.id
      return `${paths.length === 1 ? "Photo" : `${paths.length} photos`} added to ${row.title}.`
    })
    // Its card comes out, so it's seen to be there.
    const card = ok && pictured && !st.layers && st.day === day ? cardsNow().find((c) => c.id === last) : undefined
    if (card && chosen()?.key === `${day} ${blockKey(row)}`) openCard(`${day} ${blockKey(row)}`, card)
  }
  /** P: asks for the pictures in a window; they go on the block that was selected then. */
  function askPhotos(): void {
    const row = photoBlock()
    const day = st.day
    if (!row) return say("Select an event first.")
    if (!deps.pickPictures) return say("Drop the picture on this window to add it.")
    say("Choose a picture in the window that opens.")
    void deps.pickPictures().then((paths) => {
      if (paths.length) putPhotos(paths, day, row)
      st.redraw()
    })
  }
  const photosOn = (row: Row): Trace[] => during(tracesOn(st.day), st.day, row).filter((t) => t.layer === "photo")
  /** Off the day; usman's copy goes later, so u can bring it back. */
  function dropPhoto(t: Trace): void {
    host.change(() => {
      removeTrace(deps.dataDir, st.day, t.id)
      return `${t.title === "Photo" ? "Photo" : `Photo ${t.title}`} removed.`
    })
  }
  /** R: takes the block's photo off, or asks which one. */
  function removePhotos(): void {
    const row = photoBlock()
    const list = row ? photosOn(row) : []
    if (!row || !list.length) return say("There's no photo on this event.")
    if (list.length === 1) return dropPhoto(list[0])
    const hit = st.hits.find((h) => h.i === plan().rows.indexOf(row))
    st.menu = { title: "Remove which photo?", items: list.slice(0, 9).map((t, i): MenuItem => ({ key: `${i + 1}`, label: truncate(t.title, 30), run: () => dropPhoto(t) })), at: 0, x: hit ? hit.x0 + 6 : 2, y: hit ? hit.y : 2, rect: NOWHERE }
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
    const plotRows = Math.max(3, r.rows - 3)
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
      } else {
        text(frame, r.x, axisY + 1, truncate(rate === null ? date : `${date}  ${times(paced(at))} at your pace`, r.columns), { fg: GUESS, bold: true })
      }
      return axisY + 2 - r.y
    }
    const p = pts.length ? pts[pts.length - 1].p : 1
    const pct = (p - 1) * 100
    let x = text(frame, r.x, axisY + 1, "p ", S.faint)
    x = text(frame, x, axisY + 1, p.toFixed(4), S.red)
    text(frame, x + 2, axisY + 1, `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% since ${shortDate(start)}`, S.secondary)
    return axisY + 2 - r.y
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
    max: () => ({ columns: 999, rows: Math.max(8, (screen ? screen.rect.rows : 30) - (st.cache.layout.hints ? 16 : 15)) }),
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
  function spot(r: Rect, tip: string, press: (() => void) | null = null, about: About | null = null) {
    st.spots.push({ x: r.x, y: r.y, columns: r.columns, rows: r.rows, tip, press, about })
  }
  const spotAt = (x: number, y: number): Spot | null => st.spots.find((s) => x >= s.x && x < s.x + s.columns && y >= s.y && y < s.y + s.rows) ?? null
  /** The time a double-click at screen row `y` of the hours starts a block at, and what the hours column shows there. */
  function timeAt(y: number): number {
    const v = st.grid
    return v ? Math.min(1409, (v.top + y - v.y) * v.scale) : 0
  }
  /** The row of the hours the pointer is on, from the times to the strip, or -1. */
  function hourRow(at: { x: number; y: number } | null): number {
    const v = st.grid
    return at && v && hoursOn() && at.y >= v.y && at.y < v.bottom && v.top + at.y - v.y < v.height && at.x >= v.left && at.x < v.right ? at.y : -1
  }
  /** In the hours column, the time under the pointer; during a drag, the times it would land on. */
  function drawTimes(frame: Frame) {
    const v = st.grid
    if (!v || !hoursOn()) return
    const write = (y: number, min: number): void => {
      if (y >= v.y && y < v.bottom) text(frame, v.left, y, hm(min), { fg: selMark, bold: true })
    }
    if (st.drag) {
      const to = landing(st.drag)
      const rowOfTime = (min: number): number => v.y + rowAt(v.scale, min) - v.top
      write(rowOfTime(to.end), to.end)
      write(rowOfTime(to.start), to.start)
      return
    }
    const y = hourRow(st.pointer)
    if (y >= 0) write(y, timeAt(y))
  }
  /** The pointer moved: true when something on screen changes with it. */
  function hover(x: number, y: number): boolean {
    const was = st.pointer
    st.pointer = { x, y }
    if (st.plot && (within(st.plot.rect, x, y) || (was && within(st.plot.rect, was.x, was.y)))) return !was || was.x !== x || !within(st.plot.rect, x, y) || !within(st.plot.rect, was.x, was.y)
    if (hourRow(st.pointer) !== hourRow(was)) return true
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

  /** How the levers' and habits' squares are laid out at a size. */
  function heatPlan(columns: number, rows: number): HeatPlan {
    const days = st.cache.layout.days ?? HEAT_DAYS
    const n = streaks().habits.length
    // Names take 11 columns beside the squares, or a row of their own over them.
    const shape = (above: boolean): HeatPlan => {
      const room = columns - (above ? 0 : 11)
      const pitch = days <= HEAT_DAYS ? 2 : Math.max(1, Math.min(2, Math.floor(room / days)))
      const fit = Math.min(days, Math.floor(room / pitch))
      const per = above ? 2 : 1
      const height = 1 + per * (n + 1)
      return { days: fit, pitch, per, above, name: above ? 0 : Math.min(24, columns - pitch * fit), height, air: height < rows }
    }
    // Beside them, unless that leaves no gap between the days and over them does.
    const beside = shape(false)
    const over = shape(true)
    return beside.pitch === 1 && over.height <= rows && (over.pitch > 1 || over.days > beside.days) ? over : beside
  }
  /** More or fewer days: the next choice, or, going `round`, from the last back to the first. */
  function heatDays(by: number, round: boolean) {
    const now = st.cache.layout.days ?? HEAT_DAYS
    const at = Math.max(0, HEAT_CHOICES.indexOf(now)) + by
    st.cache.layout.days = HEAT_CHOICES[round ? at % HEAT_CHOICES.length : Math.max(0, Math.min(HEAT_CHOICES.length - 1, at))]
    persist()
  }
  /** The levers and the habits, a square a day, newest on the right, all on the same columns. */
  const squares = createSquares()
  function heat(frame: Frame, r: Rect, now: Wall): number {
    const h = heatPlan(r.columns, r.rows)
    const gx = r.x + h.name
    const dateOf = (i: number): string => addDays(now.ymd, i - h.days + 1)
    const square = (x: number, y: number, color: Color): void => {
      if (y >= r.y + r.rows) return
      squares.draw(frame, x, y, h.pitch, color, st.layers)
    }
    // Where a strip's squares go when its names begin on row `y`.
    const strip = (y: number): number => y + (h.above ? 1 : 0)

    let y = r.y
    const lx = text(frame, r.x, y, "LEVERS", S.section) + 1
    const end = text(frame, lx, y, h.above || h.name >= 21 ? `last ${h.days} days` : h.name >= 15 ? `${h.days} days` : `${h.days}d`, S.faint)
    spot({ x: lx, y, columns: end - lx, rows: 1 }, "Show more days (h, or the wheel here)", () => heatDays(1, true))
    const by = new Map<string, LeverDay>()
    for (const d of leverDays()) by.set(d.date, d)
    for (let i = 0; i < h.days; i++) {
      const date = dateOf(i)
      const day = by.get(date)
      const x = gx + i * h.pitch
      const said = day ? `${Math.round(day.score * 100)}%` : "no levers"
      const items = day ? day.items.slice(0, 8).map((it) => `${it.result === "Done" ? "■" : it.result === "Partly" ? "◧" : "□"} ${it.name}`) : []
      spot({ x, y: strip(y), columns: h.pitch, rows: h.per - (h.above ? 1 : 0) }, [`${dayName(date)} ${shortDate(date)}: ${said}`, ...items].join("\n"), () => {
        goto(date)
        st.scrollMin = null
      }, { kind: "day", ref: date, text: `${dayName(date)} ${shortDate(date)}, ${day ? `${said} of its levers` : said}` })
      square(x, strip(y), day ? heatColor(day.score) : NO_DAY)
    }
    y += h.per + (h.air ? 1 : 0)
    if (y < r.y + r.rows) text(frame, r.x, y, "HABITS", S.section)
    y++
    for (const one of streaks().habits) {
      if (y >= r.y + r.rows) break
      const s = habitStats(one, now.ymd, h.days)
      const row = y
      const room = h.above ? r.columns : h.name
      const over = st.pointer !== null && st.pointer.y >= y && st.pointer.y < y + h.per && st.pointer.x >= r.x && st.pointer.x < r.x + room
      const run = `${s.current}d`
      // The best run too, where there's room for it.
      const best = room >= 20 ? ` /${s.best}` : ""
      const said = run.length + best.length
      text(frame, r.x, y, truncate(s.name, Math.max(1, room - said - 2)), over ? S.score : S.primary)
      const x0 = text(frame, h.above ? r.x + Math.min(widthOf(s.name), room - said - 2) + 2 : gx - said - 1, y, run, s.current ? S.free : S.faint)
      text(frame, x0, y, best, S.faint)
      spot({ x: r.x, y, columns: Math.max(1, room - 1), rows: h.above ? 1 : h.per }, `${s.name}\n${s.current} in a row, best ${s.best}. Click for more.`, () => openHabit(one, r.x, row), { kind: "habit", ref: s.name, text: `${s.name}, ${s.current} days in a row, best ${s.best}` })
      s.spark.forEach((v, i) => {
        const x = gx + i * h.pitch
        const date = dateOf(i)
        spot({ x, y: strip(row), columns: h.pitch, rows: h.per - (h.above ? 1 : 0) }, `${s.name}, ${date === now.ymd ? "today" : `${dayName(date)} ${shortDate(date)}`}\n${v >= 1 ? "Done. Click to take it back." : `${v > 0 ? "Partly done" : "Not done"}. Click if you did it.`}`, () => toggleHabit(one, date), { kind: "habit", ref: `${s.name} on ${date}`, text: `${s.name} on ${date}, ${v >= 1 ? "done" : "not done"}` })
        square(x, strip(row), v >= 1 ? LAV : v > 0 ? "#4750b0" : NO_DAY)
      })
      y += h.per
    }
    const used = Math.min(r.rows, y - r.y)
    st.heatAt = { x: r.x, y: r.y, columns: r.columns, rows: used }
    return used
  }

  /** Art, COMPOUNDING, then the levers and habits, one blank line apart; what doesn't fit drops from the bottom. */
  function panel(frame: Frame, r: Rect, now: Wall, stacked: boolean, reminder?: string) {
    if (stacked) {
      const half = Math.floor((r.columns - 3) / 2)
      const hx = r.x + half + 3
      const right: Rect = { x: hx, y: r.y, columns: r.x + r.columns - hx, rows: r.rows }
      if (st.big) {
        heat(frame, r, now)
        return
      }
      chart(frame, { x: r.x, y: r.y, columns: half, rows: r.rows }, now)
      for (let y = r.y; y < r.y + r.rows; y++) text(frame, hx - 2, y, "│", S.hourRule)
      heat(frame, right, now)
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
    const least = heatPlan(r.columns, 0).height
    // A height set by hand holds as long as the levers and habits still fit under it.
    const own = st.cache.layout.chart
    const set = own === null ? null : Math.max(8, Math.min(own, left() - 1 - least))
    // The squares get a row for every habit, the art up to 15, and the curve everything else.
    const under = left() - (st.big ? 0 : (set ?? 9) + 1)
    const plan = heatPlan(r.columns, under)
    const squares = plan.height + (plan.air ? 1 : 0)
    const chartRows = set ?? Math.min(12, Math.max(9, left() - 1 - squares))
    const spare = left() - squares - (st.big ? 0 : chartRows + 1)
    const artRows = spare >= 7 ? art(frame, { x: r.x, y, columns: r.columns, rows: Math.min(15, spare - 1) }) + 1 : 0
    y += artRows
    if (left() >= 6 && !st.big) {
      const top = y
      y += chart(frame, { x: r.x, y, columns: r.columns, rows: Math.min(chartRows + Math.max(0, spare - artRows), left()) }, now) + 1
      st.parts.chart = { x: r.x, y: top, columns: r.columns, rows: y - top - 1 }
      const on = st.pointer !== null && edgeAt(st.pointer.x, st.pointer.y) === "chart"
      if (left() > 0) text(frame, r.x + Math.floor(r.columns / 2) - 2, y - 1, on ? "━━━━" : "┄┄┄┄", { fg: on || chartEdge.isResizing() ? LAV : "#3a3860" })
    }
    if (left() >= 3) heat(frame, { x: r.x, y, columns: r.columns, rows: left() }, now)
  }

  /** The selected block in full: title, times, calendar, lever, card. */
  function detail(frame: Frame, r: Rect, now: Wall, p: Plan) {
    const rows = p.rows
    if (!rows.length) return
    const clip = { x: r.x, y: r.y, columns: r.columns - 1, rows: 1 }
    let x = r.x + 1
    const night = st.selection.mode === "night" ? nightNow() : null
    if (night) {
      x = text(frame, x, r.y, night.title, S.title, clip)
      x = text(frame, x + 2, r.y, nightWords(night), S.secondary, clip)
      text(frame, x + 2, r.y, "Recorded, not planned.", S.faint, clip)
      return
    }
    const row = rows[selected(rows, posOf(rows, now))]
    x = text(frame, x, r.y, row.title, row.kind === "lever" ? S.leverText : S.title, clip)
    x = text(frame, x + 2, r.y, `${row.start}-${row.end}`, S.secondary, clip)
    if (row.cal) x = text(frame, x + 2, r.y, row.cal, S.secondary, clip)
    if (row.lever) x = text(frame, x + 2, r.y, `Lever: ${row.lever}`, S.leverText, clip)
    // How it's known: the real time, and who says so.
    const v = verdictsFor(st.day)[rows.indexOf(row)]
    const m = markOf(v)
    if (v && m) {
      const said =
        v.state === "done"
          ? `${m.sign} ${v.start}-${v.end}${HOW[v.how] ? `, ${HOW[v.how]}` : ""}`
          : v.state === "missed" ? "✗ not done" : "– skipped"
      x = text(frame, x + 2, r.y, said, { fg: m.fg }, clip)
    }
    const why = whyOf(row)
    if (why) text(frame, x + 2, r.y, `“${why}”`, S.primary, clip)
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

  /** Notices or the plan's reminder, then key help on row `hintsY`. `reminderInPanel`: the side panel shows the reminder, so the footer leaves it out. */
  function footer(frame: Frame, r: Rect, hintsY: number, p: Plan, reminderInPanel: boolean) {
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
    const loading = calendarFetch.state === "loading" || st.syncing
    // What a key just did comes first; a problem that lasts is still there when it fades.
    const status: [string, StyleInput] | null = st.flash && st.flash.until > Date.now()
      ? [st.flash.text, S.primary]
      : problems.length
        ? [problems.join("  "), S.warn]
        : loading
          ? ["Refreshing…", S.faint]
          : null
    // The reminder keeps its place while a refresh runs or a fetch fails: the status takes what's left.
    const reminder = p.reminder && !reminderInPanel ? withoutCard(p.reminder) : ""
    let sx = r.x + 1
    if (reminder) {
      const remW = status ? Math.min(reminder.length + 2, Math.floor(w / 2)) : w
      const x = text(frame, sx, r.y, "◆ ", { fg: LAV })
      text(frame, x, r.y, truncate(reminder, remW - 2), S.faint)
      sx += remW + 3
    }
    let help: [string, string][] = hintsFor("↑↓", "space", "tab", "i", "v", "W", "/", "n", "⏎", "d", "l", "x", "D", "u", "a", "?", "q")
    if (st.form) help = st.form.what === "why" ? [["⏎", "save, or leave it empty"]] : st.form.fields[st.form.at].time ? [["↑↓", "change"], ["←→", "hour, minute"], ["0-9", "type it"], ["n", "now"], ["tab", "next field"], ["⏎", "save"], ["esc", "cancel"]] : [["⏎", "save"], ["tab", "next field"], ["←→", "change"], ["esc", "cancel"]]
    else if (st.find) help = [["↑↓", "pick"], ["⏎", "go there"], ["esc", "close"]]
    else if (st.menu) help = [["↑↓", "pick"], ["⏎", "do it"], ["esc", "close"]]
    else if (st.drag) {
      const to = landing(st.drag)
      text(frame, r.x + 1, r.y, " ".repeat(w), 0)
      text(frame, r.x + 1, r.y, truncate(`${copies(st.drag) ? "Copy " : ""}${st.drag.title || "New block"}: ${hm(to.start)}-${hm(to.end)}`, w), S.score)
      help = st.drag.what === "new" ? [["let go", "name it"], ["esc", "never mind"]] : [["let go", "put it here"], ["c", copies(st.drag) ? "move it instead" : "copy it (or hold ⌥)"], [">", st.drag.push ? "leave the rest" : "take the rest along"], ["esc", "leave it as it was"]]
    } else if (status && sx - r.x < w) text(frame, sx, r.y, truncate(status[0], r.x + 1 + w - sx), status[1])
    const page = part()
    if (page && !st.form && !st.menu && !st.find) help = page.hints()
    // Hidden, only what can't be used without its keys still shows them.
    const needed = st.form !== null || st.find !== null || st.menu !== null || st.drag !== null || (page !== null && page.busy())
    if (!st.cache.layout.hints && !needed) return
    st.hintsAt = hintsY
    // On a narrow screen the least-needed hints go first; their keys still work.
    const width = () => help.reduce((n, [k, l]) => n + k.length + 1 + l.length + 2, 0)
    for (const k of ["D", "x", "u", "l", "/", "[ ]", "z", "a", "⏎", "d"]) if (!st.form && width() > r.columns - 1) help = help.filter((h) => h[0] !== k)
    const clip = { x: r.x, y: hintsY, columns: r.columns - 1, rows: 1 }
    let x = r.x + 1
    for (const [k, label] of help) {
      // A hint is a button too.
      const press = hintKey(k)
      if (press) spot({ x, y: hintsY, columns: k.length + 1 + label.length, rows: 1 }, "", () => pressed(press))
      x = text(frame, x, hintsY, k, S.key, clip)
      x = text(frame, x + 1, hintsY, label, S.faint, clip) + 2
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
      leave()
      st.page = "plan"
      if (block) goBlock(day, block)
      else if (st.day !== day) goto(day)
    },
    editBlock: (day: string, block: string) => {
      host.goBlock(day, block)
      const row = focused()
      if (block && row) openAt(() => openEdit(row))
      else openAt(() => openNew())
    },
    close: () => {
      st.page = "plan"
    },
  }
  /** Out of the layers at once, for a page that comes instead of them. */
  function leave() {
    st.layers = false
    st.look = null
    portal.set(0)
  }
  const board = createBoard(host)
  const week = createWeek({
    ...host,
    events: () => st.cache.calendar.events,
    ramps,
    past,
    pointer: (): { x: number; y: number } | null => (st.form || st.help || st.find || st.menu || st.layers || ask_.isOpen() ? null : st.pointer),
    fetch: (ymd: string) => {
      if ((st.fetches.get(ymd)?.state ?? "idle") === "idle") void fetchDay(ymd)
    },
  })
  /** The layers come out of their block and go back into it: 0 shut, 1 open. */
  const portal = createTransition(0, { duration: 460, easing: (t: number): number => t })
  /** The part of the screen they come out of, as last seen. */
  let source: Rect = NOWHERE
  const stack = createStack({
    ...host,
    close: () => {
      st.layers = false
    },
    step: (by: number) => {
      const stops = stopsNow()
      const at = stopNow(stops)
      const night = nightNow()
      if (night && at + by < 0) {
        st.selection = { mode: "night" }
        st.look = nightRow(night)
        return
      }
      if (!stops.length) return
      const to = stops[Math.max(0, Math.min(stops.length - 1, at + by))]
      if (to.i >= 0) st.selection = { mode: "pinned", index: to.i }
      else if (st.selection.mode === "night") st.selection = { mode: "follow" }
      st.look = to.i >= 0 ? null : to.row
    },
  })
  const ask_ = createAsk({
    ...host,
    things: () => thingsNow(),
    hours: () => {
      const p = part()
      if (p) return p.hours()
      const g = st.grid
      return g && hoursOn() ? [{ day: st.day, x: g.x, columns: g.w + (g.sideW ? g.sideW + 2 : 0), y: g.y, rows: g.rows, from: g.top * g.scale, scale: g.scale }] : []
    },
    happened: (ymd: string) => happenedOn(ymd),
    undo: () => undo(),
    day: () => st.day,
    selected: () => {
      const row = (st.page === "plan" || st.layers) && !unplanned() ? focused() : null
      return row ? blockKey(row) : ""
    },
    run: (argv: string[]) => {
      const out: string[] = []
      const io: Io = { dataDir: deps.dataDir, clock: deps.clock, out: (s: string) => void out.push(s), err: (s: string) => void out.push(s), stdin: () => "", config: cfg, person: false }
      const code = runCli(argv, io)
      return { code, out: out.join("\n") }
    },
    think: deps.think ?? null,
    asks: deps.asks,
  })
  /** The part the keys go to, or null when it's the plan. */
  const part = (): Part | null => (st.layers ? stack : st.page === "tasks" ? board : st.page === "week" ? week : null)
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
    const all = data().actual
    for (const d of st.did) {
      const e = all[d.i]
      const own = blockOf(e, rows)
      out.push({ x: d.rect.x, y: d.rect.y, columns: d.rect.columns, rows: d.rect.rows, kind: "did", ref: `${st.day} ${e.start}`, text: `${st.day} ${e.start}-${e.end} ${e.title}${own >= 0 ? `, for ${rows[own].start} ${rows[own].title}` : ", not planned"}` })
    }
    for (const s of st.spots) if (s.about) out.push({ x: s.x, y: s.y, columns: s.columns, rows: s.rows, kind: s.about.kind, ref: s.about.ref, text: s.about.text })
    else if (s.tip && !st.did.some((d) => d.rect.x === s.x && d.rect.y === s.y)) out.push({ x: s.x, y: s.y, columns: s.columns, rows: s.rows, kind: "text", ref: "", text: s.tip.split("\n").join(". ") })
    return out
  }
  /** What happened on a day, as the day view shows it: private windows only by their label. */
  function happenedOn(ymd: string): Actual[] {
    if (ymd === st.day) return data().actual
    try {
      return carve(readSeen(deps.dataDir, ymd)?.entries ?? [], readActual(deps.dataDir, ymd).entries)
    } catch {
      return []
    }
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
  /** The night's sleep on the day in view, unless a block of the plan already stands for it. */
  function nightNow(): Trace | null {
    const nights = tracesOn(st.day).filter((t) => t.layer === "sleep" && minutesOn(st.day, t.start) < 12 * 60)
    if (!nights.length) return null
    const t = nights.reduce((a, b) => (Date.parse(b.end) - Date.parse(b.start) > Date.parse(a.end) - Date.parse(a.start) ? b : a))
    return blockHolding(t) >= 0 ? null : t
  }
  /** Its part of this day, as a block nobody planned. */
  const nightRow = (t: Trace): Row => checkRow({ start: hm(Math.max(0, minutesOn(st.day, t.start))), end: hm(Math.max(0, Math.min(1439, minutesOn(st.day, t.end)))), title: t.title, kind: "open" })
  /** "23:42-07:04  6h 48m asleep": it usually began the evening before. */
  function nightWords(t: Trace): string {
    const asleep = t.stats.find((x) => x.label === "Asleep")
    return `${hm((minutesOn(st.day, t.start) + 1440) % 1440)}-${hm((minutesOn(st.day, t.end) + 1440) % 1440)}${asleep ? `  ${asleep.value} asleep` : ""}`
  }
  /** The block that holds at least half of something recorded, or a moment inside it; else -1. */
  function blockHolding(t: Trace): number {
    const a = Math.max(0, minutesOn(st.day, t.start))
    const b = Math.max(a, Math.min(1439, minutesOn(st.day, t.end)))
    const rows = plan().rows
    const shared = (r: Row) => Math.min(b, toMin(r.end)) - Math.max(a, toMin(r.start))
    let best = -1
    rows.forEach((r, i) => {
      if (shared(r) >= 0 && (best < 0 || shared(r) > shared(rows[best]))) best = i
    })
    return best >= 0 && shared(rows[best]) * 2 >= b - a ? best : -1
  }
  /** Tab: the layers of the selected block, out of where it stands; back into it when they're open. */
  function openLayers() {
    if (st.page === "week") {
      const at = week.at()
      if (!at || !at.key) return say("Nothing is selected to look into.")
      if (st.day !== at.day) goto(at.day)
      const i = plan().rows.findIndex((r) => blockKey(r) === at.key)
      if (i < 0) return say("Nothing is selected to look into.")
      st.selection = { mode: "pinned", index: i }
    }
    const night = st.page === "plan" && st.selection.mode === "night" ? nightNow() : null
    if (night) st.look = nightRow(night)
    if (!st.look && !focused()) return say("Nothing is selected to look into.")
    st.layers = true
    st.pointer = null
  }
  /** Where the block being looked into stands on the page behind. */
  function sourceNow(body: Rect): Rect {
    if (st.page === "week") return week.at()?.rect ?? NOWHERE
    const g = st.grid
    if (st.look && st.selection.mode === "night" && st.nightAt.rows) return st.nightAt
    if (st.look && g) {
      const y = g.y + rowAt(g.scale, toMin(st.look.start)) - g.top
      return { x: body.x + g.x + g.w + (g.sideW ? g.sideW + 2 : 0), y: Math.max(g.y, Math.min(g.bottom - 1, y)), columns: STRIP, rows: 1 }
    }
    const rows = plan().rows
    const i = rows.length ? selected(rows, posOf(rows, deps.clock())) : -1
    const mine = st.hits.filter((h) => h.i === i)
    if (!mine.length) return NOWHERE
    const y = Math.min(...mine.map((h) => h.y))
    return { x: mine[0].x0, y, columns: mine[0].x1 - mine[0].x0, rows: Math.max(...mine.map((h) => h.y)) - y + 1 }
  }
  /**
   * The layers over the page they were opened from: the page stays, live and sunk into the dark, and
   * the panel pours out of the block and back into it. To the right, so the hours and the block show.
   */
  function drawLayers(frame: Frame, body: Rect, p: Plan, now: Wall) {
    portal.to(st.layers ? 1 : 0)
    const t = portal.update(frame)
    if (!st.layers && t <= 0) {
      st.look = null
      return
    }
    const at = p.rows.length ? selected(p.rows, posOf(p.rows, now)) : -1
    const night = st.selection.mode === "night" ? nightNow() : null
    const stops = stopsNow()
    const stop = stopNow(stops)
    if (st.look && night) stack.show(layersOf(st.look, -1, stops, nightWords(night)))
    else if (st.look) stack.show(layersOf(st.look, stop, stops, `${st.look.start}-${st.look.end}   nothing planned`))
    else if (at >= 0) stack.show(layersOf(p.rows[at], stop, stops))
    const from = sourceNow(body)
    if (from.columns) source = from
    dim(frame, body, 0.68 * Math.min(1, t * 1.6))
    const room = body.rows >= 24 ? 1 : 0
    const columns = Math.min(body.columns - 4, Math.max(96, Math.round(body.columns * 0.82)))
    const box: Rect = { x: body.x + body.columns - columns - 2, y: body.y + room, columns, rows: body.rows - 2 * room }
    const under = shoot(frame, box)
    const photos = frame.graphics
    if (t < 1) frame.graphics = false
    const edge = { fg: "#4750b0" as Color }
    text(frame, box.x, box.y, `╭${"─".repeat(columns - 2)}╮`, edge)
    for (let y = box.y + 1; y < box.y + box.rows - 1; y++) text(frame, box.x, y, `│${" ".repeat(columns - 2)}│`, edge)
    text(frame, box.x, box.y + box.rows - 1, `╰${"─".repeat(columns - 2)}╯`, edge)
    stack.draw(frame, { x: box.x + 2, y: box.y + 1, columns: columns - 4, rows: box.rows - 2 })
    frame.graphics = photos
    st.layersAt = box
    if (t >= 1) return
    const panel = shoot(frame, box)
    restore(frame, under)
    pour(frame, panel, genie(source.columns ? source : { x: box.x, y: box.y + Math.floor(box.rows / 2), columns: 20, rows: 1 }, box, t))
  }
  /** Opens the layers on something recorded: the block it happened in, else its own stretch of the day. */
  function lookAt(t: Trace) {
    const own = blockHolding(t)
    const night = nightNow()
    if (own >= 0) {
      st.look = null
      st.selection = { mode: "pinned", index: own }
    } else if (night && night.id === t.id) st.selection = { mode: "night" }
    else {
      if (night && st.selection.mode === "night") st.selection = { mode: "follow" }
      st.look = nightRow(t)
    }
    openLayers()
  }
  /** The time kept around a block: a longer one it sits in, or the buffers that touch it. */
  function around(rows: Row[], row: Row): { start: string; end: string; title: string } {
    const inside = rows.find((x) => x !== row && toMin(x.start) <= toMin(row.start) && toMin(x.end) >= toMin(row.end) && toMin(x.end) - toMin(x.start) > toMin(row.end) - toMin(row.start))
    // One that gets a plane of its own is not also the time around it.
    if (inside && (inside.kind === "buffer" || toMin(row.end) - toMin(row.start) <= 10)) return { start: inside.start, end: inside.end, title: inside.title }
    const before = rows.find((x) => x.kind === "buffer" && x.end === row.start)
    const after = rows.find((x) => x.kind === "buffer" && x.start === row.end)
    return { start: before ? before.start : row.start, end: after ? after.end : row.end, title: (before ?? after)?.title ?? "" }
  }
  function layersOf(row: Row, at: number, stops: Stop[], night = ""): StackData {
    const traces = during(tracesOn(st.day), st.day, row)
    const kept = around(plan().rows, row)
    return {
      day: st.day,
      row,
      at,
      of: Math.max(1, stops.length),
      blockedStart: kept.start,
      blockedEnd: kept.end,
      blockedTitle: kept.title,
      task: row.card !== undefined ? (tasksNow().tasks.find((t) => t.n === row.card) ?? null) : null,
      night,
      beside: stops.map((s, i) => besideOf(s.row, i)).filter((b) => stops[b.i].i >= 0 && b.i !== at && toMin(b.row.start) < toMin(row.end) && toMin(b.row.end) > toMin(row.start)),
      cards: LAYERS.flatMap((l) => traces.filter((t) => t.layer === l)),
    }
  }

  /** The frame on screen: a drag follows the pointer through it. */
  let screen: Frame | null = null
  function view(frame: Frame) {
    st.hits = []
    st.nightAt = NOWHERE
    st.spots = []
    st.hintsAt = -1
    st.did = []
    st.plot = null
    st.heatAt = NOWHERE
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
    const [head, body, foot] = split(frame.rect, "rows", [hasSignal ? 4 : 3, -1, st.cache.layout.hints ? 4 : 3])
    header(frame, { x: head.x, y: head.y, columns: head.columns, rows: 1 }, now, p)
    nowStrip(frame, { x: head.x, y: head.y + 1, columns: head.columns, rows: 1 }, now, p)
    if (hasSignal) signalStrip(frame, { x: head.x, y: head.y + 2, columns: head.columns, rows: 1 }, p, now)
    if (st.page === "week" && !st.layers) week.detail(frame, { x: foot.x, y: foot.y + 1, columns: foot.columns, rows: 1 })
    else detail(frame, { x: foot.x, y: foot.y + 1, columns: foot.columns, rows: 1 }, now, p)
    // The reminder sits at the bottom of the side panel when that panel is a full column of stats.
    const reminderInPanel = st.panel === "stats" && W >= 120
    // Hidden hints that are needed after all go on the blank row under the page, so nothing moves.
    footer(frame, { x: foot.x, y: foot.y + 2, columns: foot.columns, rows: 1 }, st.cache.layout.hints ? foot.y + 3 : foot.y, p, reminderInPanel)
    if (st.page === "plan") drawDay(frame, body, now, p)
    else (st.page === "week" ? week : board).draw(frame, { x: body.x + 1, y: body.y, columns: body.columns - 2, rows: body.rows })
    drawLayers(frame, body, p, now)
    if (st.form) drawForm(frame, st.form)
    else if (st.help) drawHelpBox(frame)
    else if (st.find) drawFind(frame, st.find)
    else if (st.menu) drawMenu(frame, st.menu)
    else if (st.page === "plan" && !st.layers && !ask_.isOpen()) {
      drawTimes(frame)
      if (!st.drag) drawTip(frame)
    }
    ask_.draw(frame)
  }
  /** The plan's page: the day, or the big curve, and the side panel. */
  function drawDay(frame: Frame, body: Rect, now: Wall, p: Plan) {
    const W = frame.rect.columns
    let main: Rect
    let side: Rect
    // Every view keeps the same frame (side panel included), so switching with v or a moves nothing.
    if (W >= 120) {
      const wide = Math.max(35, Math.min(st.cache.layout.side ?? Math.min(ART_WIDE, Math.round(W * 0.4)), W - 53))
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
    else if (st.layout === "day") dayView(frame, main, now, p)
    else list(frame, main, now, p)
    if (side.rows > 0) {
      if (st.panel === "tasks") board.drawSide(frame, side)
      else panel(frame, side, now, W < 120, p.reminder && withoutCard(p.reminder))
    }
  }

  /** Whether the hours are on screen: not the list, nor the big curve. */
  const hoursOn = () => st.layout !== "list" && !st.big
  /** Zooms the hours in (1) or out (-1), keeping the time at screen row `y` where it is. */
  function zoomHours(by: number, y: number) {
    const v = st.grid
    if (!v || !hoursOn()) return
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
    zoomHours(by, hit ? hit.y : st.grid ? st.grid.y : 0)
  }
  /** Scrolls the hours by `rows` grid rows (minus is up), from wherever they are now. */
  function scrollHours(rows: number) {
    const v = st.grid
    if (!v || !hoursOn()) return
    const top = Math.max(0, Math.min(v.top + rows, Math.max(0, v.height - v.rows)))
    v.top = top
    st.scrollMin = top * v.scale
  }

  /** A left press on the hours, on a block or an empty spot, may be the start of a drag. */
  function grab(key: Key, x: number, y: number, hit: { i: number; last: boolean } | undefined) {
    const v = st.grid
    const rows = plan().rows
    if (!screen || !v || !hoursOn()) return
    // The hours stay put under the pointer from here on, though the press changed the selection.
    st.scrollMin = v.top * v.scale
    const row = hit ? rows[hit.i] : null
    const at = v.top + y - v.y
    if (row) held = { what: hit?.last && !key.alt && !key.shift ? "end" : "move", key: blockKey(row), title: row.title, start: toMin(row.start), end: toMin(row.end), grab: at, x, y, push: false, held: false, copy: false }
    else held = { what: "new", key: "", title: "", start: timeAt(y), end: timeAt(y), grab: at, x, y, push: false, held: false, copy: false }
    drag.mouse(key, screen)
  }

  /** Ctrl+K anywhere, or i where no text is being typed: point and say what should happen. */
  function keys(key: Key): boolean {
    if (key.name !== "mouse") st.pointer = null
    if (!screen) return planKeys(key)
    if (ask_.isOpen()) return ask_.keys(key, screen)
    const page = part()
    const typing = st.form !== null || st.find !== null || (page ? page.typing() : false)
    // Photos dropped on the terminal arrive as their pasted paths.
    const photos = key.name === "paste" && !typing ? droppedPhotos(key.text) : []
    if (photos.length) {
      putPhotos(photos, st.day, photoBlock())
      return true
    }
    const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
    if ((key.ctrl && key.base === "k") || (ch === "i" && !typing && !st.help && !st.menu && !st.drag)) {
      st.pointer = null
      ask_.open()
      return true
    }
    if (st.help || st.menu || (typing && !page?.typing())) return planKeys(key)
    if (!st.drag && !typing) {
      if (ch === " " && page) {
        const b = st.layersAt
        openMenu(b.x + 6, b.y + 4)
        return true
      }
      if (ch === "s" && !(page && page.busy())) {
        st.cache.layout.hints = !st.cache.layout.hints
        persist()
        return true
      }
      if (key.name === "tab" && st.page !== "tasks") {
        if (st.layers) st.layers = false
        else tabLayers()
        return true
      }
      const to = ch === "v" ? "tasks" : ch === "W" ? "week" : ""
      if (to) {
        st.pointer = null
        leave()
        if (to === "week" && st.page !== "week") week.show(st.day)
        st.page = st.page === to ? "plan" : to
        return true
      }
    }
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
    const m = key.mouse
    // The footer's hints are buttons on every page.
    if (page && m && m.action === "press" && m.button === "left" && m.y === st.hintsAt) {
      const under = spotAt(m.x, m.y)
      if (under?.press) {
        under.press()
        return true
      }
    }
    if (st.layers) {
      if (m && m.action === "press" && !within(st.layersAt, m.x, m.y)) {
        st.layers = false
        return true
      }
      // What the layers have no use for is about the block, as it is on the plan behind them.
      if (stack.keys(key, screen) || m || key.name === "left" || key.name === "right") return true
      if (unplanned() && !key.ctrl && !/^[nur?q]$/.test(ch)) {
        say("Nothing was planned here. n adds a block.")
        return true
      }
      return /^[GVTvWafg]$/.test(ch) ? false : planKeys(key)
    }
    if (st.page === "week" && m && (m.action === "move" || m.action === "drag")) {
      const was = st.pointer
      st.pointer = { x: m.x, y: m.y }
      return week.hourRow(st.pointer) !== week.hourRow(was)
    }
    if (page && page.keys(key, screen)) return true
    if (page) return false
    if (key.shift && (key.name === "left" || key.name === "right")) {
      toDay(key.name === "left" ? -1 : 1)
      return true
    }
    return planKeys(key)
  }
  /** Shift+←→: the block goes to the day before or after, and the view goes along. */
  function toDay(away: number) {
    const row = focused()
    if (!row) return
    const to = addDays(st.day, away)
    let key = ""
    if (host.change(() => {
      const saved = moveBlock(deps.dataDir, st.day, blockKey(row), to, toMin(row.start), toMin(row.end), st.cache.calendar.events, by("you"))
      key = blockKey(saved)
      return `${row.title} is on ${dayName(to)} ${shortDate(to)} now. u puts it back.`
    })) goBlock(to, key)
  }
  /** Return, a double-click or o: a block's task, with Esc coming back here. False when it has none on the board. */
  function openTask(row: Row): boolean {
    const n = row.card
    if (n === undefined || !tasksNow().tasks.some((t) => t.n === n)) return false
    leave()
    st.page = "tasks"
    board.open(n, true)
    return true
  }
  function planKeys(key: Key): boolean {
    // The pointer only passing over: nothing to do, unless the menu follows it.
    if (key.mouse && (key.mouse.action === "move" || key.mouse.action === "drag" || key.mouse.action === "release")) {
      const seen = st.page === "plan" && !st.layers && hover(key.mouse.x, key.mouse.y)
      return menuMouse(key.mouse) || seen
    }
    // Esc puts a dragged block back; other keys wait until it's let go.
    if (st.drag && key.name !== "mouse") {
      if (key.name === "char" && key.text === ">") st.drag.push = !st.drag.push
      if (key.name === "char" && key.text === "c") st.drag.copy = !st.drag.copy
      return true
    }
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
        return true
      }
    }
    if (key.name === "mouse") {
      const m = key.mouse
      // The footer's hints work whatever is open.
      const under = m && m.action === "press" && m.button === "left" ? spotAt(m.x, m.y) : null
      if (m && under?.press && m.y === st.hintsAt) {
        under.press()
        return true
      }
      if (m && st.find) return findMouse(m)
      if (m && st.form) return formMouse(key, m)
      if (m && st.menu) return menuMouse(m)
      if (m && m.action === "press" && m.button === "right") {
        // A photo's card in the tube offers to take it off.
        const on = st.form || st.help || st.drag ? undefined : tubePhotos.find((p) => within(p.at, m.x, m.y))
        if (on) {
          const t = on.trace
          st.menu = { title: truncate(t.title, 28), items: [{ key: "tab", label: "Look at it", run: () => lookAt(t) }, { key: "R", label: "Remove it", run: () => dropPhoto(t) }], at: 0, x: m.x, y: m.y, rect: NOWHERE }
          return true
        }
        const hit = st.hits.find((h) => h.y === m.y && m.x >= h.x0 && m.x < h.x1)
        if (!hit || st.form || st.help || st.drag) return false
        if (st.grid && hoursOn()) st.scrollMin = st.grid.top * st.grid.scale
        st.selection = { mode: "pinned", index: hit.i }
        openMenu(m.x, m.y)
        return true
      }
      // A click selects a block, a second one opens it; two clicks on an empty spot start a block there.
      if (m && m.action === "press" && m.button === "left") {
        if (st.help || st.drag) return true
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
        const v = st.grid
        const free = !hit && v && hoursOn() && m.y >= v.y && m.y < v.bottom && m.x >= v.x && m.x < v.x + v.w
        if (!hit && within(st.nightAt, m.x, m.y)) {
          st.selection = { mode: "night" }
          openLayers()
          return true
        }
        if (!hit && !free) return false
        const spot = hit ? `${hit.i}` : `${m.x},${m.y}`
        const again = st.lastClick.spot === spot && Date.now() - st.lastClick.at < DOUBLE_CLICK_MS
        st.lastClick = again ? { spot: "", at: 0 } : { spot, at: Date.now() }
        if (hit) {
          st.selection = { mode: "pinned", index: hit.i }
          if (again && !openTask(rows[hit.i])) openAt(() => openEdit(rows[hit.i]))
        } else if (again && v) openAt(() => openNew(timeAt(m.y)))
        if (again) drag.cancel()
        else grab(key, m.x, m.y, hit)
        return true
      }
      if (!m || (m.action !== "scroll-up" && m.action !== "scroll-down")) return false
      const up = m.action === "scroll-up"
      if (st.plot && within(st.plot.rect, m.x, m.y)) {
        zoomCurve(up ? 1 / 1.12 : 1.12, (m.x - st.plot.rect.x + 0.5) / st.plot.rect.columns)
        return true
      }
      if (within(st.heatAt, m.x, m.y)) {
        heatDays(up ? -1 : 1, false)
        return true
      }
      const v = st.grid
      // On the hours, or with Ctrl, the wheel zooms.
      if (v && !st.drag && (key.ctrl || m.x < v.x) && m.y >= v.y && m.y < v.bottom) zoomHours(up ? 1 : -1, m.y)
      else scrollHours(up ? -3 : 3)
      return true
    }
    // Moving the selection or the day hands scrolling back to the automatic view.
    if (["up", "down", "left", "right"].includes(key.name) || ["j", "k", "t"].includes(ch)) st.scrollMin = null
    if (key.name === "pageup" || key.name === "pagedown") scrollHours((key.name === "pageup" ? -1 : 1) * Math.max(1, (st.grid?.rows ?? 10) - 2))
    else if (key.name === "left") goto(addDays(st.day, -1))
    else if (key.name === "right") goto(addDays(st.day, 1))
    else if (ch === "t") goto(now.ymd)
    else if (ch === "r") void syncAll()
    else if (ch === "S") toggleSignal()
    else if (ch === "c") {
      const row = focused()
      if (row) copyTo(row, addDays(st.day, 1), toMin(row.start), toMin(row.end))
    } else if (ch === "d") toggleDone()
    else if (ch === "x") toggleSkip()
    else if (ch === "m") openDay()
    else if (ch === "w") openWhy()
    else if (/^[1-9]$/.test(ch)) pickCard(Number(ch) - 1)
    else if (key.name === "escape" && outNow()) tuck()
    else if (ch === "h") heatDays(1, true)
    else if (ch === "n") openAt(() => openNew())
    else if (key.name === "enter" || ch === "e") {
      const row = focused()
      if (st.selection.mode === "night" && nightNow()) {
        if (ch === "e") say("Sleep is recorded, not planned: there's nothing to change.")
        else openLayers()
      } else if (!row) openAt(() => openNew())
      else if (ch === "e" || !openTask(row)) openAt(() => openEdit(row))
    } else if (ch === "l") openAt(() => openLog(focused()))
    else if (ch === "u") undo()
    else if (ch === "P") askPhotos()
    else if (ch === "R") removePhotos()
    else if (ch === "D" || key.name === "delete" || key.name === "backspace") remove()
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
    else if (ch === "[" || ch === "]") goto(addDays(st.day, ch === "[" ? -7 : 7))
    else if (ch === "T") st.panel = st.panel === "tasks" ? "stats" : "tasks"
    else if (ch === "g") {
      st.chart = (st.chart + 1) % CHART_VIEWS.length
      st.span = null
    } else if (st.big && ch === "V") st.big = false
    else if (ch === "V") st.layout = st.layout === "list" ? "day" : "list"
    else if (ch === "a") toggleHappened()
    else if (key.name === "up" || ch === "k" || key.name === "down" || ch === "j") {
      const cur = selected(rows, posOf(rows, now))
      const step = key.name === "up" || ch === "k" ? -1 : 1
      // Above the first block is the night before it.
      if (step < 0 && (cur <= 0 || !rows.length)) {
        if (nightNow()) st.selection = { mode: "night" }
        else if (st.day <= now.ymd && !tracesOn(st.day).some((t) => t.layer === "sleep")) say("No sleep recorded for this night. To bring yours in: usman import health, with an iPhone Health export.")
        return true
      }
      if (!rows.length) return true
      st.selection = { mode: "pinned", index: Math.max(0, Math.min(rows.length - 1, cur + step)) }
    } else if (ch === "o") {
      const row = focused()
      if (!row || !row.card) say("This block has no task.")
      else if (!openTask(row)) {
        const url = cardUrl(row.card)
        if (!url) say("Its task isn't on the board.")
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
      try {
        sweepPhotos(deps.dataDir)
      } catch {
        // A day that can't be read: its photos stay.
      }
      void refresh()
      void backfill()
    },
    /** Called every second: fetches again once the last fetch is POLL_MS old, and follows today past midnight. */
    tick() {
      const today = deps.clock().ymd
      if (today !== st.today) {
        if (st.day === st.today && !st.form && !st.drag && !st.menu) goto(today)
        st.today = today
      }
      if (Date.now() - st.lastPoll >= POLL_MS) void refresh()
    },
  }
}
