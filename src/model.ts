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
export interface CalendarRule {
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
  /** Permanent: set when the block is first saved, kept through moves, renames and syncs. */
  id?: string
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
}
export interface Streaks {
  levers: { days: LeverDay[] }
  habits: Habit[]
}

// ---------- time ----------
const pad = (n: number) => (n < 10 ? "0" + n : "" + n)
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
export function longDate(ymd: string): string {
  const p = ymdParts(ymd)
  return `${dayName(ymd)} ${MONTHS[p[1] - 1]} ${p[2]}, ${p[0]}`
}

// ---------- files ----------
export function readJson<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback
    return JSON.parse(readFileSync(path, "utf8")) as T
  } catch (_) {
    return fallback
  }
}


/** Rows with valid HH:MM times, sorted by start time in minutes. */
export function sortRows(rows: Row[]): Row[] {
  return rows
    .filter((r) => !Number.isNaN(toMin(r.start)) && !Number.isNaN(toMin(r.end)))
    .sort((a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end))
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
    const row: Row = {
      start: hm(s.min),
      end: hm(Math.max(endMin, s.min)),
      title,
      kind,
      cal: rule?.name,
      lever: undefined,
      card: cm ? Number(cm[1]) : undefined,
      actual: undefined,
      event: e.id,
      id: undefined,
    }
    rows.push(row)
  }
  return sortRows(rows)
}

// ---------- streaks ----------
export const scoreOf = (r: Result | undefined) => (r === "Done" ? 1 : r === "Partly" ? 0.5 : 0)

export interface HabitStats {
  name: string
  card?: number
  current: number
  best: number
  spark: number[]
}

/** Current and best runs of Done days. Partly or missing breaks a run. An unlogged today doesn't break it yet. */
export function habitStats(h: Habit, today: string, sparkDays: number): HabitStats {
  const by: Record<string, Result> = {}
  for (const d of h.days) by[d.date] = d.result
  let day = by[today] ? today : addDays(today, -1)
  let current = 0
  while (by[day] === "Done") {
    current++
    day = addDays(day, -1)
  }
  let best = 0
  let run = 0
  let prev = ""
  for (const date of Object.keys(by).sort()) {
    if (by[date] !== "Done") {
      run = 0
      prev = date
      continue
    }
    run = prev && addDays(prev, 1) === date && run > 0 ? run + 1 : 1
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
 * How far through the planned day `now` is, 0..1, from the first block's start to the last block's end.
 * Days before today are 1, days after are 0.
 */
export function dayProgress(rows: Row[], day: string, now: Wall): { from: string; to: string; frac: number } | null {
  if (!rows.length) return null
  const from = Math.min(...rows.map((r) => toMin(r.start)))
  const to = Math.max(...rows.map((r) => toMin(r.end)))
  let frac: number
  if (day < now.ymd) frac = 1
  else if (day > now.ymd) frac = 0
  else if (to <= from) frac = now.min >= to ? 1 : 0
  else frac = Math.max(0, Math.min(1, (now.min - from) / (to - from)))
  return { from: hm(from), to: hm(to), frac }
}

/** Which row is current at `min`, and where the "now" line goes when `min` falls in a gap. */
export function nowPosition(rows: Row[], min: number): { current: number; gapBefore: number } {
  for (let i = 0; i < rows.length; i++) {
    if (toMin(rows[i].start) <= min && min < toMin(rows[i].end)) return { current: i, gapBefore: -1 }
  }
  for (let i = 0; i < rows.length; i++) if (toMin(rows[i].start) > min) return { current: -1, gapBefore: i }
  return { current: -1, gapBefore: rows.length }
}

export type SignalStatus = "open" | "done" | "missed"
/** A day's signal: done once marked; open until the day is over, then missed. Null without a signal. */
export function signalStatus(signal: string | undefined, done: boolean | undefined, ymd: string, today: string): SignalStatus | null {
  if (!signal?.trim()) return null
  if (done) return "done"
  return ymd < today ? "missed" : "open"
}
