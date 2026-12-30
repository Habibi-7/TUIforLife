// The data files, read and written in one place: plan files, streaks.json, and their rules.
// The dashboard and the CLI both go through here, so a plan an agent writes is a plan the
// dashboard can draw. Every write is validated first and lands atomically (temp file, rename).
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { assignIds, by, type Change, diffEntries, diffPlan, diffRules, diffStreaks, keepFirstPlan, record } from "./log.ts"
import { addDays, type AllOf, type Cal, type CalEvent, eventRows, type Habit, type Kind, type LeverDay, byStart, nameOf, type Plan, type Result, type Row, rowOf, scoreOf, type Streaks, toMin, zoned } from "./model.ts"

export const KINDS: Kind[] = ["fixed", "lever", "habit", "open", "buffer"]
export const RESULTS: Result[] = ["Done", "Partly", "No"]
export const MODES = ["Grind", "Play"]

/** A plan file as stored: `data/plan-YYYY-MM-DD.json`. */
export interface PlanFile {
  date: string
  // Fields in file order, which the native build follows when it writes JSON.
  rows: Row[]
  // Every field is always there (undefined when unset), so setting one never adds a key.
  mode: string | undefined
  reminder: string | undefined
  /** Today's limiting factor, one line. */
  signal: string | undefined
  /** The one next action that removes it, one line. */
  next: string | undefined
  /** True once the signal was dealt with. Unset is open; after the day it reads as missed. */
  signalDone: boolean | undefined
  /** Calendar events you took off this day: sync doesn't bring them back. */
  removed: string[] | undefined
}

/** The one way to copy a day's plan: `p` with `patch` over it. Same reasons as rowOf in model.ts. */
export function planOf(f: PlanFile, p: Partial<PlanFile> = {}): PlanFile {
  const out: AllOf<PlanFile> = {
    date: p.date ?? f.date,
    rows: p.rows ?? f.rows,
    mode: "mode" in p ? p.mode : f.mode,
    reminder: "reminder" in p ? p.reminder : f.reminder,
    signal: "signal" in p ? p.signal : f.signal,
    next: "next" in p ? p.next : f.next,
    signalDone: "signalDone" in p ? p.signalDone : f.signalDone,
    removed: "removed" in p ? p.removed : f.removed,
  }
  return out
}

/** A day with no plan yet: no blocks, every field unset. */
export const newPlan = (date: string): PlanFile => ({ date, rows: [], mode: undefined, reminder: undefined, signal: undefined, next: undefined, signalDone: undefined, removed: undefined })

/** A failed rule, with the field it's about. */
export class DataError extends Error {
  field: string
  constructor(field: string, message: string) {
    super(`${field}: ${message}`)
    this.field = field
  }
}

// ---------- where the data lives ----------
export const planPath = (dir: string, ymd: string) => join(dir, `plan-${ymd}.json`)
const actualPath = (dir: string, ymd: string) => join(dir, `actual-${ymd}.json`)
const rulesPath = (dir: string) => join(dir, "rules.json")
const streaksPath = (dir: string) => join(dir, "streaks.json")

/** Where the data lives, and what finding it did. */
interface DataHome {
  dir: string
  /** An older data/ folder that was moved into `dir` this run (a link is left in its place). */
  movedFrom: string | null
  /** Older data/ folders beside a copy of the app that hold files usman no longer reads. */
  stray: string[]
}

/**
 * One data folder for every copy of usman, so the dashboard you run and the CLI an agent runs
 * always share it: $USMAN_DATA, else $XDG_DATA_HOME/usman, else ~/.local/share/usman.
 *
 * Older versions kept data in data/ beside the app. The first run that finds no shared folder
 * moves such a folder there and leaves a link behind, so old paths still work.
 */
export function findDataDir(o: { env?: string; xdg?: string; home: string; appDirs: string[] }): DataHome {
  if (o.env) return { dir: resolve(o.env), movedFrom: null, stray: [] }
  const dir = join(o.xdg || join(o.home, ".local", "share"), "usman")
  const legacy = [...new Set(o.appDirs.filter(Boolean).map((d) => join(resolve(d), "data")))].filter(isOwnFolder)
  if (!existsSync(dir) && legacy.length) {
    const from = legacy[0]
    try {
      mkdirSync(dirname(dir), { recursive: true })
      try {
        renameSync(from, dir)
      } catch {
        // Some folders (another disk, macOS-protected ones like Documents) refuse a move out.
        // Copy instead, and keep the original beside the app as data.moved rather than delete it.
        cpSync(from, dir, { recursive: true })
        renameSync(from, `${from}.moved`)
      }
      symlinkSync(dir, from)
      return { dir, movedFrom: from, stray: legacy.slice(1) }
    } catch {
      // Still no luck: keep using the old folder rather than lose track of it.
      return { dir: existsSync(from) ? from : dir, movedFrom: null, stray: [] }
    }
  }
  return { dir, movedFrom: null, stray: legacy }
}

/** A real folder (not a link to the shared one) with files in it. */
function isOwnFolder(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink() && statSync(path).isDirectory() && readdirSync(path).some((f) => f.endsWith(".json"))
  } catch {
    return false
  }
}

/** When one file was last saved, and how big it is, to notice a change. "" when it isn't there. */
export function fileStamp(path: string): string {
  if (!existsSync(path)) return ""
  const s = statSync(path)
  return `${s.mtimeMs}:${s.size}`
}
/** When any data file was last saved: every save renames into the folder, which changes its time. */
export function dirStamp(dir: string): number {
  return existsSync(dir) ? statSync(dir).mtimeMs : 0
}
/** When each file behind a day's screen was last saved, so the dashboard notices outside edits. */
export function stamp(dir: string, ymd: string): string {
  const t = (p: string) => (existsSync(p) ? statSync(p).mtimeMs : 0)
  return `${t(planPath(dir, ymd))}:${t(streaksPath(dir))}:${t(actualPath(dir, ymd))}:${t(seenPath(dir, ymd))}:${t(rulesPath(dir))}`
}

/** A data file's JSON. One that can't be read throws a DataError naming the file. */
function readFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new DataError(basename(path), `is not valid JSON (${(err as Error).message})`)
  }
}

/** Makes a folder only its owner can open (0700), tightening one that already exists. */
export function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700)
  } catch {
    // Not ours to change (another owner, a read-only disk): doctor will say so.
  }
}
/**
 * Writes a file only its owner can read (0600), through a temp file and a rename, so a reader
 * never sees half a file. The data is a personal record; the config holds secret links.
 */
export function writeSecure(path: string, text: string) {
  privateDir(dirname(path))
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}
function writeJson(path: string, value: unknown) {
  writeSecure(path, JSON.stringify(value, null, 2) + "\n")
}

// ---------- validation ----------
export const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s

/** A row checked field by field. Unknown fields are dropped; optional ones are kept only when set. */
export function checkRow(raw: unknown, where = "row"): Row {
  if (!raw || typeof raw !== "object") throw new DataError(where, "must be an object")
  const r = raw as Record<string, unknown>
  const str = (k: string) => {
    if (typeof r[k] !== "string" || !(r[k] as string).trim()) throw new DataError(`${where}.${k}`, "is required text")
    return (r[k] as string).trim()
  }
  const start = str("start")
  const end = str("end")
  if (Number.isNaN(toMin(start))) throw new DataError(`${where}.start`, `"${start}" is not 24-hour HH:MM`)
  if (Number.isNaN(toMin(end))) throw new DataError(`${where}.end`, `"${end}" is not 24-hour HH:MM`)
  if (toMin(end) < toMin(start)) throw new DataError(`${where}.end`, `${end} is before start ${start}`)
  const title = str("title")
  const kind = r.kind as Kind
  if (!KINDS.includes(kind)) throw new DataError(`${where}.kind`, `must be one of ${KINDS.join(", ")}`)
  let cal: Cal | undefined
  if (r.cal !== undefined && r.cal !== null && r.cal !== "") {
    if (typeof r.cal !== "string" || !r.cal.trim() || r.cal.length > 30) throw new DataError(`${where}.cal`, "must be a calendar name, up to 30 characters")
    cal = r.cal.trim()
  }
  let card: number | undefined
  if (r.card !== undefined && r.card !== null) {
    card = Number(r.card)
    if (!Number.isInteger(card) || card <= 0) throw new DataError(`${where}.card`, "must be a positive card number")
  }
  const text = (k: string) => (r[k] === undefined || r[k] === null ? undefined : String(r[k]).trim() || undefined)
  let event: string | undefined
  if (r.event !== undefined && r.event !== null) {
    // Older files hold a bare HEY event number: it reads as "hey:<number>".
    if (typeof r.event === "number" && Number.isInteger(r.event) && r.event > 0) event = `hey:${r.event}`
    else if (typeof r.event === "string" && /^(hey|ics):\S/.test(r.event)) event = r.event
    else throw new DataError(`${where}.event`, 'must be a calendar event id like "hey:123" or "ics:School:…" (set by sync; leave it out)')
  }
  if (r.id !== undefined && r.id !== null && (typeof r.id !== "string" || !/^b_[a-z0-9]+$/.test(r.id))) throw new DataError(`${where}.id`, "must be a block id like b_k3x9q2m1ab (set by usman; leave it out for a new block)")
  const id = typeof r.id === "string" ? r.id : undefined
  const yes = (k: string): boolean => {
    if (r[k] !== undefined && r[k] !== null && typeof r[k] !== "boolean") throw new DataError(`${where}.${k}`, "must be true or false")
    return r[k] === true
  }
  // Only a calendar block can be moved away from its calendar time.
  const moved = yes("moved") && event !== undefined ? true : undefined
  const skipped = yes("skipped") ? true : undefined
  const missed = yes("missed") && !skipped ? true : undefined
  const renamed = yes("renamed") && event !== undefined ? true : undefined
  // One literal, every key in the same order, so files and JSON output always list fields alike.
  const row: AllOf<Row> = { start, end, title, kind, cal, lever: text("lever"), card, actual: text("actual"), event, moved, skipped, missed, renamed, why: text("why"), id }
  return row
}

/** An optional one-line text field: trimmed, "" (or null) means unset, anything but text is an error. */
function optionalText(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== "string") throw new DataError(field, "must be text")
  return v.trim() || undefined
}

export function checkPlan(raw: unknown, ymd: string): PlanFile {
  if (!raw || typeof raw !== "object") throw new DataError("plan", "must be an object")
  const p = raw as Record<string, unknown>
  if (p.date !== undefined && p.date !== ymd) throw new DataError("plan.date", `is ${String(p.date)}, but the file is for ${ymd}`)
  if (!Array.isArray(p.rows)) throw new DataError("plan.rows", "must be a list")
  const rows = p.rows.map((r, i) => checkRow(r, `rows[${i}]`)).sort(byStart)
  let mode: string | undefined
  if (p.mode !== undefined && p.mode !== null) {
    if (!MODES.includes(String(p.mode))) throw new DataError("plan.mode", `must be ${MODES.join(" or ")}`)
    mode = String(p.mode)
  }
  const reminder = typeof p.reminder === "string" && p.reminder.trim() ? p.reminder.trim() : undefined
  const signal = optionalText(p.signal, "plan.signal")
  const next = optionalText(p.next, "plan.next")
  if (p.signalDone !== undefined && p.signalDone !== null && typeof p.signalDone !== "boolean") throw new DataError("plan.signalDone", "must be true or false")
  // Done only means something for a signal that is there.
  const signalDone = p.signalDone === true && signal ? true : undefined
  if (p.removed !== undefined && p.removed !== null && !Array.isArray(p.removed)) throw new DataError("plan.removed", "must be a list of calendar event ids")
  const gone = Array.isArray(p.removed) ? p.removed.map((x) => String(x)) : []
  // One literal in PlanFile's field order, so Node and the native build list keys alike.
  const plan: AllOf<PlanFile> = { date: ymd, rows, mode, reminder, signal, next, signalDone, removed: gone.length ? gone : undefined }
  return plan
}

function checkStreaks(raw: unknown): Streaks {
  const s = (raw && typeof raw === "object" ? raw : {}) as { levers?: { days?: unknown[] }; habits?: unknown[] }
  const days = (s.levers?.days || []).map((d, i): LeverDay => {
    const x = d as Record<string, unknown>
    if (!isDate(x.date)) throw new DataError(`levers.days[${i}].date`, "must be YYYY-MM-DD")
    const score = Number(x.score)
    if (!(score >= 0 && score <= 1)) throw new DataError(`levers.days[${i}].score`, "must be 0 to 1")
    const items = (Array.isArray(x.items) ? x.items : []).map((it, j) => {
      const y = it as Record<string, unknown>
      if (!RESULTS.includes(y.result as Result)) throw new DataError(`levers.days[${i}].items[${j}].result`, `must be ${RESULTS.join(", ")}`)
      return { name: String(y.name || "").trim(), result: y.result as Result }
    })
    return { date: x.date, score, items }
  })
  const habits = (s.habits || []).map((h, i): Habit => {
    const x = h as Record<string, unknown>
    const name = String(x.name || "").trim()
    if (!name) throw new DataError(`habits[${i}].name`, "is required")
    const hd = (Array.isArray(x.days) ? x.days : []).map((d, j) => {
      const y = d as Record<string, unknown>
      if (!isDate(y.date)) throw new DataError(`habits[${i}].days[${j}].date`, "must be YYYY-MM-DD")
      if (!RESULTS.includes(y.result as Result)) throw new DataError(`habits[${i}].days[${j}].result`, `must be ${RESULTS.join(", ")}`)
      return { date: y.date, result: y.result as Result }
    })
    const habit: Habit = { name, days: hd.sort((a, b) => (a.date < b.date ? -1 : 1)) }
    if (x.card !== undefined && x.card !== null) habit.card = Number(x.card)
    return habit
  })
  return { levers: { days: days.sort((a, b) => (a.date < b.date ? -1 : 1)) }, habits }
}

// ---------- what actually happened ----------
/** Who said a stretch of time went this way. Anything a person or agent wrote beats ActivityWatch. */
type Source = "you" | "agent" | "aw"
export const SOURCES: Source[] = ["you", "agent", "aw"]

/** A stretch of the day as it really went. Kept apart from the plan, so a calendar sync never touches it. */
export interface Actual {
  start: string
  end: string
  title: string
  source: Source
  /** The planned block it was (blockKey), or "none" for something unplanned. Left out in older files: then the name decides. */
  block?: string
  /** Why it happened, or went differently, in your words. */
  why?: string
}
/** The one way to copy an entry, for the same reasons as rowOf. */
export function entryOf(e: Actual, p: Partial<Actual> = {}): Actual {
  const out: AllOf<Actual> = { start: p.start ?? e.start, end: p.end ?? e.end, title: p.title ?? e.title, source: p.source ?? e.source, block: "block" in p ? p.block : e.block, why: "why" in p ? p.why : e.why }
  return out
}
interface ActualFile {
  date: string
  entries: Actual[]
}

export function checkActual(raw: unknown, where = "entry"): Actual {
  if (!raw || typeof raw !== "object") throw new DataError(where, "must be an object")
  const r = raw as Record<string, unknown>
  const start = String(r.start ?? "").trim()
  const end = String(r.end ?? "").trim()
  const title = String(r.title ?? "").trim()
  if (Number.isNaN(toMin(start))) throw new DataError(`${where}.start`, `"${start}" is not 24-hour HH:MM`)
  if (Number.isNaN(toMin(end))) throw new DataError(`${where}.end`, `"${end}" is not 24-hour HH:MM`)
  if (toMin(end) <= toMin(start)) throw new DataError(`${where}.end`, `${end} is not after start ${start}`)
  if (!title) throw new DataError(`${where}.title`, "is required text")
  const source = (r.source ?? "agent") as Source
  if (!SOURCES.includes(source)) throw new DataError(`${where}.source`, `must be one of ${SOURCES.join(", ")}`)
  const block = typeof r.block === "string" && r.block.trim() ? r.block.trim() : undefined
  const why = typeof r.why === "string" && r.why.trim() ? r.why.trim() : undefined
  const out: AllOf<Actual> = { start, end, title, source, block, why }
  return out
}

function checkActualFile(raw: unknown, ymd: string): ActualFile {
  if (!raw || typeof raw !== "object") throw new DataError("actual", "must be an object")
  const p = raw as Record<string, unknown>
  if (!Array.isArray(p.entries)) throw new DataError("actual.entries", "must be a list")
  const entries = p.entries.map((e, i) => checkActual(e, `entries[${i}]`))
  return { date: ymd, entries: entries.sort((a, b) => toMin(a.start) - toMin(b.start)) }
}

export function readActual(dir: string, ymd: string): ActualFile {
  const path = actualPath(dir, ymd)
  if (!existsSync(path)) return { date: ymd, entries: [] }
  return checkActualFile(readFile(path), ymd)
}

export function writeActual(dir: string, file: ActualFile, change: Change): ActualFile {
  const checked = checkActualFile(file, file.date)
  const before = quietly(() => readActual(dir, file.date).entries, [])
  writeJson(actualPath(dir, file.date), checked)
  record(dir, "actual", file.date, change, diffEntries(before, checked.entries))
  return checked
}

/** A read that can fail (a broken file) without stopping a save over it. */
function quietly<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}
const today = () => zoned(new Date()).ymd

/**
 * Lays new stretches over the day: each one takes its span from whatever was there, trimming or
 * splitting older entries, so the newest word on a minute wins. Entries overlap only where a
 * newer one covers another block's log whole.
 * A stretch titled "" only clears its span.
 */
export function carve(entries: Actual[], add: Actual[]): Actual[] {
  let out = entries.slice()
  for (const n of add) {
    const a = toMin(n.start)
    const b = toMin(n.end)
    const next: Actual[] = []
    for (const e of out) {
      const s = toMin(e.start)
      const t = toMin(e.end)
      // A block's log can lose time to a newer one, but not all of it: two planned blocks can both
      // be done in the same hour (writing at the piano), and one never makes the other undone.
      const both = n.title !== "" && e.source !== "aw" && !!n.block && !!e.block && n.block !== "none" && e.block !== "none" && n.block !== e.block
      if (t <= a || s >= b || (both && s >= a && t <= b)) {
        next.push(e)
        continue
      }
      if (s < a) next.push(entryOf(e, { end: n.start }))
      if (t > b) next.push(entryOf(e, { start: n.end }))
    }
    if (n.title) next.push(n)
    out = next
  }
  return out.sort((x, y) => toMin(x.start) - toMin(y.start))
}

// ---------- what the computer saw ----------
/** ActivityWatch's day as stretches, saved so a past day still scores when nobody was looking. */
export interface SeenFile {
  date: string
  /** The minute of the day it was read up to; 1440 once the day is over. */
  until: number
  entries: Actual[]
}
const seenPath = (dir: string, ymd: string) => join(dir, `seen-${ymd}.json`)
/** A day's saved stretches, or null. They can be read again from ActivityWatch, so a broken file is just missing. */
export function readSeen(dir: string, ymd: string): SeenFile | null {
  const path = seenPath(dir, ymd)
  if (!existsSync(path)) return null
  try {
    const raw = readFile(path) as { until?: unknown }
    return { date: ymd, until: Number(raw.until) || 0, entries: checkActualFile(raw, ymd).entries }
  } catch {
    return null
  }
}
/** Saves a day's stretches if they changed. Not in the change log: nobody decided anything. */
export function writeSeen(dir: string, file: SeenFile): void {
  const old = readSeen(dir, file.date)
  if (old && old.until === file.until && JSON.stringify(old.entries) === JSON.stringify(file.entries)) return
  writeJson(seenPath(dir, file.date), file)
}

// ---------- blocks you've had before ----------
/** What a block of some name was last time: its lane and labels, so a new one doesn't need setting up again. */
interface Known {
  title: string
  kind: Kind
  lever: string | undefined
  card: number | undefined
  minutes: number
}
let knownFor = ""
let knownBlocks = new Map<string, Known>()
/** Every block name in the last 60 plan files before `ymd`, newest first. */
export function known(dir: string, ymd: string): Map<string, Known> {
  const key = `${dir}|${ymd}|${dirStamp(dir)}`
  if (key === knownFor) return knownBlocks
  const out = new Map<string, Known>()
  for (const d of planDates(dir).filter((x) => x < ymd).slice(-60).reverse()) {
    const file = quietly(() => readPlan(dir, d), null)
    for (const r of file ? file.rows : []) {
      const k = nameOf(r.title)
      if (!out.has(k)) out.set(k, { title: r.title, kind: r.kind, lever: r.lever, card: r.card, minutes: toMin(r.end) - toMin(r.start) })
    }
  }
  knownFor = key
  knownBlocks = out
  return out
}
/** A calendar event's block in the lane you last gave that name. */
const likeBefore = (r: Row, k: Known | undefined): Row => (k ? rowOf(r, { kind: k.kind, lever: r.lever ?? k.lever, card: r.card ?? k.card }) : r)

// ---------- ActivityWatch naming rules ----------
/** A rule names windows: label, and an app and/or title pattern (case-blind regex). First match wins. */
export interface NameRule {
  label: string
  app?: string
  title?: string
}

export function checkRule(raw: unknown, where = "rule"): NameRule {
  if (!raw || typeof raw !== "object") throw new DataError(where, "must be an object")
  const r = raw as Record<string, unknown>
  const label = String(r.label ?? "").trim()
  if (!label) throw new DataError(`${where}.label`, "is required text")
  const pat = (k: string): string | undefined => {
    if (r[k] === undefined || r[k] === null || r[k] === "") return undefined
    const p = String(r[k])
    try {
      new RegExp(p, "i")
    } catch {
      throw new DataError(`${where}.${k}`, `"${p}" is not a valid pattern`)
    }
    return p
  }
  const app = pat("app")
  const title = pat("title")
  if (!app && !title) throw new DataError(where, "needs an app or a title pattern")
  return { label, app, title }
}

export function readRules(dir: string): NameRule[] {
  const path = rulesPath(dir)
  if (!existsSync(path)) return []
  const list = (readFile(path) as { rules?: unknown }).rules
  if (!Array.isArray(list)) throw new DataError("rules.rules", "must be a list")
  return list.map((r, i) => checkRule(r, `rules[${i}]`))
}

export function writeRules(dir: string, rules: NameRule[], change: Change): NameRule[] {
  const checked = rules.map((r, i) => checkRule(r, `rules[${i}]`))
  const before = quietly(() => readRules(dir), [] as NameRule[])
  writeJson(rulesPath(dir), { rules: checked })
  record(dir, "rules", today(), change, diffRules(before, checked))
  return checked
}

// ---------- reading ----------
/** A day's plan file, or null if there is none. Throws DataError if it's there but broken. */
export function readPlan(dir: string, ymd: string): PlanFile | null {
  const path = planPath(dir, ymd)
  if (!existsSync(path)) return null
  return checkPlan(readFile(path), ymd)
}

export function readStreaks(dir: string): Streaks {
  const path = streaksPath(dir)
  if (!existsSync(path)) return { levers: { days: [] }, habits: [] }
  return checkStreaks(readFile(path))
}

/** Dates that have a plan file, oldest first. */
export function planDates(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .map((f) => /^plan-(\d{4}-\d{2}-\d{2})\.json$/.exec(f))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => m[1])
    .sort()
}

// ---------- writing ----------
/**
 * Saves a day's plan: every block gets its permanent id (kept from the old file where it's the
 * same block), the first version ever saved is kept, and the change is logged.
 */
export function writePlan(dir: string, plan: PlanFile, change: Change): PlanFile {
  const before = quietly(() => readPlan(dir, plan.date), null)
  const valid = checkPlan(plan, plan.date)
  // Old blocks saved before ids existed get theirs first, so the diff sees the same blocks, not new ones.
  const old = before ? assignIds([], before.rows) : []
  const checked = planOf(valid, { rows: assignIds(old, valid.rows) })
  // The first version: the file as it stood before its first logged change, or this one if it's new.
  keepFirstPlan(dir, plan.date, before ?? checked)
  writeJson(planPath(dir, plan.date), checked)
  const was = before ? planOf(before, { rows: old }) : null
  record(dir, "plan", plan.date, change, diffPlan(was, checked))
  return checked
}

export function writeStreaks(dir: string, s: Streaks, change: Change): Streaks {
  const checked = checkStreaks(s)
  const before = quietly(() => readStreaks(dir), checkStreaks({}))
  writeJson(streaksPath(dir), checked)
  record(dir, "streaks", today(), change, diffStreaks(before, checked))
  return checked
}

/**
 * Finds one row by its start time ("13:20") or 1-based position ("#3"). A start time that two
 * rows share is ambiguous: the error says so, and the position picks one.
 */
export function findRow(plan: PlanFile, key: string): number {
  const pos = /^#(\d+)$/.exec(key)
  if (pos) {
    const i = Number(pos[1]) - 1
    if (i < 0 || i >= plan.rows.length) throw new DataError("row", `#${pos[1]} is out of range (1-${plan.rows.length})`)
    return i
  }
  const hits = plan.rows.map((r, i) => (r.start === key ? i : -1)).filter((i) => i >= 0)
  if (!hits.length) throw new DataError("row", `no block starts at ${key} on ${plan.date}`)
  if (hits.length > 1) throw new DataError("row", `${hits.length} blocks start at ${key}; use #${hits.map((i) => i + 1).join(" or #")}`)
  return hits[0]
}

/** A lever day's score from its items: Done 1, Partly 0.5, No 0, averaged. */
export function scoreItems(items: { name: string; result: Result }[]): number {
  if (!items.length) return 0
  const v = items.reduce((a, it) => a + scoreOf(it.result), 0) / items.length
  return Math.round(v * 100) / 100
}

/**
 * Brings a plan file up to date with fresh calendar events for its day. The calendar owns each event's time,
 * title and calendar; the plan owns what it adds (kind, lever, card, actual). Blocks follow their
 * event by id, so moving or renaming it in the calendar moves or renames the block. An event deleted from
 * the day takes its block with it, new events join, and blocks with no event (added only to the
 * plan) stay. A block not yet tied to an event is tied to the nearest one with its card, its title
 * or its exact times, once; from then on the id decides.
 *
 * `sources` ("hey", "ics:<name>") are the calendars set up now. A block whose event comes from a
 * calendar that isn't (it was removed from the config) is left as it is, never deleted.
 */
export function syncPlan(file: PlanFile, events: CalEvent[], ymd: string, sources: string[] | null = null, before: Map<string, Known> = new Map<string, Known>()): { plan: PlanFile; changed: boolean } {
  const gone = file.removed ?? []
  const hey = eventRows(events, ymd).filter((h) => h.event === undefined || !gone.includes(h.event))
  const live = (ev: string) => sources === null || sources.includes(ev.startsWith("hey:") ? "hey" : ev.split(":").slice(0, 2).join(":"))
  const ids = new Set<string>()
  for (const h of hey) if (h.event !== undefined) ids.add(h.event)
  const rows = file.rows.map((r) => rowOf(r))
  // Tie loose blocks to events no block has yet.
  const taken = new Set<string>()
  for (const r of rows) if (r.event !== undefined && ids.has(r.event)) taken.add(r.event)
  const key = (t: string) => t.trim().toLowerCase()
  for (const h of hey) {
    if (h.event === undefined || taken.has(h.event)) continue
    let best = -1
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (r.event !== undefined && ids.has(r.event)) continue
      const same = (h.card !== undefined && r.card === h.card) || key(r.title) === key(h.title) || (r.start === h.start && r.end === h.end)
      if (!same) continue
      const gap = Math.abs(toMin(r.start) - toMin(h.start))
      if (best < 0 || gap < Math.abs(toMin(rows[best].start) - toMin(h.start))) best = i
    }
    if (best >= 0) {
      rows[best].event = h.event
      taken.add(h.event)
    }
  }
  const byId = new Map<string, Row>()
  for (const h of hey) if (h.event !== undefined) byId.set(h.event, h)
  const out: Row[] = []
  for (const r of rows) {
    if (r.event === undefined || !live(r.event)) {
      out.push(r)
      continue
    }
    const h = byId.get(r.event)
    if (!h) continue // the event left this day: deleted, or moved to another day
    // A block moved here keeps its own time until the calendar catches up; then the calendar owns it again.
    const keep = r.moved === true && (h.start !== r.start || h.end !== r.end)
    const named = r.renamed === true && h.title !== r.title
    out.push(rowOf(r, { start: keep ? r.start : h.start, end: keep ? r.end : h.end, title: named ? r.title : h.title, cal: h.cal ?? r.cal, card: r.card ?? h.card, moved: keep ? true : undefined, renamed: named ? true : undefined }))
  }
  for (const h of hey) if (h.event !== undefined && !taken.has(h.event)) out.push(likeBefore(h, before.get(nameOf(h.title))))
  const plan = planOf(file, { rows: out.sort(byStart) })
  return { plan, changed: JSON.stringify(plan.rows) !== JSON.stringify(file.rows) }
}

/** Syncs a day's plan file with fresh calendar events; writes only on a change. `create` starts the file when the day has none. */
export function syncPlanFile(dir: string, ymd: string, events: CalEvent[], sources: string[] | null = null, create = false): { synced: boolean; changed: boolean } {
  const file = readPlan(dir, ymd) ?? (create ? newPlan(ymd) : null)
  if (!file) return { synced: false, changed: false }
  const { plan, changed } = syncPlan(file, events, ymd, sources, known(dir, ymd))
  if (changed) writePlan(dir, plan, by("sync"))
  return { synced: true, changed }
}

/**
 * The plan to draw for a day: its plan file (kept current by syncPlan on each fetch), else the calendars' events.
 * A plan file that breaks a rule is not drawn; `error` says why, and the calendars stand in.
 */
export function loadPlan(dir: string, ymd: string, events: CalEvent[]): { plan: Plan; error: string | null } {
  let error: string | null = null
  try {
    const file = readPlan(dir, ymd)
    if (file) return { plan: { date: ymd, mode: file.mode, reminder: file.reminder, signal: file.signal, next: file.next, signalDone: file.signalDone, rows: file.rows, source: "plan" }, error }
  } catch (err) {
    error = (err as Error).message
  }
  const calendar = eventRows(events, ymd)
  const before = calendar.length ? known(dir, ymd) : new Map<string, Known>()
  const rows = calendar.map((r) => likeBefore(r, before.get(nameOf(r.title))))
  return { plan: { date: ymd, rows, source: rows.length ? "calendar" : "none" }, error }
}
/** How many days ahead everyBlock looks at the calendar for days without a plan yet. */
const AHEAD = 14
/** Every block there is, for the finder: `from`'s first, then the days after it, then the days before, latest first. */
export function everyBlock(dir: string, from: string, today: string, events: CalEvent[]): { day: string; row: Row }[] {
  const all = planDates(dir)
  for (let n = 0; n <= AHEAD; n++) if (!all.includes(addDays(today, n))) all.push(addDays(today, n))
  if (!all.includes(from)) all.push(from)
  all.sort()
  const out: { day: string; row: Row }[] = []
  for (const day of all.filter((d) => d >= from).concat(all.filter((d) => d < from).reverse()))
    for (const row of loadPlan(dir, day, events).plan.rows) out.push({ day, row })
  return out
}

// ---------- one change across several files, and taking it back ----------
const CHANGEABLE = /^(plan-\d{4}-\d{2}-\d{2}|actual-\d{4}-\d{2}-\d{2}|traces-\d{4}-\d{2}-\d{2}|streaks|rules|tasks|import-fizzy)\.json$/
/** The text of every data file a change can touch, by name. */
export function filesNow(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(dir)) return out
  for (const f of readdirSync(dir)) if (CHANGEABLE.test(f)) out.set(f, readFileSync(join(dir, f), "utf8"))
  return out
}
/** One file a change touched: its text before and after; null is no file. */
export interface FileChange {
  name: string
  before: string | null
  after: string | null
}
export function filesChanged(before: Map<string, string>, after: Map<string, string>): FileChange[] {
  const out: FileChange[] = []
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name) ?? null
    const b = after.get(name) ?? null
    if (a !== b) out.push({ name, before: a, after: b })
  }
  return out
}
/** Puts files back as they were, if nothing else touched them since; false when something did. */
export function putBack(dir: string, changes: FileChange[]): boolean {
  const now = filesNow(dir)
  if (changes.some((c) => (now.get(c.name) ?? null) !== c.after)) return false
  for (const c of changes) {
    if (c.before === null) rmSync(join(dir, c.name))
    else writeSecure(join(dir, c.name), c.before)
    const ymd = /\d{4}-\d{2}-\d{2}/.exec(c.name)?.[0] ?? today()
    // Logged like any change, so the history stays whole.
    if (c.name.startsWith("plan-")) record(dir, "plan", ymd, by("you", "undo"), diffPlan(checkPlan(c.after === null ? newPlan(ymd) : JSON.parse(c.after), ymd), checkPlan(c.before === null ? newPlan(ymd) : JSON.parse(c.before), ymd)))
  }
  return true
}
