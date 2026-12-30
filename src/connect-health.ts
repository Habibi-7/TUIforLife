// The iPhone Health app's export: a zip holding export.xml (often over 1 GB) and workout routes.
// The XML is read a few megabytes at a time and only the days asked for are kept in memory.
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { attr, dayOf, evenly, hoursMinutes, isMissing, isoOf, lowerBound, type Runner, thousands, type Units, unreadable, wallToMs } from "./connect-common.ts"
import { climbed, parseTrack, shapeOf, sportName, workoutStats, workoutTitle } from "./connect-workout.ts"
import { addDays, zoned } from "./model.ts"
import { type Band, type Stat, type Trace, traceOf } from "./traces.ts"

/** Samples of one measure, in the order read: times (ms) and values. */
interface Samples {
  t: number[]
  v: number[]
}
interface SleepPart {
  start: number
  end: number
  /** An index into STAGES, or IN_BED. */
  stage: number
  source: string
}
interface Workout {
  sport: string
  start: number
  end: number
  seconds: number
  meters: number
  kcal: number
  hr: number
  climb: number
  indoor: boolean
  route: string
  source: string
}
interface Found {
  heart: Samples
  resting: Samples
  oxygen: Samples
  /** Steps by local hour ("2026-12-09 07"), then by source. */
  steps: Map<string, Map<string, number>>
  sleep: SleepPart[]
  workouts: Workout[]
}
/** Sleep stages, least telling first: where two overlap, the later one is shown. */
const STAGES = ["Light", "REM", "Deep", "Awake"]
const AWAKE = 3
const IN_BED = 4
const MIN = 60000
const HOUR = 60 * MIN

// ---------- reading the XML ----------
const CHUNK = 4 * 1024 * 1024
/** Hands a file's text over in pieces that each hold only whole tags. */
function eachPiece(path: string, what: string, take: (text: string) => void): void {
  const buf = Buffer.alloc(CHUNK)
  const fd = openSync(path, "r")
  try {
    let have = 0
    while (true) {
      const n = readSync(fd, buf, have, CHUNK - have, null)
      have += n
      if (n === 0) {
        if (have) take(buf.toString("utf8", 0, have))
        return
      }
      // "<" can't be inside a value, so the last one starts the only tag that may be cut off.
      const cut = have > 0 ? buf.lastIndexOf(60, have - 1) : -1
      if (cut <= 0) {
        if (have === CHUNK) throw unreadable(what, "isn't an Apple Health export")
        continue
      }
      take(buf.toString("utf8", 0, cut))
      buf.copyWithin(0, cut, have)
      have -= cut
    }
  } finally {
    closeSync(fd)
  }
}
/** "2026-12-09 07:04:00 -0500" as an instant, or NaN. */
export function healthTime(s: string): number {
  if (s.length < 19) return NaN
  const n = (a: number, b: number): number => Number(s.slice(a, b))
  const wall = Date.UTC(n(0, 4), n(5, 7) - 1, n(8, 10), n(11, 13), n(14, 16), n(17, 19))
  const zone = s.slice(19).trim()
  if (zone.length < 5) return zone === "" || zone === "Z" ? wall : NaN
  const minutes = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))
  return wall - (zone.startsWith("-") ? -1 : 1) * minutes * MIN
}
function meters(value: number, unit: string): number {
  if (!(value > 0)) return 0
  return unit === "km" ? value * 1000 : unit === "mi" ? value * 1609.344 : unit === "cm" ? value / 100 : unit === "ft" ? value * 0.3048 : unit === "yd" ? value * 0.9144 : value
}
const kcal = (value: number, unit: string): number => (!(value > 0) ? 0 : unit === "kJ" ? value / 4.184 : value)
function stageOf(value: string): number {
  const s = value.replace("HKCategoryValueSleepAnalysis", "")
  if (s === "InBed") return IN_BED
  if (s === "Awake") return AWAKE
  if (s === "AsleepDeep") return 2
  if (s === "AsleepREM") return 1
  // Core is Apple's word for light sleep. Older watches and phones only say "asleep": shown as light, the plainest claim.
  return s.startsWith("Asleep") ? 0 : -1
}

const Q = "HKQuantityTypeIdentifier"
function readExport(path: string, what: string, since: string, now: number): Found {
  const found: Found = { heart: { t: [], v: [] }, resting: { t: [], v: [] }, oxygen: { t: [], v: [] }, steps: new Map<string, Map<string, number>>(), sleep: [], workouts: [] }
  // Dates in the file are in the phone's own zone: a day's slack either side, then checked properly later.
  const from = addDays(since, -2)
  const latest = now + 2 * 24 * HOUR
  const hours = new Map<number, string>()
  let isHealth = false
  let whole = false
  let open: Workout | null = null
  let part = false

  const add = (to: Samples, tag: string, scale: number): void => {
    const t = healthTime(attr(tag, "endDate"))
    const v = Number(attr(tag, "value")) * scale
    if (t <= latest && v > 0 && Number.isFinite(v)) {
      to.t.push(t)
      to.v.push(v)
    }
  }
  const addSteps = (tag: string): void => {
    const a = healthTime(attr(tag, "startDate"))
    const b = healthTime(attr(tag, "endDate"))
    const n = Number(attr(tag, "value"))
    if (!(n > 0) || !(b >= a) || b - a > 24 * HOUR || b > latest) return
    const source = attr(tag, "sourceName")
    // A record can cross the hour: its steps are shared out by quarter hours (every zone's hours start on one).
    const q0 = Math.floor(a / (15 * MIN))
    const q1 = Math.max(q0, Math.ceil(b / (15 * MIN)) - 1)
    for (let q = q0; q <= q1; q++) {
      const share = b > a ? (Math.min(b, (q + 1) * 15 * MIN) - Math.max(a, q * 15 * MIN)) / (b - a) : 1
      let hour = hours.get(q)
      if (hour === undefined) {
        const w = zoned(new Date(q * 15 * MIN))
        hour = `${w.ymd} ${String(Math.floor(w.min / 60)).padStart(2, "0")}`
        hours.set(q, hour)
      }
      let sources = found.steps.get(hour)
      if (!sources) {
        sources = new Map<string, number>()
        found.steps.set(hour, sources)
      }
      sources.set(source, (sources.get(source) ?? 0) + n * share)
    }
  }
  const addSleep = (tag: string): void => {
    const stage = stageOf(attr(tag, "value"))
    const start = healthTime(attr(tag, "startDate"))
    const end = healthTime(attr(tag, "endDate"))
    if (stage >= 0 && end > start && end - start <= 24 * HOUR && end <= latest) found.sleep.push({ start, end, stage, source: attr(tag, "sourceName") })
  }
  const statistics = (w: Workout, tag: string): void => {
    const type = attr(tag, "type")
    const unit = attr(tag, "unit")
    if (type.startsWith(`${Q}Distance`)) w.meters = w.meters || meters(Number(attr(tag, "sum")), unit)
    else if (type === `${Q}ActiveEnergyBurned`) w.kcal = w.kcal || kcal(Number(attr(tag, "sum")), unit)
    else if (type === `${Q}HeartRate`) w.hr = Number(attr(tag, "average")) || w.hr
  }
  const metadata = (w: Workout, tag: string): void => {
    const key = attr(tag, "key")
    if (key === "HKElevationAscended") {
      const [n, unit] = attr(tag, "value").split(" ")
      w.climb = meters(Number(n), unit ?? "")
    } else if (key === "HKIndoorWorkout") w.indoor = attr(tag, "value") === "1"
  }
  const startWorkout = (tag: string): Workout | null => {
    const start = healthTime(attr(tag, "startDate"))
    const end = healthTime(attr(tag, "endDate"))
    if (!(end > start) || end - start > 7 * 24 * HOUR || end > latest || attr(tag, "endDate") < from) return null
    const long = Number(attr(tag, "duration"))
    const unit = attr(tag, "durationUnit")
    return {
      sport: sportName(attr(tag, "workoutActivityType").replace("HKWorkoutActivityType", "")),
      start,
      end,
      seconds: long > 0 ? long * (unit === "s" ? 1 : unit === "hr" ? 3600 : 60) : (end - start) / 1000,
      meters: meters(Number(attr(tag, "totalDistance")), attr(tag, "totalDistanceUnit")),
      kcal: kcal(Number(attr(tag, "totalEnergyBurned")), attr(tag, "totalEnergyBurnedUnit")),
      hr: 0,
      climb: 0,
      indoor: false,
      route: "",
      source: attr(tag, "sourceName"),
    }
  }

  eachPiece(path, what, (text) => {
    let i = text.indexOf("<")
    while (i >= 0) {
      const next = text.indexOf("<", i + 1)
      const end = next < 0 ? text.length : next
      const c = text.charCodeAt(i + 1)
      if (c === 82) {
        // R: <Record type="…" …>, nearly all of the file.
        if (text.startsWith("Record ", i + 1)) {
          const tag = text.slice(i, end)
          if (attr(tag, "endDate") >= from) {
            const type = attr(tag, "type")
            if (type === `${Q}HeartRate`) add(found.heart, tag, 1)
            else if (type === `${Q}StepCount`) addSteps(tag)
            else if (type === "HKCategoryTypeIdentifierSleepAnalysis") addSleep(tag)
            else if (type === `${Q}OxygenSaturation`) add(found.oxygen, tag, Number(attr(tag, "value")) <= 1 ? 100 : 1)
            else if (type === `${Q}RestingHeartRate`) add(found.resting, tag, 1)
          }
        }
      } else if (c === 87) {
        // W: a workout and its parts.
        const tag = text.slice(i, end)
        const alone = tag.trimEnd().endsWith("/>")
        if (tag.startsWith("<Workout ")) {
          const w = startWorkout(tag)
          if (w) found.workouts.push(w)
          open = alone ? null : w
          part = false
        } else if (tag.startsWith("<WorkoutActivity ")) part = !alone
        else if (tag.startsWith("<WorkoutStatistics ") && open && !part) statistics(open, tag)
      } else if (c === 77) {
        if (open && !part && text.startsWith("MetadataEntry ", i + 1)) metadata(open, text.slice(i, end))
      } else if (c === 70) {
        if (open && text.startsWith("FileReference ", i + 1)) open.route = open.route || basename(attr(text.slice(i, end), "path"))
      } else if (c === 47) {
        if (text.startsWith("/Workout>", i + 1)) open = null
        else if (text.startsWith("/WorkoutActivity>", i + 1)) part = false
        else if (text.startsWith("/HealthData>", i + 1)) whole = true
      } else if (c === 72 && text.startsWith("HealthData", i + 1)) isHealth = true
      i = next
    }
  })
  if (!isHealth) throw unreadable(what, "isn't an Apple Health export")
  if (!whole) throw unreadable(what, "stops partway through: copy or export it again")
  sortSamples(found.heart)
  sortSamples(found.resting)
  sortSamples(found.oxygen)
  return found
}
function sortSamples(s: Samples): void {
  let sorted = true
  for (let i = 1; i < s.t.length && sorted; i++) if (s.t[i] < s.t[i - 1]) sorted = false
  if (sorted) return
  const order = s.t.map((_t, i): number => i).sort((a, b) => s.t[a] - s.t[b])
  const t = order.map((i): number => s.t[i])
  const v = order.map((i): number => s.v[i])
  s.t = t
  s.v = v
}
function average(s: Samples, start: number, end: number): number {
  const a = lowerBound(s.t, start)
  const b = lowerBound(s.t, end + 1)
  let sum = 0
  for (let i = a; i < b; i++) sum += s.v[i]
  return b > a ? sum / (b - a) : 0
}
/** "Watch" for any watch: the full name is usually "Sam's Apple Watch". */
const shortSource = (s: string): string => (/watch/i.test(s) ? "Watch" : /phone/i.test(s) ? "Phone" : s)

// ---------- traces ----------
/**
 * Steps for each local day. The phone and the watch both count the same steps, so for each hour only
 * the source that counted the most is used; adding them up would count a walk twice.
 */
function stepsByDay(steps: Map<string, Map<string, number>>): Map<string, number> {
  const out = new Map<string, number>()
  for (const [hour, sources] of steps) {
    let most = 0
    for (const n of sources.values()) most = Math.max(most, n)
    const ymd = hour.slice(0, 10)
    out.set(ymd, (out.get(ymd) ?? 0) + most)
  }
  return out
}
function dayTraces(f: Found, since: string): Trace[] {
  const steps = stepsByDay(f.steps)
  const out: Trace[] = []
  const h = f.heart
  let i = 0
  while (i < h.t.length) {
    // One local day at a time. The day is looked up once a quarter hour: a day never starts inside one.
    const ymd = dayOf(h.t[i])
    let j = i + 1
    let checked = h.t[i]
    while (j < h.t.length) {
      if (Math.floor(h.t[j] / (15 * MIN)) !== Math.floor(checked / (15 * MIN))) {
        if (dayOf(h.t[j]) !== ymd) break
        checked = h.t[j]
      }
      j++
    }
    const start = h.t[i]
    const end = h.t[j - 1]
    i = j
    if (ymd < since) continue
    const stats: Stat[] = []
    const n = steps.get(ymd) ?? 0
    if (n >= 1) stats.push({ label: "Steps", value: thousands(n) })
    const resting = lastOn(f.resting, ymd)
    if (resting) stats.push({ label: "Resting", value: `${Math.round(resting)} bpm` })
    stats.push({ label: "Average", value: `${Math.round(average(h, start, end))} bpm` })
    const oxygen = average(f.oxygen, start, end)
    if (oxygen) stats.push({ label: "Avg SpO2", value: `${Math.round(oxygen)}%` })
    const series = evenly(h.t, h.v, start, end, 5 * MIN, 288)
    out.push(traceOf({ id: `applehealth:day:${ymd}`, layer: "health", start: isoOf(start), end: isoOf(end), title: "Heart rate", detail: "Apple Health", stats, series, seriesName: series.length ? "Heart rate, bpm" : "" }))
    steps.delete(ymd)
  }
  // Days with steps and no heart rate (no watch): the hours that had any.
  const spans = new Map<string, string[]>()
  for (const hour of [...f.steps.keys()].sort()) {
    const ymd = hour.slice(0, 10)
    if (!steps.has(ymd) || ymd < since) continue
    const had = spans.get(ymd)
    if (had) had.push(hour)
    else spans.set(ymd, [hour])
  }
  for (const [ymd, list] of spans) {
    const n = steps.get(ymd) ?? 0
    if (n < 1) continue
    const start = hourStart(list[0])
    const end = hourStart(list[list.length - 1]) + HOUR - 1000
    out.push(traceOf({ id: `applehealth:day:${ymd}`, layer: "health", start: isoOf(start), end: isoOf(end), title: "Steps", detail: "Apple Health", stats: [{ label: "Steps", value: thousands(n) }] }))
  }
  return out
}
function lastOn(s: Samples, ymd: string): number {
  for (let i = s.t.length - 1; i >= 0; i--) {
    const d = dayOf(s.t[i])
    if (d === ymd) return s.v[i]
    if (d < ymd) return 0
  }
  return 0
}
function hourStart(hour: string): number {
  const ymd = hour.slice(0, 10)
  return wallToMs(ymd, Number(hour.slice(11)) * 60)
}

/** A stretch of sleep this long without a record is the end of it: getting up for an hour isn't. */
const APART = 3 * HOUR
const GRAIN = 30000
function sleepTraces(f: Found, since: string): Trace[] {
  const parts = f.sleep.slice().sort((a, b) => a.start - b.start)
  const nights: SleepPart[][] = []
  let until = 0
  for (const p of parts) {
    const now = nights[nights.length - 1]
    if (!now || p.start - until > APART || p.start - now[0].start > 20 * HOUR) {
      nights.push([p])
      until = p.end
    } else {
      now.push(p)
      until = Math.max(until, p.end)
    }
  }
  const out: Trace[] = []
  const used = new Set<string>()
  for (const night of nights) {
    const t = nightTrace(f, night)
    if (!t) continue
    const ymd = dayOf(Date.parse(t.end))
    if (ymd < since) continue
    // A second sleep on the same morning gets its own id.
    let id = `applehealth:${t.title === "Nap" ? "nap" : "sleep"}:${ymd}`
    for (let n = 2; used.has(id); n++) id = `applehealth:${t.title === "Nap" ? "nap" : "sleep"}:${ymd}:${n}`
    used.add(id)
    out.push(traceOf({ id, layer: "sleep", start: t.start, end: t.end, title: t.title, detail: t.detail, stats: t.stats, series: t.series, seriesName: t.seriesName, bands: t.bands }))
  }
  return out
}
/** One night from one source: the one that knows the stages, else the one that saw the most sleep. */
function nightTrace(f: Found, night: SleepPart[]): Trace | null {
  const asleep = new Map<string, number>()
  for (const p of night) if (p.stage < AWAKE) asleep.set(p.source, (asleep.get(p.source) ?? 0) + (p.end - p.start) * (p.stage > 0 ? 1000 : 1))
  let source = ""
  let best = 0
  for (const [s, n] of asleep)
    if (n > best) {
      best = n
      source = s
    }
  let bedStart = Infinity
  let bedEnd = 0
  for (const p of night)
    if (p.stage === IN_BED) {
      bedStart = Math.min(bedStart, p.start)
      bedEnd = Math.max(bedEnd, p.end)
    }
  if (!best) {
    // A phone without a watch only knows when you were in bed.
    if (!bedEnd) return null
    return traceOf({ id: "bed", layer: "sleep", start: isoOf(bedStart), end: isoOf(bedEnd), title: "In bed", detail: "Phone", stats: [{ label: "In bed", value: hoursMinutes((bedEnd - bedStart) / MIN) }] })
  }
  const mine = night.filter((p) => p.source === source && p.stage !== IN_BED)
  const sleeping = mine.filter((p) => p.stage < AWAKE)
  const start = sleeping.reduce((a, p) => Math.min(a, p.start), Infinity)
  const end = sleeping.reduce((a, p) => Math.max(a, p.end), 0)
  // The night in half minutes: how many records of each stage cover each one. Adding up starts and
  // ends keeps this quick however many records overlap.
  const n = Math.ceil((end - start) / GRAIN)
  const cover = STAGES.map((): number[] => new Array<number>(n + 1).fill(0))
  for (const p of mine) {
    const a = Math.max(0, Math.round((p.start - start) / GRAIN))
    const b = Math.min(n, Math.round((p.end - start) / GRAIN))
    if (b <= a) continue
    const c = cover[p.stage]
    c[a] += 1
    c[b] -= 1
  }
  const depth = STAGES.map((): number => 0)
  const total = STAGES.map((): number => 0)
  const bands: Band[] = []
  let was = -1
  let from = 0
  for (let k = 0; k <= n; k++) {
    let is = -1
    for (let s = 0; s < STAGES.length; s++) {
      depth[s] += cover[s][k]
      if (k < n && depth[s] > 0) is = s
    }
    if (is >= 0) total[is] += GRAIN / MIN
    if (is !== was) {
      if (was >= 0) bands.push({ start: isoOf(start + from * GRAIN), end: isoOf(Math.min(end, start + k * GRAIN)), name: STAGES[was] })
      was = is
      from = k
    }
  }
  const minutes = total[0] + total[1] + total[2]
  const stats: Stat[] = [{ label: "Asleep", value: hoursMinutes(minutes) }]
  if (total[2]) stats.push({ label: "Deep", value: hoursMinutes(total[2]) })
  if (total[1]) stats.push({ label: "REM", value: hoursMinutes(total[1]) })
  if (total[AWAKE]) stats.push({ label: "Awake", value: hoursMinutes(total[AWAKE]) })
  const hr = average(f.heart, start, end)
  if (hr) stats.push({ label: "Avg HR", value: `${Math.round(hr)} bpm` })
  const oxygen = average(f.oxygen, start, end)
  if (oxygen) stats.push({ label: "Avg SpO2", value: `${Math.round(oxygen)}%` })
  const began = zoned(new Date(start)).min / 60
  const series = evenly(f.heart.t, f.heart.v, start, end, 5 * MIN, 120)
  return traceOf({
    id: "sleep",
    layer: "sleep",
    start: isoOf(start),
    end: isoOf(end),
    title: minutes < 180 && began >= 10 && began < 20 ? "Nap" : "Sleep",
    detail: shortSource(source),
    stats,
    series,
    seriesName: series.length ? "Heart rate, bpm" : "",
    bands,
  })
}

function workoutTraces(f: Found, since: string, units: Units, route: (name: string) => string): Trace[] {
  // Another app often copies the watch's workout into Health: of two at the same time, the fuller one stays.
  const worth = (w: Workout): number => (w.route ? 4 : 0) + (w.hr ? 2 : 0) + (w.meters ? 1 : 0)
  const list: Workout[] = []
  for (const w of f.workouts.slice().sort((a, b) => a.start - b.start)) {
    const last = list[list.length - 1]
    const both = last ? Math.min(last.end, w.end) - w.start : 0
    if (last && last.sport === w.sport && both > 0.7 * Math.min(last.end - last.start, w.end - w.start)) {
      if (worth(w) > worth(last)) list[list.length - 1] = w
    } else list.push(w)
  }
  const out: Trace[] = []
  for (const w of list) {
    if (dayOf(w.end) < since) continue
    let path: number[] = []
    let climb = w.climb
    if (w.route) {
      // A route that can't be read only loses the picture of it, not the workout.
      try {
        const points = parseTrack(route(w.route), w.route).flatMap((t) => t.points)
        path = shapeOf(points)
        climb = climb || climbed(points)
      } catch {
        path = []
      }
    }
    const series = evenly(f.heart.t, f.heart.v, w.start, w.end, 15000, 120)
    out.push(
      traceOf({
        id: `applehealth:workout:${isoOf(w.start)}`,
        layer: "workout",
        start: isoOf(w.start),
        end: isoOf(w.end),
        title: workoutTitle(w.sport, w.start),
        detail: w.indoor ? "Indoor" : shortSource(w.source),
        stats: workoutStats({ sport: w.sport, meters: w.meters, seconds: w.seconds, climb, hr: w.hr || average(f.heart, w.start, w.end), kcal: w.kcal }, units),
        series,
        seriesName: series.length ? "Heart rate, bpm" : "",
        path,
      }),
    )
  }
  return out
}

// ---------- the export file ----------
const ROUTE_NAME = /^[\w.\- ]+\.gpx$/i
const MAX_ROUTE = 64 * 1024 * 1024
/** Everything in an export from `since` (a local day) on. `path` is the zip, the xml, or the unzipped folder. */
export function readHealth(path: string, since: string, units: Units, now: number, run: Runner): Trace[] {
  const what = basename(path)
  if (!existsSync(path)) throw unreadable(what, "no such file")
  if (statSync(path).isDirectory()) {
    const xml = biggestXml(path)
    if (!xml) throw unreadable(what, "has no export.xml in it")
    return fromXml(xml, what, since, units, now)
  }
  if (!isZip(path)) return fromXml(path, what, since, units, now)
  // The zip holds one big XML file under a name that depends on the phone's language. unzip writes
  // it to a private temporary folder without the zip's own folders (-j), so nothing lands elsewhere.
  const tmp = mkdtempSync(join(tmpdir(), "usman-health-"))
  try {
    try {
      // -P "" answers a password question that would otherwise wait for someone to type.
      run("unzip", ["-o", "-qq", "-j", "-P", "", path, "*.xml", "-x", "*_cda.xml", "-d", tmp], "", 15 * MIN)
    } catch (err) {
      if (isMissing(err)) throw unreadable(what, "can't be opened without the unzip program: unzip it yourself and import export.xml")
      // unzip also fails for small oddities it got past: what counts is whether the file came out.
    }
    const xml = biggestXml(tmp)
    if (!xml) throw unreadable(what, "has no export.xml in it, or the zip is damaged")
    const f = readExport(xml, what, since, now)
    return allTraces(f, since, units, (name) => (ROUTE_NAME.test(name) ? run("unzip", ["-p", "-P", "", path, `*workout-routes/${name}`], "", MIN) : ""))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
function fromXml(xml: string, what: string, since: string, units: Units, now: number): Trace[] {
  const f = readExport(xml, what, since, now)
  return allTraces(f, since, units, (name) => {
    const file = join(dirname(xml), "workout-routes", name)
    return ROUTE_NAME.test(name) && existsSync(file) && statSync(file).size <= MAX_ROUTE ? readFileSync(file, "utf8") : ""
  })
}
const allTraces = (f: Found, since: string, units: Units, route: (name: string) => string): Trace[] => dayTraces(f, since).concat(sleepTraces(f, since), workoutTraces(f, since, units, route))
/** The biggest plain XML file in a folder; the other one (export_cda.xml) is a medical format usman doesn't read. */
function biggestXml(dir: string): string {
  let best = ""
  let size = 0
  for (const name of readdirSync(dir)) {
    if (!/\.xml$/i.test(name) || /_cda\.xml$/i.test(name)) continue
    const st = lstatSync(join(dir, name))
    if (st.isFile() && st.size > size) {
      best = join(dir, name)
      size = st.size
    }
  }
  return best
}
function isZip(path: string): boolean {
  const b = Buffer.alloc(4)
  const fd = openSync(path, "r")
  const n = readSync(fd, b, 0, 4, 0)
  closeSync(fd)
  return n === 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4
}
