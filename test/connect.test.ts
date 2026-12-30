// The connectors, on made-up exports built here: nothing is fetched, no app is asked, and the
// photo tools are stand-ins.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, test } from "node:test"
import { crc32, deflateSync } from "node:zlib"
import { createTestApp } from "tui"
import { must, quiet, TEST_CONFIG } from "./setup.ts"
import type { Io } from "../src/args.ts"
import { runCli } from "../src/cli.ts"
import { setRunner } from "../src/cli-connect.ts"
import { checkConfig, configPath, readConfig } from "../src/config.ts"
import { evenly, type Runner, wallToMs } from "../src/connect-common.ts"
import { healthTime } from "../src/connect-health.ts"
import { setPrivate } from "../src/aw.ts"
import { followPlaying, heard, nowPlaying, type Song, songOf } from "../src/connect-music.ts"
import { addPhoto, droppedPaths, droppedPhotos, readBmp, readExif, sweepPhotos, upright, withoutPlace } from "../src/connect-photo.ts"
import { parseTrack, shapeOf } from "../src/connect-workout.ts"
import { by } from "../src/log.ts"
import { makeClock } from "../src/model.ts"
import { loadPpm } from "../src/pixels.ts"
import { newPlan, planOf, readPlan, writePlan } from "../src/store.ts"
import { readTraces, type Trace } from "../src/traces.ts"
import { createUsman } from "../src/view.ts"
import { moveBlock } from "../src/week-move.ts"

const DAY = "2026-12-09"
const KEY = "0123456789abcdef0123456789abcdef"
const fresh = (): string => mkdtempSync(join(tmpdir(), "usman-connect-"))
function run(dataDir: string, line: string[], more: Partial<Io> = {}) {
  let out = ""
  const code = runCli([...line, "--json"], { dataDir, clock: makeClock(`${DAY}T13:30`), out: (s) => (out += s), err: () => {}, stdin: () => "", ...more })
  return { code, json: JSON.parse(out), out }
}
const stat = (t: Trace, label: string): string | undefined => t.stats.find((s) => s.label === label)?.value
const byId = (list: Trace[], id: string): Trace => must(list.find((t) => t.id.startsWith(id)), id)
afterEach(() => setRunner(null))

// ---------- Apple Health ----------
const record = (type: string, start: string, end: string, value: string, source = "Sam’s Apple Watch") => ` <Record type="${type}" sourceName="${source}" unit="x" creationDate="${end} -0500" startDate="${start} -0500" endDate="${end} -0500" value="${value}"/>\n`
const hr = (time: string, v: number) => record("HKQuantityTypeIdentifierHeartRate", `${DAY} ${time}`, `${DAY} ${time}`, String(v))
const steps = (a: string, b: string, n: number, source: string) => record("HKQuantityTypeIdentifierStepCount", `${DAY} ${a}`, `${DAY} ${b}`, String(n), source)
const sleep = (a: string, b: string, stage: string, source?: string) => record("HKCategoryTypeIdentifierSleepAnalysis", a, b, `HKCategoryValueSleepAnalysis${stage}`, source)
const health = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [\n<!ELEMENT HealthData (Record|Workout)*>\n]>\n<HealthData locale="en_US">\n <ExportDate value="${DAY} 13:00:00 -0500"/>\n${body}</HealthData>\n`
const RUN = ` <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="27.0666" durationUnit="min" sourceName="Sam’s Apple Watch" startDate="${DAY} 12:06:00 -0500" endDate="${DAY} 12:33:04 -0500">
  <MetadataEntry key="HKElevationAscended" value="3800 cm"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="5.02" unit="km"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" sum="1500" unit="kJ"/>
  <WorkoutActivity uuid="a"><WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" sum="99" unit="km"/></WorkoutActivity>
  <WorkoutRoute sourceName="x"><FileReference path="/workout-routes/route_1.gpx"/></WorkoutRoute>
 </Workout>
`
const COPY = ` <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="27" durationUnit="min" sourceName="Another App" startDate="${DAY} 12:06:30 -0500" endDate="${DAY} 12:33:00 -0500"/>\n`
const point = (i: number, more = "") => `<trkpt lat="${(40 + Math.sin(i / 10) / 100).toFixed(6)}" lon="${(-70 + Math.cos(i / 10) / 100).toFixed(6)}"><ele>${10 + i}</ele><time>${new Date(Date.parse("2026-12-09T17:06:00Z") + i * 20000).toISOString()}</time>${more}</trkpt>`
const gpx = (points: string, head = "<name>River loop</name><type>running</type>") => `<?xml version="1.0"?><gpx version="1.1"><metadata><name>nope</name></metadata><trk>${head}<trkseg>${points}</trkseg></trk></gpx>`
const LOOP = gpx(Array.from({ length: 63 }, (_, i) => point(i, `<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${140 + (i % 10)}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>`)).join(""))

function healthFile(body: string): string {
  const d = join(fresh(), "apple_health_export")
  mkdirSync(join(d, "workout-routes"), { recursive: true })
  writeFileSync(join(d, "workout-routes", "route_1.gpx"), LOOP)
  writeFileSync(join(d, "export.xml"), health(body))
  writeFileSync(join(d, "export_cda.xml"), "<ClinicalDocument>" + " ".repeat(5000))
  return d
}

test("health: a day's heart rate and steps, a night, and a run with its route", () => {
  const night =
    sleep("2026-12-08 23:30:00", "2026-12-09 07:10:00", "InBed", "Sam’s iPhone") +
    sleep("2026-12-08 23:40:00", "2026-12-09 07:00:00", "AsleepUnspecified", "Other App") +
    sleep("2026-12-08 23:42:00", "2026-12-09 01:00:00", "AsleepCore") +
    sleep("2026-12-09 01:00:00", "2026-12-09 02:00:00", "AsleepDeep") +
    sleep("2026-12-09 02:00:00", "2026-12-09 02:10:00", "Awake") +
    sleep("2026-12-09 02:10:00", "2026-12-09 03:30:00", "AsleepREM") +
    sleep("2026-12-09 03:30:00", "2026-12-09 07:00:00", "AsleepCore")
  const walking = steps("08:50:00", "09:10:00", 2000, "Sam’s Apple Watch") + steps("08:50:00", "09:10:00", 1800, "Sam’s iPhone") + steps("10:00:00", "10:05:00", 300, "Sam’s iPhone")
  const beats = hr("12:20:00", 160) + hr("12:10:00", 150) + hr("02:00:00", 50) + hr("08:00:00", 70)
  const rest = record("HKQuantityTypeIdentifierRestingHeartRate", `${DAY} 00:00:00`, `${DAY} 09:00:00`, "56") + record("HKQuantityTypeIdentifierOxygenSaturation", `${DAY} 03:00:00`, `${DAY} 03:00:00`, "0.96")
  const old = record("HKQuantityTypeIdentifierHeartRate", "2020-01-01 08:00:00", "2020-01-01 08:00:00", "99")
  const d = fresh()
  const path = healthFile(old + beats + walking + rest + night + RUN + COPY)
  const r = run(d, ["import", "health", path])
  assert.equal(r.code, 0, r.out)
  const list = readTraces(d, DAY)
  assert.deepEqual(list.map((t) => t.layer).sort(), ["health", "sleep", "workout"], "one of each: the copied run is left out")
  const day = byId(list, "applehealth:day")
  assert.equal(stat(day, "Steps"), "2,300", "watch and phone aren't added together")
  assert.equal(stat(day, "Resting"), "56 bpm")
  assert.deepEqual([day.series[0], day.series[day.series.length - 1]], [50, 160])
  assert.ok(day.series.length <= 288)
  const s = byId(list, "applehealth:sleep")
  assert.deepEqual([stat(s, "Asleep"), stat(s, "Deep"), stat(s, "REM"), stat(s, "Awake")], ["7h 08m", "1h 00m", "1h 20m", "10m"])
  assert.deepEqual(s.bands.map((b) => b.name), ["Light", "Deep", "Awake", "REM", "Light"])
  assert.deepEqual([s.start, s.end, stat(s, "Avg SpO2")], ["2026-12-09T04:42:00.000Z", "2026-12-09T12:00:00.000Z", "96%"])
  const w = byId(list, "applehealth:workout")
  assert.deepEqual([w.title, stat(w, "Distance"), stat(w, "Time"), stat(w, "Pace"), stat(w, "Elevation"), stat(w, "Avg HR"), stat(w, "Energy")], ["Lunch run", "5.02 km", "27:04", "5:24 /km", "38 m", "155 bpm", "359 kcal"])
  assert.ok(w.path.length > 20 && w.path.length <= 240)
  assert.equal(readTraces(d, "2020-01-01").length, 0, "older than --since")
  // Again: replaced, not doubled. Further back with --since.
  assert.equal(run(d, ["import", "health", join(path, "export.xml"), "--since", "2020-01-01"]).code, 0)
  assert.equal(readTraces(d, DAY).length, 3)
  assert.equal(readTraces(d, "2020-01-01").length, 1)
  assert.match(run(d, ["connect"]).out, /"name":"health","on":true,"last":"2026-12-09 13:30"/)
})

test("health: a zip goes through unzip by argument list, and its temporary copy is deleted", () => {
  const d = fresh()
  const zip = join(fresh(), "export.zip")
  writeFileSync(zip, "PK\u0003\u0004rest")
  let tmp = ""
  const fake: Runner = (cmd, args) => {
    assert.equal(cmd, "unzip")
    if (args[0] === "-p") return LOOP
    tmp = args[args.length - 1]
    assert.equal(statSync(tmp).mode & 0o777, 0o700)
    writeFileSync(join(tmp, "Export.xml"), health(RUN))
    return ""
  }
  setRunner(fake)
  assert.equal(run(d, ["import", "health", zip]).code, 0)
  assert.ok(readTraces(d, DAY)[0].path.length > 20)
  assert.ok(tmp && !existsSync(tmp))
  setRunner(() => "")
  assert.match(run(d, ["import", "health", zip]).json.error.message, /no export.xml/)
})

test("health: broken and hostile files give one line and save nothing", () => {
  const d = fresh()
  const f = join(fresh(), "export.xml")
  const bad: [string, RegExp][] = [
    ["hello", /isn't an Apple Health export/],
    ["", /isn't an Apple Health export/],
    ["x".repeat(5 << 20), /isn't an Apple Health export/],
    [health(hr("08:00:00", 70)).replace("</HealthData>", ""), /stops partway/],
  ]
  for (const [text, why] of bad) {
    writeFileSync(f, text)
    const r = run(d, ["import", "health", f])
    assert.equal(r.code, 3)
    assert.match(r.json.error.message, why)
    assert.ok(!r.json.error.message.includes("\n"))
  }
  assert.equal(run(d, ["import", "health", "/nope/export.zip"]).code, 3)
  // Nonsense values are left out, one by one.
  writeFileSync(f, health(hr("08:00:00", 70) + hr("zz:00:00", 70) + hr("09:00:00", -4) + steps("00:00:00", "00:00:00", 1e400, "x") + sleep("2026-12-09 05:00:00", "2026-12-09 04:00:00", "AsleepCore") + '<Record type="HKQuantityTypeIdentifierHeartRate" endDate="2026-12-09'))
  assert.equal(run(d, ["import", "health", f]).code, 0)
  assert.deepEqual(readdirSync(d).filter((x) => x.startsWith("traces-")), [`traces-${DAY}.json`])
  assert.ok(Number.isNaN(healthTime("nonsense")))
  assert.equal(healthTime("2026-12-09 07:04:00 -0530"), Date.parse("2026-12-09T12:34:00Z"))
})

// ---------- workout files ----------
test("workout: a GPX run, its numbers and shape, and no coordinates saved", () => {
  const d = fresh()
  const f = join(fresh(), "run.gpx")
  writeFileSync(f, LOOP)
  assert.equal(run(d, ["import", "workout", f]).code, 0)
  const t = readTraces(d, DAY)[0]
  assert.deepEqual([t.title, t.detail, stat(t, "Time")], ["River loop", "Run", "20:40"])
  assert.match(must(stat(t, "Distance"), "distance"), /^6\.\d\d km$/)
  assert.equal(stat(t, "Elevation"), "60 m")
  assert.ok(t.path.every((n) => n >= 0 && n <= 1) && t.path.length <= 240)
  assert.ok(t.series.length > 10 && t.seriesName === "Heart rate, bpm")
  const saved = readFileSync(join(d, `traces-${DAY}.json`), "utf8")
  assert.ok(!/-70\.|-69\.9|"lat/.test(saved), "only the shape")
  run(d, ["config", "set", "units", "mi"])
  run(d, ["import", "workout", f])
  assert.equal(readTraces(d, DAY).length, 1)
  assert.match(must(stat(readTraces(d, DAY)[0], "Pace"), "pace"), /\/mi$/)
})

test("workout: a TCX ride indoors, from its own distance", () => {
  const d = fresh()
  const f = join(fresh(), "ride.tcx")
  const pt = (i: number) => `<Trackpoint><Time>${new Date(Date.parse("2026-12-09T22:00:00Z") + i * 10000).toISOString()}</Time><DistanceMeters>${i * 80}</DistanceMeters><HeartRateBpm><Value>${120 + i}</Value></HeartRateBpm></Trackpoint>`
  writeFileSync(f, `<TrainingCenterDatabase><Activities><Activity Sport="Biking"><Lap><TotalTimeSeconds>600</TotalTimeSeconds><Calories>210</Calories><AverageHeartRateBpm><Value>1</Value></AverageHeartRateBpm><Track>${Array.from({ length: 61 }, (_, i) => pt(i)).join("")}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`)
  assert.equal(run(d, ["import", "workout", f]).code, 0)
  const t = readTraces(d, DAY)[0]
  assert.deepEqual([t.title, stat(t, "Distance"), stat(t, "Time"), stat(t, "Speed"), stat(t, "Avg HR"), stat(t, "Energy")], ["Evening ride", "4.80 km", "10:00", "28.8 km/h", "150 bpm", "210 kcal"])
  assert.deepEqual(t.path, [])
})

test("workout: bad files say why, and one bad file saves none", () => {
  const d = fresh()
  const dir = fresh()
  const put = (name: string, text: string): string => {
    writeFileSync(join(dir, name), text)
    return join(dir, name)
  }
  const good = put("good.gpx", LOOP)
  const why = (f: string): string => run(d, ["import", "workout", good, f]).json.error.message
  assert.match(why(put("a.gpx", "not xml")), /isn't a GPX or TCX/)
  assert.match(why(put("b.gpx", gpx('<trkpt lat="1" lon="2"/><trkpt lat="1" lon="3"/>'))), /no recorded points with times/)
  assert.match(why(put("c.fit.gz", "\u001f\u001f")), /isn't a GPX/)
  assert.match(why(join(dir, "none.gpx")), /no such file/)
  assert.equal(readTraces(d, DAY).length, 0)
  parseTrack("<gpx><trk><trkpt lat='1'<<<<>>>>" + "<".repeat(200000), "x")
  // A shape stays small and quick to work out however long and wild the route.
  const wild = Array.from({ length: 100000 }, (_, i) => ({ t: i, lat: (i * 7919) % 80, lon: ((i * 104729) % 300) - 150, ele: NaN, hr: NaN, dist: NaN, gap: false }))
  assert.ok(shapeOf(wild).length <= 240)
})

test("samples become evenly spaced averages, gaps filled straight", () => {
  assert.deepEqual(evenly([0, 40, 100], [10, 50, 110], 0, 100, 10, 11), [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110])
  assert.deepEqual(evenly([5], [10], 0, 100, 10, 11), [])
})

// ---------- music ----------
const scrobble = (title: string, uts: number) => ({ name: title, artist: { "#text": "The Paper Boats" }, album: { "#text": "Sample Sessions" }, date: { uts: String(uts) } })
test("lastfm: the key goes to curl on standard input only, and is hidden everywhere", () => {
  const d = fresh()
  assert.equal(run(d, ["sync-layers"]).code, 2, "not connected")
  assert.equal(run(d, ["connect", "lastfm", "sam", "--key", "-"], { stdin: () => KEY + "\n" }).code, 0)
  assert.equal(readConfig(d).lastfm?.key, KEY)
  assert.equal(statSync(configPath(d)).mode & 0o777, 0o600)
  const t0 = Date.parse("2026-12-09T17:08:00Z") / 1000
  let input = ""
  setRunner((cmd, args, stdin) => {
    assert.equal(cmd, "curl")
    assert.ok(!args.join(" ").includes(KEY), "not in the process list")
    input = stdin
    return JSON.stringify({ recenttracks: { track: [{ ...scrobble("Now", 0), date: undefined, "@attr": { nowplaying: "true" } }, scrobble("Glass Harbour", t0 + 240), scrobble("Slow Tide", t0)], "@attr": { totalPages: "1" } } })
  })
  assert.equal(run(d, ["sync-layers"]).json.songs, 2)
  assert.ok(input.includes(`api_key=${KEY}`) && input.includes(`from=${wallToMs(DAY, 0) / 1000}&`))
  const songs = readTraces(d, DAY)
  assert.deepEqual(songs.map((s) => [s.title, s.detail, (Date.parse(s.end) - Date.parse(s.start)) / 1000]), [["Slow Tide", "The Paper Boats", 240], ["Glass Harbour", "The Paper Boats", 210]])
  run(d, ["sync-layers", "today"])
  assert.equal(readTraces(d, DAY).length, 2)
  // Failures: in our words, never the address.
  const why = (r: Runner): string => {
    setRunner(r)
    const got = run(d, ["sync-layers"])
    assert.equal(got.code, 1)
    assert.ok(!got.out.includes(KEY))
    return got.json.error.message
  }
  assert.match(why(() => JSON.stringify({ error: 10, message: `bad ${KEY}` })), /key was refused/)
  assert.match(why(() => `<html>${KEY}`), /unexpected answer/)
  assert.match(why(() => "null"), /unexpected answer/)
  assert.match(why((_c, _a, i) => { throw new Error(i) }), /couldn't reach/)
  for (const cmd of [["config"], ["connect"], ["schema"], ["doctor", "--offline"], ["config", "set", "units", "mi"]]) assert.ok(!run(d, cmd, { hasCommand: () => true }).out.includes(KEY), cmd.join(" "))
  assert.equal(readConfig(d).lastfm?.key, KEY, "config set keeps it")
  const bad = run(d, ["connect", "lastfm", "sam", "--key", KEY + "zz"])
  assert.equal(bad.code, 3)
  assert.ok(!bad.out.includes(KEY))
  assert.equal(run(d, ["connect", "lastfm", "off"]).code, 0)
  assert.ok(!readFileSync(configPath(d), "utf8").includes(KEY))
})

const song = (title: string, position: number, length = 200): Song => ({ app: "Music", title, artist: "Mara Lind", album: "", length, position })
test("heard: polls become songs", () => {
  const t0 = Date.parse("2026-12-09T17:00:00Z")
  const play = (polls: [number, Song | null][]): [string, number, number][] => {
    let state = null as ReturnType<typeof heard>["listening"] | null
    const out: [string, number, number][] = []
    for (const [s, now] of polls) {
      const r = heard(state, now, t0 + s * 1000)
      state = r.listening
      if (r.done) out.push([r.done.title, (Date.parse(r.done.start) - t0) / 1000, (Date.parse(r.done.end) - t0) / 1000])
    }
    return out
  }
  assert.deepEqual(play([[0, song("A", 10)], [20, song("A", 30)], [40, song("A", 50)], [60, song("B", 5)], [80, song("B", 25)], [100, null]]), [["A", -10, 55]], "B played under half a minute")
  assert.deepEqual(play([[0, song("A", 0)], [40, null], [60, song("A", 41)], [100, song("A", 81)], [101, null]]), [["A", 40, 100]], "a pause splits it, and the pieces don't overlap")
  assert.equal(play([[0, song("A", 0)], [100, song("A", 100)], [190, song("A", 190)], [210, song("A", 10)], [250, song("A", 50)], [260, null]]).length, 2, "played twice")
  assert.equal(play([[0, song("A", 0)], [100, song("A", 100)], [120, song("A", 0)], [160, null]]).length, 1, "rewinding isn't a second play")
  assert.deepEqual(play([[0, song("A", 0)], [60, song("A", 60)], [9000, song("A", 61)]]), [["A", 0, 60]], "the Mac slept")
})

test("nowPlaying: only asks an app that's running", async () => {
  const calls: string[] = []
  const answer = (out: string, running: string) => (cmd: string, args: string[]): Promise<string> => {
    if (args[1] === "JavaScript") return Promise.resolve("\n")
    calls.push(`${cmd.split("/").pop()} ${args[0] === "-x" ? args[1] : ""}`.trim())
    if (cmd.endsWith("pgrep")) return args[1] === running ? Promise.resolve("1") : Promise.reject(new Error("1"))
    assert.match(args[1], /^if application id "com\.\w+\.\w+" is running then/)
    return Promise.resolve(out)
  }
  assert.equal(await nowPlaying(answer("", "none")), null)
  assert.deepEqual(calls, ["pgrep Spotify", "pgrep Music"], "osascript never runs")
  assert.deepEqual(await nowPlaying(answer("Slow Tide\u001fThe Paper Boats\u001fSessions\u001f214000\u001f12,5\n", "Spotify")), { app: "Spotify", title: "Slow Tide", artist: "The Paper Boats", album: "Sessions", length: 214, position: 12.5 })
  assert.equal(await nowPlaying(answer("garbage", "Music")), null)
  const saved: string[] = []
  let at = 1e12
  const f = followPlaying((t) => saved.push(t.title), answer("Slow Tide\u001fx\u001fy\u001f214000\u001f0\n", "Spotify"), () => at)
  await f.poll()
  at += 60000
  await f.poll()
  f.stop()
  assert.deepEqual(saved, ["Slow Tide"], "the song playing when the dashboard closes is kept")
})

test("nowPlaying: what the Mac says is playing in a browser", async () => {
  const mac = (...f: string[]) => (_cmd: string, args: string[]): Promise<string> => (args[1] === "JavaScript" ? Promise.resolve(f.join("\u001f") + "\n") : Promise.reject(new Error("not asked")))
  assert.deepEqual(await nowPlaying(mac("com.google.Chrome", "Slow Tide", "The Paper Boats", "Sessions", "214", "12.5")), { app: "com.google.Chrome", title: "Slow Tide", artist: "The Paper Boats", album: "Sessions", length: 214, position: 12.5 })
  const on = (title: string, channel: string, length = 214): string => {
    const s = songOf("com.google.Chrome", title, channel, "", length, 0)
    return s ? `${s.title} / ${s.artist}` : "no"
  }
  assert.equal(on("The Paper Boats - Slow Tide (Official Video)", "PaperBoatsVEVO"), "Slow Tide / The Paper Boats")
  assert.equal(on("Slow Tide", "The Paper Boats - Topic"), "Slow Tide / The Paper Boats")
  assert.equal(on("lofi mix to study to", "Quiet Room", 7200), "lofi mix to study to / Quiet Room")
  for (const [title, long] of [["How tides work", 600], ["Lecture 4 - Linear maps", 4800], ["", 100]] as [string, number][]) assert.equal(on(title, "Sam Explains", long), "no", title)
  assert.equal(songOf("com.apple.podcasts", "Episode 3", "Sam", "The Show", 100, 0), null)
  setPrivate("Private", ["Tide"])
  assert.equal(on("The Paper Boats - Slow Tide", "x"), "no", "a private title is never saved")
  setPrivate("Private", [])
})

// ---------- photos ----------
/** A small TIFF (what EXIF is): orientation 6, taken 12:24 in New York, and a GPS part. */
function exifBytes(offset = "-05:00"): Buffer {
  const b = Buffer.alloc(200)
  b.write("MM\0*", 0, "latin1")
  b.writeUInt32BE(8, 4)
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    b.writeUInt16BE(tag, at)
    b.writeUInt16BE(type, at + 2)
    b.writeUInt32BE(count, at + 4)
    if (type === 3) b.writeUInt16BE(value, at + 8)
    else b.writeUInt32BE(value, at + 8)
  }
  b.writeUInt16BE(3, 8)
  entry(10, 0x0112, 3, 1, 6)
  entry(22, 0x8769, 4, 1, 60)
  entry(34, 0x8825, 4, 1, 130)
  b.writeUInt16BE(2, 60)
  entry(62, 0x9003, 2, 20, 90)
  entry(74, 0x9011, 2, 7, 112)
  b.write("2026:12:09 12:24:00\0", 90, "latin1")
  b.write(offset + "\0", 112, "latin1")
  b.writeUInt16BE(1, 130)
  entry(132, 2, 5, 3, 150)
  b.write("GPSSECRETGPSSECRETGPSSEC", 150, "latin1")
  return b
}
const segment = (id: number, body: Buffer): Buffer => {
  const head = Buffer.from([0xff, id, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([head, body])
}
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r exif:GPSLatitude="40,1.5N"/></x:xmpmeta>'
const jpeg = (exif: Buffer | null): Buffer =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(exif ? [segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), exif])), segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${XMP}`, "latin1")), segment(0xed, Buffer.from("8BIM Harbour City"))] : []),
    segment(0xda, Buffer.from([1, 2, 3])),
    Buffer.from("pixels pixels pixels"),
    Buffer.from([0xff, 0xd9]),
  ])
/** A 2x1 BMP: red then blue, 24 bits, rows padded to 4 bytes. */
function bmp(): Buffer {
  const b = Buffer.alloc(54 + 8)
  b.write("BM", 0, "latin1")
  b.writeUInt32LE(54, 10)
  b.writeUInt32LE(40, 14)
  b.writeInt32LE(2, 18)
  b.writeInt32LE(1, 22)
  b.writeUInt16LE(24, 28)
  b.set([0, 0, 255, 255, 0, 0], 54)
  return b
}
const sips: Runner = (cmd, args) => {
  if (!cmd.endsWith("sips")) throw new Error("unknown")
  if (args.includes("pixelWidth")) return "  pixelWidth: 4000\n  pixelHeight: 3000\n"
  if (args.includes("creation")) return "  creation: <nil>\n"
  assert.deepEqual(args.slice(0, 2), ["-Z", "480"])
  writeFileSync(args[args.length - 1], bmp())
  return ""
}

test("photo: the time from EXIF, the place taken out, a preview turned upright", () => {
  const d = fresh()
  const f = join(fresh(), "River loop, halfway.jpg")
  writeFileSync(f, jpeg(exifBytes()))
  const { trace, day } = addPhoto(d, f, { run: sips, mac: true })
  assert.deepEqual([day, trace.start, trace.title, trace.layer], [DAY, "2026-12-09T17:24:00.000Z", "River loop, halfway", "photo"])
  assert.match(trace.photo, /^2026-12-09-1224-[a-z0-9]{10}\.ppm$/)
  const pic = must(loadPpm(join(d, "photos", trace.photo)), "preview")
  assert.deepEqual([pic.w, pic.h, [...pic.rgb]], [1, 2, [255, 0, 0, 0, 0, 255]], "orientation 6: a quarter turn")
  const copy = join(d, "photos", trace.photo.replace(".ppm", ".jpg"))
  for (const p of [copy, join(d, "photos", trace.photo)]) assert.equal(statSync(p).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(join(d, "photos")).length, 2, "nothing left behind")
  const kept = readFileSync(copy)
  const text = kept.toString("latin1")
  assert.ok(!/SECRET|GPSLatitude|Harbour City/.test(text), "no place in the copy")
  assert.ok(text.includes("pixels pixels pixels") && kept.length === readFileSync(f).length)
  assert.deepEqual(readExif(kept), { orientation: 6, taken: "2026-12-09 12:24:00", offset: "-05:00" }, "the rest of the note stays")
  assert.ok(readFileSync(f, "latin1").includes("SECRET"), "the person's own file isn't changed")
  // Another zone's clock is turned into this one's.
  writeFileSync(f, jpeg(exifBytes("+01:00")))
  assert.equal(addPhoto(d, f, { run: sips, mac: true }).trace.start, "2026-12-09T11:24:00.000Z")
})

test("photo: added by command, moved with --at, and removed", () => {
  setRunner(sips)
  const mac = process.platform === "darwin"
  const d = fresh()
  const f = join(fresh(), "IMG_0042.jpg")
  writeFileSync(f, jpeg(exifBytes()))
  if (!mac) return
  assert.equal(run(d, ["photo", "add", f]).code, 0)
  assert.equal(readTraces(d, DAY)[0].title, "Photo")
  assert.equal(run(d, ["photo", "add", f, "--at", "2026-12-08 09:05", "--title", "Museum"]).code, 0)
  assert.equal(readTraces(d, DAY).length, 0, "the same photo moves")
  assert.equal(readdirSync(join(d, "photos")).length, 2)
  assert.equal(run(d, ["photo"]).json.photos[0].day, "2026-12-08")
  assert.equal(run(d, ["photo", "add", f, "--at", "yesterday-ish"]).code, 3)
  assert.equal(run(d, ["photo", "rm", "nope"]).code, 3)
  assert.equal(run(d, ["photo", "rm", "museum"]).code, 0)
  assert.deepEqual([readTraces(d, "2026-12-08").length, readdirSync(join(d, "photos")).length], [0, 0])
  assert.ok(existsSync(f))
})

test("photo: what isn't one is refused, and a failed preview leaves nothing", () => {
  const d = fresh()
  const f = join(fresh(), "a.jpg")
  writeFileSync(f, "just some text, not a picture")
  assert.throws(() => addPhoto(d, f, { run: sips, mac: true }), /isn't a photo/)
  assert.throws(() => addPhoto(d, "/nope.jpg", { run: sips, mac: true }), /no such file/)
  writeFileSync(f, jpeg(exifBytes()))
  const missing: Runner = () => { throw Object.assign(new Error("x"), { code: "ENOENT" }) }
  assert.throws(() => addPhoto(d, f, { run: missing, mac: false }), /needs ImageMagick or ffmpeg/)
  assert.throws(() => addPhoto(d, f, { run: missing, mac: true }), /can't open/)
  assert.deepEqual(readdirSync(join(d, "photos")), [])
  // EXIF that points outside itself, and a file of nothing but TIFF starts.
  for (let i = 0; i < 200; i++) {
    const e = exifBytes()
    e[(i * 37) % 200] = (i * 91) & 255
    withoutPlace(jpeg(e))
    readExif(jpeg(e))
  }
  readExif(Buffer.from("II*\0".repeat(200000), "latin1"))
  assert.throws(() => readBmp(bmp().subarray(0, 56)), /preview/)
})

test("every orientation puts the top left where it belongs", () => {
  // a b c / d e f, one number a pixel.
  const p = { w: 3, h: 2, rgb: new Uint8Array([1, 2, 3, 4, 5, 6].flatMap((n) => [n, n, n])) }
  const seen = [1, 2, 3, 4, 5, 6, 7, 8].map((o) => { const u = upright(p, o); return [...u.rgb].filter((_, i) => i % 3 === 0).join("") })
  assert.deepEqual(seen, ["123456", "321654", "654321", "456123", "142536", "415263", "635241", "362514"])
})

test("dropped files: quotes, escaped spaces and file links", () => {
  assert.deepEqual(droppedPaths("/a/my\\ photo.jpg '/b/it is.png' \"/c/d e.heic\" file:///f/g%20h.jpg"), ["/a/my photo.jpg", "/b/it is.png", "/c/d e.heic", "/f/g h.jpg"])
  assert.deepEqual(droppedPaths("  "), [])
  const f = join(fresh(), "two words.jpg")
  writeFileSync(f, "x")
  assert.deepEqual(droppedPhotos(f), [f], "a bare path with a space")
  assert.deepEqual(droppedPhotos(f.replaceAll(" ", "\\ ") + " "), [f])
  assert.deepEqual(droppedPhotos("some words I typed"), [])
})

// ---------- the list ----------
test("connect: lists every connector, turns them on and off, and config keeps the rest", () => {
  const d = fresh()
  const on = (): Record<string, boolean> => Object.fromEntries(run(d, ["connect"], { hasCommand: (c) => c === "claude" }).json.connectors.map((c: { name: string; on: boolean }) => [c.name, c.on]))
  assert.deepEqual(on(), { calendars: false, activitywatch: false, garmin: false, google: false, health: false, workouts: false, lastfm: false, playing: false, photos: false, ai: true })
  assert.equal(run(d, ["connect", "ai", "off"]).code, 0)
  if (process.platform === "darwin") assert.equal(run(d, ["connect", "playing", "on"]).code, 0)
  assert.equal(on().ai, false)
  assert.equal(run(d, ["config", "set", "ai.on", "on"]).code, 0)
  assert.equal(run(d, ["config", "set", "ai.bin", "/opt/claude"]).code, 0)
  assert.equal(run(d, ["config", "set", "ai.model", "haiku"]).code, 0)
  assert.deepEqual(readConfig(d).ai, { on: true, bin: "/opt/claude", model: "haiku" })
  assert.equal(readConfig(d).playing, process.platform === "darwin")
  assert.equal(run(d, ["config", "set", "units", "yards"]).code, 2)
  assert.equal(run(d, ["config", "set", "ai.on", "maybe"]).code, 2)
  assert.equal(run(d, ["connect", "nope"]).code, 2)
  assert.equal(run(d, ["connect", "calendars", "off"]).code, 2)
  assert.throws(() => checkConfig({ units: "leagues" }), /km or mi/)
  assert.throws(() => checkConfig({ playing: "yes" }), /true or false/)
})

/** A real 2x2 PNG, so the system's own tool can open it. */
function png(): Buffer {
  const chunk = (name: string, body: Buffer): Buffer => {
    const b = Buffer.alloc(12 + body.length)
    b.writeUInt32BE(body.length, 0)
    b.write(name, 4, "latin1")
    body.copy(b, 8)
    b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length)
    return b
  }
  const size = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0])
  const rows = Buffer.from([0, 255, 0, 0, 0, 0, 255, 0, 0, 255, 0, 255, 255, 255])
  return Buffer.concat([Buffer.from([0x89, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", size), chunk("tEXt", Buffer.from("Place\0Harbour City")), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))])
}
test("a photo goes on the selected event, whenever it was taken, stays with it, and comes off", { skip: process.platform !== "darwin" }, async () => {
  const d = fresh()
  const row = (start: string, end: string, title: string) => ({ start, end, title, kind: "open" as const })
  writePlan(d, planOf(newPlan(DAY), { rows: [row("09:00", "10:00", "Gym"), row("12:00", "13:00", "Lunch")] }), by("you"))
  const f = join(fresh(), "river loop.png")
  writeFileSync(f, png())
  const old = new Date("2025-03-01T17:24:00Z")
  utimesSync(f, old, old)
  const picked = [f]
  const usman = createUsman({ dataDir: d, clock: makeClock(`${DAY}T12:30`), config: TEST_CONFIG, ...quiet, open: async () => {}, pickPictures: async () => picked })
  const app = createTestApp({ columns: 120, rows: 40, view: usman.view, keys: usman.keys, mouse: true })
  const card = () => usman.state.spots.find((s) => s.tip.startsWith("Photo: "))
  const show = () => {
    app.advance(16)
    app.advance(16)
  }
  app.input(`\x1b[200~'${f}'\x1b[201~`)
  assert.ok(app.find("Photo added to Lunch."), "it says where")
  const t = readTraces(d, DAY)[0]
  assert.equal(t.block, readPlan(d, DAY)?.rows[1].id)
  assert.equal(must(loadPpm(join(d, "photos", t.photo)), "preview").w, 2)
  assert.ok(!readFileSync(join(d, "photos", t.photo.replace(".ppm", ".png")), "latin1").includes("Harbour"))
  show()
  assert.ok(card(), "in the tube")
  app.press("up")
  show()
  assert.equal(card(), undefined, "only on its own event")
  app.press("down")
  // Moved in the day, then to the next one, it goes along.
  for (let i = 0; i < 8; i++) app.press(".")
  show()
  assert.ok(must(card(), "still there").tip.includes("14:00"), "with the event's time")
  const next = moveBlock(d, DAY, t.block, "2026-12-10", 600, 660, [], by("you"))
  assert.equal(readTraces(d, DAY).length, 0)
  assert.equal(readTraces(d, "2026-12-10")[0].block, next.id)
  moveBlock(d, "2026-12-10", next.id ?? "", DAY, 720, 780, [], by("you"))
  app.press("down")
  show()
  const s = must(card(), "back again")
  app.input(`\x1b[<2;${s.x + 1};${s.y + 1}M`)
  assert.ok(app.find("Remove it"))
  app.press("R")
  assert.equal(readTraces(d, DAY).length, 0)
  app.press("u")
  assert.equal(readTraces(d, DAY).length, 1, "u brings it back")
  assert.ok(loadPpm(join(d, "photos", t.photo)))
  app.press("R")
  assert.equal(readTraces(d, DAY).length, 0)
  sweepPhotos(d)
  assert.ok(readdirSync(join(d, "photos")).length, "kept while it can come back")
  for (const x of readdirSync(join(d, "photos"))) utimesSync(join(d, "photos", x), old, old)
  sweepPhotos(d)
  assert.equal(readdirSync(join(d, "photos")).length, 0)
  app.press("P")
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(readTraces(d, DAY).length, 1, "chosen in the window")
})
