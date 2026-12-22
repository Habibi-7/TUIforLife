// Did it happen? One verdict per planned block, from the strongest thing known about it:
//   1. what you or an agent said (done with a time, didn't happen, skipped);
//   2. what the computer clearly saw: windows naming the block for at least half its length;
//   3. what it usually is: the same block, with you in the same place, confirmed three times running
//      (away from the computer for a run, in an app no other block uses).
// Anything else past its end is a question ("ask"), never a silent no: c on the dashboard asks them.
import { blockKey, hm, nameOf, type Row, toMin, type Wall } from "./model.ts"
import { words } from "./aw.ts"
import type { Actual, SeenFile } from "./store.ts"

/** A day's blocks, what was written about it, and what the computer saw. */
export interface DayMarks {
  date: string
  rows: Row[]
  entries: Actual[]
  seen?: SeenFile | null
}
export type State = "done" | "missed" | "skipped" | "ask" | "ahead"
export interface Verdict {
  state: State
  /** Who says so: you (or an agent), the computer, or habit. "" when nobody does. */
  how: "you" | "seen" | "usual" | ""
  /** When it really happened, if that's known. */
  start: string
  end: string
  /** Where you were while it was planned: AWAY, the app or site most of it went to, or "". */
  place: string
}
export const AWAY = "away from the computer"
/** Answers for a block name, oldest first: where you were, and whether you did it. */
export type Trust = Map<string, { place: string; yes: boolean }[]>
/** Confirmations in a row, in the same place, before a block counts without asking. */
const USUAL = 3
/** An absence longer than this is sleep or a day out, not one block. */
const LONG_GONE = 5 * 60

/** Whole words of one title all inside the other: "Report" and "Weekly report", not "Read" and "Reading". */
function sameThing(a: string, b: string): boolean {
  const x = nameOf(a).split(" ")
  const y = nameOf(b).split(" ")
  const [few, many] = x.length <= y.length ? [x, y] : [y, x]
  return few.every((w) => many.includes(w))
}
const apart = (r: Row, e: Actual) => Math.max(0, toMin(e.start) - toMin(r.end), toMin(r.start) - toMin(e.end))

/**
 * Which block an entry was, as an index into `rows`, or -1. Its own link decides. An older entry
 * without one goes to the nearest block of the same name, else to a block it overlaps and shares a word with.
 */
export function blockOf(e: Actual, rows: Row[]): number {
  if (e.block) return rows.findIndex((r) => e.block === blockKey(r) || (r.event !== undefined && e.block === r.event))
  if (e.source === "aw") return -1
  const nearest = (fits: (r: Row) => boolean): number => {
    let best = -1
    rows.forEach((r, i) => {
      if (fits(r) && (best < 0 || apart(r, e) < apart(rows[best], e))) best = i
    })
    return best
  }
  const named = nearest((r) => sameThing(r.title, e.title))
  if (named >= 0) return named
  const said = words(e.title)
  return nearest((r) => toMin(e.start) < toMin(r.end) && toMin(e.end) > toMin(r.start) && words(r.title).some((w) => said.includes(w)))
}

/** Where you were between two times: away (left and came back), the label most of it went to, or "" when it isn't clear. */
export function placeOf(start: string, end: string, seen: SeenFile | null | undefined): string {
  if (!seen) return ""
  const a = toMin(start)
  const b = toMin(end)
  const len = b - a
  if (len <= 0) return ""
  const time = new Map<string, number>()
  let on = 0
  let left = -1
  let back = -1
  const slack = len * 0.2
  for (const e of seen.entries) {
    const s = toMin(e.start)
    const t = toMin(e.end)
    const o = Math.min(b, t) - Math.max(a, s)
    if (o > 0) {
      on += o
      time.set(e.title, (time.get(e.title) ?? 0) + o)
    }
    if (t <= a + slack) left = Math.max(left, t)
    if (s >= b - slack && back < 0) back = s
  }
  if (on <= slack) return left >= 0 && back >= 0 && back - left <= LONG_GONE ? AWAY : ""
  for (const [label, min] of time) if (min * 2 >= len) return label
  return ""
}

/** Whether another block was also done in this app or site: then being there says nothing about which one it was. */
const shared = (trust: Trust, name: string, place: string): boolean => [...trust].some(([n, list]) => n !== name && list.some((x) => x.yes && x.place === place))

const verdict = (state: State, how: Verdict["how"], start: string, end: string, place: string): Verdict => ({ state, how, start, end, place })

/** When something done in parts happened: its longest part, with the parts within half an hour of it. */
function span(list: Actual[]): { start: string; end: string } {
  const long = list.reduce((x, e) => (toMin(e.end) - toMin(e.start) > toMin(x.end) - toMin(x.start) ? e : x))
  let a = toMin(long.start)
  let b = toMin(long.end)
  for (const e of list) if (toMin(e.start) >= b && toMin(e.start) - b <= 30) b = toMin(e.end)
  for (const e of list.slice().reverse()) if (toMin(e.end) <= a && a - toMin(e.end) <= 30) a = toMin(e.start)
  return { start: hm(a), end: hm(b) }
}

/** One verdict per block of a day, in the rows' order. */
export function judge(d: DayMarks, now: Wall, trust: Trust = new Map()): Verdict[] {
  const written = d.entries.filter((e) => e.source !== "aw")
  const byYou = written.map((e) => blockOf(e, d.rows))
  const seen = d.seen ? d.seen.entries : []
  const bySeen = seen.map((e) => blockOf(e, d.rows))
  return d.rows.map((r, i): Verdict => {
    const place = placeOf(r.start, r.end, d.seen)
    if (r.skipped) return verdict("skipped", "you", "", "", place)
    const said = written.filter((_e, k) => byYou[k] === i)
    if (said.length) return verdict("done", "you", span(said).start, span(said).end, place)
    if (r.missed) return verdict("missed", "you", "", "", place)
    const len = toMin(r.end) - toMin(r.start)
    const saw = seen.filter((_e, k) => bySeen[k] === i)
    const minutes = saw.reduce((a, e) => a + toMin(e.end) - toMin(e.start), 0)
    if (saw.length && minutes >= Math.max(Math.min(10, len), len / 2)) return verdict("done", "seen", span(saw).start, span(saw).end, place)
    if (d.date > now.ymd || (d.date === now.ymd && toMin(r.end) > now.min)) return verdict("ahead", "", "", "", place)
    const before = (trust.get(nameOf(r.title)) ?? []).filter((x) => x.place === place).slice(-USUAL)
    if (place && before.length === USUAL && before.every((x) => x.yes) && (place === AWAY || !shared(trust, nameOf(r.title), place))) return verdict("done", "usual", r.start, r.end, place)
    return verdict("ask", "", "", "", place)
  })
}

/** Adds a day's answers (only what was said, not what was assumed) to what's known about each block. */
export function learn(d: DayMarks, verdicts: Verdict[], trust: Trust): void {
  verdicts.forEach((v, i) => {
    if (v.how !== "you" || v.state === "skipped") return
    const yes = v.state === "done"
    const place = yes ? placeOf(v.start, v.end, d.seen) : v.place
    if (!place) return
    const k = nameOf(d.rows[i].title)
    const list = trust.get(k) ?? []
    list.push({ place, yes })
    trust.set(k, list)
  })
}
/** Whether a block is worth asking about: the lanes that count. */
export const counts = (r: Row): boolean => r.kind === "lever" || r.kind === "habit"
