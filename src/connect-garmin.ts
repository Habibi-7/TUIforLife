// Garmin Connect, through Garmin's own Personal API: a key the person makes on Garmin's site, traded
// for a pass that lasts a day. Only ever reads. The addresses and fields are from
// https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
import { type Beats, dayTrace, isNap, nightTrace, workoutTrace } from "./connect-body.ts"
import { line, type Runner, type Units } from "./connect-common.ts"
import { ask, type Answer, type GarminKeys, listOf, numOf, objOf, textOf, utcOf } from "./connect-web.ts"
import { sportName, workoutTitle } from "./connect-workout.ts"
import { addDays } from "./model.ts"
import type { Trace } from "./traces.ts"

const HOST = "https://personal.connectapi.garmin.com"
const MIN = 60000
const failed = (why: string): Error => new Error(`Garmin: ${why}`)
function check(a: Answer): unknown {
  if (a.status === 401 || a.status === 403) throw failed("the key was refused: it may have expired. Make a new one and run usman connect garmin --key - again")
  if (a.status === 429) throw failed("too many requests: try again in a while")
  // Nothing recorded can come back as "no content" or "not found".
  if (a.status === 204 || a.status === 404) return null
  if (a.status !== 200) throw failed(`unexpected answer (${a.status || "none"})`)
  return a.json
}

/** A pass: one long word, as text on its own or in a field whose name says token. Garmin's pages don't say which. */
const isPass = (s: string): boolean => /^[\x21-\x7e]{8,}$/.test(s) && !/^[<{[]/.test(s)
function passIn(o: Record<string, unknown>): string {
  for (const k of ["access_token", "accessToken", "token"]) if (isPass(textOf(o[k]))) return textOf(o[k])
  for (const k of Object.keys(o)) if (/token|jwt/i.test(k) && !/refresh|type|id$|expir/i.test(k) && isPass(textOf(o[k]))) return textOf(o[k])
  // Or one level down: {"data": {"accessToken": …}}.
  for (const k of Object.keys(o)) {
    const inner = objOf(o[k])
    if (Object.keys(inner).length) {
      const found = passIn(inner)
      if (found) return found
    }
  }
  return ""
}
/** What an answer looked like, for an error: its status and field names, never a value. */
function shapeOfAnswer(a: Answer): string {
  const names = Object.keys(objOf(a.json)).filter((k) => /^\w{1,40}$/.test(k)).slice(0, 12)
  const what = names.length ? `fields: ${names.join(", ")}` : !a.text.trim() ? "empty" : a.json === null ? "plain text" : "no fields"
  return `status ${a.status}, ${what}`
}

/** Trades the key for a pass. Garmin gives it 24 hours; it's used for 23. */
export function garminPass(key: string, now: number, run: Runner): GarminKeys {
  const answer = ask("Garmin", { url: `${HOST}/personalapitoken-service/personal-api/personal-api-key/token`, headers: [`Authorization: ApiKey ${key}`], body: "" }, run)
  // A new pass can also come as "created".
  if (answer.status !== 201) check(answer)
  const o = objOf(answer.json)
  const whole = textOf(answer.json) || (answer.json === null ? answer.text.trim() : "")
  const token = passIn(o) || (isPass(whole) ? whole : "")
  if (!token) throw failed(`it answered, but without a pass usman can read (${shapeOfAnswer(answer)})`)
  const seconds = numOf(o.expires_in) || numOf(o.expiresIn) || 86400
  return { key, token, until: now + Math.max(60, Math.min(seconds, 86400) - 3600) * 1000 }
}

/** Heart rates from one day's answer: pairs whose order the answer itself describes. */
function beatsOf(raw: unknown): Beats {
  const o = objOf(raw)
  let at = 0
  let rate = 1
  for (const d of listOf(o.heartRateValueDescriptors)) {
    const key = textOf(objOf(d).key).toLowerCase()
    if (key === "timestamp") at = numOf(objOf(d).index)
    else if (key === "heartrate") rate = numOf(objOf(d).index)
  }
  const out: Beats = { t: [], v: [] }
  for (const pair of listOf(o.heartRateValues)) {
    const p = listOf(pair)
    const t = utcOf(p[at])
    const v = numOf(p[rate])
    // A stretch off the wrist has a time and no rate.
    if (t > 0 && v > 20 && v < 260) {
      out.t.push(t)
      out.v.push(v)
    }
  }
  return out
}

function nights(raw: unknown, ymd: string, beats: Beats): Trace[] {
  const top = objOf(raw)
  const o = top.dailySleepDTO ? objOf(top.dailySleepDTO) : top
  const out: Trace[] = []
  const start = utcOf(o.sleepStartTimestampGMT)
  const end = utcOf(o.sleepEndTimestampGMT)
  const asleep = numOf(o.sleepTimeSeconds) / 60
  if (end > start && end - start < 24 * 60 * MIN && asleep > 0) {
    const score = numOf(objOf(objOf(o.sleepScores).overall).value)
    out.push(nightTrace({ id: `garmin:sleep:${ymd}`, source: "Garmin", start, end, asleep, deep: numOf(o.deepSleepSeconds) / 60, rem: numOf(o.remSleepSeconds) / 60, awake: numOf(o.awakeSleepSeconds) / 60, hr: numOf(o.avgHeartRate), oxygen: numOf(o.averageSpO2Value), score, nap: isNap(start, asleep), bands: [] }, beats))
  }
  for (const n of listOf(o.dailyNapDTOS)) {
    const nap = objOf(n)
    const a = utcOf(nap.napStartTimestampGMT)
    const b = utcOf(nap.napEndTimestampGMT)
    if (b > a && b - a < 12 * 60 * MIN) out.push(nightTrace({ id: `garmin:nap:${a}`, source: "Garmin", start: a, end: b, asleep: numOf(nap.napTimeSec) / 60 || (b - a) / MIN, deep: 0, rem: 0, awake: 0, hr: 0, oxygen: 0, score: 0, nap: true, bands: [] }, beats))
  }
  return out
}

/** The name, unless Garmin made it up from the place ("Springfield Running"): places are never saved. */
function nameOf(a: Record<string, unknown>, kind: string, sport: string, start: number): string {
  const name = line(textOf(a.activityName), 80)
  const place = textOf(a.locationName).trim().toLowerCase()
  const low = name.toLowerCase()
  const words = kind.replace(/_/g, " ").toLowerCase()
  const last = words.split(" ").pop() ?? ""
  if (!name || (place && low.includes(place)) || low.endsWith(words) || (last && low.endsWith(last))) return workoutTitle(sport, start)
  return name
}
function workouts(list: unknown[], beats: Beats, units: Units): Trace[] {
  const out: Trace[] = []
  for (const raw of list) {
    const a = objOf(raw)
    const id = numOf(a.activityId)
    const start = numOf(a.beginTimestamp) || utcOf(a.startTimeGMT)
    const seconds = numOf(a.duration)
    const end = utcOf(a.endTimeGMT) || start + (numOf(a.elapsedDuration) || seconds) * 1000
    if (!id || !(end > start) || end - start > 7 * 24 * 60 * MIN) continue
    const kind = textOf(objOf(a.activityType).typeKey)
    const sport = sportName(kind)
    out.push(
      workoutTrace(
        { id: `garmin:workout:${id}`, source: "Garmin", title: nameOf(a, kind, sport, start), start, end },
        { sport, meters: numOf(a.distance), seconds: seconds || (end - start) / 1000, climb: numOf(a.elevationGain), hr: numOf(a.averageHR), kcal: numOf(a.calories) },
        beats,
        units,
      ),
    )
  }
  return out
}

/** Everything Garmin has from `from` to `to`, both included. */
export function readGarmin(k: GarminKeys, from: string, to: string, units: Units, run: Runner): Trace[] {
  const get = (path: string): unknown => check(ask("Garmin", { url: `${HOST}${path}`, headers: [`Authorization: Bearer ${k.token}`, "Accept: application/json"], body: null }, run))
  // A night begins the evening before, so its heart rate does too.
  const beats: Beats = { t: [], v: [] }
  const resting = new Map<string, number>()
  for (let d = addDays(from, -1); d <= to; d = addDays(d, 1)) {
    const raw = get(`/wellness-service/wellness/dailyHeartRate?date=${d}`)
    const b = beatsOf(raw)
    for (let i = 0; i < b.t.length; i++) {
      if (beats.t.length && b.t[i] <= beats.t[beats.t.length - 1]) continue
      beats.t.push(b.t[i])
      beats.v.push(b.v[i])
    }
    resting.set(d, numOf(objOf(raw).restingHeartRate))
  }
  const steps = new Map<string, number>()
  // Garmin gives at most 28 days of steps at a time.
  for (let a = from; a <= to; a = addDays(a, 28)) {
    const b = addDays(a, 27) < to ? addDays(a, 27) : to
    for (const s of listOf(get(`/usersummary-service/stats/steps/daily/${a}/${b}`))) steps.set(textOf(objOf(s).calendarDate).slice(0, 10), numOf(objOf(s).totalSteps))
  }
  const out: Trace[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = dayTrace({ id: `garmin:day:${d}`, ymd: d, source: "Garmin", steps: steps.get(d) ?? 0, resting: resting.get(d) ?? 0 }, beats)
    if (day) out.push(day)
    for (const n of nights(get(`/sleep-service/sleep/dailySleep?date=${d}`), d, beats)) out.push(n)
  }
  const PAGE = 50
  for (let at = 0; at < 1000; at += PAGE) {
    const list = listOf(get(`/activitylist-service/activities/search/activities?startDate=${from}&endDate=${to}&start=${at}&limit=${PAGE}`))
    for (const w of workouts(list, beats, units)) out.push(w)
    if (list.length < PAGE) break
  }
  return out
}
