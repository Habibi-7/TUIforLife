// The change log: every save of a plan, what happened, streaks or rules appends one event to
// <data>/log/YYYY-MM.jsonl, with who made it, why (when given), the real time, and the raw states
// before and after, never conclusions, so any later question can be asked of old days.
// The first saved version of each day's plan is kept in <data>/log/first/, so replaying the
// events from it rebuilds every version the day went through.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { hm, pad, type Row, rowOf, type Streaks, zoned } from "./model.ts"
import type { PlanFile } from "./store.ts"

export type Who = "you" | "agent" | "sync"
/** Who made a change and, when they said, why. */
export interface Change {
  who: Who
  why: string | undefined
}
export const by = (who: Who, why?: string): Change => ({ who, why: why?.trim() || undefined })

export type What = "plan" | "actual" | "streaks" | "rules" | "tasks"
/** One change to one field or record: its state before and after (undefined: it didn't exist). */
interface Diff {
  /** "row" (a block, by id), "field" (a day-level plan field), "entry", "lever-day", "habit", "rules". */
  item: string
  key: string
  before: unknown
  after: unknown
}
interface LogEvent {
  /** Real time it happened, UTC. */
  at: string
  /** The same instant as wall time in the app's time zone, YYYY-MM-DDTHH:MM:SS. */
  local: string
  who: Who
  why: string | undefined
  what: What
  /** The day whose data changed (for streaks and rules, the day the change was made). */
  day: string
  /** True when NOW faked the clock: a test or a demo, not real life. */
  simulated: boolean | undefined
  changes: Diff[]
}

const logDir = (dir: string) => join(dir, "log")
export const firstPlanPath = (dir: string, ymd: string) => join(logDir(dir), "first", `plan-${ymd}.json`)

/** Appends an event if anything changed. Logging never stops a save: a failure is swallowed. */
export function record(dir: string, what: What, day: string, change: Change, changes: Diff[]): void {
  if (!changes.length) return
  try {
    const now = new Date()
    const w = zoned(now)
    const ev: LogEvent = {
      at: now.toISOString(),
      local: `${w.ymd}T${hm(w.min)}:${pad(w.sec)}`,
      who: change.who,
      why: change.why,
      what,
      day,
      simulated: process.env.NOW ? true : undefined,
      changes,
    }
    mkdirSync(logDir(dir), { recursive: true, mode: 0o700 })
    appendFileSync(join(logDir(dir), `${w.ymd.slice(0, 7)}.jsonl`), JSON.stringify(ev) + "\n", { mode: 0o600 })
  } catch {
    // The save itself already happened; a log that can't be written mustn't undo or block it.
  }
}

/** Keeps the first version of a day's plan that was ever saved (the one before the first logged change). */
export function keepFirstPlan(dir: string, ymd: string, plan: unknown): void {
  try {
    const path = firstPlanPath(dir, ymd)
    if (existsSync(path)) return
    mkdirSync(join(logDir(dir), "first"), { recursive: true, mode: 0o700 })
    writeFileSync(path, JSON.stringify(plan, null, 2) + "\n", { mode: 0o600 })
  } catch {
    // As above: never block a save.
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Differences between two keyed lists: added, removed and changed records. */
function keyed<T>(item: string, before: T[], after: T[], key: (x: T) => string): Diff[] {
  const out: Diff[] = []
  const old = new Map<string, T>()
  for (const x of before) old.set(key(x), x)
  const seen = new Set<string>()
  for (const x of after) {
    const k = key(x)
    seen.add(k)
    const was = old.get(k)
    if (was === undefined || !same(was, x)) out.push({ item, key: k, before: was, after: x })
  }
  for (const [k, was] of old) if (!seen.has(k)) out.push({ item, key: k, before: was, after: undefined })
  return out
}

const DAY_FIELDS = ["mode", "reminder", "signal", "next", "signalDone", "removed"] as const

/** A plan's changes: day-level fields, then blocks by their permanent id. */
export function diffPlan(before: PlanFile | null, after: PlanFile): Diff[] {
  const out: Diff[] = []
  for (const f of DAY_FIELDS) {
    const a = before ? before[f] : undefined
    const b = after[f]
    if (!same(a, b)) out.push({ item: "field", key: f, before: a, after: b })
  }
  return out.concat(keyed("row", before ? before.rows : [], after.rows, (r) => r.id ?? `${r.start} ${r.title}`))
}

/** What-happened entries never overlap, so start time is a key; a trimmed entry shows as changed. */
export function diffEntries<T extends { start: string; block?: string }>(before: T[], after: T[]): Diff[] {
  return keyed("entry", before, after, (e) => (e.block && e.block !== "none" ? `${e.start} ${e.block}` : e.start))
}

/** Lever closes by date, habits by name (a habit's whole record, days included). */
export function diffStreaks(before: Streaks, after: Streaks): Diff[] {
  return keyed("lever-day", before.levers.days, after.levers.days, (d) => d.date).concat(keyed("habit", before.habits, after.habits, (h) => h.name))
}

/** Tasks by number. A task that only changed place in its column isn't a change. */
export function diffTasks<T extends { n: number }>(before: T[], after: T[]): Diff[] {
  return keyed("task", before, after, (t) => `${t.n}`)
}

/** Rules are an ordered list where order matters, so a change logs the whole list. */
export function diffRules(before: unknown[], after: unknown[]): Diff[] {
  return same(before, after) ? [] : [{ item: "rules", key: "all", before, after }]
}

/** A new permanent block id. */
function newId(): string {
  let s = ""
  for (let i = 0; i < 10; i++) s += "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]
  return "b_" + s
}

/**
 * Gives every row a permanent id: its own, else an unused id from the old rows of the same block
 * (same calendar event, else same title and start, else same title), else a new one. So a plan put
 * that leaves ids out, or a calendar sync, keeps blocks' identities.
 */
export function assignIds(old: Row[], rows: Row[]): Row[] {
  const used = new Set<string>()
  for (const r of rows) if (r.id) used.add(r.id)
  const free = old.filter((o) => o.id && !used.has(o.id))
  const take = (pred: (o: Row) => boolean): string | undefined => {
    const i = free.findIndex(pred)
    if (i < 0) return undefined
    const id = free[i].id
    free.splice(i, 1)
    return id
  }
  return rows.map((r) => {
    if (r.id) return r
    const id =
      (r.event !== undefined ? take((o) => o.event === r.event) : undefined) ??
      take((o) => o.title === r.title && o.start === r.start) ??
      take((o) => o.title === r.title) ??
      newId()
    return rowOf(r, { id })
  })
}

/** Every logged event, oldest first, from all month files. A broken line is skipped. */
export function readLog(dir: string): LogEvent[] {
  const out: LogEvent[] = []
  try {
    for (const f of readdirSync(logDir(dir)).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort()) {
      for (const line of readFileSync(join(logDir(dir), f), "utf8").split("\n")) {
        if (!line.trim()) continue
        try {
          out.push(JSON.parse(line) as LogEvent)
        } catch {
          // One bad line doesn't hide the rest.
        }
      }
    }
  } catch {
    return out
  }
  return out
}

/** One change in a few words, for people: computed when read, never stored. */
export function describe(d: Diff): string {
  const r = (x: unknown) => x as Row
  const t = (x: unknown) => (x === undefined ? "—" : JSON.stringify(x))
  if (d.item === "row") {
    if (d.before === undefined) return `added ${r(d.after).start}-${r(d.after).end} ${r(d.after).title}`
    if (d.after === undefined) return `removed ${r(d.before).start}-${r(d.before).end} ${r(d.before).title}`
    const a = r(d.before)
    const b = r(d.after)
    const parts: string[] = []
    if (a.start !== b.start || a.end !== b.end) parts.push(`moved ${a.start}-${a.end} → ${b.start}-${b.end}`)
    if (a.title !== b.title) parts.push(`renamed "${a.title}" → "${b.title}"`)
    const other = (["kind", "cal", "lever", "card", "actual", "event", "moved", "skipped", "missed", "renamed", "why"] as const).filter((k) => a[k] !== b[k])
    if (other.length) parts.push(`changed ${other.join(", ")}`)
    return `${b.title}: ${parts.join(", ") || "changed"}`
  }
  if (d.item === "field") return `${d.key}: ${t(d.before)} → ${t(d.after)}`
  if (d.item === "entry") {
    const e = (x: unknown) => x as { start: string; end: string; title: string }
    if (d.before === undefined) return `did ${e(d.after).start}-${e(d.after).end} ${e(d.after).title}`
    if (d.after === undefined) return `cleared ${e(d.before).start}-${e(d.before).end} ${e(d.before).title}`
    return `${e(d.before).start}-${e(d.before).end} ${e(d.before).title} → ${e(d.after).start}-${e(d.after).end} ${e(d.after).title}`
  }
  if (d.item === "lever-day") return `close ${d.key}: ${t((d.before as { score?: number } | undefined)?.score)} → ${t((d.after as { score?: number } | undefined)?.score)}`
  if (d.item === "habit") return d.before === undefined ? `habit added: ${d.key}` : d.after === undefined ? `habit removed: ${d.key}` : `habit ${d.key} logged`
  if (d.item === "task") {
    const t = (d.after ?? d.before) as { title: string }
    return `task ${d.key} ${d.before === undefined ? "added" : d.after === undefined ? "removed" : "changed"}: ${t.title}`
  }
  return `${d.item} changed`
}
