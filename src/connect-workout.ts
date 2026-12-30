// Runs, rides and walks from GPX and TCX files, and from the routes in an Apple Health export.
// Only a route's shape is kept (0 to 1, no place), never where it was.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { basename } from "node:path"
import { attr, climbText, clockTime, distanceText, evenly, isoOf, line, paceText, plain, speedText, thousands, type Units, unreadable } from "./connect-common.ts"
import { type Stat, type Trace, traceOf } from "./traces.ts"
import { zoned } from "./model.ts"

/** One recorded point. NaN is "not recorded". `gap` starts a new piece: nothing is measured across it. */
export interface Point {
  t: number
  lat: number
  lon: number
  ele: number
  hr: number
  /** Meters since the start, as the device counted them (TCX). */
  dist: number
  gap: boolean
}
export interface Track {
  name: string
  sport: string
  points: Point[]
  /** Totals the file itself gives (TCX laps); 0 when it doesn't. */
  meters: number
  seconds: number
  kcal: number
}
/** What a workout card shows; 0 or "" leaves a figure out. */
export interface WorkoutFacts {
  sport: string
  meters: number
  seconds: number
  climb: number
  hr: number
  kcal: number
}

// ---------- reading ----------
const newPoint = (gap: boolean, lat: number, lon: number): Point => ({ t: NaN, lat, lon, ele: NaN, hr: NaN, dist: NaN, gap })
const num = (s: string): number => (s.trim() === "" ? NaN : Number(s))

/** Reads a GPX or TCX file's text. One pass over the tags, whatever is in it. */
export function parseTrack(xml: string, what: string): Track[] {
  const out: Track[] = []
  let track: Track | null = null
  let p: Point | null = null
  let gap = true
  let inHr = false
  let tcx = false
  let known = false
  let i = xml.indexOf("<")
  while (i >= 0) {
    const next = xml.indexOf("<", i + 1)
    const end = next < 0 ? xml.length : next
    const close = xml.indexOf(">", i)
    if (close < 0) break
    const closing = xml.charCodeAt(i + 1) === 47
    let e = closing ? i + 2 : i + 1
    const from = e
    while (e < end) {
      const c = xml.charCodeAt(e)
      if (c === 32 || c === 62 || c === 47 || c === 10 || c === 13 || c === 9) break
      e++
    }
    // The name without its namespace: gpxtpx:hr is hr.
    let name = xml.slice(from, e)
    const colon = name.indexOf(":")
    if (colon >= 0) name = name.slice(colon + 1)
    const text = closing || close >= end ? "" : xml.slice(close + 1, end)
    if (closing) {
      if (name === "trkpt" || name === "Trackpoint") {
        if (track && p) track.points.push(p)
        p = null
      } else if (name === "HeartRateBpm") inHr = false
    } else if (name === "gpx" || name === "TrainingCenterDatabase") {
      known = true
      tcx = name !== "gpx"
    } else if (name === "trk" || name === "Activity") {
      track = { name: "", sport: name === "Activity" ? attr(xml.slice(i, end), "Sport") : "", points: [], meters: 0, seconds: 0, kcal: 0 }
      out.push(track)
      gap = true
    } else if (name === "trkseg" || name === "Track") gap = true
    else if (name === "trkpt" || name === "Trackpoint") {
      const tag = xml.slice(i, end)
      p = newPoint(gap, name === "trkpt" ? num(attr(tag, "lat")) : NaN, name === "trkpt" ? num(attr(tag, "lon")) : NaN)
      gap = false
      if (xml.charCodeAt(close - 1) === 47) {
        if (track) track.points.push(p)
        p = null
      }
    } else if (p) {
      if (name === "time" || name === "Time") p.t = Date.parse(text.trim())
      else if (name === "ele" || name === "AltitudeMeters") p.ele = num(text)
      else if (name === "hr") p.hr = num(text)
      else if (name === "HeartRateBpm") inHr = true
      else if (name === "Value" && inHr) p.hr = num(text)
      else if (name === "LatitudeDegrees") p.lat = num(text)
      else if (name === "LongitudeDegrees") p.lon = num(text)
      else if (name === "DistanceMeters") p.dist = num(text)
    } else if (track) {
      if (!tcx && name === "name" && !track.name) track.name = line(plain(text), 80)
      else if (!tcx && name === "type" && !track.sport) track.sport = line(plain(text), 40)
      else if (tcx && name === "TotalTimeSeconds") track.seconds += num(text) || 0
      else if (tcx && name === "DistanceMeters") track.meters += num(text) || 0
      else if (tcx && name === "Calories") track.kcal += num(text) || 0
    }
    i = next
  }
  if (!known) throw unreadable(what, "isn't a GPX or TCX file")
  return out
}

// ---------- measuring ----------
const RAD = Math.PI / 180
const placed = (p: Point): boolean => Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
function metersBetween(a: Point, b: Point): number {
  const dLat = (b.lat - a.lat) * RAD
  const dLon = (b.lon - a.lon) * RAD
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)))
}
/** Distance, and the time spent moving faster than half a meter a second. */
export function measure(points: Point[]): { meters: number; moving: number } {
  let meters = 0
  let moving = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    if (b.gap) continue
    // The device's own count is better than adding up jittery positions.
    const d = b.dist >= a.dist ? b.dist - a.dist : placed(a) && placed(b) ? metersBetween(a, b) : 0
    const dt = (b.t - a.t) / 1000
    meters += d
    if (dt > 0 && d / dt >= 0.5) moving += dt
  }
  return { meters, moving }
}
/** Meters climbed. Heights are averaged over five points and small wobbles (under 2 m) ignored: raw GPS heights climb while you stand still. */
export function climbed(points: Point[]): number {
  const e = points.filter((p) => Number.isFinite(p.ele)).map((p): number => p.ele)
  if (e.length < 2) return 0
  let up = 0
  let low = NaN
  for (let i = 0; i < e.length; i++) {
    let sum = 0
    let n = 0
    for (let k = Math.max(0, i - 2); k <= Math.min(e.length - 1, i + 2); k++) {
      sum += e[k]
      n++
    }
    const h = sum / n
    if (Number.isNaN(low) || h < low) low = h
    else if (h - low >= 2) {
      up += h - low
      low = h
    }
  }
  return up
}

const MOST_POINTS = 120
/** The route's shape: x,y,x,y… from 0 to 1, y down, centered, at most 120 points. */
export function shapeOf(points: Point[]): number[] {
  const at = points.filter(placed)
  if (at.length < 2) return []
  // Thinned evenly first, so the simplifying below has a bounded amount to do.
  const step = Math.max(1, Math.ceil(at.length / 1500))
  const few = at.filter((_p, i) => i % step === 0 || i === at.length - 1)
  const k = Math.cos((few.reduce((a, p) => a + p.lat, 0) / few.length) * RAD)
  const lon0 = few[0].lon
  // Across the 180° line a longitude jumps by 360; measured from the first point it doesn't.
  const xs = few.map((p): number => (((p.lon - lon0 + 540) % 360) - 180) * k)
  const ys = few.map((p): number => -p.lat)
  let x0 = xs[0]
  let x1 = xs[0]
  let y0 = ys[0]
  let y1 = ys[0]
  for (let i = 1; i < xs.length; i++) {
    x0 = Math.min(x0, xs[i])
    x1 = Math.max(x1, xs[i])
    y0 = Math.min(y0, ys[i])
    y1 = Math.max(y1, ys[i])
  }
  const size = Math.max(x1 - x0, y1 - y0)
  // Under about ten meters it's standing still, not a route.
  if (!(size > 0.0001)) return []
  const nx = xs.map((x): number => (x - x0 + (size - (x1 - x0)) / 2) / size)
  const ny = ys.map((y): number => (y - y0 + (size - (y1 - y0)) / 2) / size)
  let slack = 0.002
  let keep = simplify(nx, ny, slack)
  while (keep.length > MOST_POINTS) {
    slack *= 1.5
    keep = simplify(nx, ny, slack)
  }
  const out: number[] = []
  for (const i of keep) out.push(Math.round(nx[i] * 1000) / 1000, Math.round(ny[i] * 1000) / 1000)
  return out
}
/** The points to keep so the line stays within `slack` of the original (Douglas and Peucker's way), with its own stack. */
function simplify(x: number[], y: number[], slack: number): number[] {
  const keep = new Array<boolean>(x.length).fill(false)
  keep[0] = true
  keep[x.length - 1] = true
  const stack: number[] = [0, x.length - 1]
  while (stack.length) {
    const b = stack.pop()!
    const a = stack.pop()!
    const dx = x[b] - x[a]
    const dy = y[b] - y[a]
    const len = dx * dx + dy * dy
    let far = slack
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const u = len > 0 ? Math.max(0, Math.min(1, ((x[i] - x[a]) * dx + (y[i] - y[a]) * dy) / len)) : 0
      const d = Math.hypot(x[i] - x[a] - u * dx, y[i] - y[a] - u * dy)
      if (d > far) {
        far = d
        at = i
      }
    }
    if (at > 0) {
      keep[at] = true
      stack.push(a, at, at, b)
    }
  }
  const out: number[] = []
  for (let i = 0; i < keep.length; i++) if (keep[i]) out.push(i)
  return out
}

// ---------- words ----------
/** "Run", "Ride"… from whatever a file calls it; the file's own word otherwise. */
export function sportName(raw: string): string {
  const s = raw.toLowerCase()
  if (/run|jog/.test(s) || s === "9") return "Run"
  if (/cycl|bik|ride/.test(s) || s === "1") return "Ride"
  if (/walk/.test(s)) return "Walk"
  if (/hik/.test(s)) return "Hike"
  if (/swim/.test(s)) return "Swim"
  if (!s || s === "other" || /^\d+$/.test(s)) return "Workout"
  // TraditionalStrengthTraining, trail_skiing: into words.
  const words = line(raw.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "), 40).toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
/** "Evening run"; a sport that isn't a run, ride, walk, hike or swim is just its name. */
export function workoutTitle(sport: string, startMs: number): string {
  if (!["Run", "Ride", "Walk", "Hike", "Swim"].includes(sport)) return sport
  const h = zoned(new Date(startMs)).min / 60
  const part = h < 4 ? "Night" : h < 11 ? "Morning" : h < 14 ? "Lunch" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night"
  return `${part} ${sport.toLowerCase()}`
}
export function workoutStats(f: WorkoutFacts, units: Units): Stat[] {
  const out: Stat[] = []
  if (f.meters >= 10) out.push({ label: "Distance", value: distanceText(f.meters, units) })
  if (f.seconds > 0) out.push({ label: "Time", value: clockTime(f.seconds) })
  if (f.meters >= 10 && f.seconds > 0) {
    // On foot people think in pace, on wheels in speed. An unnamed sport goes by how fast it was.
    const foot = ["Run", "Walk", "Hike"].includes(f.sport) || (f.sport === "Workout" && f.meters / f.seconds < 5.5)
    if (f.sport === "Swim") out.push({ label: "Pace", value: `${clockTime(f.seconds / (f.meters / 100))} /100 m` })
    else if (foot) out.push({ label: "Pace", value: paceText(f.meters, f.seconds, units) })
    else out.push({ label: "Speed", value: speedText(f.meters, f.seconds, units) })
  }
  if (f.climb >= 1) out.push({ label: "Elevation", value: climbText(f.climb, units) })
  if (f.hr > 0) out.push({ label: "Avg HR", value: `${Math.round(f.hr)} bpm` })
  if (f.kcal >= 1) out.push({ label: "Energy", value: `${thousands(f.kcal)} kcal` })
  return out
}

// ---------- files ----------
const MAX_FILE = 64 * 1024 * 1024
/** A workout file's traces, one for each activity in it. */
export function readWorkoutFile(path: string, units: Units): Trace[] {
  const what = basename(path)
  let size = 0
  try {
    const st = statSync(path)
    if (!st.isFile()) throw unreadable(what, "isn't a file")
    size = st.size
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") throw unreadable(what, "no such file")
    throw err
  }
  if (size > MAX_FILE) throw unreadable(what, "is over 64 MB, too big for a workout")
  if (startsWithZip(path)) throw unreadable(what, "is compressed: unzip it first")
  return trackTraces(parseTrack(readFileSync(path, "utf8"), what), what, units)
}
function startsWithZip(path: string): boolean {
  const b = Buffer.alloc(2)
  const fd = openSync(path, "r")
  const n = readSync(fd, b, 0, 2, 0)
  closeSync(fd)
  return n === 2 && ((b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0x1f && b[1] === 0x8b))
}
export function trackTraces(tracks: Track[], what: string, units: Units): Trace[] {
  const out: Trace[] = []
  for (const track of tracks) {
    const pts = track.points.filter((p) => Number.isFinite(p.t))
    // Points out of order (two devices merged) would count time backwards.
    pts.sort((a, b) => a.t - b.t)
    if (pts.length < 2 || pts[pts.length - 1].t <= pts[0].t) continue
    const start = pts[0].t
    const end = pts[pts.length - 1].t
    if (end - start > 7 * 86400000) throw unreadable(what, "covers more than a week: its times look wrong")
    const m = measure(pts)
    const sport = sportName(track.sport)
    const beats = pts.filter((p) => p.hr > 20 && p.hr < 260)
    const t = beats.map((p): number => p.t)
    const v = beats.map((p): number => p.hr)
    const series = evenly(t, v, start, end, 15000, 120)
    const facts: WorkoutFacts = {
      sport,
      meters: m.meters || track.meters,
      seconds: m.moving || track.seconds || (end - start) / 1000,
      climb: climbed(pts),
      hr: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0,
      kcal: track.kcal,
    }
    out.push(
      traceOf({
        id: `workout:${isoOf(start)}`,
        layer: "workout",
        start: isoOf(start),
        end: isoOf(end),
        title: track.name || workoutTitle(sport, start),
        detail: track.name && sport !== "Workout" ? sport : "",
        stats: workoutStats(facts, units),
        series,
        seriesName: series.length ? "Heart rate, bpm" : "",
        path: shapeOf(pts),
      }),
    )
  }
  if (!out.length) throw unreadable(what, "has no recorded points with times (a planned route can't go on a day)")
  return out
}
