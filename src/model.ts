// Pure logic for usman: wall-clock time in one time zone, plan rows, calendar events, streaks.
// Nothing here touches the terminal or runs a command, so the test can drive it directly.
// The time zone, calendar names and card links come from the person's config (see config.ts),
// set once at startup with setTimeZone, setCalendarLookup and setCardsUrl.
import { existsSync, readFileSync, readlinkSync } from "node:fs"

/** A calendar's name, as blocks carry it ("School", "Work"): any short text the config names. */
export type Cal = string

let cardsUrl: string | undefined
/** Where card numbers link: a URL with {n}, or undefined for no links. */
export function setCardsUrl(url: string | undefined) {
  cardsUrl = url
}
/** A card's link, or undefined when no card link is set up. */
export const cardUrl = (n: number): string | undefined => (cardsUrl ? cardsUrl.replace("{n}", String(n)) : undefined)

/** How events from one calendar become blocks. */
interface CalendarRule {
  name: string
  kind: Kind | undefined
  cards: boolean | undefined
}
let calendarOf: (calendarId: string) => CalendarRule | undefined = () => undefined
/** Looks up a calendar (an event's calendar.id, e.g. "hey:12345" or "ics:School") from the config. */
export function setCalendarLookup(f: (calendarId: string) => CalendarRule | undefined) {
  calendarOf = f
}

export type Kind = "fixed" | "lever" | "habit" | "open" | "buffer"
export interface Row {
  start: string
  end: string
  title: string
  kind: Kind
  cal?: Cal
  lever?: string
  card?: number
  actual?: string
  /** The calendar event this block mirrors ("hey:123", "ics:School:uid@2026-12-09T15:00Z"). A fetch updates its time and title; it goes if the event does. */
  event?: string
  /** Its time was changed here, not in the calendar: sync keeps this start and end until the calendar has the same ones. */
  moved?: boolean
  /** Didn't happen for a reason outside the plan (gym closed, class cancelled): left out of the day's score instead of counting as not done. */
  skipped?: boolean
  /** You said it didn't happen: no evidence overrides that, and it isn't asked about again. */
  missed?: boolean
  /** Its title was changed here, not in the calendar: sync keeps it until the calendar has the same one. */
  renamed?: boolean
  /** The last reason given for it, in your words: why it's on the day, was skipped, or didn't happen. Why it went as it did is on the log entry. */
  why?: string
  /** Permanent: set when the block is first saved, kept through moves, renames and syncs. */
  id?: string
}
/** T with every field present (undefined when unset): a literal of this type names each one, so a new field fails to type-check until it's added. */
export type AllOf<T> = { [K in keyof Required<T>]: T[K] }

/**
 * The one way to copy a block: `r` with the fields in `p` over it. An optional field given as
 * undefined is cleared; start, end, title and kind can be replaced, not cleared.
 * Builds every field in Row's order, so Node and the native build list keys alike (scriptc
 * SC6014), and a field added to Row fails to type-check here until it's added below.
 */
export function rowOf<T extends Row>(r: T, p: Partial<Row> = {}): Row {
  const out: AllOf<Row> = {
    start: p.start ?? r.start,
    end: p.end ?? r.end,
    title: p.title ?? r.title,
    kind: p.kind ?? r.kind,
    cal: "cal" in p ? p.cal : r.cal,
    lever: "lever" in p ? p.lever : r.lever,
    card: "card" in p ? p.card : r.card,
    actual: "actual" in p ? p.actual : r.actual,
    event: "event" in p ? p.event : r.event,
    moved: "moved" in p ? p.moved : r.moved,
    skipped: "skipped" in p ? p.skipped : r.skipped,
    missed: "missed" in p ? p.missed : r.missed,
    renamed: "renamed" in p ? p.renamed : r.renamed,
    why: "why" in p ? p.why : r.why,
    id: "id" in p ? p.id : r.id,
  }
  return out
}

export interface Plan {
  date: string
  mode?: string
  /** A footer line from the plan file. */
  reminder?: string
  /** Today's limiting factor, and the one next action that removes it (from the plan file). */
  signal?: string
  next?: string
  /** The signal was dealt with. */
  signalDone?: boolean
  rows: Row[]
  source: "plan" | "calendar" | "none"
}
export interface Wall {
  ymd: string
  min: number
  sec: number
}
/** One event from any calendar source. Times are UTC ISO; ids are tagged by source ("hey:123", "ics:School:…"). */
export interface CalEvent {
  id: string
  title: string
  starts_at: string
  ends_at: string
  calendar: { id: string; name: string }
}
export interface FizzyCard {
  number: number
  title: string
  column: string
}
export type Result = "Done" | "Partly" | "No"
export interface LeverDay {
  date: string
  score: number
  items: { name: string; result: Result }[]
}
export interface Habit {
  name: string
  card?: number
  days: { date: string; result: Result }[]
  /** Days its blocks were all skipped: they neither count nor break a streak. Computed from the plans, never saved. */
  skips?: string[]
}
export interface Streaks {
  levers: { days: LeverDay[] }
  habits: Habit[]
  /** Days where everything that would count was skipped: p stays where it was. Computed from the plans, never saved. */
  excused?: string[]
}

/** How a block is named by what's written about it: its permanent id, else its calendar event, else its start and title. */
export const blockKey = (r: Row): string => r.id ?? r.event ?? `${r.start} ${r.title}`
/** A title down to what it names: "Build: Herman (13)" and "herman" are the same thing. */
export function nameOf(title: string): string {
  const bare = title.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/^\s*[a-z]+:\s+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  return bare || title.trim().toLowerCase()
}

// ---------- time ----------
export const pad = (n: number) => (n < 10 ? "0" + n : "" + n)
export const hm = (min: number) => pad(Math.floor(min / 60)) + ":" + pad(min % 60)

/** "HH:MM" (24h, zero padded) to minutes since midnight, or NaN. */
export function toMin(t: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(t)
  if (!m) return NaN
  const h = Number(m[1])
  const mi = Number(m[2])
  return h < 24 && mi < 60 ? h * 60 + mi : NaN
}

/** Whether a name is a time zone this system knows. */
export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}
/** The system's time zone: $TZ, else where /etc/localtime points, else UTC. */
export function systemTimeZone(): string {
  const env = process.env.TZ
  if (env && validTimeZone(env.replace(/^:/, ""))) return env.replace(/^:/, "")
  try {
    const m = /zoneinfo\/(.+)$/.exec(readlinkSync("/etc/localtime"))
    if (m && validTimeZone(m[1])) return m[1]
  } catch {
    // no link: fall through
  }
  return "UTC"
}
let TZ = systemTimeZone()
/** The time zone every wall time is in. */
export const timeZone = () => TZ
const formatFor = (tz: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
let zoneFormat = formatFor(TZ)
/** Sets the time zone (an IANA name from the config). */
export function setTimeZone(tz: string) {
  TZ = tz
  zoneFormat = formatFor(tz)
}
/** An instant as wall-clock time in TZ, using the system's time zone database (handles DST). */
export function zoned(date: Date): Wall {
  const s = zoneFormat.format(date)
  const m = /(\d{4})-(\d{2})-(\d{2}),?\s+(\d{2}):(\d{2}):(\d{2})/.exec(s)
  if (!m) return { ymd: "1970-01-01", min: 0, sec: 0 }
  const h = Number(m[4]) % 24
  return { ymd: `${m[1]}-${m[2]}-${m[3]}`, min: h * 60 + Number(m[5]), sec: Number(m[6]) }
}

/** The current wall time. NOW="2026-12-09T13:30" fakes it (as TZ wall time), and keeps ticking from there. */
export function makeClock(nowEnv: string | undefined): () => Wall {
  const m = nowEnv ? /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(nowEnv) : null
  if (!m) return () => zoned(new Date())
  const base = Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] || 0)
  const t0 = Date.now()
  return () => {
    let s = base + Math.floor((Date.now() - t0) / 1000)
    let ymd = m[1]
    while (s >= 86400) {
      s -= 86400
      ymd = addDays(ymd, 1)
    }
    return { ymd, min: Math.floor(s / 60), sec: s % 60 }
  }
}

function ymdParts(ymd: string): number[] {
  return ymd.split("-").map((x) => Number(x))
}
export function addDays(ymd: string, n: number): string {
  const p = ymdParts(ymd)
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n))
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}
/** 0 = Monday ... 6 = Sunday */
export function weekday(ymd: string): number {
  const p = ymdParts(ymd)
  return (new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 6) % 7
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
export const dayName = (ymd: string) => DAYS[weekday(ymd)]
/** "Dec 9" */
export function shortDate(ymd: string): string {
  const p = ymdParts(ymd)
  return `${MONTHS[p[1] - 1]} ${p[2]}`
}
/** "Wed Dec 9, 2026" */
export const longDate = (ymd: string): string => `${dayName(ymd)} ${shortDate(ymd)}, ${ymdParts(ymd)[0]}`

// ---------- files ----------
export function readJson<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, "utf8")) as T
  } catch (_) {
    return fallback
  }
}

/** Blocks in time order. */
export const byStart = (a: Row, b: Row) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end)
/** Rows with valid HH:MM times, sorted by start time in minutes. */
export function sortRows(rows: Row[]): Row[] {
  return rows.filter((r) => !Number.isNaN(toMin(r.start)) && !Number.isNaN(toMin(r.end))).sort(byStart)
}

const CARD_IN_TITLE = /\s*\((?:fizzy\s+)?card\s+#?(\d+)\)/i

/**
 * Calendar events that start on a given day, as timeline rows. Each calendar's setup in the
 * config gives the block's calendar name and lane; a "(card N)" in a title links card N and makes
 * the block a lever, unless that calendar turns cards off. An unknown calendar's events are fixed.
 */
export function eventRows(events: CalEvent[], ymd: string): Row[] {
  const rows: Row[] = []
  for (const e of events) {
    const s = zoned(new Date(e.starts_at))
    if (s.ymd !== ymd) continue
    const en = zoned(new Date(e.ends_at))
    const endMin = en.ymd === ymd ? en.min : 23 * 60 + 59
    const rule = calendarOf(e.calendar.id)
    const cm = rule?.cards === false ? null : CARD_IN_TITLE.exec(e.title)
    const title = (cm ? e.title.replace(CARD_IN_TITLE, "").trim() : "") || e.title.trim()
    const kind: Kind = cm ? "lever" : (rule?.kind ?? "fixed")
    const row: AllOf<Row> = {
      start: hm(s.min),
      end: hm(Math.max(endMin, s.min)),
      title,
      kind,
      cal: rule?.name,
      lever: undefined,
      card: cm ? Number(cm[1]) : undefined,
      actual: undefined,
      event: e.id,
      moved: undefined,
      skipped: undefined,
      missed: undefined,
      renamed: undefined,
      why: undefined,
      id: undefined,
    }
    rows.push(row)
  }
  return sortRows(rows)
}

// ---------- streaks ----------
export const scoreOf = (r: Result | undefined) => (r === "Done" ? 1 : r === "Partly" ? 0.5 : 0)

interface HabitStats {
  name: string
  card?: number
  current: number
  best: number
  spark: number[]
}

/**
 * Current and best runs of Done days. Partly or missing breaks a run; a skipped day is stepped
 * over (it neither counts nor breaks it). An unlogged today doesn't break it yet.
 */
export function habitStats(h: Habit, today: string, sparkDays: number): HabitStats {
  const by: Record<string, Result> = {}
  for (const d of h.days) by[d.date] = d.result
  const skip = new Set((h.skips ?? []).filter((d) => !by[d]))
  let day = by[today] || skip.has(today) ? today : addDays(today, -1)
  let current = 0
  while (by[day] === "Done" || skip.has(day)) {
    if (by[day] === "Done") current++
    day = addDays(day, -1)
  }
  let best = 0
  let run = 0
  let prev = ""
  for (const date of [...Object.keys(by), ...skip].sort()) {
    const next = !!prev && addDays(prev, 1) === date
    if (skip.has(date)) {
      if (!next) run = 0
      prev = date
      continue
    }
    if (by[date] !== "Done") {
      run = 0
      prev = date
      continue
    }
    run = next && run > 0 ? run + 1 : 1
    if (run > best) best = run
    prev = date
  }
  const spark: number[] = []
  for (let i = sparkDays - 1; i >= 0; i--) spark.push(scoreOf(by[addDays(today, -i)]))
  return { name: h.name, card: h.card, current, best, spark }
}

export function leverScore(s: Streaks, ymd: string): number | null {
  const d = s.levers.days.find((x) => x.date === ymd)
  return d ? d.score : null
}

/**
 * How far through the day `now` is, 0..1, midnight to midnight.
 * Days before today are 1, days after are 0.
 */
export function dayProgress(day: string, now: Wall): number {
  return day < now.ymd ? 1 : day > now.ymd ? 0 : Math.max(0, Math.min(1, (now.min * 60 + now.sec) / 86400))
}

/** Which row is current at `min`, and where the "now" line goes when `min` falls in a gap. */
export function nowPosition(rows: Row[], min: number): { current: number; gapBefore: number } {
  for (let i = 0; i < rows.length; i++) {
    if (toMin(rows[i].start) <= min && min < toMin(rows[i].end)) return { current: i, gapBefore: -1 }
  }
  for (let i = 0; i < rows.length; i++) if (toMin(rows[i].start) > min) return { current: -1, gapBefore: i }
  return { current: -1, gapBefore: rows.length }
}

type SignalStatus = "open" | "done" | "missed"
/** A day's signal: done once marked; open until the day is over, then missed. Null without a signal. */
export function signalStatus(signal: string | undefined, done: boolean | undefined, ymd: string, today: string): SignalStatus | null {
  if (!signal?.trim()) return null
  if (done) return "done"
  return ymd < today ? "missed" : "open"
}

/**
 * A block's new time from what someone typed, or a message saying what's wrong with it.
 * "15:30-17:00" sets both ends; "15:30" (or "1530") moves the start and keeps the length;
 * "45m", "1h", "1h30" or "90" sets the length and keeps the start; "+15" or "-30" shifts the whole block.
 */
export function parseTimeEdit(input: string, start: string, end: string, now?: number): { start: string; end: string } | string {
  const s0 = toMin(start)
  const len = toMin(end) - s0
  const t = input.trim().toLowerCase().replace(/\s+/g, "").replace(/now/, now === undefined ? "now" : hm(now))
  const clock = (x: string): number => {
    const m = /^(\d{1,2}):?(\d{2})$/.exec(x)
    if (!m) return NaN
    const h = Number(m[1])
    const mi = Number(m[2])
    return h > 24 || mi > 59 || (h === 24 && mi > 0) ? NaN : h * 60 + mi
  }
  const out = (a: number, b: number): { start: string; end: string } | string => {
    if (a < 0 || b > 1440) return "The block has to stay within the day (00:00-24:00)."
    if (b <= a) return "The end has to come after the start."
    return { start: hm(a), end: hm(b) }
  }
  if (!t) return "Type a time like 15:30-17:00, 15:30, 45m or +15."
  const span = /^(\d{1,2}:?\d{2})[-–](\d{1,2}:?\d{2})$/.exec(t)
  if (span) {
    const a = clock(span[1])
    const b = clock(span[2])
    return Number.isNaN(a) || Number.isNaN(b) ? "Use 24-hour times, like 15:30-17:00." : out(a, b)
  }
  const shift = /^([+-])(\d+)(m|min)?$/.exec(t) ?? /^([+-])(\d+)h(\d+)?m?$/.exec(t)
  if (shift) {
    const mins = t.includes("h") ? Number(shift[2]) * 60 + Number(shift[3] || 0) : Number(shift[2])
    const d = shift[1] === "-" ? -mins : mins
    return out(s0 + d, s0 + d + len)
  }
  const dur = /^(?:(\d+)h)?(?:(\d+)m?(?:in)?)?$/.exec(t)
  if (dur && (dur[1] !== undefined || dur[2] !== undefined) && !/^\d{3,4}$/.test(t) && !t.includes(":")) {
    const mins = Number(dur[1] || 0) * 60 + Number(dur[2] || 0)
    return mins > 0 ? out(s0, s0 + mins) : "The length has to be more than 0 minutes."
  }
  const a = clock(t)
  if (!Number.isNaN(a)) return out(a, a + len)
  return "Type a time like 15:30-17:00, 15:30, 45m or +15."
}
