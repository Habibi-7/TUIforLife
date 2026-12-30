// The person's setup, in <data>/config.json: time zone, name, and the optional connections
// (calendars, cards, ActivityWatch privacy). Nothing in the code assumes a particular person or
// service: with no config at all, usman runs on the system time zone with no connections, and
// plans come only from the CLI (you or an agent).
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { type AllOf, type Kind, setCalendarLookup, setCardsUrl, setTimeZone, systemTimeZone, validTimeZone } from "./model.ts"
export { systemTimeZone, validTimeZone }
import { DataError, kindOf, KINDS, writeSecure } from "./store.ts"
import { setPrivate } from "./aw.ts"
import { setGameStart } from "./compound.ts"

/** How a calendar's events become blocks: the name shown, the lane, whether "(card N)" links a card, the color. */
export interface CalendarSetup {
  /** The calendar's name on blocks, e.g. "School". */
  name: string
  /** The lane its events go in. A "(card N)" in a title makes a lever instead, unless cards is false. */
  kind: Kind | undefined
  cards: boolean | undefined
  /** #rrggbb for its blocks. */
  color: string | undefined
}
/** A calendar read from its private iCal (.ics) link: Google, Outlook, iCloud, Fastmail and most others. */
interface IcsCalendar extends CalendarSetup {
  /** The secret address. It's a password: never logged, shown or committed. */
  url: string
}
/** Asking the AI by pointing: which program answers. */
export interface Ai {
  on: boolean
  /** The program, default "claude". */
  bin: string | undefined
  /** The model it's told to use; its own default when unset. */
  model: string | undefined
}
export interface Config {
  /** The person's first name, for the screen. Optional. */
  name: string | undefined
  /** IANA time zone, e.g. "America/New_York". Defaults to the system's. */
  timeZone: string
  /** The day the compounding game starts (YYYY-MM-DD). Defaults to the first day anything was logged. */
  start: string | undefined
  /** Calendars from iCal links. */
  ics: IcsCalendar[]
  /** HEY calendars, read with the `hey` CLI: by HEY calendar id. */
  hey: { bin: string | undefined; calendars: Record<string, CalendarSetup> } | undefined
  /** Where a block's card number links: a URL with {n} for the number. */
  cardsUrl: string | undefined
  /** The Fizzy card panel, read with the `fizzy` CLI. */
  fizzy: { bin: string | undefined; board: string; columns: string[] } | undefined
  /** Window titles ActivityWatch must never show: regexes; a match shows as `label`. */
  private: { label: string; patterns: string[] }
  /** Kilometers or miles, for workouts imported from now on. */
  units: "km" | "mi"
  /** The Last.fm account songs are read from. The key is a secret, like a calendar link. */
  lastfm: { user: string; key: string } | undefined
  /** Whether the dashboard notes what the Mac's Music and Spotify apps play. */
  playing: boolean
  ai: Ai
}

export const configPath = (dir: string) => join(dir, "config.json")

/** A config that breaks a rule. It's a DataError, so the CLI exits 3 and names the field. */
class ConfigError extends DataError {
  constructor(field: string, message: string) {
    super(field ? `config.${field}` : "config", message)
  }
}

export function defaultConfig(): Config {
  return { name: undefined, timeZone: systemTimeZone(), start: undefined, ics: [], hey: undefined, cardsUrl: undefined, fizzy: undefined, private: { label: "Private", patterns: [] }, units: "km", lastfm: undefined, playing: false, ai: { on: true, bin: undefined, model: undefined } }
}

/** The one way to copy a config: `c` with the fields in `p` over it, for the same reasons as rowOf in model.ts. */
export function configOf(c: Config, p: Partial<Config> = {}): Config {
  const out: AllOf<Config> = {
    name: "name" in p ? p.name : c.name,
    timeZone: p.timeZone ?? c.timeZone,
    start: "start" in p ? p.start : c.start,
    ics: p.ics ?? c.ics,
    hey: "hey" in p ? p.hey : c.hey,
    cardsUrl: "cardsUrl" in p ? p.cardsUrl : c.cardsUrl,
    fizzy: "fizzy" in p ? p.fizzy : c.fizzy,
    private: p.private ?? c.private,
    units: p.units ?? c.units,
    lastfm: "lastfm" in p ? p.lastfm : c.lastfm,
    playing: p.playing ?? c.playing,
    ai: p.ai ?? c.ai,
  }
  return out
}

/** A feed link as fetched: webcal:// is https://. Anything but http(s) is refused. */
export function feedUrl(url: string): string {
  const u = url.trim().replace(/^webcal:\/\//i, "https://")
  if (!/^https?:\/\/[^\s]+$/i.test(u)) throw new ConfigError("ics.url", "must be an https:// (or webcal://) link")
  return u
}
/** A secret link as it may be shown: its host only. */
export const redact = (url: string) => {
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(url)
  return m ? `${m[1]}/…(hidden)` : "(hidden)"
}

const str = (v: unknown, field: string, required = false): string | undefined => {
  if (v === undefined || v === null || v === "") {
    if (required) throw new ConfigError(field, "is required")
    return undefined
  }
  if (typeof v !== "string") throw new ConfigError(field, "must be text")
  return v.trim() || undefined
}
const color = (v: unknown, field: string) => {
  const c = str(v, field)
  if (c !== undefined && !/^#[0-9a-f]{6}$/i.test(c)) throw new ConfigError(field, "must be #rrggbb")
  return c?.toLowerCase()
}
function setup(raw: unknown, field: string): CalendarSetup {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const name = str(r.name, `${field}.name`, true)!
  const written = str(r.kind, `${field}.kind`)
  const kind = written === undefined ? undefined : (kindOf(written) ?? undefined)
  if (written !== undefined && !kind) throw new ConfigError(`${field}.kind`, `must be one of ${KINDS.join(", ")}`)
  if (r.cards !== undefined && typeof r.cards !== "boolean") throw new ConfigError(`${field}.cards`, "must be true or false")
  return { name, kind, cards: r.cards as boolean | undefined, color: color(r.color, `${field}.color`) }
}

export function checkConfig(raw: unknown): Config {
  if (!raw || typeof raw !== "object") throw new ConfigError("", "must be an object")
  const r = raw as Record<string, unknown>
  const timeZone = str(r.timeZone, "timeZone") ?? systemTimeZone()
  if (!validTimeZone(timeZone)) throw new ConfigError("timeZone", `"${timeZone}" is not a time zone (use a name like America/New_York)`)
  if (r.ics !== undefined && !Array.isArray(r.ics)) throw new ConfigError("ics", "must be a list")
  const ics = ((r.ics as unknown[]) || []).map((x, i): IcsCalendar => {
    const s = setup(x, `ics[${i}]`)
    const url = feedUrl(str((x as Record<string, unknown>).url, `ics[${i}].url`, true)!)
    return { name: s.name, kind: s.kind, cards: s.cards, color: s.color, url }
  })
  const names = new Set<string>()
  for (const c of ics) {
    if (names.has(c.name.toLowerCase())) throw new ConfigError("ics", `two calendars are named "${c.name}"`)
    names.add(c.name.toLowerCase())
  }
  let hey: Config["hey"]
  if (r.hey !== undefined && r.hey !== null) {
    const h = r.hey as Record<string, unknown>
    const cals: Record<string, CalendarSetup> = {}
    for (const [id, v] of Object.entries((h.calendars as Record<string, unknown>) || {})) cals[id] = setup(v, `hey.calendars.${id}`)
    hey = { bin: str(h.bin, "hey.bin"), calendars: cals }
  }
  const cardsUrl = str(r.cardsUrl, "cardsUrl")
  if (cardsUrl !== undefined && (!/^https?:\/\//.test(cardsUrl) || !cardsUrl.includes("{n}"))) throw new ConfigError("cardsUrl", "must be an http(s) link with {n} where the card number goes")
  let fizzy: Config["fizzy"]
  if (r.fizzy !== undefined && r.fizzy !== null) {
    const f = r.fizzy as Record<string, unknown>
    const cols = f.columns === undefined ? ["Today", "In Progress"] : f.columns
    if (!Array.isArray(cols) || !cols.every((c) => typeof c === "string")) throw new ConfigError("fizzy.columns", "must be a list of column names")
    fizzy = { bin: str(f.bin, "fizzy.bin"), board: str(f.board, "fizzy.board", true)!, columns: cols as string[] }
  }
  const p = (r.private && typeof r.private === "object" ? r.private : {}) as Record<string, unknown>
  const patterns = p.patterns === undefined ? [] : p.patterns
  if (!Array.isArray(patterns) || !patterns.every((x) => typeof x === "string")) throw new ConfigError("private.patterns", "must be a list of regexes")
  for (const x of patterns as string[]) {
    try {
      new RegExp(x)
    } catch {
      throw new ConfigError("private.patterns", `"${x}" is not a valid regex`)
    }
  }
  const units = str(r.units, "units") ?? "km"
  if (units !== "km" && units !== "mi") throw new ConfigError("units", "must be km or mi")
  let lastfm: Config["lastfm"]
  if (r.lastfm !== undefined && r.lastfm !== null) {
    const l = r.lastfm as Record<string, unknown>
    const user = str(l.user, "lastfm.user", true)!
    const key = str(l.key, "lastfm.key", true)!
    if (!/^[A-Za-z][\w-]{1,63}$/.test(user)) throw new ConfigError("lastfm.user", "must be a Last.fm user name")
    // The message never repeats the key.
    if (!/^[0-9a-f]{32}$/i.test(key)) throw new ConfigError("lastfm.key", "must be the 32 letters and digits Last.fm calls the API key")
    lastfm = { user, key }
  }
  const yes = (v: unknown, field: string, usual: boolean): boolean => {
    if (v === undefined || v === null) return usual
    if (typeof v !== "boolean") throw new ConfigError(field, "must be true or false")
    return v
  }
  const ai = (r.ai && typeof r.ai === "object" ? r.ai : {}) as Record<string, unknown>
  const start = str(r.start, "start")
  if (start !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new ConfigError("start", "must be a date, YYYY-MM-DD")
  return {
    name: str(r.name, "name"),
    timeZone,
    start,
    ics,
    hey,
    cardsUrl,
    fizzy,
    private: { label: str(p.label, "private.label") ?? "Private", patterns: patterns as string[] },
    units,
    lastfm,
    playing: yes(r.playing, "playing", false),
    ai: { on: yes(ai.on, "ai.on", true), bin: str(ai.bin, "ai.bin"), model: str(ai.model, "ai.model") },
  }
}

/** The config, or the defaults when there is none. A broken file throws ConfigError. */
export function readConfig(dir: string): Config {
  const path = configPath(dir)
  if (!existsSync(path)) return defaultConfig()
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch (err) {
    throw new ConfigError("", `config.json is not valid JSON (${(err as Error).message})`)
  }
  return checkConfig(raw)
}

/** Every calendar the config knows, by the name blocks carry: for colors and the legend. */
export function calendarSetups(c: Config): CalendarSetup[] {
  const out: CalendarSetup[] = []
  const seen = new Set<string>()
  const add = (s: CalendarSetup) => {
    if (seen.has(s.name)) return
    seen.add(s.name)
    out.push(s)
  }
  if (c.hey) for (const s of Object.values(c.hey.calendars)) add(s)
  for (const s of c.ics) add({ name: s.name, kind: s.kind, cards: s.cards, color: s.color })
  return out
}

/** The calendar sources set up: "hey", and "ics:<name>" for each feed. */
export function configSources(c: Config): string[] {
  return (c.hey ? ["hey"] : []).concat(c.ics.map((f) => `ics:${f.name}`))
}

/** Puts the config to work: the time zone, calendar lookups and card links the model uses. */
export function applyConfig(c: Config) {
  setPrivate(c.private.label, c.private.patterns)
  setGameStart(c.start)
  setTimeZone(c.timeZone)
  setCardsUrl(c.cardsUrl)
  setCalendarLookup((id) => {
    if (id.startsWith("hey:")) {
      const s = c.hey?.calendars[id.slice(4)]
      return s ? { name: s.name, kind: s.kind, cards: s.cards } : undefined
    }
    const f = c.ics.find((x) => `ics:${x.name}` === id)
    return f ? { name: f.name, kind: f.kind, cards: f.cards } : undefined
  })
}

/** The config as it may be shown or printed: secret links reduced to their host, the Last.fm key hidden. */
export function publicConfig(c: Config): Record<string, unknown> {
  return {
    name: c.name ?? null,
    timeZone: c.timeZone,
    start: c.start ?? null,
    ics: c.ics.map((x) => ({ name: x.name, kind: x.kind ?? null, cards: x.cards ?? null, color: x.color ?? null, url: redact(x.url) })),
    hey: c.hey ? { bin: c.hey.bin ?? null, calendars: c.hey.calendars } : null,
    cardsUrl: c.cardsUrl ?? null,
    fizzy: c.fizzy ?? null,
    private: c.private,
    units: c.units,
    lastfm: c.lastfm ? { user: c.lastfm.user, key: "(hidden)" } : null,
    playing: c.playing,
    ai: { on: c.ai.on, bin: c.ai.bin ?? null, model: c.ai.model ?? null },
  }
}

const setupRaw = (s: CalendarSetup) => ({ name: s.name, kind: s.kind, cards: s.cards, color: s.color })
/** The config as stored: unset fields left out. */
function rawConfig(c: Config): Record<string, unknown> {
  const hey: Record<string, unknown> = {}
  if (c.hey) for (const [id, s] of Object.entries(c.hey.calendars)) hey[id] = setupRaw(s)
  return {
    name: c.name,
    timeZone: c.timeZone,
    start: c.start,
    ics: c.ics.map((x) => ({ name: x.name, kind: x.kind, cards: x.cards, color: x.color, url: x.url })),
    hey: c.hey ? { bin: c.hey.bin, calendars: hey } : undefined,
    cardsUrl: c.cardsUrl,
    fizzy: c.fizzy,
    private: c.private.patterns.length || c.private.label !== "Private" ? c.private : undefined,
    units: c.units === "km" ? undefined : c.units,
    lastfm: c.lastfm,
    playing: c.playing || undefined,
    ai: c.ai.on && !c.ai.bin && !c.ai.model ? undefined : c.ai,
  }
}

/** Checks and saves the config, readable only by you (it can hold secret calendar links and a Last.fm key). */
export function writeConfig(dir: string, c: Config): Config {
  const checked = checkConfig(JSON.parse(JSON.stringify(rawConfig(c))))
  writeSecure(configPath(dir), JSON.stringify(rawConfig(checked), null, 2) + "\n")
  return checked
}
