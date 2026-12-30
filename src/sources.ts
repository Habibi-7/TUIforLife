// Read-only fetches from the person's optional connections, with timeouts, plus the cache of the
// last good fetch. Every source is optional and set up in config.json:
//   - calendars from private iCal links (Google, Outlook, iCloud…), fetched with curl;
//   - HEY calendars, with `hey event week <date> --json`.
// Nothing here writes anywhere but cache.json. The one other command is opening a card's link.
// A feed link is a secret: it's passed to curl as an argument (no shell) and never appears in errors.
import { execFile, execFileSync } from "node:child_process"
import { homedir, platform } from "node:os"
import { join } from "node:path"
import { type Config, redact } from "./config.ts"
import { icsEvents } from "./ics.ts"
import { addDays, type CalEvent, readJson, weekday, zoned } from "./model.ts"
import { writeSecure } from "./store.ts"

export interface Cache {
  calendar: { events: CalEvent[]; fetchedAt: number }
  layout: Layout
}
/** The sizes dragged by hand, in cells (null is automatic), and whether the key hints show. Kept with the cache: losing them costs nothing. */
export interface Layout {
  /** The side panel's width, and the curve's height in it. */
  side: number | null
  chart: number | null
  /** The strip under the plan, on a narrow screen. */
  strip: number | null
  /** Minutes per row in the lanes. */
  zoom: number | null
  /** How many days the levers and habits show; 14 when not set. */
  days: number | null
  /** Whether the key hints take the bottom row (s). */
  hints: boolean
}
/** A calendar fetch: the events, which sources answered, and what went wrong with the rest. */
export interface Fetched {
  events: CalEvent[]
  /** "hey", or "ics:<name>", for each source that answered. */
  sources: string[]
  errors: string[]
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd: homedir() }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout))
    })
  })
}
function runSync(cmd: string, args: string[], timeoutMs: number): string {
  return String(execFileSync(cmd, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd: homedir() }))
}

/** A short reason a command failed. `secret` (a feed link) is never part of it. */
function brief(err: unknown, secret?: string): string {
  const e = err as { code?: string | number; killed?: boolean; status?: number; message?: string }
  let msg: string
  if (e && e.killed) msg = "timed out"
  else if (e && e.code === "ENOENT") msg = "command not found"
  else if (secret && e && (e.status === 22 || /\(22\)/.test(e.message ?? ""))) msg = "the link was refused (check it's the private/secret address)"
  else if (secret && e && (e.status === 6 || e.status === 7 || e.status === 28)) msg = "couldn't reach the server"
  else if (secret) msg = "couldn't fetch the feed"
  else msg = e && e.message ? e.message.split("\n")[0] : String(err)
  if (secret) msg = msg.split(secret).join(redact(secret))
  return msg.length > 70 ? msg.slice(0, 67) + "..." : msg
}

/** The local days a fetch covers: the Monday-to-Sunday week that `ymd` falls in. */
export function weekOf(ymd: string): { from: string; to: string } {
  const from = addDays(ymd, -weekday(ymd))
  return { from, to: addDays(from, 6) }
}

// ---------- HEY ----------
function parseHey(out: string): CalEvent[] {
  const j = JSON.parse(out) as { data?: { id: number; title?: string; starts_at: string; ends_at: string; calendar?: { id: number; name: string } }[] }
  if (!Array.isArray(j.data)) throw new Error("unexpected HEY output")
  return j.data.map((e) => ({
    id: `hey:${e.id}`,
    title: String(e.title || ""),
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    calendar: { id: `hey:${e.calendar ? e.calendar.id : 0}`, name: e.calendar ? e.calendar.name : "" },
  }))
}
const heyArgs = (ymd: string) => ["event", "week", ymd, "--json"]

// ---------- iCal links ----------
const curlArgs = (url: string) => ["-fsSL", "--max-time", "20", "--proto", "=https,http", "-A", "usman", url]
function feedEvents(text: string, name: string, ymd: string, c: Config): CalEvent[] {
  const w = weekOf(ymd)
  // A day either side, so every event on the week's local days is caught whatever the offset.
  const evs = icsEvents(text, name, Date.parse(`${addDays(w.from, -1)}T00:00:00Z`), Date.parse(`${addDays(w.to, 2)}T00:00:00Z`), c.timeZone)
  return evs.filter((e) => {
    const d = zoned(new Date(e.starts_at)).ymd
    return d >= w.from && d <= w.to
  })
}

/** Every configured calendar for the week of `ymd`, fetched side by side. */
export async function fetchEvents(c: Config, ymd: string): Promise<Fetched> {
  const jobs: Promise<{ source: string; events: CalEvent[] }>[] = []
  if (c.hey) {
    const bin = c.hey.bin ?? "hey"
    jobs.push(
      run(bin, heyArgs(ymd), 30000).then(
        (out) => ({ source: "hey", events: parseHey(out) }),
        (err) => Promise.reject(new Error("HEY: " + brief(err))),
      ),
    )
  }
  for (const f of c.ics) {
    jobs.push(
      run("curl", curlArgs(f.url), 25000).then(
        (out) => ({ source: `ics:${f.name}`, events: feedEvents(out, f.name, ymd, c) }),
        (err) => Promise.reject(new Error(`${f.name}: ${brief(err, f.url)}`)),
      ),
    )
  }
  const settled = await Promise.allSettled(jobs)
  const out: Fetched = { events: [], sources: [], errors: [] }
  for (const s of settled) {
    if (s.status === "fulfilled") {
      out.sources.push(s.value.source)
      out.events.push(...s.value.events)
    } else out.errors.push((s.reason as Error).message)
  }
  return out
}

/** The same fetch, waiting for each source in turn: for the CLI's `usman sync`. */
export function fetchEventsSync(c: Config, ymd: string): Fetched {
  const out: Fetched = { events: [], sources: [], errors: [] }
  if (c.hey) {
    try {
      out.events.push(...parseHey(runSync(c.hey.bin ?? "hey", heyArgs(ymd), 30000)))
      out.sources.push("hey")
    } catch (err) {
      out.errors.push("HEY: " + brief(err))
    }
  }
  for (const f of c.ics) {
    try {
      out.events.push(...feedEvents(runSync("curl", curlArgs(f.url), 25000), f.name, ymd, c))
      out.sources.push(`ics:${f.name}`)
    } catch (err) {
      out.errors.push(`${f.name}: ${brief(err, f.url)}`)
    }
  }
  return out
}

/** Which source an event came from: "hey" or "ics:<name>". */
export const sourceOf = (e: CalEvent) => (e.calendar.id.startsWith("hey:") ? "hey" : e.calendar.id)

/**
 * Cached events with a fresh fetch laid over them: for each source that answered, its cached
 * events in the fetched week are replaced. Sources that failed keep what was cached.
 */
export function mergeEvents(cached: CalEvent[], fresh: Fetched, ymd: string): CalEvent[] {
  const w = weekOf(ymd)
  const answered = new Set(fresh.sources)
  return cached
    .filter((e) => {
      if (!answered.has(sourceOf(e))) return true
      const d = zoned(new Date(e.starts_at)).ymd
      return d < w.from || d > w.to
    })
    .concat(fresh.events)
}

/** Opens a link in the browser: `open` on macOS, `xdg-open` elsewhere. Only http(s) links. */
export function openUrl(url: string): Promise<void> {
  if (!/^https?:\/\//.test(url)) return Promise.reject(new Error("not a web link"))
  return run(platform() === "darwin" ? "/usr/bin/open" : "xdg-open", [url], 5000).then(() => undefined)
}

/** The Mac's own window for choosing files, for pictures: their paths, or none when it was closed. */
export function pickPictures(): Promise<string[]> {
  const script = ["activate", 'set picked to choose file with prompt "Add photos to this event" of type {"public.image"} with multiple selections allowed', 'set out to ""', "repeat with f in picked", "set out to out & POSIX path of f & linefeed", "end repeat", "return out"]
  return run("/usr/bin/osascript", script.flatMap((l) => ["-e", l]), 10 * 60000)
    .then((out) => out.split("\n").filter((p) => p.startsWith("/")))
    .catch((): string[] => [])
}

export function loadCache(dataDir: string): Cache {
  const c = readJson<Partial<Cache>>(join(dataDir, "cache.json"), {})
  // An older cache (from before sources were tagged) is dropped: it's only a cache.
  const events = c.calendar && Array.isArray(c.calendar.events) && c.calendar.events.every((e) => typeof e.id === "string") ? c.calendar : { events: [], fetchedAt: 0 }
  const size = (v: unknown): number | null => (typeof v === "number" && v > 0 ? Math.round(v) : null)
  const l = c.layout
  return {
    calendar: events,
    layout: { side: size(l?.side), chart: size(l?.chart), strip: size(l?.strip), zoom: size(l?.zoom), days: size(l?.days), hints: l?.hints === true },
  }
}

export function saveCache(dataDir: string, cache: Cache): void {
  try {
    writeSecure(join(dataDir, "cache.json"), JSON.stringify(cache))
  } catch (_) {
    // A cache we can't write is not worth stopping for.
  }
}
