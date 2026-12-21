// Property tests: carve and syncPlan checked against what they promise, on hundreds of random
// days. Seeded, so a failure names its seed and replays the same way: SEED=1234 npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { heyEvent, must } from "./setup.ts"
import { hm, rowOf, toMin, type CalEvent, type Kind, type Row } from "../src/model.ts"
import { carve, syncPlan, newPlan, planOf, type Actual } from "../src/store.ts"

const RUNS = 300
const BASE = Number(process.env.SEED ?? 1)

/** A small seeded random source (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1))
  const pick = <T,>(xs: T[]): T => xs[int(0, xs.length - 1)]
  return { next, int, pick }
}
type Rand = ReturnType<typeof rng>

/** Runs `body` on RUNS seeds; a failure says which seed to replay. */
function forAll(body: (r: Rand) => void) {
  for (let i = 0; i < RUNS; i++) {
    const seed = BASE * 100003 + i
    try {
      body(rng(seed))
    } catch (err) {
      console.error(`property failed on seed ${seed} (replay: SEED=${BASE} npm test, run ${i})`)
      throw err
    }
  }
}

// ---------- carve ----------
const TITLES = ["Reading", "Email", "Lunch", "Usman project", ""]
function stretch(r: Rand, source: Actual["source"]): Actual {
  const a = r.int(0, 1438)
  const b = r.int(a + 1, Math.min(1439, a + r.pick([5, 30, 120, 600])))
  return { start: hm(a), end: hm(b), title: r.pick(TITLES), source }
}
/** What each minute of the day says, by painting stretches in order: the reference carve must match. */
function paint(layers: Actual[][]): string[] {
  const day: string[] = new Array(1440).fill("")
  for (const layer of layers) for (const n of layer) for (let m = toMin(n.start); m < toMin(n.end); m++) day[m] = n.title ? `${n.title}|${n.source}` : ""
  return day
}
function minutes(entries: Actual[]): string[] {
  const day: string[] = new Array(1440).fill("")
  for (const e of entries) for (let m = toMin(e.start); m < toMin(e.end); m++) day[m] = `${e.title}|${e.source}`
  return day
}

test("carve: every minute says what the newest stretch over it says; entries stay sorted, non-empty and apart", () => {
  forAll((r) => {
    const layers: Actual[][] = []
    let out: Actual[] = []
    for (let k = r.int(1, 4); k > 0; k--) {
      const layer = Array.from({ length: r.int(1, 5) }, () => stretch(r, r.pick(["you", "agent", "aw"] as const)))
      layers.push(layer)
      out = carve(out, layer)
    }
    for (let i = 0; i < out.length; i++) {
      assert.ok(toMin(out[i].start) < toMin(out[i].end), `empty entry ${JSON.stringify(out[i])}`)
      assert.ok(out[i].title !== "", "an entry with no title was kept")
      if (i) assert.ok(toMin(out[i - 1].end) <= toMin(out[i].start), `overlap: ${JSON.stringify(out[i - 1])} and ${JSON.stringify(out[i])}`)
    }
    assert.deepEqual(minutes(out), paint(layers))
  })
})

test("carve: laying the same stretches twice changes nothing", () => {
  forAll((r) => {
    const base = carve([], Array.from({ length: r.int(0, 6) }, () => stretch(r, "aw")))
    const add = Array.from({ length: r.int(1, 3) }, () => stretch(r, "you"))
    const once = carve(base, add)
    assert.deepEqual(carve(once, add), once)
  })
})

// ---------- syncPlan ----------
const YMD = "2026-12-09"
const NAMES = ["Calculus", "Library shift", "Gym", "Deep work", "Lunch"]
const KINDS: Kind[] = ["fixed", "lever", "habit", "open", "buffer"]
/** 07:00-18:59 in New York is 12:00-23:59Z on Dec 9, so every event stays on the day. */
function utc(r: Rand): [string, string] {
  const a = r.int(12 * 60, 23 * 60)
  const b = r.int(a + 5, Math.min(23 * 60 + 59, a + 180))
  return [hm(a), hm(b)]
}
const local = (utcHm: string) => hm(toMin(utcHm) - 5 * 60)

interface Day {
  events: CalEvent[]
  rows: Row[]
}
/** Random events, and a plan that has some of them (moved or not), events since deleted, and blocks of its own. */
function day(r: Rand): Day {
  const events: CalEvent[] = []
  for (let i = 0; i < r.int(0, 6); i++) {
    const [s, e] = utc(r)
    events.push(heyEvent(500 + i, r.pick(NAMES), s, e, r.pick([101, 102, 103, 104])))
  }
  const rows: Row[] = []
  let n = 0
  const own = (): Partial<Row> => ({ kind: r.pick(KINDS), lever: r.next() < 0.3 ? "Build" : undefined, actual: r.next() < 0.2 ? "went" : undefined, skipped: r.next() < 0.2 || undefined, id: `b_${++n}` })
  for (const ev of events) {
    if (r.next() < 0.5) continue
    // Moved here, at a time of its own or (the calendar caught up) at the calendar's time again.
    const moved = r.next() < 0.4
    const ownTime = moved && r.next() < 0.7
    const start = ownTime ? hm(r.int(7 * 60, 18 * 60)) : local(ev.starts_at.slice(11, 16))
    const end = ownTime ? hm(toMin(start) + r.int(5, 90)) : local(ev.ends_at.slice(11, 16))
    rows.push(rowFrom({ start, end, title: "stale title", event: ev.id, moved: moved || undefined, ...own() }))
  }
  for (let i = r.int(0, 2); i > 0; i--) rows.push(rowFrom({ start: "08:00", end: "08:30", title: "Gone", event: `hey:${900 + i}`, ...own() }))
  for (let i = r.int(0, 4); i > 0; i--) {
    const a = r.int(7 * 60, 20 * 60)
    rows.push(rowFrom({ start: hm(a), end: hm(a + r.int(5, 120)), title: r.pick([...NAMES, "Walk", "Call home"]), ...own() }))
  }
  return { events, rows }
}
const rowFrom = (p: Partial<Row>): Row => rowOf({ start: "09:00", end: "10:00", title: "", kind: "open" }, p)

test("syncPlan: each event becomes exactly one block, titled and timed by the calendar unless moved here", () => {
  forAll((r) => {
    const { events, rows } = day(r)
    const { plan } = syncPlan(planOf(newPlan(YMD), { rows }), events, YMD)
    for (const ev of events) {
      const hits = plan.rows.filter((x) => x.event === ev.id)
      assert.equal(hits.length, 1, `${ev.id} has ${hits.length} blocks`)
      const b = hits[0]
      assert.equal(b.title, ev.title)
      const calStart = local(ev.starts_at.slice(11, 16))
      const calEnd = local(ev.ends_at.slice(11, 16))
      if (b.moved) assert.ok(b.start !== calStart || b.end !== calEnd, "a block marked moved sits at the calendar's time")
      else assert.deepEqual([b.start, b.end], [calStart, calEnd])
    }
    for (let i = 1; i < plan.rows.length; i++) assert.ok(toMin(plan.rows[i - 1].start) <= toMin(plan.rows[i].start), "rows out of order")
  })
})

test("syncPlan: a block is dropped only when its event left the day; what the plan owns survives", () => {
  forAll((r) => {
    const { events, rows } = day(r)
    const { plan } = syncPlan(planOf(newPlan(YMD), { rows }), events, YMD)
    const live = new Set(events.map((e) => e.id))
    for (const before of rows) {
      const after = plan.rows.find((x) => x.id === before.id)
      if (before.event !== undefined && !live.has(before.event)) {
        assert.equal(after, undefined, `${before.id} kept though ${before.event} is gone`)
        continue
      }
      const a = must(after, `block ${before.id}`)
      assert.deepEqual([a.kind, a.lever, a.actual, a.skipped], [before.kind, before.lever, before.actual, before.skipped], `${before.id} lost what the plan owns`)
      if (a.event === undefined) assert.deepEqual(a, before, `${before.id}, a block of the plan's own, changed`)
    }
  })
})

test("syncPlan: syncing again with the same events changes nothing", () => {
  forAll((r) => {
    const { events, rows } = day(r)
    const once = syncPlan(planOf(newPlan(YMD), { rows }), events, YMD).plan
    const twice = syncPlan(once, events, YMD)
    assert.equal(twice.changed, false)
    assert.deepEqual(twice.plan, once)
  })
})

test("syncPlan: a block from a calendar no longer set up is left as it is", () => {
  forAll((r) => {
    const { events, rows } = day(r)
    const { plan } = syncPlan(planOf(newPlan(YMD), { rows }), events, YMD, [])
    const tied = rows.filter((x) => x.event !== undefined)
    for (const before of tied) assert.deepEqual(plan.rows.find((x) => x.id === before.id), before)
  })
})
