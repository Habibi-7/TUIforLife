// Garmin and Google Health, on made-up answers in the shape their own documentation gives: nothing
// is fetched and no account is asked.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, test } from "node:test"
import { must } from "./setup.ts"
import type { Io } from "../src/args.ts"
import { runCli } from "../src/cli.ts"
import { setRunner } from "../src/cli-connect.ts"
import { type Runner, runProgram } from "../src/connect-common.ts"
import { garminPass } from "../src/connect-garmin.ts"
import { awaitCode, codeFrom, googleApp, startSignIn } from "../src/connect-google.ts"
import { ask, keysPath, readKeys } from "../src/connect-web.ts"
import { makeClock } from "../src/model.ts"
import { addTraces, oneOfEach, readTraces, type Trace, traceOf } from "../src/traces.ts"

const DAY = "2026-12-09"
const KEY = "made-up-garmin-key"
const PASS = "made-up-pass"
const at = (utc: string): number => Date.parse(`${DAY}T${utc}Z`)
const fresh = (): string => mkdtempSync(join(tmpdir(), "usman-watch-"))
function run(dataDir: string, line: string[], more: Partial<Io> = {}) {
  let out = ""
  let err = ""
  const code = runCli([...line, "--json"], { dataDir, clock: makeClock(`${DAY}T20:00`), out: (s) => (out += s), err: (s) => (err += s), stdin: () => "", ...more })
  return { code, json: JSON.parse(out), out, err }
}
const stats = (t: Trace): Record<string, string> => Object.fromEntries(t.stats.map((s) => [s.label, s.value]))
const the = (list: Trace[], id: string): Trace => must(list.find((t) => t.id.startsWith(id)), id)
/** A stand-in for curl: what's asked for, by address, and what comes back. */
const service = (seen: string[], reply: (url: string, input: string) => { status?: number; body: unknown }): Runner => (cmd, args, input) => {
  assert.equal(cmd, "curl")
  assert.ok(!args.join(" ").includes("made-up"), "no secret in the process list")
  const url = must(/^url = "(.*)"$/m.exec(input), "url")[1]
  seen.push(url)
  const r = reply(url, input)
  return `${r.body === undefined ? "" : JSON.stringify(r.body)}\n${r.status ?? 200}`
}
afterEach(() => setRunner(null))

// ---------- a key for the AI ----------
test("ai: a key is tried, kept private, and only ever goes to its own service", () => {
  const d = fresh()
  const seen: string[] = []
  const secret = "made-up-ai-key"
  const has = { hasCommand: (c: string) => c === "curl" }
  const kept = (): string => readFileSync(join(d, "connections.json"), "utf8")
  const line = (): { on: boolean; note: string } => run(d, ["connect"], has).json.connectors.find((c: { name: string }) => c.name === "ai")
  setRunner(service(seen, (_url, input) => (input.includes(`Bearer ${secret}`) ? { body: { choices: [{ finish_reason: "stop", message: { content: "{}" } }] } } : { status: 401, body: { error: "made-up-wrong" } })))
  const wrong = run(d, ["connect", "ai", "openai", "--key", "made-up-wrong"])
  assert.notEqual(wrong.code, 0)
  assert.ok(!(wrong.out + wrong.err).includes("made-up-wrong"))
  assert.ok(!existsSync(join(d, "connections.json")), "a wrong key isn't kept")
  const right = run(d, ["connect", "ai", "openai", "--key", "-"], { ...has, stdin: () => `${secret}\n` })
  assert.equal(right.code, 0)
  assert.deepEqual(line(), { name: "ai", on: true, last: null, note: "asks OpenAI (gpt-6-luna)" })
  for (const l of [["connect"], ["connect", "ai"], ["config"], ["doctor"]]) assert.ok(!run(d, l, has).out.includes(secret), l.join(" "))
  // The model changes with the key that's there; another address needs its own.
  assert.equal(run(d, ["connect", "ai", "openai", "--model", "bigger"]).code, 0)
  assert.equal(line().note, "asks OpenAI (bigger)")
  const asked = seen.length
  assert.equal(run(d, ["connect", "ai", "https://llm.example.com/v1", "--model", "m"]).code, 2)
  assert.equal(run(d, ["connect", "ai", "http://llm.example.com/v1", "--model", "m", "--key", secret]).code, 2, "never in the clear")
  assert.equal(run(d, ["connect", "ai", "openrouter", "--key", secret]).code, 2, "needs a model")
  assert.equal(seen.length, asked, "nothing was sent")
  assert.equal(run(d, ["connect", "ai", "https://llm.example.com/v1/", "--model", "m", "--key", secret]).code, 0)
  assert.equal(seen[seen.length - 1], "https://llm.example.com/v1/chat/completions")
  assert.equal(run(d, ["connect", "ai", "off"]).code, 0)
  assert.equal(line().on, false)
  assert.ok(kept().includes(secret))
  assert.equal(run(d, ["connect", "ai", "claude"]).code, 0)
  assert.ok(!kept().includes(secret))
  assert.equal(line().note.startsWith("claude not found"), true)
})

// ---------- Garmin ----------
// 09:06 to 09:36 in the test's zone, heart rate every two minutes from 23:00 the evening before.
const garmin = (url: string, input: string): { status?: number; body: unknown } => {
  if (url.endsWith("/personal-api-key/token")) return input.includes(`ApiKey ${KEY}`) ? { body: { access_token: PASS, expires_in: 86400 } } : { status: 401, body: {} }
  assert.ok(input.includes(`Bearer ${PASS}`))
  assert.ok(!input.includes("data-raw"), "only ever gets")
  if (url.includes("dailyHeartRate")) {
    if (!url.endsWith(DAY)) return { status: 204, body: undefined }
    const list: (number | null)[][] = []
    for (let t = at("05:00:00"); t < at("20:00:00"); t += 120000) list.push([t, t < at("12:00:00") ? 52 : t > at("14:06:00") && t < at("14:36:00") ? 150 : 70])
    list.push([at("20:00:00"), null])
    return { body: { restingHeartRate: 51, heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }], heartRateValues: list } }
  }
  if (url.includes("/stats/steps/")) return { body: [{ calendarDate: DAY, totalSteps: 8432 }] }
  if (url.includes("dailySleep"))
    return url.endsWith(DAY)
      ? { body: { sleepStartTimestampGMT: at("05:10:00"), sleepEndTimestampGMT: at("12:10:00"), sleepTimeSeconds: 24000, deepSleepSeconds: 5400, remSleepSeconds: 5000, awakeSleepSeconds: 1200, averageSpO2Value: 96, sleepScores: { overall: { value: 84 } }, dailyNapDTOS: [{ napStartTimestampGMT: `${DAY}T18:00:00.0`, napEndTimestampGMT: `${DAY}T18:25:00.0`, napTimeSec: 1500 }] } }
      : { status: 404, body: {} }
  if (url.includes("/search/activities"))
    return {
      body: [
        { activityId: 11, activityName: "Springfield Running", locationName: "Springfield", activityType: { typeKey: "running" }, startTimeGMT: `${DAY} 14:06:00`, endTimeGMT: `${DAY} 14:36:00`, distance: 5020, duration: 1624, elevationGain: 38, averageHR: 151, calories: 359 },
        { activityId: 12, activityName: "Legs with Mara", activityType: { typeKey: "strength_training" }, beginTimestamp: at("22:00:00"), duration: 2400, elapsedDuration: 2700 },
      ],
    }
  throw new Error(url)
}

test("garmin: the key is tried, kept private, and a day comes in", () => {
  const d = fresh()
  const seen: string[] = []
  setRunner(service(seen, garmin))
  assert.equal(run(d, ["connect", "garmin"]).code, 2, "says how")
  const bad = run(d, ["connect", "garmin", "--key", "made-up-wrong"])
  assert.equal(bad.code, 1)
  assert.match(bad.json.error.message, /refused/)
  assert.ok(!existsSync(keysPath(d)), "a key that doesn't work isn't kept")
  assert.equal(run(d, ["connect", "garmin", "--key", "-"], { stdin: () => KEY + "\n" }).code, 0)
  assert.equal(statSync(keysPath(d)).mode & 0o777, 0o600)

  seen.length = 0
  const got = run(d, ["sync-layers"])
  assert.equal(got.code, 0, got.out)
  assert.ok(!seen.some((u) => u.includes("api-key")), "the pass is used again")
  const list = readTraces(d, DAY)
  const day = the(list, "garmin:day")
  assert.deepEqual([day.detail, stats(day).Steps, stats(day).Resting, day.start], ["Garmin", "8,432", "51 bpm", `${DAY}T05:00:00.000Z`])
  const night = the(list, "garmin:sleep")
  assert.deepEqual([night.title, stats(night)], ["Sleep", { Asleep: "6h 40m", Score: "84", Deep: "1h 30m", REM: "1h 23m", Awake: "20m", "Avg HR": "53 bpm", "Avg SpO2": "96%" }])
  assert.deepEqual([the(list, "garmin:nap").title, the(list, "garmin:nap").start], ["Nap", `${DAY}T18:00:00.000Z`])
  const morning = the(list, "garmin:workout:11")
  assert.deepEqual([morning.title, stats(morning)], ["Morning run", { Distance: "5.02 km", Time: "27:04", Pace: "5:24 /km", Elevation: "38 m", "Avg HR": "151 bpm", Energy: "359 kcal" }])
  assert.ok(morning.series.length > 5)
  assert.equal(the(list, "garmin:workout:12").title, "Legs with Mara", "a name someone gave stays")
  assert.ok(!readFileSync(join(d, `traces-${DAY}.json`), "utf8").includes("Springfield"), "no places")

  run(d, ["sync-layers"])
  assert.equal(readTraces(d, DAY).length, list.length, "again: replaced, not doubled")
  for (const cmd of [["connect"], ["config"], ["schema"], ["doctor", "--offline"]]) assert.ok(!run(d, cmd, { hasCommand: () => true }).out.includes("made-up"), cmd.join(" "))
  setRunner(service([], () => ({ status: 401, body: { message: PASS } })))
  const refused = run(d, ["sync-layers"])
  assert.equal(refused.code, 1)
  assert.match(refused.json.error.message, /may have expired/)
  assert.ok(!refused.out.includes(PASS))
  assert.equal(run(d, ["connect", "garmin", "off"]).code, 0)
  assert.equal(readKeys(d).garmin, null)
})

test("garmin: the pass is found however it comes, and an answer without one shows only its field names", () => {
  const word = "made-up.pass.in-one-word"
  const got = (out: string): string => garminPass(KEY, 0, () => out).token
  for (const out of [`{"access_token":"${word}"}\n200`, `{"personalApiAccessToken":"${word}","tokenType":"Bearer"}\n200`, `{"data":{"token":"${word}"}}\n201`, `"${word}"\n200`, `${word}\n200`]) assert.equal(got(out), word)
  assert.throws(() => got('{"token_type":"Bearer","message":"made-up secret"}\n200'), (e: Error) => /status 200, fields: token_type, message/.test(e.message) && !e.message.includes("secret"))
  assert.throws(() => got("<html>made-up secret</html>\n200"), (e: Error) => /plain text/.test(e.message) && !e.message.includes("secret"))
  assert.throws(() => got("\n204"), /status 204, empty/)
})

test("one service down: the others still come in, and it says so", () => {
  const d = fresh()
  setRunner(service([], garmin))
  run(d, ["connect", "garmin", "--key", KEY])
  run(d, ["connect", "lastfm", "sam", "--key", "0123456789abcdef0123456789abcdef"])
  setRunner((cmd, args, input) => {
    if (input.includes("audioscrobbler")) throw new Error("down")
    return service([], garmin)(cmd, args, input, 0)
  })
  const got = run(d, ["sync-layers", DAY])
  assert.equal(got.code, 0)
  assert.match(got.json.errors.join(), /^Last\.fm: couldn't reach/)
  assert.ok(got.json.traces >= 5)
  assert.equal(run(d, ["sync-layers", "--days", "400"]).code, 2)
})

// ---------- Google Health ----------
const APP = JSON.stringify({ installed: { client_id: "1-made-up.apps.googleusercontent.com", client_secret: "made-up-secret" } })
const point = (id: string, more: Record<string, unknown>) => ({ dataPointName: `users/1/dataTypes/x/dataPoints/${id}`, ...more })
const google = (url: string, input: string): { status?: number; body: unknown } => {
  if (url === "https://oauth2.googleapis.com/token") {
    if (input.includes("grant_type=authorization_code")) return { body: { access_token: PASS, refresh_token: "made-up-refresh", expires_in: 3599 } }
    return { body: { access_token: PASS, expires_in: 3599 } }
  }
  assert.ok(input.includes(`Bearer ${PASS}`))
  const ask = decodeURIComponent(url)
  if (url.includes("/heart-rate/")) {
    assert.match(input, /"windowSize\\":\\"300s/)
    const more = input.includes("pageToken")
    const from = more ? at("12:00:00") : at("05:00:00")
    const list = []
    for (let t = from; t < from + 7 * 3600000; t += 300000) list.push({ startTime: new Date(t).toISOString(), endTime: new Date(t + 300000).toISOString(), heartRate: { beatsPerMinuteAvg: more ? 80.4 : 55.2 } })
    return { body: { rollupDataPoints: list, nextPageToken: more ? "" : "two" } }
  }
  if (url.includes("/steps/")) return { body: { rollupDataPoints: [{ civilStartTime: { date: { year: 2026, month: 12, day: 9 } }, steps: { countSum: "9120" } }] } }
  if (url.includes("/daily-resting-heart-rate/")) return { body: { dataPoints: [{ dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 9 }, beatsPerMinute: "54" } }] } }
  if (url.includes("/sleep/")) {
    assert.match(ask, /filter=sleep\.interval\.civil_end_time >= "2026-12-07" AND sleep\.interval\.civil_end_time < "2026-12-11"/)
    const part = (a: string, b: string, type: string) => ({ startTime: `${DAY}T${a}Z`, endTime: `${DAY}T${b}Z`, type })
    return { body: { dataPoints: [point("7", { sleep: { interval: { startTime: `${DAY}T05:00:00Z`, endTime: `${DAY}T12:00:00Z` }, stages: [part("05:00:00", "07:00:00", "LIGHT"), part("07:00:00", "08:00:00", "DEEP"), part("08:00:00", "08:10:00", "AWAKE"), part("08:10:00", "09:10:00", "REM"), part("09:10:00", "12:00:00", "LIGHT")], summary: { minutesAsleep: "410" } } })] } }
  }
  if (url.includes("/exercise/")) return { body: { dataPoints: [point("8", { exercise: { interval: { startTime: `${DAY}T14:06:00Z`, endTime: `${DAY}T14:36:00Z` }, exerciseType: "RUNNING", displayName: "Run", activeDuration: "1624s", metricsSummary: { caloriesKcal: 359, distanceMillimeters: 5020000, averageHeartRateBeatsPerMinute: "148" } } })] } }
  throw new Error(url)
}

test("google: signing in once, then a day comes in", () => {
  const d = fresh()
  const file = join(fresh(), "client.json")
  writeFileSync(file, APP)
  let opened = ""
  const asks = service([], google)
  setRunner((cmd, args, input, ms) => {
    if (cmd === "nc") {
      const q = new URL(opened).searchParams
      assert.deepEqual([args[0], args[1], q.get("redirect_uri")], ["-l", "127.0.0.1", `http://127.0.0.1:${args[2]}`])
      return `GET /?state=${q.get("state")}&code=4%2Fabc HTTP/1.1\r\n`
    }
    if (cmd === "curl") return asks(cmd, args, input, ms)
    opened = args[0]
    return ""
  })
  const on = run(d, ["connect", "fitbit", file])
  assert.equal(on.code, 0, on.out)
  assert.ok(opened.includes("readonly") && !opened.includes("writeonly") && !opened.includes("made-up-secret"))
  assert.equal(readKeys(d).google?.refresh, "made-up-refresh")
  const got = run(d, ["sync-layers"])
  assert.equal(got.code, 0, got.out)
  const list = readTraces(d, DAY)
  const day = the(list, "google:day")
  assert.deepEqual([stats(day), day.series[0]], [{ Steps: "9,120", Resting: "54 bpm", Average: "68 bpm" }, 55.2])
  const night = the(list, "google:sleep:7")
  assert.deepEqual([night.bands.map((b) => b.name), stats(night).Asleep, stats(night).Deep], [["Light", "Deep", "Awake", "REM", "Light"], "6h 50m", "1h 00m"])
  const w = the(list, "google:workout:8")
  assert.deepEqual([w.title, stats(w).Distance, stats(w).Time], ["Morning run", "5.02 km", "27:04"])
  assert.ok(!run(d, ["connect"]).out.includes("made-up"))
  setRunner(service([], () => ({ status: 403, body: { error: { details: [{ reason: "SERVICE_DISABLED" }] } } })))
  assert.match(run(d, ["sync-layers"]).json.error.message, /API is off for your app/)
})

test("google: only this sign-in's answer counts, and only a Desktop app will do", () => {
  assert.equal(codeFrom("GET /?state=abc&code=4%2Fx HTTP/1.1", "abc"), "4/x")
  assert.equal(codeFrom("GET /?state=other&code=4 HTTP/1.1", "abc"), "")
  assert.equal(codeFrom("GET /favicon.ico HTTP/1.1", "abc"), "")
  assert.equal(codeFrom("GET /?state=%&code=%E0 HTTP/1.1", "abc"), "")
  assert.equal(codeFrom("", "abc"), "")
  assert.throws(() => codeFrom("GET /?state=abc&error=access_denied HTTP/1.1", "abc"), /cancelled/)
  assert.throws(() => googleApp('{"web":{}}'), /Desktop app/)
  assert.throws(() => googleApp("nonsense"), /JSON file/)
})

test("google: the browser's answer really reaches usman", { skip: process.platform !== "darwin" && !existsSync("/usr/bin/nc") }, async () => {
  const s = startSignIn(googleApp(APP))
  // The wait blocks this process, so the browser is another one: first a stray call, then the answer.
  const call = (path: string) => `for i in 1 2 3 4 5 6 7 8 9 10; do curl -s --max-time 5 "http://127.0.0.1:${s.port}${path}" && break; sleep 0.2; done`
  const page = new Promise<string>((done) => execFile("/bin/sh", ["-c", `${call("/favicon.ico")}; ${call(`/?state=${s.state}&code=abc`)}`], (_e, out) => done(String(out))))
  assert.equal(awaitCode(s, (cmd, args, input) => runProgram(cmd, args, input, 15000)), "abc")
  assert.match(await page, /Signed in/)
})

test("curl's quoting: nothing in a value can start a new option", () => {
  let input = ""
  ask("X", { url: "https://example.com/", headers: ['A: b"\nurl = "https://example.org\\'], body: '{"a":1}' }, (_c, _a, i) => ((input = i), "{}\n200"))
  assert.deepEqual(input.trim().split("\n"), ['url = "https://example.com/"', 'header = "A: b\\" url = \\"https://example.org\\\\"', 'data-raw = "{\\"a\\":1}"'])
})

// ---------- two watches ----------
test("what two watches both recorded shows once, and both stay in the file", () => {
  const run1 = (id: string, a: string, b: string, path: number[] = []) => traceOf({ id, layer: "workout", start: `${DAY}T${a}:00Z`, end: `${DAY}T${b}:00Z`, title: id, path })
  const ids = (list: Trace[]) => oneOfEach(list).map((t) => t.id)
  const g = run1("garmin:workout:1", "14:06", "14:36")
  const f = run1("google:workout:1", "14:05", "14:37")
  const a = run1("applehealth:workout:1", "14:06", "14:36")
  assert.deepEqual(ids([a, f, g]), [g.id])
  assert.deepEqual(ids([f, run1("garmin:workout:2", "18:00", "18:30")]).length, 2, "different times are two workouts")
  assert.deepEqual(ids([g, run1("garmin:workout:3", "14:06", "14:36")]).length, 2, "one source is never doubted")
  assert.deepEqual(ids([g, run1("workout:x", "14:06", "14:36", [0, 0, 1, 1])]), ["workout:x"], "the one with its route")
  assert.deepEqual(ids([run1("garmin:day", "14:00", "15:00"), run1("google:day", "05:00", "23:00")]), ["google:day"], "the watch that was worn all day")
  const d = fresh()
  addTraces(d, [g, f])
  addTraces(d, [a])
  assert.equal(readTraces(d, DAY).length, 1)
  assert.equal(JSON.parse(readFileSync(join(d, `traces-${DAY}.json`), "utf8")).traces.length, 3)
})
