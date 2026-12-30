// Changing blocks on any day, without that day being on screen: the week's edits. Each one saves
// and returns the block as saved, or throws the reason it can't. Nothing here draws.
import { blockOf, type Verdict } from "./happened.ts"
import type { Change } from "./log.ts"
import { blockKey, type CalEvent, dayName, hm, type Kind, nameOf, type Row, rowOf, shortDate, toMin, type Wall } from "./model.ts"
import { type Actual, carve, checkActual, checkRow, entryOf, known, loadPlan, newPlan, planOf, type PlanFile, readActual, readPlan, syncPlan, writeActual, writePlan } from "./store.ts"
import { carryTraces } from "./traces.ts"

/** The last minute a block can end: a day's times stop at 23:59. */
export const LAST = 1439
/** "Wed Dec 9" */
export const dayWords = (ymd: string): string => `${dayName(ymd)} ${shortDate(ymd)}`

/** A day's plan file as it stands; a day showing only its calendar starts one with those blocks. */
export function dayFile(dir: string, ymd: string, events: CalEvent[]): PlanFile {
  return readPlan(dir, ymd) ?? planOf(newPlan(ymd), { rows: loadPlan(dir, ymd, events).plan.rows.map((r) => rowOf(r)) })
}
/**
 * The same, about to get another block. Its calendar events it doesn't have yet come first: the
 * next sync ties a loose block to an unclaimed event of the same name or time, and the new
 * one must not be taken for it. No calendar is named, so nothing else on the day changes.
 */
function dayWithEvents(dir: string, ymd: string, events: CalEvent[]): PlanFile {
  return syncPlan(dayFile(dir, ymd, events), events, ymd, [], known(dir, ymd)).plan
}
function indexIn(f: PlanFile, block: string): number {
  const i = f.rows.findIndex((r) => blockKey(r) === block)
  if (i < 0) throw new Error("that block changed meanwhile; try again")
  return i
}
/** A block in the file just saved, with the permanent id it may have got there. */
const savedAs = (f: PlanFile, was: Row): Row =>
  f.rows.find((r) => (was.id !== undefined ? r.id === was.id : was.event !== undefined ? r.event === was.event : r.start === was.start && r.title === was.title)) ?? was

/** Why a block can't have these times, or "". */
export function cantBe(start: number, end: number): string {
  if (start < 0) return "it would start before midnight, and a block stays within its day"
  if (end > LAST) return "it would run past midnight, and a block stays within its day"
  return end <= start ? "the end has to come after the start" : ""
}

/** Changes one block of a day; null takes it off, and a calendar event taken off stays off (sync checks `removed`). */
export function putBlock(dir: string, ymd: string, block: string, patch: Partial<Row> | null, events: CalEvent[], change: Change): Row {
  const f = dayFile(dir, ymd, events)
  const i = indexIn(f, block)
  const row = f.rows[i]
  const rows = f.rows.slice()
  if (!patch) {
    rows.splice(i, 1)
    writePlan(dir, planOf(f, { rows, removed: withoutEvent(f, row) }), change)
    return row
  }
  rows[i] = checkRow(rowOf(row, patch))
  return savedAs(writePlan(dir, planOf(f, { rows }), change), rows[i])
}
const withoutEvent = (f: PlanFile, row: Row): string[] | undefined => (row.event !== undefined ? [...(f.removed ?? []).filter((e) => e !== row.event), row.event] : f.removed)

/**
 * Moves a block to another time, or another day. Across days it leaves its calendar event behind:
 * the old day won't take the event back, and the block no longer follows it. Its skip or "didn't
 * happen" was about the old day, so that stays behind too. What was logged as done is a record of
 * the day it happened, so a done block doesn't move.
 */
export function moveBlock(dir: string, fromDay: string, block: string, toDay: string, start: number, end: number, events: CalEvent[], change: Change): Row {
  const no = cantBe(start, end)
  if (no) throw new Error(no)
  const from = dayFile(dir, fromDay, events)
  const i = indexIn(from, block)
  const row = from.rows[i]
  if (fromDay === toDay) {
    const time = hm(start) !== row.start || hm(end) !== row.end
    return putBlock(dir, fromDay, block, { start: hm(start), end: hm(end), moved: (row.event !== undefined && time) || row.moved || undefined }, events, change)
  }
  if (logged(dir, fromDay, from.rows, i).length) throw new Error(`${row.title} is marked done on ${dayWords(fromDay)}; take that back first`)
  const to = dayWithEvents(dir, toDay, events)
  // A day planned by copying another can hold the same id: then this one gets its own.
  const id = to.rows.some((r) => r.id !== undefined && r.id === row.id) ? undefined : row.id
  const answered = row.skipped || row.missed
  const next = checkRow(rowOf(row, { start: hm(start), end: hm(end), event: undefined, moved: undefined, renamed: undefined, skipped: undefined, missed: undefined, why: answered ? undefined : row.why, id }))
  const had = to.rows.map((r) => r.id)
  // The new day first: if the second save fails there are two of it, never none.
  const saved = writePlan(dir, planOf(to, { rows: [...to.rows, next] }), change)
  writePlan(dir, planOf(from, { rows: from.rows.filter((_r, k) => k !== i), removed: withoutEvent(from, row) }), change)
  const there = next.id !== undefined ? savedAs(saved, next) : (saved.rows.find((r) => r.title === next.title && r.start === next.start && !had.includes(r.id)) ?? next)
  carryTraces(dir, fromDay, block, toDay, blockKey(there))
  return there
}

/**
 * Another block like this one, at another time or on another day. It keeps the name, kind, lever and
 * task: two blocks of one task are two sittings at it, and the task itself stays one. What was said or
 * done about the first (its calendar event, done, skipped, why) stays with the first.
 */
export function copyBlock(dir: string, fromDay: string, block: string, toDay: string, start: number, end: number, events: CalEvent[], change: Change): Row {
  const no = cantBe(start, end)
  if (no) throw new Error(no)
  const from = dayFile(dir, fromDay, events)
  const row = from.rows[indexIn(from, block)]
  const to = dayWithEvents(dir, toDay, events)
  if (to.rows.some((r) => r.title === row.title && r.start === hm(start))) throw new Error(`${row.title} is already there, on ${dayWords(toDay)} at ${hm(start)}`)
  const next = checkRow(rowOf(row, { start: hm(start), end: hm(end), actual: undefined, event: undefined, moved: undefined, skipped: undefined, missed: undefined, renamed: undefined, why: undefined, id: undefined }))
  const saved = writePlan(dir, planOf(to, { rows: [...to.rows, next] }), change)
  return saved.rows.find((r) => r.title === next.title && r.start === next.start) ?? next
}

/** A new block. A name you've had before brings its lever along, and its task when `card` doesn't say which. */
export function addBlock(dir: string, ymd: string, title: string, kind: Kind, start: number, end: number, events: CalEvent[], change: Change, card: number | undefined = undefined): Row {
  const no = cantBe(start, end)
  if (no) throw new Error(no)
  const f = dayWithEvents(dir, ymd, events)
  const before = known(dir, ymd).get(nameOf(title))
  const add = checkRow({ start: hm(start), end: hm(end), title, kind, lever: kind === "lever" ? before?.lever : undefined, card: card ?? before?.card })
  const had = f.rows.map((r) => r.id)
  const saved = writePlan(dir, planOf(f, { rows: [...f.rows, add] }), change)
  return saved.rows.find((r) => r.title === add.title && r.start === add.start && !had.includes(r.id)) ?? add
}

/** What you or an agent logged for a day's block. */
function logged(dir: string, ymd: string, rows: Row[], i: number): Actual[] {
  return readActual(dir, ymd).entries.filter((e) => e.source !== "aw" && blockOf(e, rows) === i)
}

/** When a block marked done now was done: its planned time, or, if that isn't over, the time just before now. */
function doneSpan(row: Row, ymd: string, now: Wall, entries: Actual[]): { start: number; end: number } {
  const start = toMin(row.start)
  const end = toMin(row.end)
  if (ymd !== now.ymd || end <= now.min) return { start, end }
  if (start < now.min) return { start, end: now.min }
  // Done ahead of time: it ended now, and began after whatever was written last.
  const last = Math.max(0, ...entries.map((e) => toMin(e.end)).filter((m) => m < now.min))
  return { start: Math.max(last, now.min - (end - start), 0), end: Math.max(1, now.min) }
}

/** d: marks a block done, or not done after all: your own mark goes, and what usman worked out by itself is overruled. A block that isn't over yet is ahead again, not missed. Returns what it did. */
export function toggleDone(dir: string, ymd: string, block: string, v: Verdict | undefined, now: Wall, events: CalEvent[], change: Change): string {
  if (ymd > now.ymd) throw new Error("that day hasn't happened yet")
  const f = dayFile(dir, ymd, events)
  const i = indexIn(f, block)
  const row = f.rows[i]
  const entries = readActual(dir, ymd).entries
  if (v && v.state === "done") {
    const mine = v.how === "you"
    if (mine) writeActual(dir, { date: ymd, entries: entries.filter((e) => e.source === "aw" || blockOf(e, f.rows) !== i) }, change)
    if (!mine || ymd < now.ymd || toMin(row.end) <= now.min) {
      putBlock(dir, ymd, block, { missed: true, skipped: undefined, why: undefined }, events, change)
      return `Not done: ${row.title}.`
    }
    return `Unmarked ${row.title}.`
  }
  const saved = putBlock(dir, ymd, block, { missed: undefined, skipped: undefined, why: row.skipped || row.missed ? undefined : row.why }, events, change)
  const at = doneSpan(row, ymd, now, entries)
  const add = checkActual(entryOf({ start: hm(at.start), end: hm(at.end), title: saved.title, source: "you" }, { block: blockKey(saved) }))
  writeActual(dir, { date: ymd, entries: carve(entries, [add]) }, change)
  return `Done: ${row.title}, ${hm(at.start)}-${hm(at.end)}.`
}

/** x: skips a block, or counts it again. Returns what it did. */
export function toggleSkip(dir: string, ymd: string, block: string, events: CalEvent[], change: Change): string {
  const f = dayFile(dir, ymd, events)
  const row = f.rows[indexIn(f, block)]
  putBlock(dir, ymd, block, { skipped: row.skipped ? undefined : true, missed: undefined, why: undefined }, events, change)
  return row.skipped ? `${row.title} counts again.` : `Skipped ${row.title}: it won't count against the day.`
}
