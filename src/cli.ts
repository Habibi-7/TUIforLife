// usman's command line: read and change the plan, close a day, log habits, read the score.
// Built for agents as much as people: every command takes --json and then prints exactly one
// JSON object to stdout ({"ok": true, ...} or {"ok": false, "error": ...}). Exit codes:
// 0 ok, 1 runtime error, 2 bad usage, 3 the data broke a rule (nothing was written).
// Only `usman sync` and `usman doctor` read the calendars (read-only); nothing writes to them.
// `day` falls back to calendar events already in cache.json.
import { existsSync, readdirSync, statSync } from "node:fs"
import { type CalendarSetup, type Config, configPath, configSources, feedUrl, KIND_NAMES, publicConfig, readConfig, redact, systemTimeZone, validTimeZone, writeConfig } from "./config.ts"
import { compound, curveNote, dayScore, gameStart } from "./compound.ts"
import { addDays, type Cal, cardUrl, dayProgress, eventRows, habitStats, hm, longDate, nowPosition, type Kind, signalStatus, type Result, type Row, rowOf, type Streaks, toMin, type Wall } from "./model.ts"
import { type AwDay, awStretches, cleanTitle, labelOf } from "./aw.ts"
import { by, type Change, describe, readLog } from "./log.ts"
import { scored } from "./score.ts"
import { type Fetched, loadCache, mergeEvents, saveCache } from "./sources.ts"
import { type Actual, carve, checkActual, checkPlan, checkRow, checkRule, DataError, findRow, isDate, KINDS, MODES, newPlan, planDates, planOf, type PlanFile, privateDir, readActual, readPlan, readRules, readStreaks, RESULTS, scoreItems, type Source, SOURCES, syncPlanFile, writeActual, writePlan, writeRules, writeStreaks } from "./store.ts"

export interface Io {
  dataDir: string
  clock: () => Wall
  out: (s: string) => void
  err: (s: string) => void
  /** Standard input as text, for `plan put`. */
  stdin: () => string
  /** The person's setup. Read from config.json when left out. */
  config?: Config
  /** Fetches every configured calendar (read-only), for `usman sync` and `usman doctor`. Left out in tests that don't need it. */
  fetchEvents?: (c: Config, ymd: string) => Fetched
  /** Whether a command can be run, for `usman doctor`. */
  hasCommand?: (cmd: string) => boolean
  /** Reads ActivityWatch (read-only) for a day's guesses. Left out in tests that don't need it. */
  fetchAw?: (ymd: string) => AwDay
  /** Older data folders that usman no longer reads, from findDataDir. */
  stray?: string[]
}

class UsageError extends Error {}

/** argv split into positionals and --flags. A flag may repeat (`--item a --item b`). */
interface Args {
  pos: string[]
  flags: Record<string, string[]>
}

const BOOL_FLAGS = ["json", "force", "help", "first", "all", "offline", "skip"]

function parse(argv: string[]): Args {
  const a: Args = { pos: [], flags: {} }
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === "--") {
      a.pos.push(...argv.slice(i + 1))
      break
    }
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(t)
    if (!m) {
      a.pos.push(t)
      continue
    }
    const name = m[1]
    let value = m[2]
    if (value === undefined) {
      if (BOOL_FLAGS.includes(name)) value = "true"
      else {
        if (i + 1 >= argv.length) throw new UsageError(`--${name} needs a value`)
        value = argv[++i]
      }
    }
    ;(a.flags[name] ||= []).push(value)
  }
  return a
}

const flag = (a: Args, name: string) => (a.flags[name] ? a.flags[name][a.flags[name].length - 1] : undefined)
const has = (a: Args, name: string) => flag(a, name) === "true"
/** Who is making a change (--by you|agent, default agent) and why (--why), for the change log. */
function changeOf(a: Args): Change {
  const who = flag(a, "by") ?? "agent"
  if (who !== "you" && who !== "agent") throw new UsageError("--by takes you or agent")
  return by(who, flag(a, "why"))
}

/** "today", "tomorrow", "yesterday", "+2", "-1" or YYYY-MM-DD. */
function day(s: string | undefined, now: Wall): string {
  if (!s || s === "today") return now.ymd
  if (s === "tomorrow") return addDays(now.ymd, 1)
  if (s === "yesterday") return addDays(now.ymd, -1)
  if (/^[+-]\d+$/.test(s)) return addDays(now.ymd, Number(s))
  if (isDate(s)) return s
  throw new UsageError(`"${s}" is not a date (YYYY-MM-DD, today, tomorrow, yesterday, +N, -N)`)
}

function result(s: string): Result {
  const r = RESULTS.find((x) => x.toLowerCase() === s.toLowerCase())
  if (!r) throw new UsageError(`"${s}" is not a result (${RESULTS.join(", ")})`)
  return r
}

// ---------- shared views of the data ----------
/** A block as `day` and `now` report it. */
interface DayRow {
  n: number
  start: string
  end: string
  title: string
  kind: Kind
  cal: Cal | undefined
  lever: string | undefined
  card: number | undefined
  actual: string | undefined
  event: string | undefined
  moved: boolean | undefined
  skipped: boolean | undefined
  id: string | undefined
  minutes: number
  url: string | undefined
  state: "past" | "current" | "upcoming"
}

function dayView(io: Io, ymd: string) {
  const now = io.clock()
  const file = readPlan(io.dataDir, ymd)
  const rows: Row[] = file ? file.rows : eventRows(loadCache(io.dataDir).calendar.events, ymd)
  const source = file ? "plan" : rows.length ? "calendar-cache" : "none"
  const pos = ymd === now.ymd ? nowPosition(rows, now.min) : { current: -1, gapBefore: -1 }
  const prog = dayProgress(ymd, now)
  return {
    date: ymd,
    label: longDate(ymd),
    source,
    mode: file?.mode ?? null,
    reminder: file?.reminder ?? null,
    signal: file?.signal ?? null,
    next: file?.next ?? null,
    signalStatus: file ? signalStatus(file.signal, file.signalDone, ymd, now.ymd) : null,
    progress: prog ? Math.round(prog.frac * 1000) / 1000 : null,
    rows: rows.map(
      (r, i): DayRow => ({
        n: i + 1,
        start: r.start,
        end: r.end,
        title: r.title,
        kind: r.kind,
        cal: r.cal,
        lever: r.lever,
        card: r.card,
        actual: r.actual,
        event: r.event,
        moved: r.moved,
        skipped: r.skipped,
        id: r.id,
        minutes: toMin(r.end) - toMin(r.start),
        url: r.card ? cardUrl(r.card) : undefined,
        state: ymd < now.ymd || (ymd === now.ymd && toMin(r.end) <= now.min) ? "past" : i === pos.current ? "current" : "upcoming",
      }),
    ),
  }
}

function scoreView(s: Streaks, now: Wall) {
  const pts = compound(s, now.ymd)
  const p = pts.length ? pts[pts.length - 1].p : 1
  return {
    gameStart: gameStart(s, now.ymd),
    p: Math.round(p * 1e6) / 1e6,
    changePct: Math.round((p - 1) * 1e4) / 100,
    note: curveNote(pts),
    ideal: Math.round(1.01 ** Math.max(1, pts.length) * 1e6) / 1e6,
    days: pts.map((q) => ({ date: q.date, score: Math.round(q.s * 1000) / 1000, p: Math.round(q.p * 1e6) / 1e6, missed: q.missed })),
  }
}

/** The streaks with every day's plan scored in (src/score.ts): what the dashboard shows. */
const shownStreaks = (io: Io, s: Streaks, now: Wall): Streaks => scored(io.dataDir, s, now, loadCache(io.dataDir).calendar.events)

const asRow = (r: DayRow): Row => rowOf(r)

function rowLine(n: number, r: Row, state = ""): string {
  const extra = `${r.lever ? `  [${r.lever}]` : ""}${r.card ? `  #${r.card}` : ""}${r.cal ? `  (${r.cal})` : ""}${state === "current" ? "  ← now" : ""}`
  return `${String(n).padStart(2)}  ${r.start}-${r.end}  ${r.kind.padEnd(6)} ${r.title}${extra}`
}

const STATUS_TEXT = { open: "open", done: "✓ done", missed: "✗ missed" } as const
/** "Signal  X  · open   Next  Y", or only the part that is set, or "" when neither is. */
function signalLine(signal: string | null, next: string | null, status: keyof typeof STATUS_TEXT | null): string {
  const sig = signal ? `Signal  ${signal}${status ? `  · ${STATUS_TEXT[status]}` : ""}` : ""
  return [sig, next ? `Next  ${next}` : ""].filter(Boolean).join("   ")
}

// ---------- commands ----------
type Handler = (a: Args, io: Io) => { data: Record<string, unknown>; text: string }

function editPlan(io: Io, a: Args, ymd: string, change: (p: PlanFile) => string) {
  // A new day's plan has every field, in PlanFile's order, so setting one later doesn't add a key.
  const plan: PlanFile = readPlan(io.dataDir, ymd) ?? newPlan(ymd)
  const what = change(plan)
  const saved = writePlan(io.dataDir, plan, changeOf(a))
  return { data: { date: ymd, change: what, plan: saved }, text: `${what}\n${saved.rows.map((r, i) => rowLine(i + 1, r)).join("\n")}` }
}

/** Row fields from --flags. `partial` allows leaving required fields out (for edit). */
function rowFlags(a: Args): Partial<Row> & Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ["start", "end", "title", "kind", "cal", "lever", "card", "actual"]) {
    const v = flag(a, k)
    if (v !== undefined) out[k] = k === "card" ? Number(v) : v
  }
  return out
}

/** "11:00-11:30" or "11:00-now" as two times; "now" is the clock. */
function span(s: string, now: Wall): [string, string] {
  const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2}|now)$/.exec(s)
  if (!m) throw new UsageError(`"${s}" is not a span like 11:00-11:30 or 11:00-now`)
  const pad = (t: string) => (t.length === 4 ? `0${t}` : t)
  return [pad(m[1]), m[2] === "now" ? hm(now.min) : pad(m[2])]
}

/** A leading date in positionals (did, did rm), or today. */
function dateFirst(pos: string[], now: Wall): { ymd: string; rest: string[] } {
  if (pos.length && !/^\d{1,2}:\d{2}-/.test(pos[0])) return { ymd: day(pos[0], now), rest: pos.slice(1) }
  return { ymd: now.ymd, rest: pos }
}

/**
 * What happened on a day: what people and agents wrote, over ActivityWatch's guesses for the rest.
 * `guessError` says why there are no guesses, if ActivityWatch couldn't be read.
 */
function happened(io: Io, ymd: string): { entries: Actual[]; guessError: string | null } {
  const written = readActual(io.dataDir, ymd).entries
  if (!io.fetchAw || ymd > io.clock().ymd) return { entries: written, guessError: null }
  try {
    const plan = readPlan(io.dataDir, ymd)?.rows ?? []
    return { entries: carve(awStretches(io.fetchAw(ymd), ymd, readRules(io.dataDir), plan), written), guessError: null }
  } catch (err) {
    return { entries: written, guessError: (err as Error).message }
  }
}

/** What happened against what was planned: each planned block with the stretches that overlap it. */
function actualView(io: Io, ymd: string) {
  const { entries, guessError } = happened(io, ymd)
  const plan = dayView(io, ymd).rows
  const blocks = plan.map((r) => ({
    start: r.start,
    end: r.end,
    title: r.title,
    happened: entries.filter((e) => toMin(e.start) < toMin(r.end) && toMin(e.end) > toMin(r.start)),
  }))
  const lines = blocks.map((b) => {
    const h = b.happened.length ? b.happened.map((e) => `${e.start}-${e.end} ${e.title}${e.source === "aw" ? " (guess)" : ""}`).join(", ") : "—"
    return `${b.start}-${b.end}  ${b.title}  →  ${h}`
  })
  const outside = entries.filter((e) => !plan.some((r) => toMin(e.start) < toMin(r.end) && toMin(e.end) > toMin(r.start)))
  for (const e of outside) lines.push(`${e.start}-${e.end}  (unplanned)  →  ${e.title}${e.source === "aw" ? " (guess)" : ""}`)
  if (guessError) lines.push(`(no ActivityWatch guesses: ${guessError})`)
  return { data: { date: ymd, entries, blocks, guessError }, text: lines.join("\n") }
}

/** The config: the one the app passed in, else config.json. */
const cfg = (io: Io): Config => io.config ?? readConfig(io.dataDir)

/** A one-line view of a calendar for listings: its link stays hidden. */
function calendarLine(kind: string, name: string, where: string, c: { kind?: string; cards?: boolean; color?: string }) {
  return `${name.padEnd(14)} ${kind.padEnd(4)} ${where}${c.kind ? `  lane ${c.kind}` : ""}${c.cards === false ? "  no cards" : ""}${c.color ? `  ${c.color}` : ""}`
}
function calendarList(c: Config) {
  const list = [
    ...c.ics.map((f) => ({ name: f.name, source: "ics", where: redact(f.url), kind: f.kind ?? null, cards: f.cards ?? null, color: f.color ?? null })),
    ...Object.entries(c.hey?.calendars ?? {}).map(([id, h]) => ({ name: h.name, source: "hey", where: `HEY calendar ${id}`, kind: h.kind ?? null, cards: h.cards ?? null, color: h.color ?? null })),
  ]
  const text = list.length ? list.map((x) => calendarLine(x.source, x.name, x.where, { kind: x.kind ?? undefined, cards: x.cards ?? undefined, color: x.color ?? undefined })).join("\n") : "No calendars. Add one: usman calendar add NAME --ics URL"
  return { list, text }
}

/** Settable with `config set`: scalar keys, and lists given as JSON arrays. */
const CONFIG_KEYS = ["name", "timeZone", "start", "cardsUrl", "fizzy.board", "fizzy.columns", "fizzy.bin", "hey.bin", "private.label", "private.patterns"]

const COMMANDS: Record<string, { usage: string; summary: string; run: Handler }> = {
  init: {
    usage: "usman init [--name NAME] [--tz ZONE] [--start DATE]",
    summary: "Set usman up: make the private data folder and config.json (time zone defaults to the system's; the compounding game starts today unless you logged earlier). Safe to run again; it only changes what you pass.",
    run: (a, io) => {
      privateDir(io.dataDir)
      const existed = existsSync(configPath(io.dataDir))
      const c = readConfig(io.dataDir)
      const tz = flag(a, "tz")
      if (tz !== undefined && !validTimeZone(tz)) throw new DataError("config.timeZone", `"${tz}" is not a time zone (use a name like America/New_York)`)
      const name = flag(a, "name")
      const startFlag = flag(a, "start")
      if (startFlag !== undefined && !isDate(startFlag)) throw new UsageError("--start takes a date, YYYY-MM-DD")
      // The game starts the day you set usman up, or the first day you logged anything before that.
      const start = startFlag ?? c.start ?? gameStart(readStreaks(io.dataDir), io.clock().ymd)
      const next = writeConfig(io.dataDir, { name: name === undefined ? c.name : name || undefined, timeZone: tz ?? c.timeZone, start, ics: c.ics, hey: c.hey, cardsUrl: c.cardsUrl, fizzy: c.fizzy, private: c.private })
      const text = [
        `${existed ? "Updated" : "Created"} ${configPath(io.dataDir)} (time zone ${next.timeZone}).`,
        "",
        "Next, all optional:",
        "  Connect a calendar (Google: Settings → your calendar → Integrate → Secret address in iCal format):",
        "    pbpaste | usman calendar add School --ics -       (the link is a password: keep it out of shell history)",
        "  Link card numbers:   usman config set cardsUrl 'https://example.com/cards/{n}'",
        "  Plan a day:          usman plan add today --start 09:00 --end 10:30 --title 'Deep work' --kind lever",
        "  Open the dashboard:  usman",
        "  Check everything:    usman doctor",
      ].join("\n")
      return { data: { dir: io.dataDir, created: !existed, config: publicConfig(next) }, text }
    },
  },
  config: {
    usage: "usman config",
    summary: "Your setup (config.json), with calendar links hidden.",
    run: (_a, io) => {
      const c = readConfig(io.dataDir)
      const pub = publicConfig(c)
      return { data: { file: configPath(io.dataDir), exists: existsSync(configPath(io.dataDir)), config: pub }, text: `${configPath(io.dataDir)}\n${JSON.stringify(pub, null, 2)}` }
    },
  },
  "config set": {
    usage: `usman config set KEY VALUE   (KEY: ${CONFIG_KEYS.join(", ")}; '' unsets; lists are JSON arrays)`,
    summary: "Change one setting in config.json. Setting fizzy.board turns the card panel on; '' turns it off.",
    run: (a, io) => {
      const [key, value] = a.pos
      if (!key || value === undefined) throw new UsageError(`usage: ${COMMANDS["config set"].usage}`)
      if (!CONFIG_KEYS.includes(key)) throw new UsageError(`unknown key "${key}" (${CONFIG_KEYS.join(", ")}). Calendars: usman calendar add`)
      const c = readConfig(io.dataDir)
      const v = value.trim()
      const list = (): string[] => {
        if (!v) return []
        try {
          const j = JSON.parse(v) as unknown
          if (Array.isArray(j) && j.every((x) => typeof x === "string")) return j as string[]
        } catch {
          // fall through
        }
        throw new UsageError(`${key} takes a JSON list of strings, like '["Today","In Progress"]'`)
      }
      const fizzy = c.fizzy ?? { bin: undefined, board: "", columns: ["Today", "In Progress"] }
      if (key === "start" && v && !isDate(v)) throw new UsageError("start takes a date, YYYY-MM-DD")
      if ((key === "fizzy.columns" || key === "fizzy.bin") && !c.fizzy) throw new UsageError("set fizzy.board first")
      if (key === "hey.bin" && !c.hey) throw new UsageError("add a HEY calendar first: usman calendar add NAME --hey ID")
      const nextFizzy =
        key === "fizzy.board" ? (v ? { bin: fizzy.bin, board: v, columns: fizzy.columns } : undefined)
        : key === "fizzy.bin" ? { bin: v || undefined, board: fizzy.board, columns: fizzy.columns }
        : key === "fizzy.columns" ? { bin: fizzy.bin, board: fizzy.board, columns: list().length ? list() : ["Today", "In Progress"] }
        : c.fizzy
      // One literal in Config's field order, never fields set afterwards: the native build lists keys
      // in field order, Node in the order they were set (scriptc SC6014, checked by npm run check).
      const next: Config = {
        name: key === "name" ? v || undefined : c.name,
        timeZone: key === "timeZone" ? v || systemTimeZone() : c.timeZone,
        start: key === "start" ? v || undefined : c.start,
        ics: c.ics,
        hey: key === "hey.bin" && c.hey ? { bin: v || undefined, calendars: c.hey.calendars } : c.hey,
        cardsUrl: key === "cardsUrl" ? v || undefined : c.cardsUrl,
        fizzy: nextFizzy,
        private: { label: key === "private.label" ? v || "Private" : c.private.label, patterns: key === "private.patterns" ? list() : c.private.patterns },
      }
      const saved = writeConfig(io.dataDir, next)
      return { data: { config: publicConfig(saved) }, text: `Set ${key}. Restart the dashboard to see it.` }
    },
  },
  calendars: {
    usage: "usman calendars",
    summary: "The calendars usman reads, with their links hidden.",
    run: (_a, io) => {
      const { list, text } = calendarList(readConfig(io.dataDir))
      return { data: { calendars: list }, text }
    },
  },
  "calendar add": {
    usage: "usman calendar add NAME (--ics URL|- | --hey ID) [--kind fixed|lever|habit|open|buffer] [--cards on|off] [--color #rrggbb]",
    summary: "Connect a calendar, read-only. --ics takes a private iCal link (Google, Outlook, iCloud…); pass - to read it from stdin so it stays out of shell history. --hey takes a HEY calendar id (needs the hey CLI). Its events become blocks in the --kind lane (default fixed); '(card N)' in a title links card N and makes a lever.",
    run: (a, io) => {
      const name = a.pos.join(" ").trim()
      if (!name) throw new UsageError(`usage: ${COMMANDS["calendar add"].usage}`)
      const ics = flag(a, "ics")
      const hey = flag(a, "hey")
      if ((ics === undefined) === (hey === undefined)) throw new UsageError("give one of --ics URL (or -) or --hey ID")
      const kind = flag(a, "kind") as Kind | undefined
      if (kind !== undefined && !KIND_NAMES.includes(kind)) throw new UsageError(`--kind takes ${KIND_NAMES.join(", ")}`)
      const cardsFlag = flag(a, "cards")
      if (cardsFlag !== undefined && cardsFlag !== "on" && cardsFlag !== "off") throw new UsageError("--cards takes on or off")
      const setup = { name, kind, cards: cardsFlag === undefined ? undefined : cardsFlag === "on", color: flag(a, "color") }
      const c = readConfig(io.dataDir)
      const taken = c.ics.some((f) => f.name.toLowerCase() === name.toLowerCase()) || Object.values(c.hey?.calendars ?? {}).some((h) => h.name.toLowerCase() === name.toLowerCase())
      if (taken) throw new DataError("calendar", `"${name}" is already connected. Remove it first: usman calendar rm "${name}"`)
      const next: Config = { name: c.name, timeZone: c.timeZone, start: c.start, ics: c.ics.slice(), hey: c.hey, cardsUrl: c.cardsUrl, fizzy: c.fizzy, private: c.private }
      if (ics !== undefined) {
        const raw = ics === "-" ? io.stdin().trim().split(/\s+/)[0] ?? "" : ics
        let url: string
        try {
          url = feedUrl(raw)
        } catch {
          throw new DataError("calendar.ics", "isn't an https:// or webcal:// link (copy the private/secret iCal address)")
        }
        next.ics.push({ name, kind: setup.kind, cards: setup.cards, color: setup.color, url })
      } else {
        if (!/^\d+$/.test(hey!)) throw new UsageError("--hey takes a HEY calendar id (a number; hey calendar list shows them)")
        const cals = Object.assign({}, c.hey?.calendars ?? {})
        cals[hey!] = setup
        next.hey = { bin: c.hey?.bin, calendars: cals }
      }
      const saved = writeConfig(io.dataDir, next)
      const where = ics !== undefined ? redact(next.ics[next.ics.length - 1].url) : `HEY calendar ${hey}`
      return { data: { calendars: calendarList(saved).list }, text: `Connected ${name} (${where}). Run usman sync to pull it in, or restart the dashboard.` }
    },
  },
  "calendar rm": {
    usage: "usman calendar rm NAME",
    summary: "Disconnect a calendar. Blocks it already put in plans stay; they just stop following it.",
    run: (a, io) => {
      const name = a.pos.join(" ").trim().toLowerCase()
      const c = readConfig(io.dataDir)
      const ics = c.ics.filter((f) => f.name.toLowerCase() !== name)
      const cals: Record<string, CalendarSetup> = {}
      for (const [id, h] of Object.entries(c.hey?.calendars ?? {})) if (h.name.toLowerCase() !== name) cals[id] = h
      const heyLeft = Object.keys(cals).length
      if (ics.length === c.ics.length && heyLeft === Object.keys(c.hey?.calendars ?? {}).length) throw new DataError("calendar", `no calendar named "${a.pos.join(" ")}" (usman calendars lists them)`)
      const saved = writeConfig(io.dataDir, { name: c.name, timeZone: c.timeZone, start: c.start, ics, hey: heyLeft ? { bin: c.hey?.bin, calendars: cals } : undefined, cardsUrl: c.cardsUrl, fizzy: c.fizzy, private: c.private })
      return { data: { calendars: calendarList(saved).list }, text: `Disconnected. ${calendarList(saved).text}` }
    },
  },
  doctor: {
    usage: "usman doctor [--offline]",
    summary: "Check the setup: the data folder and its privacy, the config, and each connection (calendars are fetched read-only unless --offline). Never shows a calendar link.",
    run: (a, io) => {
      const checks: { name: string; ok: boolean; note: string }[] = []
      const add = (name: string, ok: boolean, note: string) => checks.push({ name, ok, note })
      const mode = (p: string) => (existsSync(p) ? statSync(p).mode & 0o777 : -1)
      const dm = mode(io.dataDir)
      add("data folder", dm >= 0 && !(dm & 0o077), dm < 0 ? `${io.dataDir} doesn't exist yet: run usman init` : `${io.dataDir}${dm & 0o077 ? ` is readable by others: run usman init (or chmod 700 it)` : " (private)"}`)
      let c: Config | null = null
      try {
        c = readConfig(io.dataDir)
        const cm = mode(configPath(io.dataDir))
        add("config", cm < 0 || !(cm & 0o077), cm < 0 ? "no config.json: using defaults (usman init makes one)" : cm & 0o077 ? "config.json is readable by others: chmod 600 it (it may hold calendar links)" : "config.json (private)")
      } catch (err) {
        add("config", false, (err as Error).message)
      }
      if (c) {
        add("time zone", true, c.timeZone)
        const offline = has(a, "offline")
        const can = (cmd: string) => (io.hasCommand ? io.hasCommand(cmd) : true)
        if (c.ics.length) add("curl", can("curl"), can("curl") ? "found (fetches iCal links)" : "not found: iCal calendars need curl")
        if (c.hey) add("hey CLI", can(c.hey.bin ?? "hey"), can(c.hey.bin ?? "hey") ? "found" : `${c.hey.bin ?? "hey"} not found: install it or set hey.bin`)
        if (!c.ics.length && !c.hey) add("calendars", true, "none connected (optional): usman calendar add NAME --ics URL")
        else if (!offline && io.fetchEvents) {
          const got = io.fetchEvents(c, io.clock().ymd)
          for (const s of configSources(c)) {
            const label = s === "hey" ? "HEY" : s.slice(4)
            const n = got.events.filter((e) => (s === "hey" ? e.calendar.id.startsWith("hey:") : e.calendar.id === s)).length
            const err = got.errors.find((e) => e.startsWith(`${label}:`))
            add(`calendar ${label}`, !err, err ?? `answered: ${n} timed events this week`)
          }
        }
        add("card links", true, c.cardsUrl ? `cards link to ${c.cardsUrl.replace(/^(https?:\/\/[^/]+).*$/, "$1/…")}` : "off (optional): usman config set cardsUrl URL-with-{n}")
        if (c.fizzy) add("fizzy CLI", can(c.fizzy.bin ?? "fizzy"), can(c.fizzy.bin ?? "fizzy") ? `found; card panel shows board ${c.fizzy.board}` : `${c.fizzy.bin ?? "fizzy"} not found`)
        add("private windows", true, c.private.patterns.length ? `${c.private.patterns.length} pattern(s) show as "${c.private.label}"` : "none set (optional): usman config set private.patterns '[\"regex\"]'")
      }
      const text = checks.map((x) => `${x.ok ? "✓" : "✗"} ${x.name.padEnd(16)} ${x.note}`).join("\n")
      if (checks.some((x) => !x.ok)) throw new DataError("doctor", checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.note}`).join("; ") + "\n" + text)
      return { data: { checks }, text }
    },
  },
  now: {
    usage: "usman now",
    summary: "What's on now and next, day progress, and p.",
    run: (_a, io) => {
      const now = io.clock()
      const d = dayView(io, now.ymd)
      const cur = d.rows.find((r) => r.state === "current") ?? null
      const next = d.rows.find((r) => toMin(r.start) > now.min) ?? null
      const sc = scoreView(shownStreaks(io, readStreaks(io.dataDir), now), now)
      const text = [
        `${d.label}  ${hm(now.min)}  ${d.mode ?? ""}`.trim(),
        cur ? `Now   ${cur.title}  ${cur.start}-${cur.end}  ${toMin(cur.end) - now.min}m left` : "Now   free",
        next ? `Next  ${next.title}  ${next.start}` : "Next  nothing else today",
        signalLine(d.signal, d.next, d.signalStatus),
        `p ${sc.p.toFixed(4)}  ${sc.changePct >= 0 ? "+" : ""}${sc.changePct.toFixed(2)}%  ${sc.note}`,
      ]
        .filter(Boolean)
        .join("\n")
      // `next` here is already the next block, so the signal's next action is `nextAction`.
      return { data: { date: now.ymd, time: hm(now.min), mode: d.mode, signal: d.signal, signalStatus: d.signalStatus, nextAction: d.next, current: cur, next, progress: d.progress, p: sc.p }, text }
    },
  },
  day: {
    usage: "usman day [DATE]",
    summary: "A day's blocks, sorted, with their state (past, current, upcoming).",
    run: (a, io) => {
      const d = dayView(io, day(a.pos[0], io.clock()))
      const head = `${d.label}  ${d.mode ?? ""}  (${d.source === "plan" ? "plan file" : d.source === "calendar-cache" ? "from cached calendar events" : "nothing planned"})`
      return { data: d, text: [head, signalLine(d.signal, d.next, d.signalStatus), ...d.rows.map((r) => rowLine(r.n, asRow(r), r.state)), d.reminder ? `◆ ${d.reminder}` : ""].filter(Boolean).join("\n") }
    },
  },
  did: {
    usage: "usman did [DATE] SPAN TITLE [SPAN TITLE ...] [--source you|agent]",
    summary: 'Record what actually happened, e.g. did 11:00-11:30 "Campus Job" 11:30-12:00 Lunch. SPAN is HH:MM-HH:MM or HH:MM-now. Newer entries replace older ones where they overlap.',
    run: (a, io) => {
      const now = io.clock()
      const { ymd, rest } = dateFirst(a.pos, now)
      if (!rest.length || rest.length % 2) throw new UsageError("give SPAN TITLE pairs, e.g. 11:00-11:30 \"Campus Job\"")
      const source = (flag(a, "source") ?? "agent") as Source
      const add: Actual[] = []
      for (let i = 0; i < rest.length; i += 2) {
        const [start, end] = span(rest[i], now)
        add.push(checkActual({ start, end, title: rest[i + 1], source }, `entry ${i / 2 + 1}`))
      }
      const file = readActual(io.dataDir, ymd)
      writeActual(io.dataDir, { date: ymd, entries: carve(file.entries, add) }, by(source === "you" ? "you" : "agent", flag(a, "why")))
      const v = actualView(io, ymd)
      return { data: v.data, text: `Recorded ${add.length} for ${ymd}.\n${v.text}` }
    },
  },
  "did rm": {
    usage: "usman did rm [DATE] SPAN",
    summary: "Clear what was recorded for a span (whole entries or parts of them).",
    run: (a, io) => {
      const now = io.clock()
      const { ymd, rest } = dateFirst(a.pos, now)
      if (rest.length !== 1) throw new UsageError("give one SPAN, e.g. 11:00-12:00")
      const [start, end] = span(rest[0], now)
      const file = readActual(io.dataDir, ymd)
      writeActual(io.dataDir, { date: ymd, entries: carve(file.entries, [{ start, end, title: "", source: "agent" }]) }, changeOf(a))
      const v = actualView(io, ymd)
      return { data: v.data, text: `Cleared ${start}-${end}.\n${v.text}` }
    },
  },
  actual: {
    usage: "usman actual [DATE]",
    summary: "What actually happened, block by block against the plan.",
    run: (a, io) => actualView(io, day(a.pos[0], io.clock())),
  },
  rules: {
    usage: "usman rules",
    summary: "The rules that name ActivityWatch windows (first match wins; unnamed windows go by their app).",
    run: (_a, io) => {
      const rules = readRules(io.dataDir)
      return { data: { rules }, text: rules.length ? rules.map((r, i) => `${String(i + 1).padStart(2)}  ${r.label}  ←  ${[r.app ? `app /${r.app}/` : "", r.title ? `title /${r.title}/` : ""].filter(Boolean).join(" and ")}`).join("\n") : "No rules yet: windows go by their app's name." }
    },
  },
  "rule add": {
    usage: "usman rule add LABEL [--app PATTERN] [--title PATTERN] [--first]",
    summary: 'Name matching windows, e.g. rule add "Usman project" --app Rex --title usman. Patterns are case-blind regexes. Added last unless --first.',
    run: (a, io) => {
      if (a.pos.length !== 1) throw new UsageError('give one LABEL, e.g. rule add "Usman project" --title usman')
      const rule = checkRule({ label: a.pos[0], app: flag(a, "app"), title: flag(a, "title") })
      const rules = readRules(io.dataDir)
      const next = has(a, "first") ? [rule, ...rules] : [...rules, rule]
      writeRules(io.dataDir, next, changeOf(a))
      return { data: { rules: next }, text: `Added rule ${has(a, "first") ? 1 : next.length}: ${rule.label}.` }
    },
  },
  "rule rm": {
    usage: "usman rule rm N",
    summary: "Remove rule N (from usman rules).",
    run: (a, io) => {
      const rules = readRules(io.dataDir)
      const n = Number(a.pos[0])
      if (!Number.isInteger(n) || n < 1 || n > rules.length) throw new UsageError(`give a rule number from 1 to ${rules.length}`)
      const gone = rules[n - 1]
      const next = rules.filter((_r, i) => i !== n - 1)
      writeRules(io.dataDir, next, changeOf(a))
      return { data: { removed: gone, rules: next }, text: `Removed rule ${n}: ${gone.label}.` }
    },
  },
  aw: {
    usage: "usman aw [DATE]",
    summary: "ActivityWatch's guesses for a day, and the names windows get without a rule (site, terminal session, app), busiest first, to write rules for.",
    run: (a, io) => {
      const ymd = day(a.pos[0], io.clock())
      if (!io.fetchAw) throw new Error("ActivityWatch is not available here")
      const aw = io.fetchAw(ymd)
      const win = aw.win
      const rules = readRules(io.dataDir)
      const guesses = awStretches(aw, ymd, rules, readPlan(io.dataDir, ymd)?.rows ?? [])
      // The names windows got without a rule, by time, with a window each, so an agent can propose rules.
      const tally = new Map<string, { secs: number; window: string }>()
      for (const e of win) {
        const app = e.data.app ?? ""
        if (app === "loginwindow") continue
        const title = cleanTitle(e.data.title ?? "")
        if (rules.length && labelOf(app, title, rules) !== labelOf(app, title, [])) continue
        const name = labelOf(app, title, [])
        const t = tally.get(name) ?? { secs: 0, window: `${app} | ${title.slice(0, 50)}` }
        t.secs += e.duration
        tally.set(name, t)
      }
      const named = [...tally.entries()].sort((x, y) => y[1].secs - x[1].secs).slice(0, 15).map(([name, t]) => ({ name, minutes: Math.round(t.secs / 60), window: t.window }))
      const text = [...guesses.map((g) => `${g.start}-${g.end}  ${g.title}`), "", "Names without a rule (minutes, name, a window):", ...named.filter((u) => u.minutes > 0).map((u) => `${String(u.minutes).padStart(4)}m  ${u.name.padEnd(24)} ${u.window}`)].join("\n")
      return { data: { date: ymd, guesses, named, web: aw.web.length > 0 }, text }
    },
  },
  sync: {
    usage: "usman sync [DATE]",
    summary: "Fetch the day's week from your calendars (read-only) and bring the plan file up to date: the calendar's times and titles win, new events join, deleted ones go.",
    run: (a, io) => {
      const ymd = day(a.pos[0], io.clock())
      const c = cfg(io)
      const sources = configSources(c)
      if (!sources.length) throw new UsageError("no calendar is set up. Add one: usman calendar add NAME --ics URL (see usman help calendar add)")
      const got = io.fetchEvents ? io.fetchEvents(c, ymd) : { events: [], sources: [], errors: ["no calendar fetcher"] }
      const cache = loadCache(io.dataDir)
      cache.calendar = { events: mergeEvents(cache.calendar.events, got, ymd), fetchedAt: Date.now() }
      saveCache(io.dataDir, cache)
      // Only when every calendar answered: one that's down must not take its blocks away.
      if (got.errors.length) throw new Error(`couldn't read every calendar, so the plan was left alone: ${got.errors.join("; ")}`)
      const r = syncPlanFile(io.dataDir, ymd, cache.calendar.events, sources)
      const what = !r.synced ? "No plan file; the day shows the calendar as it is." : r.changed ? "Plan updated from the calendar." : "Plan already matches the calendar."
      return { data: { date: ymd, events: got.events.length, synced: r.synced, changed: r.changed }, text: `${what}\n${dayView(io, ymd).rows.map((x) => rowLine(x.n, asRow(x), x.state)).join("\n")}` }
    },
  },
  log: {
    usage: "usman log [DATE] [--all]",
    summary: "The change log: every change to a day's plan, what happened, and (with --all) streaks and rules, with who, why and when. Raw before/after states are in --json.",
    run: (a, io) => {
      const ymd = day(a.pos[0], io.clock())
      const all = has(a, "all")
      const events = readLog(io.dataDir).filter((e) => (all ? true : e.day === ymd && (e.what === "plan" || e.what === "actual")))
      const text = events
        .map((e) => {
          const head = `${e.local.replace("T", " ").slice(0, 16)}  ${e.who.padEnd(5)} ${e.what.padEnd(7)}${e.simulated ? " (simulated)" : ""}${e.why ? `  why: ${e.why}` : ""}`
          return [head, ...e.changes.map((d) => `    ${describe(d)}`)].join("\n")
        })
        .join("\n")
      return { data: { date: all ? null : ymd, events }, text: text || (all ? "Nothing logged yet." : `Nothing logged for ${ymd} yet.`) }
    },
  },
  days: {
    usage: "usman days",
    summary: "Dates that have a plan file.",
    run: (_a, io) => {
      const dates = planDates(io.dataDir)
      return { data: { dates }, text: dates.join("\n") || "No plan files yet." }
    },
  },
  "plan add": {
    usage: "usman plan add DATE --start HH:MM --end HH:MM --title TEXT --kind KIND [--lever NAME] [--card N] [--cal CAL] [--actual TEXT]",
    summary: "Add a block. KIND: fixed, lever, habit, open, buffer. CAL: School, Self-Study, Work, Personal.",
    run: (a, io) =>
      editPlan(io, a, day(a.pos[0], io.clock()), (p) => {
        const row = checkRow(rowFlags(a))
        p.rows.push(row)
        return `Added ${row.start}-${row.end} ${row.title}.`
      }),
  },
  "plan edit": {
    usage: "usman plan edit DATE START|#N [--start ..] [--end ..] [--title ..] [--kind ..] [--lever ..] [--card ..] [--cal ..] [--actual ..] [--skip] [--clear FIELD]",
    summary: "Change one block, found by its start time or #position. --skip leaves it out of the day's score (it couldn't happen: gym closed, class cancelled); --clear skipped counts it again. --clear removes lever, card, cal or actual; --clear moved hands a moved calendar block back to the calendar's time. A new time on a calendar block is kept here (moved: true) until the calendar has the same time.",
    run: (a, io) => {
      const key = a.pos[1]
      if (!key) throw new UsageError("which block? Give its start time (13:20) or position (#3)")
      return editPlan(io, a, day(a.pos[0], io.clock()), (p) => {
        const i = findRow(p, key)
        const merged: Record<string, unknown> = { ...p.rows[i], ...rowFlags(a) }
        const was = p.rows[i]
        // A calendar block's new time is kept here (moved) until the calendar has it too.
        if (was.event !== undefined && (merged.start !== was.start || merged.end !== was.end)) merged.moved = true
        if (has(a, "skip")) merged.skipped = true
        for (const f of a.flags.clear || []) {
          if (!["lever", "card", "cal", "actual", "moved", "skipped"].includes(f)) throw new UsageError(`--clear takes lever, card, cal, actual, moved or skipped, not ${f}`)
          delete merged[f]
        }
        p.rows[i] = checkRow(merged)
        const note = p.rows[i].moved ? " Kept here; the calendar still has the old time." : was.moved && !p.rows[i].moved ? " The next sync puts it back at the calendar's time." : ""
        return `Changed ${p.rows[i].start}-${p.rows[i].end} ${p.rows[i].title}.${note}`
      })
    },
  },
  "plan rm": {
    usage: "usman plan rm DATE START|#N",
    summary: "Remove one block.",
    run: (a, io) => {
      const key = a.pos[1]
      if (!key) throw new UsageError("which block? Give its start time (13:20) or position (#3)")
      return editPlan(io, a, day(a.pos[0], io.clock()), (p) => {
        const [gone] = p.rows.splice(findRow(p, key), 1)
        return `Removed ${gone.start}-${gone.end} ${gone.title}.`
      })
    },
  },
  "plan set": {
    usage: "usman plan set DATE [--mode Grind|Play] [--reminder TEXT] [--signal TEXT] [--next TEXT] [--signal-status done|open]",
    summary: "Set the day's mode, footer reminder, signal (today's limiting factor), next (the one action that removes it), or mark the signal done or open again. '' clears a text field. A new signal text starts open.",
    run: (a, io) =>
      editPlan(io, a, day(a.pos[0], io.clock()), (p) => {
        const mode = flag(a, "mode")
        const reminder = flag(a, "reminder")
        const signal = flag(a, "signal")
        const next = flag(a, "next")
        const status = flag(a, "signal-status")
        if (mode === undefined && reminder === undefined && signal === undefined && next === undefined && status === undefined)
          throw new UsageError("give --mode, --reminder, --signal, --next or --signal-status")
        if (status !== undefined && status !== "done" && status !== "open") throw new UsageError("--signal-status takes done or open")
        if (mode !== undefined) p.mode = MODES.find((m) => m.toLowerCase() === mode.toLowerCase()) ?? mode
        if (reminder !== undefined) p.reminder = reminder.trim() || undefined
        if (signal !== undefined) {
          // A different signal is a new problem: it starts open.
          if ((signal.trim() || undefined) !== p.signal) p.signalDone = undefined
          p.signal = signal.trim() || undefined
        }
        if (next !== undefined) p.next = next.trim() || undefined
        if (status !== undefined) {
          if (!p.signal) throw new DataError("plan.signal", "there is no signal to mark; set one with --signal")
          p.signalDone = status === "done" || undefined
        }
        const set = [mode !== undefined ? `mode ${p.mode}` : "", reminder !== undefined ? "reminder" : "", signal !== undefined ? "signal" : "", next !== undefined ? "next" : "", status !== undefined ? `signal ${status}` : ""]
        return `Set ${set.filter(Boolean).join(" and ")}.`
      }),
  },
  "plan copy": {
    usage: "usman plan copy FROM TO [--force]",
    summary: "Start a day from another day's plan (keeps mode, reminder, signal and next, with the signal open again; drops actuals). --force replaces an existing plan.",
    run: (a, io) => {
      const now = io.clock()
      const from = day(a.pos[0], now)
      const to = day(a.pos[1] ?? "tomorrow", now)
      const src = readPlan(io.dataDir, from)
      if (!src) throw new DataError("plan", `there is no plan for ${from}`)
      if (readPlan(io.dataDir, to) && !has(a, "force")) throw new DataError("plan", `${to} already has a plan; add --force to replace it`)
      const rows = src.rows.map((r) => rowOf(r, { actual: undefined, event: undefined, moved: undefined, skipped: undefined, id: undefined }))
      const saved = writePlan(io.dataDir, planOf(src, { date: to, rows, signalDone: undefined }), changeOf(a))
      return { data: { date: to, from, plan: saved }, text: `Copied ${rows.length} blocks from ${from} to ${to}.` }
    },
  },
  "plan put": {
    usage: "usman plan put DATE < plan.json",
    summary: 'Replace a whole day from JSON on stdin: {"mode": "Grind", "reminder": "...", "signal": "...", "next": "...", "rows": [...]}.',
    run: (a, io) => {
      const ymd = day(a.pos[0], io.clock())
      let raw: unknown
      try {
        raw = JSON.parse(io.stdin())
      } catch (err) {
        throw new DataError("stdin", `is not valid JSON (${(err as Error).message})`)
      }
      const obj = Array.isArray(raw) ? { rows: raw } : (raw as Record<string, unknown>)
      // checkPlan builds the PlanFile in field order; a spread would put date last (scriptc SC6014).
      const saved = writePlan(io.dataDir, checkPlan({ ...(obj as object), date: ymd }, ymd), changeOf(a))
      return { data: { date: ymd, plan: saved }, text: `Wrote ${saved.rows.length} blocks for ${ymd}.` }
    },
  },
  close: {
    usage: 'usman close [DATE] --item "NAME=Done|Partly|No" ... [--score 0..1]',
    summary: "Optional. A day's lever score comes from its lever blocks marked done (skipped ones left out); a close overrides it, e.g. to record Partly. The score defaults to the items' average. Replaces that day's close.",
    run: (a, io) => {
      const ymd = day(a.pos[0], io.clock())
      const items = (a.flags.item || []).map((s) => {
        const m = /^(.+?)=(\w+)$/.exec(s)
        if (!m) throw new UsageError(`--item "${s}" should look like "Name=Done"`)
        return { name: m[1].trim(), result: result(m[2]) }
      })
      const given = flag(a, "score")
      if (!items.length && given === undefined) throw new UsageError("give at least one --item, or --score")
      const score = given !== undefined ? Number(given) : scoreItems(items)
      const s = readStreaks(io.dataDir)
      s.levers.days = s.levers.days.filter((d) => d.date !== ymd).concat([{ date: ymd, score, items }])
      const saved = writeStreaks(io.dataDir, s, changeOf(a))
      const at = { ...io.clock(), ymd: io.clock().ymd < ymd ? ymd : io.clock().ymd }
      const shown = shownStreaks(io, saved, at)
      const sc = scoreView(shown, at)
      const ds = dayScore(shown, ymd)
      return {
        data: { date: ymd, score, items, dayScore: Math.round(ds.s * 1000) / 1000, p: sc.p },
        text: `Closed ${ymd}: levers ${Math.round(score * 100)}%, day score ${ds.s.toFixed(3)}. p is now ${sc.p.toFixed(4)}.`,
      }
    },
  },
  habits: {
    usage: "usman habits",
    summary: "Each habit with its current and best streak and recent days.",
    run: (_a, io) => {
      const now = io.clock()
      const s = shownStreaks(io, readStreaks(io.dataDir), now)
      const list = s.habits.map((h) => {
        const st = habitStats(h, now.ymd, 14)
        return { name: h.name, card: h.card ?? null, current: st.current, best: st.best, last: h.days.slice(-14) }
      })
      return { data: { habits: list }, text: list.map((h) => `${h.name.padEnd(24)} ${String(h.current).padStart(2)}d  best ${h.best}`).join("\n") || "No habits yet." }
    },
  },
  "habit log": {
    usage: "usman habit log NAME Done|Partly|No [--date DATE]",
    summary: "Optional. A habit is Done on a day when a block for it (same card, or a habit block of the same name) is marked done; a log overrides that day. Replaces that day's entry.",
    run: (a, io) => {
      const [name, res] = a.pos
      if (!name || !res) throw new UsageError("usage: usman habit log NAME Done|Partly|No")
      const ymd = day(flag(a, "date"), io.clock())
      const s = readStreaks(io.dataDir)
      const h = s.habits.find((x) => x.name.toLowerCase() === name.toLowerCase())
      if (!h) throw new DataError("habit", `no habit named "${name}" (have: ${s.habits.map((x) => x.name).join(", ") || "none"}); add it with usman habit add`)
      h.days = h.days.filter((d) => d.date !== ymd).concat([{ date: ymd, result: result(res) }])
      writeStreaks(io.dataDir, s, changeOf(a))
      return { data: { habit: h.name, date: ymd, result: result(res) }, text: `${h.name}: ${result(res)} on ${ymd}.` }
    },
  },
  "habit add": {
    usage: "usman habit add NAME [--card N]",
    summary: "Start tracking a habit.",
    run: (a, io) => {
      const name = a.pos[0]
      if (!name) throw new UsageError("usage: usman habit add NAME [--card N]")
      const s = readStreaks(io.dataDir)
      if (s.habits.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new DataError("habit", `"${name}" already exists`)
      const card = flag(a, "card")
      s.habits.push({ name, ...(card ? { card: Number(card) } : {}), days: [] })
      writeStreaks(io.dataDir, s, changeOf(a))
      return { data: { habit: name }, text: `Tracking ${name}.` }
    },
  },
  "habit rm": {
    usage: "usman habit rm NAME --force",
    summary: "Stop tracking a habit and drop its history. Needs --force.",
    run: (a, io) => {
      const name = a.pos[0]
      if (!name) throw new UsageError("usage: usman habit rm NAME --force")
      if (!has(a, "force")) throw new UsageError("this deletes the habit's history; add --force to confirm")
      const s = readStreaks(io.dataDir)
      const before = s.habits.length
      s.habits = s.habits.filter((x) => x.name.toLowerCase() !== name.toLowerCase())
      if (s.habits.length === before) throw new DataError("habit", `no habit named "${name}"`)
      writeStreaks(io.dataDir, s, changeOf(a))
      return { data: { removed: name }, text: `Removed ${name}.` }
    },
  },
  score: {
    usage: "usman score",
    summary: "The compounding position p, day by day, and its one-line read.",
    run: (_a, io) => {
      const sc = scoreView(shownStreaks(io, readStreaks(io.dataDir), io.clock()), io.clock())
      const text = [`p ${sc.p.toFixed(4)}  ${sc.changePct >= 0 ? "+" : ""}${sc.changePct.toFixed(2)}% since ${sc.gameStart}`, sc.note, ...sc.days.map((d) => `${d.date}  s ${d.score.toFixed(3)}  p ${d.p.toFixed(4)}${d.missed ? "  missed" : ""}`)].join("\n")
      return { data: sc, text }
    },
  },
  check: {
    usage: "usman check",
    summary: "Validate every data file. Exit 3 if any breaks a rule.",
    run: (_a, io) => {
      const problems: string[] = []
      for (const d of planDates(io.dataDir)) {
        try {
          readPlan(io.dataDir, d)
        } catch (err) {
          problems.push((err as Error).message)
        }
      }
      try {
        readStreaks(io.dataDir)
      } catch (err) {
        problems.push((err as Error).message)
      }
      for (const f of existsSync(io.dataDir) ? readdirSync(io.dataDir) : []) {
        const m = /^actual-(\d{4}-\d{2}-\d{2})\.json$/.exec(f)
        if (!m) continue
        try {
          readActual(io.dataDir, m[1])
        } catch (err) {
          problems.push((err as Error).message)
        }
      }
      try {
        readConfig(io.dataDir)
      } catch (err) {
        problems.push((err as Error).message)
      }
      for (const d of io.stray ?? []) problems.push(`${d} holds older data that usman no longer reads; merge it into ${io.dataDir} or delete it`)
      if (problems.length) throw new DataError("check", problems.join("; "))
      return { data: { dir: io.dataDir, plans: planDates(io.dataDir).length }, text: `All good: ${planDates(io.dataDir).length} plan files and streaks.json in ${io.dataDir}.` }
    },
  },
  where: {
    usage: "usman where",
    summary: "The data folder every copy of usman shares, and any older folders it no longer reads.",
    run: (_a, io) => ({
      data: { dir: io.dataDir, stray: io.stray ?? [] },
      text: [io.dataDir, ...(io.stray ?? []).map((d) => `not read: ${d}`)].join("\n"),
    }),
  },
  schema: {
    usage: "usman schema",
    summary: "The data formats and every command, as JSON, for agents.",
    run: () => {
      const data = {
        row: {
          start: "HH:MM, 24-hour, required",
          end: "HH:MM, not before start, required",
          title: "text, required",
          kind: KINDS,
          cal: "the calendar's name, optional (set by sync from your calendars; any short text)",
          lever: "text, optional",
          card: "card number, optional; links through config cardsUrl",
          actual: "what happened, optional",
          id: "permanent block id, set by usman (b_...)",
          event: "the calendar event it mirrors, set by sync: hey:<id> or ics:<calendar>:<uid>@<start>",
          moved: "true when its time was changed here and the calendar still has another: sync keeps this time until the calendar matches, then drops the mark",
          skipped: "true when it couldn't happen for a reason outside the plan: left out of the day's score (plan edit --skip, or x on the dashboard)",
        },
        config: {
          file: "<usman where>/config.json, readable only by you (0600). Change it with usman init, usman config set, usman calendar add/rm",
          name: "your first name, optional",
          timeZone: "IANA zone, e.g. America/New_York; default: the system's",
          start: "YYYY-MM-DD the compounding game starts (p = 1.0); default: the first day anything was logged",
          ics: [{ name: "calendar name on blocks", url: "private iCal link (a secret; shown redacted)", kind: KIND_NAMES, cards: "true/false: whether (card N) in titles links a card", color: "#rrggbb" }],
          hey: { bin: "path to the hey CLI, optional", calendars: { "<HEY calendar id>": { name: "text", kind: KIND_NAMES, cards: "boolean", color: "#rrggbb" } } },
          cardsUrl: "a link with {n} for the card number, e.g. https://example.com/cards/{n}",
          fizzy: { board: "Fizzy board id", columns: "column names shown, default Today, In Progress", bin: "path to the fizzy CLI, optional" },
          private: { label: "what private windows show as", patterns: "regexes on window titles ActivityWatch must never show" },
        },
        plan: {
          file: "<usman where>/plan-YYYY-MM-DD.json",
          mode: MODES,
          reminder: "text, optional",
          signal: "text, optional: today's limiting factor, one line ('' or null = unset)",
          next: "text, optional: the one next action that removes it, one line ('' or null = unset)",
          signalDone: "true once the signal was dealt with, optional. Set it with plan set --signal-status done",
          signalStatus: "in usman day / now --json: open (not done yet), done, missed (an earlier day, never marked done), or null without a signal",
          rows: "row[]",
          json: "usman day --json gives signal and next (null when unset); usman now --json gives signal and nextAction (its next is the next block)",
        },
        actual: {
          file: "<usman where>/actual-YYYY-MM-DD.json",
          entries: [{ start: "HH:MM", end: "HH:MM, after start", title: "text", source: SOURCES }],
          note: "What really happened, apart from the plan. Write it with usman did; entries never overlap, the newest wins.",
        },
        streaks: {
          file: "<usman where>/streaks.json",
          levers: { days: [{ date: "YYYY-MM-DD", score: "0..1", items: [{ name: "text", result: RESULTS }] }] },
          habits: [{ name: "text", card: "number, optional", days: [{ date: "YYYY-MM-DD", result: RESULTS }] }],
        },
        log: {
          file: "<usman where>/log/YYYY-MM.jsonl, one event a line, append-only; the first saved version of each day's plan is in log/first/plan-YYYY-MM-DD.json",
          event: { at: "real time, UTC ISO", local: "the same in the app's time zone", who: ["you", "agent", "sync"], why: "text or absent", what: ["plan", "actual", "streaks", "rules"], day: "YYYY-MM-DD the change was to", simulated: "true when NOW faked the clock", changes: [{ item: ["row", "field", "entry", "lever-day", "habit", "rules"], key: "a block's id, a field name, an entry's start, a date, a habit's name", before: "state before, absent if new", after: "state after, absent if removed" }] },
          flags: "Every command that writes takes --why TEXT (the person's reason, in their words) and --by you|agent (default agent; usman did uses --source).",
          ids: "Every block gets a permanent id (b_...) on its first save; it survives moves, renames and syncs. Leave it out for a new block; keep it when you rewrite a day with plan put.",
        },
        dates: "YYYY-MM-DD, today, tomorrow, yesterday, +N, -N",
        exitCodes: { 0: "ok", 1: "runtime error", 2: "bad usage", 3: "data broke a rule; nothing written" },
        commands: Object.entries(COMMANDS).map(([name, c]) => ({ name, usage: c.usage, summary: c.summary })),
      }
      return { data, text: JSON.stringify(data, null, 2) }
    },
  },
}

export function help(): string {
  const width = Math.max(...Object.keys(COMMANDS).map((k) => k.length))
  return [
    "usman: the daily dashboard, and a CLI for agents.",
    "",
    `  usman ${"".padEnd(width)}  Open the dashboard.`,
    ...Object.entries(COMMANDS).map(([k, c]) => `  usman ${k.padEnd(width)}  ${c.summary}`),
    "",
    "Add --json to any command for one JSON object on stdout. usman help COMMAND shows its usage.",
    "Start with usman init. Data: usman where. Clock: NOW=2026-12-09T13:30 fakes it.",
  ].join("\n")
}

/** Runs one command line; returns the exit code. */
export function runCli(argv: string[], io: Io): number {
  let json = argv.includes("--json")
  try {
    if (!argv.length || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
      const topic = argv.slice(1).filter((x) => !x.startsWith("--")).join(" ")
      const c = COMMANDS[topic]
      if (json) io.out(JSON.stringify({ ok: true, help: c ? { name: topic, usage: c.usage, summary: c.summary } : help() }))
      else io.out(c ? `${c.usage}\n\n${c.summary}` : help())
      return 0
    }
    const two = argv.length > 1 ? `${argv[0]} ${argv[1]}` : ""
    const name = COMMANDS[two] ? two : argv[0]
    const cmd = COMMANDS[name]
    if (!cmd) throw new UsageError(`unknown command "${argv[0]}". Run usman help`)
    const a = parse(argv.slice(name.split(" ").length))
    json = has(a, "json")
    if (has(a, "help")) {
      io.out(json ? JSON.stringify({ ok: true, help: { name, usage: cmd.usage, summary: cmd.summary } }) : `${cmd.usage}\n\n${cmd.summary}`)
      return 0
    }
    const { data, text } = cmd.run(a, io)
    io.out(json ? JSON.stringify({ ok: true, ...data }) : text)
    return 0
  } catch (err) {
    const code = err instanceof UsageError ? 2 : err instanceof DataError ? 3 : 1
    const kind = code === 2 ? "usage" : code === 3 ? "data" : "runtime"
    const message = (err as Error).message
    if (json) io.out(JSON.stringify({ ok: false, error: { kind, message, field: err instanceof DataError ? err.field : undefined } }))
    else io.err(`usman: ${message}`)
    return code
  }
}
