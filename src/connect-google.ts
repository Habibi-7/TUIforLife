// Google Health: what Fitbit and Pixel watches record. The person makes their own Google app (free),
// signs in to it once in the browser, and usman reads through that. Only ever reads. The addresses
// and fields are from https://developers.google.com/health/reference/rest
import { createHash, randomBytes } from "node:crypto"
import { type Beats, dayTrace, isNap, nightTrace, workoutTrace } from "./connect-body.ts"
import { dayOf, isMissing, isoOf, line, type Runner, type Units, wallToMs } from "./connect-common.ts"
import { ask, type Answer, type GoogleKeys, listOf, numOf, objOf, textOf, utcOf } from "./connect-web.ts"
import { sportName, workoutTitle } from "./connect-workout.ts"
import { addDays } from "./model.ts"
import { DataError } from "./store.ts"
import type { Band, Trace } from "./traces.ts"

const HOST = "https://health.googleapis.com/v4/users/me/dataTypes"
const TOKENS = "https://oauth2.googleapis.com/token"
const SCOPES = ["activity_and_fitness", "health_metrics_and_measurements", "sleep"].map((s): string => `https://www.googleapis.com/auth/googlehealth.${s}.readonly`)
const MIN = 60000
const DAY = 24 * 60 * MIN
const failed = (why: string): Error => new Error(`Google Health: ${why}`)

// ---------- signing in ----------
/** The app from the file Google's console gives for a "Desktop app" client. */
export function googleApp(text: string): GoogleKeys {
  let raw: Record<string, unknown> = {}
  try {
    raw = objOf(JSON.parse(text))
  } catch {
    raw = {}
  }
  const app = objOf(raw.installed)
  if (raw.web) throw new DataError("google", 'this client is for a website: make one of the type "Desktop app"')
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(textOf(app.client_id)) || !textOf(app.client_secret)) throw new DataError("google", "isn't the JSON file Google gives for a Desktop app client")
  return { id: textOf(app.client_id), secret: textOf(app.client_secret), refresh: "", token: "", until: 0 }
}
const form = (fields: string[][]): string => fields.map((f): string => `${f[0]}=${encodeURIComponent(f[1])}`).join("&")

/** One sign-in: the page to open, and what proves the answer belongs to it. */
export interface SignIn {
  url: string
  port: number
  state: string
  verifier: string
}
export function startSignIn(k: GoogleKeys): SignIn {
  const verifier = randomBytes(32).toString("base64url")
  const state = randomBytes(16).toString("base64url")
  const port = 49152 + (randomBytes(2).readUInt16BE(0) % 16000)
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${form([
    ["client_id", k.id],
    ["redirect_uri", `http://127.0.0.1:${port}`],
    ["response_type", "code"],
    ["scope", SCOPES.join(" ")],
    ["access_type", "offline"],
    ["prompt", "consent"],
    ["state", state],
    ["code_challenge", challenge],
    ["code_challenge_method", "S256"],
  ])}`
  return { url, port, state, verifier }
}
/** The code in the first line of what the browser asked for ("GET /?state=…&code=… HTTP/1.1"), or "" when it's some other request. */
export function codeFrom(request: string, state: string): string {
  const m = /^GET \/\?(\S+) HTTP/.exec(request)
  if (!m) return ""
  const got = new Map<string, string>()
  for (const part of m[1].split("&")) {
    const eq = part.indexOf("=")
    if (eq > 0) got.set(part.slice(0, eq), part.slice(eq + 1))
  }
  // Another page on this computer could call the same address: only the answer to this sign-in counts.
  let mine = ""
  let code = ""
  try {
    mine = decodeURIComponent(got.get("state") ?? "")
    code = decodeURIComponent(got.get("code") ?? "")
  } catch {
    return ""
  }
  if (mine !== state) return ""
  if (got.get("error")) throw failed("the sign-in was cancelled")
  return code
}
const PAGE = "<!doctype html><meta charset=utf-8><title>usman</title><body style='font:18px system-ui;margin:20vh auto;max-width:24em'>Signed in. You can close this tab and go back to the terminal."
const REPLY = `HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${PAGE.length}\r\nConnection: close\r\n\r\n${PAGE}`
const WAIT = 5 * MIN
/** Waits up to five minutes for the browser to come back with the code. nc hears one call at a time, on this computer only. */
export function awaitCode(s: SignIn, run: Runner, clock: () => number = Date.now): string {
  const until = clock() + WAIT
  while (clock() < until) {
    let request = ""
    try {
      request = run("nc", ["-l", "127.0.0.1", String(s.port)], REPLY, Math.max(1000, until - clock()))
    } catch (err) {
      if (isMissing(err)) throw failed("signing in needs the nc program, which wasn't found")
      if (clock() >= until) break
      throw failed("couldn't wait for the browser's answer: try again")
    }
    const code = codeFrom(request, s.state)
    if (code) return code
  }
  throw failed("nobody signed in within five minutes. Again: usman connect google login")
}

function passFrom(a: Answer, k: GoogleKeys, now: number): GoogleKeys {
  const o = objOf(a.json)
  if (a.status !== 200 || !textOf(o.access_token)) {
    const why = textOf(o.error)
    if (why === "invalid_grant") throw failed("the sign-in ran out. Again: usman connect google login")
    if (why === "invalid_client") throw failed("Google doesn't know this app any more: download its file again and run usman connect google FILE")
    throw failed(`couldn't sign in (${a.status || "no answer"})`)
  }
  return { id: k.id, secret: k.secret, refresh: textOf(o.refresh_token) || k.refresh, token: textOf(o.access_token), until: now + Math.max(60, numOf(o.expires_in) - 300) * 1000 }
}
const TYPE = "Content-Type: application/x-www-form-urlencoded"
export function finishSignIn(k: GoogleKeys, s: SignIn, code: string, now: number, run: Runner): GoogleKeys {
  const body = form([["client_id", k.id], ["client_secret", k.secret], ["code", code], ["code_verifier", s.verifier], ["grant_type", "authorization_code"], ["redirect_uri", `http://127.0.0.1:${s.port}`]])
  const got = passFrom(ask("Google Health", { url: TOKENS, headers: [TYPE], body }, run), k, now)
  if (!got.refresh) throw failed("Google gave no lasting sign-in. Again: usman connect google login")
  return got
}
/** A new pass when the old one ran out: they last an hour. */
export function freshGoogle(k: GoogleKeys, now: number, run: Runner): GoogleKeys {
  if (!k.refresh) throw failed("not signed in yet: usman connect google login")
  if (k.token && now < k.until) return k
  const body = form([["client_id", k.id], ["client_secret", k.secret], ["refresh_token", k.refresh], ["grant_type", "refresh_token"]])
  return passFrom(ask("Google Health", { url: TOKENS, headers: [TYPE], body }, run), k, now)
}

// ---------- reading ----------
function check(a: Answer): Record<string, unknown> {
  if (a.status === 200) return objOf(a.json)
  const e = objOf(objOf(a.json).error)
  const reasons = listOf(e.details).map((d): string => textOf(objOf(d).reason))
  if (reasons.includes("ACCOUNT_NOT_LINKED")) throw failed("this Google account has no Google Health yet: sign in to the Google Health app on your phone first")
  if (reasons.includes("SERVICE_DISABLED")) throw failed("the Google Health API is off for your app: turn it on in Google's console, under APIs & Services")
  if (a.status === 401) throw failed("the sign-in was refused. Again: usman connect google login")
  if (a.status === 403) throw failed("not allowed: sign in again and tick every box (usman connect google login)")
  if (a.status === 429) throw failed("too many requests: try again in a while")
  throw failed(`unexpected answer (${a.status || "none"})`)
}
const civil = (ymd: string): string => `{"date":{"year":${Number(ymd.slice(0, 4))},"month":${Number(ymd.slice(5, 7))},"day":${Number(ymd.slice(8, 10))}}}`
function dateOf(v: unknown): string {
  const d = objOf(v)
  const p = (n: number): string => String(n).padStart(2, "0")
  return `${numOf(d.year)}-${p(numOf(d.month))}-${p(numOf(d.day))}`
}
const STAGES: Record<string, string> = { AWAKE: "Awake", RESTLESS: "Awake", LIGHT: "Light", ASLEEP: "Light", DEEP: "Deep", REM: "REM" }

/** Google's own number for a sleep or workout: it stays when the times are corrected later. */
function idOf(point: Record<string, unknown>, start: number): string {
  const name = textOf(point.dataPointName) || textOf(point.name)
  return /\/dataPoints\/[\w-]+$/.test(name) ? name.slice(name.lastIndexOf("/") + 1) : isoOf(start)
}

function night(point: Record<string, unknown>, beats: Beats): Trace | null {
  const s = objOf(point.sleep)
  const span = objOf(s.interval)
  const start = utcOf(span.startTime)
  const end = utcOf(span.endTime)
  if (!(end > start) || end - start > DAY) return null
  const bands: Band[] = []
  const total = new Map<string, number>()
  const parts = listOf(s.stages).map((x): Record<string, unknown> => objOf(x)).sort((a, b) => utcOf(a.startTime) - utcOf(b.startTime))
  for (const p of parts) {
    const name = STAGES[textOf(p.type)]
    const a = utcOf(p.startTime)
    const b = utcOf(p.endTime)
    if (!name || !(b > a)) continue
    total.set(name, (total.get(name) ?? 0) + (b - a) / MIN)
    const last = bands[bands.length - 1]
    if (last && last.name === name && Date.parse(last.end) >= a) last.end = isoOf(b)
    else bands.push({ start: isoOf(a), end: isoOf(b), name })
  }
  const asleep = numOf(objOf(s.summary).minutesAsleep) || (total.get("Light") ?? 0) + (total.get("Deep") ?? 0) + (total.get("REM") ?? 0)
  return nightTrace(
    { id: `google:sleep:${idOf(point, start)}`, source: "Google Health", start, end, asleep, deep: total.get("Deep") ?? 0, rem: total.get("REM") ?? 0, awake: total.get("Awake") ?? 0, hr: 0, oxygen: 0, score: 0, nap: isNap(start, asleep), bands },
    beats,
  )
}
function workout(point: Record<string, unknown>, beats: Beats, units: Units): Trace | null {
  const e = objOf(point.exercise)
  const span = objOf(e.interval)
  const start = utcOf(span.startTime)
  const end = utcOf(span.endTime)
  if (!(end > start) || end - start > 7 * DAY) return null
  const m = objOf(e.metricsSummary)
  const kind = textOf(e.exerciseType)
  const sport = sportName(kind === "ACTIVITY" ? "" : kind)
  const named = line(textOf(e.displayName), 80)
  // "Run" is only the kind of workout. Anything else is a name someone gave it.
  const title = !named || sportName(named) === sport ? workoutTitle(sport, start) : named
  return workoutTrace(
    { id: `google:workout:${idOf(point, start)}`, source: "Google Health", title, start, end },
    { sport, meters: numOf(m.distanceMillimeters) / 1000, seconds: parseFloat(textOf(e.activeDuration)) || (end - start) / 1000, climb: numOf(m.elevationGainMillimeters) / 1000, hr: numOf(m.averageHeartRateBeatsPerMinute), kcal: numOf(m.caloriesKcal) },
    beats,
    units,
  )
}

/** Everything Google Health has from `from` to `to`, both included. */
export function readGoogle(k: GoogleKeys, from: string, to: string, units: Units, run: Runner): Trace[] {
  const headers = [`Authorization: Bearer ${k.token}`, "Accept: application/json"]
  const all = (type: string, how: string, key: string, query: string[][], body: string | null): Record<string, unknown>[] => {
    const out: Record<string, unknown>[] = []
    let next = ""
    for (let page = 0; page < 40; page++) {
      // A page asked for in a body goes in the body; in an address, in the address.
      const more = next && body === null ? query.concat([["pageToken", next]]) : query
      const sent = next && body !== null ? `${body.slice(0, -1)},"pageToken":${JSON.stringify(next)}}` : body
      const url = `${HOST}/${type}/dataPoints${how}${more.length ? `?${form(more)}` : ""}`
      const got = check(ask("Google Health", { url, headers: body === null ? headers : headers.concat(["Content-Type: application/json"]), body: sent }, run))
      for (const p of listOf(got[key])) out.push(objOf(p))
      next = textOf(got.nextPageToken)
      if (!next) break
    }
    return out
  }
  const beats: Beats = { t: [], v: [] }
  // Five-minute averages, at most 14 days at a time. From the evening before: a night starts there.
  const last = wallToMs(addDays(to, 1), 0)
  for (let a = wallToMs(addDays(from, -1), 0); a < last; a += 14 * DAY) {
    const body = `{"range":{"startTime":"${isoOf(a)}","endTime":"${isoOf(Math.min(last, a + 14 * DAY))}"},"windowSize":"300s","pageSize":10000}`
    for (const p of all("heart-rate", ":rollUp", "rollupDataPoints", [], body)) {
      const t = (utcOf(p.startTime) + utcOf(p.endTime)) / 2
      const v = numOf(objOf(p.heartRate).beatsPerMinuteAvg)
      if (t > 0 && v > 20 && v < 260) {
        beats.t.push(t)
        beats.v.push(v)
      }
    }
  }
  const order = beats.t.map((_t, i): number => i).sort((a, b) => beats.t[a] - beats.t[b])
  const sorted: Beats = { t: order.map((i): number => beats.t[i]), v: order.map((i): number => beats.v[i]) }

  const steps = new Map<string, number>()
  for (let a = from; a <= to; a = addDays(a, 90)) {
    const b = addDays(a, 90) <= to ? addDays(a, 90) : addDays(to, 1)
    for (const p of all("steps", ":dailyRollUp", "rollupDataPoints", [], `{"range":{"start":${civil(a)},"end":${civil(b)}},"windowSizeDays":1}`)) steps.set(dateOf(objOf(p.civilStartTime).date), numOf(objOf(p.steps).countSum))
  }
  const resting = new Map<string, number>()
  for (const p of all("daily-resting-heart-rate", "", "dataPoints", [["filter", `daily_resting_heart_rate.date >= "${from}" AND daily_resting_heart_rate.date < "${addDays(to, 1)}"`]], null)) {
    const r = objOf(p.dailyRestingHeartRate)
    resting.set(dateOf(r.date), numOf(r.beatsPerMinute))
  }
  const out: Trace[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = dayTrace({ id: `google:day:${d}`, ymd: d, source: "Google Health", steps: steps.get(d) ?? 0, resting: resting.get(d) ?? 0 }, sorted)
    if (day) out.push(day)
  }
  // Google's local times are the watch's zone, not always usman's: a day's slack, then checked here.
  const wide = (field: string): string[][] => [["filter", `${field} >= "${addDays(from, -1)}" AND ${field} < "${addDays(to, 2)}"`], ["pageSize", "25"]]
  const mine = (t: Trace | null): boolean => t !== null && dayOf(Date.parse(t.end)) >= from && dayOf(Date.parse(t.end)) <= to
  for (const p of all("sleep", ":reconcile", "dataPoints", wide("sleep.interval.civil_end_time"), null)) {
    const t = night(p, sorted)
    if (t && mine(t)) out.push(t)
  }
  for (const p of all("exercise", ":reconcile", "dataPoints", wide("exercise.interval.civil_start_time"), null)) {
    const t = workout(p, sorted, units)
    if (t && mine(t)) out.push(t)
  }
  return out
}
