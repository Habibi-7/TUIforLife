// A small iCalendar (.ics) reader: what calendar apps' private feed links serve (Google, Outlook,
// iCloud, Fastmail…). It turns a feed into timed events within a window, expanding repeats.
//
// Covers: VEVENT with DTSTART/DTEND or DURATION; UTC, TZID (IANA, and common Windows names) and
// floating times; RRULE with FREQ DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY
// (with ordinals like 2TU or -1FR for monthly/yearly), BYMONTHDAY, BYMONTH; EXDATE; single
// occurrences moved or renamed (RECURRENCE-ID); STATUS:CANCELLED. All-day events are skipped:
// they aren't time blocks. Rarer rule parts (BYSETPOS, BYWEEKNO, BYHOUR…) are ignored.
// Pure: no I/O, so it's tested directly and compiles into the native binary.
import type { CalEvent } from "./model.ts"

interface Prop {
  name: string
  params: Record<string, string>
  value: string
}
interface LocalTime {
  y: number
  mo: number
  d: number
  h: number
  mi: number
  s: number
  /** "Z" for UTC, an IANA zone, or undefined for floating (the person's own zone). */
  tz: string | undefined
  date: boolean
}
interface Rule {
  freq: string
  interval: number
  count: number | undefined
  until: number | undefined
  byday: { n: number; wd: number }[]
  bymonthday: number[]
  bymonth: number[]
}
interface VEvent {
  uid: string
  summary: string
  start: LocalTime
  end: LocalTime | undefined
  durationMs: number | undefined
  rule: Rule | undefined
  exdates: number[]
  recurrenceId: number | undefined
  cancelled: boolean
}

/** Windows zone names some feeds (Outlook) use, to IANA. */
const WINDOWS_ZONES: Record<string, string> = {
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "US Eastern Standard Time": "America/Indiana/Indianapolis",
  "GMT Standard Time": "Europe/London",
  "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest",
  "E. Europe Standard Time": "Europe/Bucharest",
  "Turkey Standard Time": "Europe/Istanbul",
  "Arabian Standard Time": "Asia/Dubai",
  "India Standard Time": "Asia/Kolkata",
  "China Standard Time": "Asia/Shanghai",
  "Tokyo Standard Time": "Asia/Tokyo",
  "AUS Eastern Standard Time": "Australia/Sydney",
  UTC: "UTC",
}
const WD: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
const DAY = 86400000

function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c))
}

/** Unfolds lines and splits each into name, params and value. */
function props(text: string): Prop[] {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n")
  const out: Prop[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    // The value starts at the first ':' outside a quoted parameter.
    let q = false
    let i = 0
    for (; i < line.length; i++) {
      const c = line[i]
      if (c === '"') q = !q
      else if (c === ":" && !q) break
    }
    if (i >= line.length) continue
    const head = line.slice(0, i).split(";")
    const params: Record<string, string> = {}
    for (const p of head.slice(1)) {
      const eq = p.indexOf("=")
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "")
    }
    out.push({ name: head[0].toUpperCase(), params, value: line.slice(i + 1) })
  }
  return out
}

function zoneOf(tzid: string | undefined): string | undefined {
  if (!tzid) return undefined
  const z = WINDOWS_ZONES[tzid] ?? tzid.replace(/^\/[^/]*\//, "")
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z })
    return z
  } catch {
    return undefined
  }
}

function parseTime(p: Prop): LocalTime | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(p.value.trim())
  if (!m) return undefined
  const date = !m[4] || p.params.VALUE === "DATE"
  return {
    y: Number(m[1]),
    mo: Number(m[2]),
    d: Number(m[3]),
    h: date ? 0 : Number(m[4]),
    mi: date ? 0 : Number(m[5]),
    s: date ? 0 : Number(m[6]),
    tz: m[7] ? "Z" : zoneOf(p.params.TZID),
    date,
  }
}

const offsetFormats = new Map<string, Intl.DateTimeFormat>()
/** Minutes a zone is ahead of UTC at an instant. */
function offsetMin(ms: number, tz: string): number {
  let f = offsetFormats.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    offsetFormats.set(tz, f)
  }
  const m = /(\d{4})-(\d{2})-(\d{2}),?\s+(\d{2}):(\d{2}):(\d{2})/.exec(f.format(new Date(ms)))
  if (!m) return 0
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]) % 24, Number(m[5]), Number(m[6]))
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000)
}

/** A wall time in a zone as a UTC instant (ms). Floating times use `home`. */
function toUtc(t: LocalTime, home: string): number {
  const wall = Date.UTC(t.y, t.mo - 1, t.d, t.h, t.mi, t.s)
  if (t.tz === "Z") return wall
  const tz = t.tz ?? home
  let ms = wall - offsetMin(wall, tz) * 60000
  // Once more, for instants near a daylight-saving change.
  ms = wall - offsetMin(ms, tz) * 60000
  return ms
}

function duration(v: string): number | undefined {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim())
  if (!m) return undefined
  const ms = ((Number(m[2] || 0) * 7 + Number(m[3] || 0)) * 24 * 3600 + Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0)) * 1000
  return m[1] === "-" ? -ms : ms
}

function parseRule(v: string, home: string, startTz: string | undefined): Rule | undefined {
  const parts: Record<string, string> = {}
  for (const kv of v.split(";")) {
    const eq = kv.indexOf("=")
    if (eq > 0) parts[kv.slice(0, eq).toUpperCase()] = kv.slice(eq + 1)
  }
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(parts.FREQ)) return undefined
  let until: number | undefined
  if (parts.UNTIL) {
    const t = parseTime({ name: "UNTIL", params: {}, value: parts.UNTIL })
    if (t) until = t.date ? toUtc({ y: t.y, mo: t.mo, d: t.d, h: 23, mi: 59, s: 59, tz: startTz, date: false }, home) : toUtc(t, home)
  }
  const nums = (s: string | undefined) => (s ? s.split(",").map(Number).filter((n) => Number.isInteger(n) && n !== 0) : [])
  const byday = (parts.BYDAY ? parts.BYDAY.split(",") : [])
    .map((x) => /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ n: m[1] ? Number(m[1]) : 0, wd: WD[m[2]] }))
  return {
    freq: parts.FREQ,
    interval: Math.max(1, Number(parts.INTERVAL || 1) || 1),
    count: parts.COUNT ? Number(parts.COUNT) : undefined,
    until,
    byday,
    bymonthday: nums(parts.BYMONTHDAY),
    bymonth: nums(parts.BYMONTH),
  }
}

function events(text: string, home: string): VEvent[] {
  const out: VEvent[] = []
  let cur: Prop[] | null = null
  let depth = 0
  for (const p of props(text)) {
    if (p.name === "BEGIN" && p.value.toUpperCase() === "VEVENT") {
      cur = []
      depth = 0
      continue
    }
    if (!cur) continue
    // Skip nested components (VALARM) inside an event.
    if (p.name === "BEGIN") {
      depth++
      continue
    }
    if (p.name === "END" && depth > 0) {
      depth--
      continue
    }
    if (depth > 0) continue
    if (p.name === "END" && p.value.toUpperCase() === "VEVENT") {
      const get = (n: string) => cur!.find((x) => x.name === n)
      const ds = get("DTSTART")
      const start = ds ? parseTime(ds) : undefined
      if (start) {
        const de = get("DTEND")
        const du = get("DURATION")
        const rr = get("RRULE")
        const rid = get("RECURRENCE-ID")
        const ridTime = rid ? parseTime(rid) : undefined
        const ex: number[] = []
        for (const x of cur.filter((y) => y.name === "EXDATE")) {
          for (const v of x.value.split(",")) {
            const t = parseTime({ name: "EXDATE", params: x.params, value: v })
            if (t) ex.push(toUtc(t.date ? { y: t.y, mo: t.mo, d: t.d, h: start.h, mi: start.mi, s: start.s, tz: start.tz, date: false } : t, home))
          }
        }
        out.push({
          uid: (get("UID")?.value ?? "").trim() || `${start.y}${start.mo}${start.d}${start.h}${start.mi}-${get("SUMMARY")?.value ?? ""}`,
          summary: unescapeText(get("SUMMARY")?.value ?? "").trim() || "(untitled)",
          start,
          end: de ? parseTime(de) : undefined,
          durationMs: du ? duration(du.value) : undefined,
          rule: rr ? parseRule(rr.value, home, start.tz) : undefined,
          exdates: ex,
          recurrenceId: ridTime ? toUtc(ridTime, home) : undefined,
          cancelled: (get("STATUS")?.value ?? "").trim().toUpperCase() === "CANCELLED",
        })
      }
      cur = null
      continue
    }
    cur.push(p)
  }
  return out
}

/** Day number (days since 1970-01-01) of a calendar date. */
const dayNum = (y: number, mo: number, d: number) => Math.floor(Date.UTC(y, mo - 1, d) / DAY)
const fromDayNum = (n: number) => {
  const t = new Date(n * DAY)
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() }
}
const daysInMonth = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate()

/** Whether a date's weekday matches a BYDAY entry, ordinal counted within its month (or year). */
function weekdayMatches(e: { n: number; wd: number }, date: { y: number; mo: number; d: number; wd: number }, inYear: boolean): boolean {
  if (e.wd !== date.wd) return false
  if (!e.n) return true
  if (inYear) {
    const doy = dayNum(date.y, date.mo, date.d) - dayNum(date.y, 1, 1)
    const total = dayNum(date.y + 1, 1, 1) - dayNum(date.y, 1, 1)
    return e.n > 0 ? Math.floor(doy / 7) + 1 === e.n : Math.floor((total - 1 - doy) / 7) + 1 === -e.n
  }
  const last = daysInMonth(date.y, date.mo)
  return e.n > 0 ? Math.floor((date.d - 1) / 7) + 1 === e.n : Math.floor((last - date.d) / 7) + 1 === -e.n
}

/** The dates (as day numbers) a rule produces from its start, up to `lastDay`. */
function ruleDays(ev: VEvent, rule: Rule, lastDay: number, home: string): number[] {
  const s = ev.start
  const first = dayNum(s.y, s.mo, s.d)
  const startWd = fromDayNum(first).wd
  // Weeks start on Monday for WEEKLY intervals.
  const weekOf = (n: number) => Math.floor((n - 4) / 7)
  const out: number[] = []
  let produced = 0
  const cap = Math.min(lastDay, first + 366 * 30)
  for (let n = first; n <= cap; n++) {
    const date = fromDayNum(n)
    let ok = false
    if (rule.freq === "DAILY") {
      ok = (n - first) % rule.interval === 0
      if (ok && rule.byday.length) ok = rule.byday.some((b) => b.wd === date.wd)
      if (ok && rule.bymonth.length) ok = rule.bymonth.includes(date.mo)
    } else if (rule.freq === "WEEKLY") {
      ok = (weekOf(n) - weekOf(first)) % rule.interval === 0
      if (ok) ok = rule.byday.length ? rule.byday.some((b) => b.wd === date.wd) : date.wd === startWd
      if (ok && rule.bymonth.length) ok = rule.bymonth.includes(date.mo)
    } else if (rule.freq === "MONTHLY") {
      const months = (date.y - s.y) * 12 + (date.mo - s.mo)
      ok = months % rule.interval === 0
      if (ok) {
        if (rule.bymonthday.length) {
          const last = daysInMonth(date.y, date.mo)
          ok = rule.bymonthday.some((md) => (md > 0 ? md === date.d : last + md + 1 === date.d))
          if (ok && rule.byday.length) ok = rule.byday.some((b) => weekdayMatches(b, date, false))
        } else if (rule.byday.length) ok = rule.byday.some((b) => weekdayMatches(b, date, false))
        else ok = date.d === s.d
      }
    } else {
      ok = (date.y - s.y) % rule.interval === 0
      if (ok) ok = rule.bymonth.length ? rule.bymonth.includes(date.mo) : rule.byday.length && !rule.bymonthday.length ? true : date.mo === s.mo
      if (ok) {
        if (rule.bymonthday.length) ok = rule.bymonthday.includes(date.d)
        else if (rule.byday.length) ok = rule.byday.some((b) => weekdayMatches(b, date, !rule.bymonth.length))
        else ok = date.d === s.d
      }
    }
    if (!ok) continue
    if (rule.until !== undefined && toUtc({ y: date.y, mo: date.mo, d: date.d, h: s.h, mi: s.mi, s: s.s, tz: s.tz, date: false }, home) > rule.until) break
    // DTSTART always counts as the first occurrence, even if the rule wouldn't produce it.
    out.push(n)
    produced++
    if (rule.count !== undefined && produced >= rule.count) break
  }
  if (!out.length || out[0] !== first) {
    out.unshift(first)
    if (rule.count !== undefined && out.length > rule.count) out.pop()
  }
  return out
}

/**
 * The timed events of a feed that start within [fromMs, toMs), as CalEvents of calendar `name`.
 * `home` is the person's time zone, for times with none.
 */
export function icsEvents(text: string, name: string, fromMs: number, toMs: number, home: string): CalEvent[] {
  const all = events(text, home)
  const overrides = new Map<string, VEvent>()
  for (const e of all) if (e.recurrenceId !== undefined) overrides.set(`${e.uid}@${e.recurrenceId}`, e)
  const out: CalEvent[] = []
  const iso = (ms: number) => new Date(ms).toISOString()
  const push = (e: VEvent, startMs: number, key: string) => {
    if (e.cancelled || e.start.date) return
    const endMs = e.end ? toUtc(e.end, home) + (startMs - toUtc(e.start, home)) : startMs + (e.durationMs ?? 0)
    if (startMs < fromMs || startMs >= toMs) return
    out.push({ id: `ics:${name}:${key}`, title: e.summary, starts_at: iso(startMs), ends_at: iso(Math.max(endMs, startMs)), calendar: { id: `ics:${name}`, name } })
  }
  const lastDay = Math.floor(toMs / DAY) + 1
  for (const e of all) {
    if (e.recurrenceId !== undefined) {
      // A moved or renamed occurrence: shown at its own time if its series doesn't show it.
      const series = all.find((x) => x.uid === e.uid && x.recurrenceId === undefined)
      if (!series || !series.rule) push(e, toUtc(e.start, home), `${e.uid}@${iso(e.recurrenceId)}`)
      continue
    }
    if (!e.rule) {
      push(e, toUtc(e.start, home), e.uid)
      continue
    }
    const ex = new Set(e.exdates)
    for (const n of ruleDays(e, e.rule, lastDay, home)) {
      const date = fromDayNum(n)
      const occ = toUtc({ y: date.y, mo: date.mo, d: date.d, h: e.start.h, mi: e.start.mi, s: e.start.s, tz: e.start.tz, date: false }, home)
      if (ex.has(occ)) continue
      const key = `${e.uid}@${iso(occ)}`
      const moved = overrides.get(`${e.uid}@${occ}`)
      if (moved) push(moved, toUtc(moved.start, home), key)
      else push(e, occ, key)
    }
  }
  return out.sort((a, b) => (a.starts_at < b.starts_at ? -1 : a.starts_at > b.starts_at ? 1 : 0))
}
