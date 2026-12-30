// Traces: what other apps recorded about a day (music, workouts, health, sleep, photos), one file a
// day in <data>/traces-YYYY-MM-DD.json. Connectors write them, the layers of a block show them.
// Times are instants (ISO UTC). A trace is in the file of the local day it ended on, so a night's
// sleep is on the morning you woke up.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { AllOf, Row } from "./model.ts"
import { toMin, zoned } from "./model.ts"
import { DataError, writeSecure } from "./store.ts"

/** The kinds of layer, in the order they stack. */
export type Layer = "music" | "workout" | "health" | "sleep" | "photo" | "computer"
export const LAYERS: Layer[] = ["music", "workout", "health", "sleep", "photo", "computer"]

/** One figure on a card: "Distance", "13.7 km". */
export interface Stat {
  label: string
  value: string
}
/** A stretch inside a trace with a name: a sleep stage, a song in a listening session. */
export interface Band {
  start: string
  end: string
  name: string
}
export interface Trace {
  /** Where it came from and its id there, so importing again replaces it: "applehealth:…", "lastfm:…", "photo:…". */
  id: string
  layer: Layer
  start: string
  end: string
  /** "Evening run", the song's name, "Sleep". */
  title: string
  /** The artist, the place; "" when there's none. */
  detail: string
  stats: Stat[]
  /** Evenly spaced numbers from start to end: heart rate, pace. Empty when there are none. `seriesName` says what they are, with the unit: "Heart rate, bpm". */
  series: number[]
  seriesName: string
  bands: Band[]
  /** A route as x,y,x,y…, each 0 to 1, y down, keeping its shape. Empty when there's none. */
  path: number[]
  /** A picture's file name inside <data>/photos, or "". */
  photo: string
  /** The block it was put on (its blockKey), whatever the time; "" when its own time says where it belongs. */
  block: string
}
export interface DayTraces {
  date: string
  traces: Trace[]
}

export const tracesPath = (dir: string, ymd: string) => join(dir, `traces-${ymd}.json`)
export const photosDir = (dir: string) => join(dir, "photos")

/** A trace with every field, from the ones that matter. */
export function traceOf(t: { id: string; layer: Layer; start: string; end: string; title: string; detail?: string; stats?: Stat[]; series?: number[]; seriesName?: string; bands?: Band[]; path?: number[]; photo?: string; block?: string }): Trace {
  const out: AllOf<Trace> = {
    id: t.id,
    layer: t.layer,
    start: t.start,
    end: t.end,
    title: t.title,
    detail: t.detail ?? "",
    stats: t.stats ?? [],
    series: t.series ?? [],
    seriesName: t.seriesName ?? "",
    bands: t.bands ?? [],
    path: t.path ?? [],
    photo: t.photo ?? "",
    block: t.block ?? "",
  }
  return out
}

function checkTrace(raw: unknown, where: string): Trace {
  if (!raw || typeof raw !== "object") throw new DataError(where, "must be an object")
  const r = raw as Record<string, unknown>
  const str = (k: string): string => (typeof r[k] === "string" ? (r[k] as string) : "")
  const when = (v: unknown, k: string): string => {
    if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new DataError(`${where}.${k}`, "must be a UTC time")
    return v
  }
  const nums = (k: string): number[] => (Array.isArray(r[k]) ? (r[k] as unknown[]).map((x) => Number(x)).filter((x) => Number.isFinite(x)) : [])
  const items = (k: string): Record<string, unknown>[] => (Array.isArray(r[k]) ? (r[k] as Record<string, unknown>[]) : [])
  if (!str("id")) throw new DataError(`${where}.id`, "is required")
  if (!LAYERS.includes(r.layer as Layer)) throw new DataError(`${where}.layer`, `must be one of ${LAYERS.join(", ")}`)
  const photo = str("photo")
  if (photo.includes("/") || photo.includes("..")) throw new DataError(`${where}.photo`, "must be a file name in the photos folder")
  const start = when(r.start, "start")
  const end = when(r.end, "end")
  if (Date.parse(end) < Date.parse(start)) throw new DataError(`${where}.end`, "is before its start")
  return traceOf({
    id: str("id"),
    layer: r.layer as Layer,
    start,
    end,
    title: str("title"),
    detail: str("detail"),
    stats: items("stats").map((s): Stat => ({ label: String(s.label ?? ""), value: String(s.value ?? "") })),
    series: nums("series"),
    seriesName: str("seriesName"),
    bands: items("bands").map((b, i): Band => ({ start: when(b.start, `bands[${i}].start`), end: when(b.end, `bands[${i}].end`), name: String(b.name ?? "") })),
    path: nums("path"),
    photo,
    block: str("block"),
  })
}

// ---------- the same thing from two watches ----------
/** Which source is believed when two recorded the same thing; a file imported by hand comes last. */
const TRUST = ["applehealth", "google", "garmin"]
const sourceOf = (t: Trace): string => t.id.slice(0, Math.max(0, t.id.indexOf(":")))
const spanOf = (t: Trace): number => Date.parse(t.end) - Date.parse(t.start)
/**
 * A day without its doubles: when two sources recorded the same run, night or day of heart rate, one
 * is shown. A workout with its route wins, then the source trusted most, unless the other saw more
 * than twice as long. Both stay in the file.
 */
export function oneOfEach(list: Trace[]): Trace[] {
  const doubles = (t: Trace): boolean => t.layer === "workout" || t.layer === "health" || t.layer === "sleep"
  const beats = (a: Trace, b: Trace): boolean => {
    if (spanOf(a) > 2 * spanOf(b)) return true
    if (spanOf(b) > 2 * spanOf(a)) return false
    if ((a.path.length > 0) !== (b.path.length > 0)) return a.path.length > 0
    return TRUST.indexOf(sourceOf(a)) > TRUST.indexOf(sourceOf(b))
  }
  const same = (a: Trace, b: Trace): boolean => {
    if (a.layer !== b.layer || sourceOf(a) === sourceOf(b)) return false
    const both = Math.min(Date.parse(a.end), Date.parse(b.end)) - Math.max(Date.parse(a.start), Date.parse(b.start))
    return both > 0.7 * Math.min(spanOf(a), spanOf(b))
  }
  return list.filter((t) => !doubles(t) || !list.some((o) => o !== t && same(o, t) && beats(o, t)))
}

/** A day's traces as shown, earliest first, each thing once. No file is an empty day; a broken one throws. */
export const readTraces = (dir: string, ymd: string): Trace[] => oneOfEach(savedTraces(dir, ymd))
/** All that was saved for a day, doubles too: what a change starts from. */
function savedTraces(dir: string, ymd: string): Trace[] {
  const path = tracesPath(dir, ymd)
  if (!existsSync(path)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new DataError(`traces-${ymd}.json`, `is not valid JSON (${(err as Error).message})`)
  }
  const list = (raw as { traces?: unknown[] }).traces
  return (Array.isArray(list) ? list : []).map((t, i) => checkTrace(t, `traces[${i}]`)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}

/** Adds traces to the days they ended on, replacing any with the same id. Returns the days touched. */
export function addTraces(dir: string, list: Trace[]): string[] {
  const days = new Map<string, Trace[]>()
  for (const t of list) {
    const ymd = zoned(new Date(t.end)).ymd
    const had = days.get(ymd)
    if (had) had.push(t)
    else days.set(ymd, [t])
  }
  const out: string[] = []
  for (const [ymd, fresh] of days) {
    const ids = new Set(fresh.map((t) => t.id))
    saveTraces(dir, ymd, savedTraces(dir, ymd).filter((t) => !ids.has(t.id)).concat(fresh))
    out.push(ymd)
  }
  return out.sort()
}
/** Takes one trace off a day. False when it wasn't there. */
export function removeTrace(dir: string, ymd: string, id: string): boolean {
  const all = savedTraces(dir, ymd)
  const left = all.filter((t) => t.id !== id)
  if (left.length === all.length) return false
  saveTraces(dir, ymd, left)
  return true
}
/** What was put on a block goes with it to another day, and to its new key there. */
export function carryTraces(dir: string, from: string, block: string, to: string, key: string): void {
  if (!existsSync(tracesPath(dir, from))) return
  const mine = savedTraces(dir, from).filter((t) => t.block !== "" && t.block === block)
  const away = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)
  for (const t of mine) {
    const later = (iso: string): string => new Date(Date.parse(iso) + away).toISOString()
    removeTrace(dir, from, t.id)
    addTraces(dir, [traceOf({ id: t.id, layer: t.layer, start: later(t.start), end: later(t.end), title: t.title, detail: t.detail, stats: t.stats, series: t.series, seriesName: t.seriesName, bands: t.bands, path: t.path, photo: t.photo, block: key })])
  }
}
function saveTraces(dir: string, ymd: string, traces: Trace[]): void {
  const day: AllOf<DayTraces> = { date: ymd, traces: traces.map((t, i) => checkTrace(t, `traces[${i}]`)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)) }
  writeSecure(tracesPath(dir, ymd), JSON.stringify(day, null, 1) + "\n")
}

/** When a trace was, in minutes from the start of `ymd`: below 0 is the evening before, past 1440 the day after. */
export function minutesOn(ymd: string, iso: string): number {
  const w = zoned(new Date(iso))
  const days = Math.round((Date.parse(`${w.ymd}T00:00:00Z`) - Date.parse(`${ymd}T00:00:00Z`)) / 86400000)
  return days * 1440 + w.min
}
/** The traces that overlap a block, by at least a minute (a photo is a moment, so it only has to fall inside), and those put on it by hand. */
export function during(traces: Trace[], ymd: string, row: Row): Trace[] {
  const a = toMin(row.start)
  const b = toMin(row.end)
  return traces.filter((t) => {
    // A block gets its id when it's first saved; until then its event or its start and title name it.
    if (t.block) return t.block === row.id || t.block === row.event || t.block === `${row.start} ${row.title}`
    const s = minutesOn(ymd, t.start)
    const e = minutesOn(ymd, t.end)
    return s === e ? s >= a && s <= b : Math.min(e, b) - Math.max(s, a) >= 1
  })
}
