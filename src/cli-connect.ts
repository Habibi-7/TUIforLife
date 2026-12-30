// usman connect, import, sync-layers and photo: what fills the layers behind a day. Every connector
// is optional, only reads its source, and keeps what it brings in the data folder on this computer.
import { platform } from "node:os"
import { resolve } from "node:path"
import { type Args, type Command, day, flag, type Io, UsageError } from "./args.ts"
import { type Ai, type Config, configOf, configSources, readConfig, writeConfig } from "./config.ts"
import { type Runner, mark, readMarks, runProgram, wallToMs } from "./connect-common.ts"
import { readHealth } from "./connect-health.ts"
import { fetchPlays, unheard } from "./connect-music.ts"
import { addPhoto, droppedPaths, findPhotos, removePhoto } from "./connect-photo.ts"
import { readWorkoutFile } from "./connect-workout.ts"
import { addDays, hm, type Wall } from "./model.ts"
import { DataError, isDate } from "./store.ts"
import { addTraces, minutesOn, readTraces, type Trace } from "./traces.ts"

/** What runs other programs; tests put a stand-in here. */
let run: Runner = runProgram
export function setRunner(r: Runner | null): void {
  run = r ?? runProgram
}

const stamp = (w: Wall): string => `${w.ymd} ${hm(w.min)}`
const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : one + "s"}`
/** A path as typed: the shell already undid quotes and spaces, but not a file:// link. */
const fileOf = (p: string): string => (p.startsWith("file://") ? droppedPaths(p)[0] ?? p : resolve(p))
const nowMs = (w: Wall): number => wallToMs(w.ymd, w.min, w.sec)

interface Line {
  name: string
  on: boolean
  /** When it last brought something in, or null. */
  last: string | null
  note: string
}
/** Every connector: on or off, and how to turn it on. */
export function connectors(dir: string, c: Config, can: (cmd: string) => boolean): Line[] {
  const last = readMarks(dir)
  const when = (name: string): string | null => last[name] ?? null
  const cals = configSources(c).length
  const photos = findPhotos(dir).length
  const claude = c.ai.bin ?? "claude"
  const hasAi = can(claude)
  const aw = can("aw-qt") || can("/Applications/ActivityWatch.app")
  return [
    { name: "calendars", on: cals > 0, last: null, note: cals ? "usman calendar lists them" : "usman calendar add NAME --ics URL" },
    { name: "activitywatch", on: aw, last: null, note: aw ? "read while it runs" : "install and open ActivityWatch; usman finds it by itself" },
    { name: "health", on: when("health") !== null, last: when("health"), note: "usman import health export.zip" },
    { name: "workouts", on: when("workouts") !== null, last: when("workouts"), note: "usman import workout FILE.gpx" },
    { name: "lastfm", on: c.lastfm !== undefined, last: when("lastfm"), note: c.lastfm ? "usman sync-layers brings in a day's songs" : "usman connect lastfm USER --key -" },
    { name: "playing", on: c.playing, last: null, note: c.playing ? "songs in Music and Spotify, while the dashboard is open" : "usman connect playing on" },
    { name: "photos", on: photos > 0, last: when("photos"), note: photos ? plural(photos, "photo") : "usman photo add FILE" },
    { name: "ai", on: c.ai.on && hasAi, last: null, note: !c.ai.on ? "usman connect ai on" : hasAi ? `asks through ${claude}` : `${claude} not found: install it, or usman config set ai.bin PATH` },
  ]
}
const LABELS: Record<string, string> = { calendars: "Calendars", activitywatch: "ActivityWatch", health: "Apple Health", workouts: "Workout files", lastfm: "Last.fm", playing: "Now playing", photos: "Photos", ai: "AI" }
function listing(io: Io): { data: Record<string, unknown>; text: string } {
  const list = connectors(io.dataDir, readConfig(io.dataDir), (cmd) => (io.hasCommand ? io.hasCommand(cmd) : false))
  const text = list.map((l) => `${l.name.padEnd(14)} ${LABELS[l.name].padEnd(14)} ${l.on ? "on " : "off"}  ${l.last ? `last ${l.last}  ` : ""}${l.note}`).join("\n")
  return { data: { connectors: list }, text }
}

const NAMES: Record<string, string> = { workout: "workouts", calendar: "calendars", photo: "photos", "last.fm": "lastfm", aw: "activitywatch" }
const USAGE = "usman connect [lastfm USER --key KEY|- | playing on|off | ai on|off | NAME off]"
/** Turns a connector on or off, or lists them. */
function connect(a: Args, io: Io): { data: Record<string, unknown>; text: string } {
  if (!a.pos.length) return listing(io)
  const typed = a.pos[0].toLowerCase()
  const name = NAMES[typed] ?? typed
  const to = a.pos[1]
  if (!LABELS[name]) throw new UsageError(`no connector called "${a.pos[0]}" (${Object.keys(LABELS).join(", ")})`)
  const c = readConfig(io.dataDir)
  const done = (text: string): { data: Record<string, unknown>; text: string } => ({ data: { connectors: listing(io).data.connectors }, text })
  if (name === "lastfm") {
    if (to === "off" && flag(a, "key") === undefined) {
      writeConfig(io.dataDir, configOf(c, { lastfm: undefined }))
      return done("Last.fm is off and its key is deleted. Songs already saved stay.")
    }
    const key = flag(a, "key")
    if (!to || key === undefined) throw new UsageError("usage: usman connect lastfm USER --key -   (- reads the key from standard input, so it stays out of shell history)")
    const secret = key === "-" ? io.stdin().trim() : key.trim()
    writeConfig(io.dataDir, configOf(c, { lastfm: { user: to, key: secret } }))
    return done("Last.fm is on. Bring in today's songs: usman sync-layers")
  }
  if (name === "playing" || name === "ai") {
    if (to !== "on" && to !== "off") throw new UsageError(`usage: usman connect ${name} on|off`)
    const on = to === "on"
    if (name === "ai") {
      const ai: Ai = { on, bin: c.ai.bin, model: c.ai.model }
      writeConfig(io.dataDir, configOf(c, { ai }))
      return done(`Asking the AI is ${to}. Restart the dashboard to see it.`)
    }
    if (on && platform() !== "darwin") throw new UsageError("now playing asks the Mac's Music and Spotify apps, so it only works on a Mac")
    writeConfig(io.dataDir, configOf(c, { playing: on }))
    return done(on ? "Now playing is on. Restart the dashboard; macOS will ask once whether your terminal may talk to Music or Spotify." : "Now playing is off. Songs already saved stay.")
  }
  if (to !== undefined && to !== "off") throw new UsageError(`usage: ${USAGE}`)
  if (name === "calendars") throw new UsageError(to === "off" ? "calendars go one by one: usman calendar rm NAME" : "add one: usman calendar add NAME --ics URL")
  if (name === "activitywatch") throw new UsageError(to === "off" ? "quit ActivityWatch: usman only reads it while it runs" : "install and open ActivityWatch: usman finds it by itself")
  if (to === undefined) {
    const l = connectors(io.dataDir, c, () => false).find((x) => x.name === name)
    return { data: { connector: l ?? null }, text: `${LABELS[name]} is ${l?.on ? "on" : "off"}${l?.last ? `, last ${l.last}` : ""}. ${l?.note ?? ""}` }
  }
  if (name === "photos") throw new UsageError("photos only come in when you add one. Take one out: usman photo rm NAME")
  mark(io.dataDir, name, "")
  return done(`${LABELS[name]} is off. It only ever ran when you imported something; what's already saved stays.`)
}

/** What an import brought, in words: "3 nights, 2 workouts". */
function summary(list: Trace[], days: string[]): string {
  const n = (l: string): number => list.filter((t) => t.layer === l).length
  const parts = [
    n("health") ? `${plural(n("health"), "day")} of heart rate or steps` : "",
    n("sleep") ? plural(n("sleep"), "sleep") : "",
    n("workout") ? plural(n("workout"), "workout") : "",
    n("music") ? plural(n("music"), "song") : "",
  ].filter(Boolean)
  const span = days.length ? (days.length === 1 ? ` on ${days[0]}` : ` from ${days[0]} to ${days[days.length - 1]}`) : ""
  return parts.join(", ") + span
}

export const CONNECT_COMMANDS: Record<string, Command> = {
  connect: {
    usage: USAGE,
    summary: "What fills the layers behind a day (calendars, ActivityWatch, Apple Health, workout files, Last.fm, now playing, photos, AI): on or off, and how to turn each on. Everything is optional and only reads its source.",
    run: connect,
  },
  "import health": {
    usage: "usman import health PATH [--since DATE]",
    summary: "Read an iPhone Health export (export.zip, its export.xml, or the unzipped folder): heart rate, steps, sleep and workouts, for the last 60 days unless --since says otherwise. Importing again replaces what it brought before.",
    run: (a, io) => {
      if (a.pos.length !== 1) throw new UsageError("usage: usman import health PATH [--since DATE]   (Health app → your picture → Export All Health Data)")
      const now = io.clock()
      const since = flag(a, "since") === undefined ? addDays(now.ymd, -60) : day(flag(a, "since"), now)
      const list = readHealth(fileOf(a.pos[0]), since, readConfig(io.dataDir).units, nowMs(now), run)
      const days = addTraces(io.dataDir, list)
      mark(io.dataDir, "health", stamp(now))
      return { data: { traces: list.length, days, since }, text: list.length ? `Imported ${summary(list, days)}.` : `Nothing in it since ${since}. Go further back with --since DATE.` }
    },
  },
  "import workout": {
    usage: "usman import workout FILE...",
    summary: "Read runs, rides and walks from GPX or TCX files (what Strava, Garmin and others export): distance, moving time, pace, climb, heart rate and the route's shape. Where it was is never saved.",
    run: (a, io) => {
      if (!a.pos.length) throw new UsageError("usage: usman import workout FILE...   (.gpx or .tcx)")
      const units = readConfig(io.dataDir).units
      // All are read before any is saved: one bad file leaves nothing half done.
      const list = a.pos.flatMap((f) => readWorkoutFile(fileOf(f), units))
      const days = addTraces(io.dataDir, list)
      mark(io.dataDir, "workouts", stamp(io.clock()))
      const text = list.map((t) => `${t.title}  ${t.stats.map((s) => s.value).join("  ")}`).join("\n")
      return { data: { traces: list.map((t) => ({ id: t.id, title: t.title, stats: t.stats })), days }, text: `Imported ${summary(list, days)}.\n${text}` }
    },
  },
  "sync-layers": {
    usage: "usman sync-layers [DATE]",
    summary: "Bring in a day's songs from Last.fm (default today). Read-only; run it again any time.",
    run: (a, io) => {
      const now = io.clock()
      const ymd = day(a.pos[0], now)
      const c = readConfig(io.dataDir)
      if (!c.lastfm) throw new UsageError("nothing to sync: connect Last.fm first (usman connect lastfm USER --key -)")
      const list = unheard(fetchPlays(c.lastfm, ymd, run), readTraces(io.dataDir, ymd))
      const days = addTraces(io.dataDir, list)
      mark(io.dataDir, "lastfm", stamp(now))
      return { data: { date: ymd, songs: list.length, days }, text: list.length ? `${plural(list.length, "song")} on ${ymd}.` : `Last.fm has no songs on ${ymd}.` }
    },
  },
  photo: {
    usage: "usman photo [DATE]",
    summary: "The photos on a day, or all of them.",
    run: (a, io) => {
      const only = a.pos[0] === undefined ? "" : day(a.pos[0], io.clock())
      const list = findPhotos(io.dataDir).filter((p) => !only || p.day === only)
      const text = list.map((p) => `${p.day}  ${p.trace.photo.replace(/\.ppm$/, "")}  ${p.trace.title}`).join("\n")
      return { data: { photos: list.map((p) => ({ day: p.day, id: p.trace.id, title: p.trace.title, photo: p.trace.photo })) }, text: text || "No photos. Add one: usman photo add FILE" }
    },
  },
  "photo add": {
    usage: 'usman photo add FILE [--at "YYYY-MM-DD HH:MM"] [--title TEXT]',
    summary: "Put a photo on the day and time it was taken (from the photo itself, else the file's date; --at overrides). usman keeps its own copy, without the place it was taken. Your file isn't changed.",
    run: (a, io) => {
      if (!a.pos.length) throw new UsageError('usage: usman photo add FILE [--at "YYYY-MM-DD HH:MM"] [--title TEXT]')
      const { trace, day: ymd } = addPhoto(io.dataDir, fileOf(a.pos[0]), { at: flag(a, "at"), title: flag(a, "title"), run })
      const now = io.clock()
      mark(io.dataDir, "photos", stamp(now))
      return { data: { day: ymd, trace }, text: `Added "${trace.title}" on ${ymd} at ${hm(minutesOn(ymd, trace.start))}.` }
    },
  },
  "photo rm": {
    usage: "usman photo rm NAME|TITLE [DATE]",
    summary: "Take a photo off its day and delete usman's copy of it. Your own file isn't touched. usman photo lists the names.",
    run: (a, io) => {
      if (!a.pos.length) throw new UsageError("usage: usman photo rm NAME|TITLE [DATE]   (usman photo lists them)")
      const only = a.pos[1] !== undefined && isDate(a.pos[1]) ? a.pos[1] : ""
      const hits = findPhotos(io.dataDir, a.pos[0]).filter((p) => !only || p.day === only)
      if (!hits.length) throw new DataError("photo", `no photo called "${a.pos[0]}" (usman photo lists them)`)
      if (hits.length > 1) throw new DataError("photo", `${hits.length} photos match "${a.pos[0]}"; use a name: ${hits.map((p) => p.trace.photo.replace(/\.ppm$/, "")).join(", ")}`)
      removePhoto(io.dataDir, hits[0].day, hits[0].trace)
      return { data: { day: hits[0].day, id: hits[0].trace.id }, text: `Removed "${hits[0].trace.title}" from ${hits[0].day}.` }
    },
  },
}
