// usman's command line: read and change the plan, say what got done, read the score.
// Built for people and agents alike: blocks go by name, and every command takes --json and then prints exactly one
// JSON object to stdout ({"ok": true, ...} or {"ok": false, "error": ...}). Exit codes:
// 0 ok, 1 runtime error, 2 bad usage, 3 the data broke a rule (nothing was written).
// Only `usman sync` and `usman doctor` read the calendars (read-only); nothing writes to them.
// `day` falls back to calendar events already in cache.json.
import { existsSync, readdirSync, statSync } from "node:fs"
import { type CalendarSetup, type Config, configOf, configPath, configSources, feedUrl, publicConfig, readConfig, redact, systemTimeZone, validTimeZone, writeConfig } from "./config.ts"
import { readKeys } from "./connect-web.ts"
import { compound, curveNote, gameStart } from "./compound.ts"
import { addDays, blockKey, type Cal, cardUrl, dayProgress, habitStats, hm, longDate, nameOf, nowPosition, type Kind, signalStatus, type Row, rowOf, type Streaks, toMin, type Wall } from "./model.ts"
import { type AwDay, cleanTitle, labelOf } from "./aw.ts"
import { type Args, changeOf, type Command, day, flag, has, type Io, parse, UsageError } from "./args.ts"
import { CONNECT_COMMANDS } from "./cli-connect.ts"
import { TASK_COMMANDS } from "./cli-tasks.ts"
import { COLUMNS } from "./tasks.ts"
import { describe, readLog } from "./log.ts"
import { blockOf, type Verdict } from "./happened.ts"
import { type History, history, saveSeen, verdictsOf } from "./score.ts"
import { type Fetched, loadCache, mergeEvents, saveCache, sourceOf } from "./sources.ts"
import { type Actual, carve, checkActual, checkPlan, checkRow, checkRule, DataError, entryOf, findRow, isDate, kindOf, known, loadPlan, KINDS, newPlan, planDates, planOf, type PlanFile, privateDir, readActual, readPlan, readRules, readSeen, readStreaks, RESULTS, SOURCES, syncPlanFile, writeActual, writePlan, writeRules, writeStreaks } from "./store.ts"
import { LAYERS, readTraces } from "./traces.ts"
import { moveBlock, putBlock } from "./week-move.ts"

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
  missed: boolean | undefined
  renamed: boolean | undefined
  why: string | undefined
  id: string | undefined
  minutes: number
  url: string | undefined
  state: "past" | "current" | "upcoming"
  /** done, missed, skipped, ask (over, and nobody said) or ahead. */
  outcome: Verdict["state"]
  /** Who says so: you (or an agent), seen (the computer), usual (assumed), or "". */
  how: Verdict["how"]
  /** What happened that was this block, at its real time. */
  happened: Actual[]
}

function dayView(io: Io, ymd: string) {
  const now = io.clock()
  const file = readPlan(io.dataDir, ymd)
  const events = loadCache(io.dataDir).calendar.events
  const rows: Row[] = file ? file.rows : loadPlan(io.dataDir, ymd, events).plan.rows
  look(io, ymd)
  const past = scoredDays(io)
  const verdicts = verdictsOf(past, io.dataDir, ymd, now, events)
  const entries = carve(readSeen(io.dataDir, ymd)?.entries ?? [], readActual(io.dataDir, ymd).entries)
  const of = entries.map((e) => blockOf(e, rows))
  const source = file ? "plan" : rows.length ? "calendar-cache" : "none"
  const pos = ymd === now.ymd ? nowPosition(rows, now.min) : { current: -1, gapBefore: -1 }
  return {
    date: ymd,
    label: longDate(ymd),
    source,
    reminder: file?.reminder ?? null,
    signal: file?.signal ?? null,
    next: file?.next ?? null,
    signalStatus: file ? signalStatus(file.signal, file.signalDone, ymd, now.ymd) : null,
    progress: Math.round(dayProgress(ymd, now) * 1000) / 1000,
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
        missed: r.missed,
        renamed: r.renamed,
        why: r.why,
        id: r.id,
        minutes: toMin(r.end) - toMin(r.start),
        url: r.card ? cardUrl(r.card) : undefined,
        state: ymd < now.ymd || (ymd === now.ymd && toMin(r.end) <= now.min) ? "past" : i === pos.current ? "current" : "upcoming",
        outcome: verdicts[i].state,
        how: verdicts[i].how,
        happened: entries.filter((_e, k) => of[k] === i),
      }),
    ),
    /** Everything that happened, planned or not, in time order. */
    entries,
    unplanned: entries.filter((_e, k) => of[k] < 0),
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

/** Every day scored (src/score.ts): what the dashboard shows. */
const scoredDays = (io: Io): History => history(io.dataDir, readStreaks(io.dataDir), io.clock(), loadCache(io.dataDir).calendar.events)
const shownStreaks = (io: Io): Streaks => {
  look(io, io.clock().ymd)
  return scoredDays(io).streaks
}
/** Saves what the computer saw on a day, once a day is over and on every look at today. Quietly nothing if ActivityWatch isn't running. */
function look(io: Io, ymd: string): void {
  if (!io.fetchAw || ymd > io.clock().ymd || (readSeen(io.dataDir, ymd)?.until ?? 0) >= 1440) return
  try {
    saveSeen(io.dataDir, ymd, io.fetchAw(ymd), io.clock(), loadCache(io.dataDir).calendar.events)
  } catch {
    // The day still scores from what was written.
  }
}

const asRow = (r: DayRow): Row => rowOf(r)

const SIGN: Record<Verdict["state"], string> = { done: "✓", missed: "✗", skipped: "–", ask: "?", ahead: " " }
/** The reasons given, once each. */
const because = (whys: (string | undefined)[]): string => {
  const said = whys.filter((w, i): w is string => !!w && whys.indexOf(w) === i)
  return said.length ? `  why: ${said.join("; ")}` : ""
}
/** A day's line for a block: its sign, and the real time when it wasn't the planned one. */
function dayLine(r: DayRow): string {
  const at = r.happened.filter((e) => e.source !== "aw" || r.how === "seen")
  const real = at.length && (at[0].start !== r.start || at[at.length - 1].end !== r.end) ? `  → ${at.map((e) => `${e.start}-${e.end}`).join(", ")}` : ""
  return `${r.how === "usual" ? "≈" : r.outcome === "ask" && r.kind !== "lever" && r.kind !== "habit" ? " " : SIGN[r.outcome]} ${rowLine(r.n, asRow(r), r.state)}${real}${because([...at.map((e) => e.why), r.why])}`
}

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

/** The names a day's windows got without a rule, by time, with a window each. */
function unnamed(io: Io, ymd: string, rules: ReturnType<typeof readRules>): { name: string; minutes: number; window: string }[] {
  if (!io.fetchAw) return []
  let win: AwDay["win"]
  try {
    win = io.fetchAw(ymd).win
  } catch {
    return []
  }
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
  const all = [...tally.entries()].sort((x, y) => y[1].secs - x[1].secs).slice(0, 15)
  return all.map(([name, t]) => ({ name, minutes: Math.round(t.secs / 60), window: t.window })).filter((u) => u.minutes > 0)
}

// ---------- commands ----------

function editPlan(io: Io, a: Args, ymd: string, change: (p: PlanFile) => string) {
  // A new day's plan has every field, in PlanFile's order, so setting one later doesn't add a key.
  const plan: PlanFile = planFor(io, ymd)
  const what = change(plan)
  const saved = writePlan(io.dataDir, plan, changeOf(a, io))
  return { data: { date: ymd, change: what, plan: saved }, text: `${what}\n${saved.rows.map((r, i) => rowLine(i + 1, r)).join("\n")}` }
}

/** What people type for a lane, as a block's kind. */
const LANE_NAMES: Record<string, Kind> = { fixed: "open", lever: "lever", levers: "lever", habit: "habit", habits: "habit", life: "open", open: "open", buffer: "buffer" }
/** Row fields from --flags; --lane is --kind in the dashboard's words. */
function rowFlags(a: Args): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of ["start", "end", "title", "kind", "cal", "lever", "card", "actual"]) {
    const v = flag(a, k)
    if (v !== undefined) out[k] = k === "card" ? Number(v) : v
  }
  const lane = flag(a, "lane")
  if (lane !== undefined) {
    if (!LANE_NAMES[lane.toLowerCase()]) throw new UsageError("--lane takes lever, habit or life")
    out.kind = LANE_NAMES[lane.toLowerCase()]
  }
  return out
}
const SPAN = /^\d{1,2}:\d{2}-(\d{1,2}:\d{2}|now)$/
const DATE = /^(today|tomorrow|yesterday|[+-]\d+|\d{4}-\d{2}-\d{2})$/
/** A leading date if there is one, and the rest: `add tomorrow Run 17:00-18:00` or `add Run 17:00-18:00`. */
function dated(a: Args, io: Io): { ymd: string; rest: string[] } {
  const first = a.pos[0]
  return first !== undefined && DATE.test(first) ? { ymd: day(first, io.clock()), rest: a.pos.slice(1) } : { ymd: io.clock().ymd, rest: a.pos }
}
/** A block by start time, #position or name ("run" finds "Run with Alex"). */
function findBlock(plan: PlanFile, key: string): number {
  if (/^#\d+$/.test(key) || /^\d{1,2}:\d{2}$/.test(key)) return findRow(plan, key.length === 4 && key[0] !== "#" ? `0${key}` : key)
  const all = plan.rows.map((_r, i) => i)
  const same = all.filter((i) => nameOf(plan.rows[i].title) === nameOf(key))
  const hits = same.length ? same : all.filter((i) => plan.rows[i].title.toLowerCase().includes(key.trim().toLowerCase()))
  if (!hits.length) throw new DataError("row", `no block named "${key}" on ${plan.date}`)
  if (hits.length > 1) throw new DataError("row", `${hits.length} blocks match "${key}"; use ${hits.map((i) => `#${i + 1} (${plan.rows[i].start})`).join(" or ")}`)
  return hits[0]
}
/** A day's plan to change: its file, else one started from its calendar. */
const planFor = (io: Io, ymd: string): PlanFile => readPlan(io.dataDir, ymd) ?? planOf(newPlan(ymd), { rows: loadPlan(io.dataDir, ymd, loadCache(io.dataDir).calendar.events).plan.rows })

/** "11:00-11:30" or "11:00-now" as two times; "now" is the clock. */
function span(s: string, now: Wall): [string, string] {
  const m = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2}|now)$/.exec(s)
  if (!m) throw new UsageError(`"${s}" is not a span like 11:00-11:30 or 11:00-now`)
  const pad = (t: string) => (t.length === 4 ? `0${t}` : t)
  return [pad(m[1]), m[2] === "now" ? hm(now.min) : pad(m[2])]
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
const CONFIG_KEYS = ["name", "timeZone", "start", "cardsUrl", "fizzy.board", "fizzy.columns", "fizzy.bin", "hey.bin", "private.label", "private.patterns", "units", "ai.on", "ai.bin", "ai.model"]

const COMMANDS: Record<string, Command> = {
  ...TASK_COMMANDS,
  ...CONNECT_COMMANDS,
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
      const next = writeConfig(io.dataDir, configOf(c, { name: name === undefined ? c.name : name || undefined, timeZone: tz ?? c.timeZone, start }))
      const text = [
        `${existed ? "Updated" : "Created"} ${configPath(io.dataDir)} (time zone ${next.timeZone}).`,
        "",
        "Next, all optional:",
        "  Connect a calendar (Google: Settings → your calendar → Integrate → Secret address in iCal format):",
        "    pbpaste | usman calendar add School --ics -       (the link is a password: keep it out of shell history)",
        "  Link card numbers:   usman config set cardsUrl 'https://example.com/cards/{n}'",
        "  Plan a day:          usman add 'Deep work' 09:00-10:30      (or n on the dashboard)",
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
    summary: "Change one setting in config.json. fizzy.board is only the board usman task import fizzy copies from; '' forgets it.",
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
      if (key === "units" && v && v !== "km" && v !== "mi") throw new UsageError("units takes km or mi")
      if (key === "ai.on" && !["", "on", "off", "true", "false"].includes(v)) throw new UsageError("ai.on takes on or off")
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
        units: key === "units" ? (v === "mi" ? "mi" : "km") : c.units,
        lastfm: c.lastfm,
        playing: c.playing,
        ai: { on: key === "ai.on" ? v !== "off" && v !== "false" : c.ai.on, bin: key === "ai.bin" ? v || undefined : c.ai.bin, model: key === "ai.model" ? v || undefined : c.ai.model },
      }
      const saved = writeConfig(io.dataDir, next)
      return { data: { config: publicConfig(saved) }, text: `Set ${key}. Restart the dashboard to see it.` }
    },
  },
  calendar: {
    usage: "usman calendar",
    summary: "The calendars usman reads, with their links hidden.",
    run: (_a, io) => {
      const { list, text } = calendarList(readConfig(io.dataDir))
      return { data: { calendars: list }, text }
    },
  },
  "calendar add": {
    usage: "usman calendar add NAME (--ics URL|- | --hey ID) [--kind lever|habit|open|buffer] [--cards on|off] [--color #rrggbb]",
    summary: "Connect a calendar, read-only. --ics takes a private iCal link (Google, Outlook, iCloud…); pass - to read it from stdin so it stays out of shell history. --hey takes a HEY calendar id (needs the hey CLI). Its events become blocks in the --kind lane (default fixed); '(card N)' in a title links card N and makes a lever.",
    run: (a, io) => {
      const name = a.pos.join(" ").trim()
      if (!name) throw new UsageError(`usage: ${COMMANDS["calendar add"].usage}`)
      const ics = flag(a, "ics")
      const hey = flag(a, "hey")
      if ((ics === undefined) === (hey === undefined)) throw new UsageError("give one of --ics URL (or -) or --hey ID")
      const typed = flag(a, "kind")
      const kind = typed === undefined ? undefined : (kindOf(typed) ?? undefined)
      if (typed !== undefined && !kind) throw new UsageError(`--kind takes ${KINDS.join(", ")}`)
      const cardsFlag = flag(a, "cards")
      if (cardsFlag !== undefined && cardsFlag !== "on" && cardsFlag !== "off") throw new UsageError("--cards takes on or off")
      const setup = { name, kind, cards: cardsFlag === undefined ? undefined : cardsFlag === "on", color: flag(a, "color") }
      const c = readConfig(io.dataDir)
      const taken = c.ics.some((f) => f.name.toLowerCase() === name.toLowerCase()) || Object.values(c.hey?.calendars ?? {}).some((h) => h.name.toLowerCase() === name.toLowerCase())
      if (taken) throw new DataError("calendar", `"${name}" is already connected. Remove it first: usman calendar rm "${name}"`)
      const next = configOf(c, { ics: c.ics.slice() })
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
      if (ics.length === c.ics.length && heyLeft === Object.keys(c.hey?.calendars ?? {}).length) throw new DataError("calendar", `no calendar named "${a.pos.join(" ")}" (usman calendar lists them)`)
      const saved = writeConfig(io.dataDir, configOf(c, { ics, hey: heyLeft ? { bin: c.hey?.bin, calendars: cals } : undefined }))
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
            const n = got.events.filter((e) => sourceOf(e) === s).length
            const err = got.errors.find((e) => e.startsWith(`${label}:`))
            add(`calendar ${label}`, !err, err ?? `answered: ${n} timed events this week`)
          }
        }
        add("card links", true, c.cardsUrl ? `cards link to ${c.cardsUrl.replace(/^(https?:\/\/[^/]+).*$/, "$1/…")}` : "off (optional): usman config set cardsUrl URL-with-{n}")
        if (c.fizzy) add("fizzy CLI", can(c.fizzy.bin ?? "fizzy"), can(c.fizzy.bin ?? "fizzy") ? `found; usman task import fizzy copies board ${c.fizzy.board}` : `${c.fizzy.bin ?? "fizzy"} not found`)
        add("private windows", true, c.private.patterns.length ? `${c.private.patterns.length} pattern(s) show as "${c.private.label}"` : "none set (optional): usman config set private.patterns '[\"regex\"]'")
        if (c.lastfm) add("Last.fm", can("curl"), can("curl") ? "connected (usman sync-layers brings in a day's songs)" : "needs curl, which wasn't found")
        const keys = readKeys(io.dataDir)
        if (keys.garmin) add("Garmin", can("curl"), can("curl") ? "connected (usman sync-layers brings in a day)" : "needs curl, which wasn't found")
        if (keys.google) add("Google Health", can("curl") && keys.google.refresh !== "", !keys.google.refresh ? "not signed in: usman connect google login" : can("curl") ? "connected (usman sync-layers brings in a day)" : "needs curl, which wasn't found")
        if (c.playing) add("now playing", can("/usr/bin/osascript"), can("/usr/bin/osascript") ? "on, while the dashboard is open" : "only works on a Mac: usman connect playing off")
        // Optional, so a missing program is a note and not a failure.
        const claude = c.ai.bin ?? "claude"
        add("AI", true, !c.ai.on ? "off (optional): usman connect ai on" : can(claude) ? `asks through ${claude}` : `${claude} not found (optional): install it, or usman config set ai.bin PATH`)
      }
      // Every data file has to load: the dashboard leaves out one that doesn't.
      const broken: string[] = []
      const load = (read: () => unknown) => {
        try {
          read()
        } catch (err) {
          broken.push((err as Error).message)
        }
      }
      for (const d of planDates(io.dataDir)) load(() => readPlan(io.dataDir, d))
      for (const f of existsSync(io.dataDir) ? readdirSync(io.dataDir) : []) {
        const m = /^actual-(\d{4}-\d{2}-\d{2})\.json$/.exec(f)
        if (m) load(() => readActual(io.dataDir, m[1]))
        const t = /^traces-(\d{4}-\d{2}-\d{2})\.json$/.exec(f)
        if (t) load(() => readTraces(io.dataDir, t[1]))
      }
      load(() => readStreaks(io.dataDir))
      add("data files", !broken.length, broken.length ? broken.join("; ") : `${planDates(io.dataDir).length} days planned, all readable`)
      for (const d of io.stray ?? []) add("older data", false, `${d} holds data that usman no longer reads; merge it into ${io.dataDir} or delete it`)
      const text = checks.map((x) => `${x.ok ? "✓" : "✗"} ${x.name.padEnd(16)} ${x.note}`).join("\n")
      if (checks.some((x) => !x.ok)) throw new DataError("doctor", checks.filter((x) => !x.ok).map((x) => `${x.name}: ${x.note}`).join("; ") + "\n" + text)
      return { data: { dir: io.dataDir, checks }, text }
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
      const sc = scoreView(shownStreaks(io), now)
      const text = [
        `${d.label}  ${hm(now.min)}`,
        cur ? `Now   ${cur.title}  ${cur.start}-${cur.end}  ${toMin(cur.end) - now.min}m left` : "Now   free",
        next ? `Next  ${next.title}  ${next.start}` : "Next  nothing else today",
        signalLine(d.signal, d.next, d.signalStatus),
        `p ${sc.p.toFixed(4)}  ${sc.changePct >= 0 ? "+" : ""}${sc.changePct.toFixed(2)}%  ${sc.note}`,
      ]
        .filter(Boolean)
        .join("\n")
      // `next` here is already the next block, so the signal's next action is `nextAction`.
      return { data: { date: now.ymd, time: hm(now.min), signal: d.signal, signalStatus: d.signalStatus, nextAction: d.next, current: cur, next, progress: d.progress, p: sc.p }, text }
    },
  },
  day: {
    usage: "usman day [DATE]",
    summary: "A day's blocks and what really happened: ✓ done, ≈ assumed done, ✗ not done, – skipped, ? nobody said. A time after → is when it really was.",
    run: (a, io) => {
      const d = dayView(io, day(a.pos[0], io.clock()))
      const head = `${d.label}  (${d.source === "plan" ? "plan file" : d.source === "calendar-cache" ? "from cached calendar events" : "nothing planned"})`
      return { data: d, text: [head, signalLine(d.signal, d.next, d.signalStatus), ...d.rows.map(dayLine), ...d.unplanned.filter((e) => e.source !== "aw").map((e) => `+     ${e.start}-${e.end}  unplanned  ${e.title}${because([e.why])}`), d.reminder ? `◆ ${d.reminder}` : ""].filter(Boolean).join("\n") }
    },
  },
  did: {
    usage: "usman did [DATE] NAME [SPAN]   or   usman did [DATE] SPAN TITLE [SPAN TITLE ...] [--for BLOCK|none]",
    summary: 'Say what you did. did "Run" marks that block done as planned; did "Run" 17:20-18:00 gives the real time; did 14:00-15:00 "Helped a friend" logs anything. SPAN is HH:MM-HH:MM or HH:MM-now. It counts for the block it names, or the one in --for (a start time, #position or name; none for unplanned). --why TEXT keeps the reason.',
    run: (a, io) => {
      const now = io.clock()
      const { ymd, rest } = dated(a, io)
      if (ymd > now.ymd) throw new UsageError(`${ymd} hasn't happened yet`)
      if (!rest.length) throw new UsageError('say what you did: usman did "Run" 17:20-18:00')
      const who = changeOf(a, io)
      const source = who.who === "you" ? "you" : "agent"
      const events = loadCache(io.dataDir).calendar.events
      let plan = planFor(io, ymd)
      // A log holds on to its block by the block's permanent id, so the blocks need theirs first.
      if (plan.rows.some((r) => r.id === undefined)) plan = writePlan(io.dataDir, plan, who)
      const rows = plan.rows
      const to = flag(a, "for")
      const target = to === undefined || to === "none" ? -1 : findBlock(plan, to)
      const add: Actual[] = []
      let old = readActual(io.dataDir, ymd).entries
      const link = (e: Actual): Actual => {
        const i = target >= 0 ? target : to === "none" ? -1 : blockOf(e, rows)
        return entryOf(e, { block: i >= 0 ? blockKey(rows[i]) : "none", why: who.why })
      }
      if (SPAN.test(rest[0])) {
        if (rest.length % 2) throw new UsageError('give SPAN TITLE pairs, e.g. 11:00-11:30 "Campus Job"')
        for (let i = 0; i < rest.length; i += 2) {
          const [start, end] = span(rest[i], now)
          add.push(link(checkActual({ start, end, title: rest[i + 1], source }, `entry ${i / 2 + 1}`)))
        }
      } else {
        if (rest.length > 2) throw new UsageError('one block at a time: usman did "Run" 17:20-18:00')
        const r = rows[findBlock(plan, rest[0])]
        const over = ymd < now.ymd || toMin(r.end) <= now.min
        if (rest.length === 1 && !over && toMin(r.start) >= now.min) throw new UsageError(`${r.title} is planned for ${r.start}; say when you did it: usman did "${rest[0]}" HH:MM-now`)
        const [start, end] = rest.length === 2 ? span(rest[1], now) : [r.start, over ? r.end : hm(now.min)]
        add.push(entryOf(checkActual({ start, end, title: r.title, source }), { block: blockKey(r), why: who.why }))
        // Saying it again corrects it: the time it had before goes.
        old = old.filter((e) => e.source === "aw" || blockOf(e, rows) !== rows.indexOf(r))
      }
      // Saying it happened takes back an earlier "skipped" or "didn't happen".
      const hit = (r: Row) => add.some((e) => e.block === blockKey(r))
      if (rows.some((r) => hit(r) && (r.skipped || r.missed))) writePlan(io.dataDir, planOf(plan, { rows: rows.map((r) => (hit(r) ? rowOf(r, { skipped: undefined, missed: undefined, why: r.skipped || r.missed ? undefined : r.why }) : r)) }), who)
      writeActual(io.dataDir, { date: ymd, entries: carve(old, add) }, who)
      const lines = add.map((e) => {
        const i = blockOf(e, loadPlan(io.dataDir, ymd, events).plan.rows)
        return `${e.start}-${e.end} ${e.title}: ${i >= 0 ? `counts for ${rows[i].start} ${rows[i].title}` : "unplanned"}.`
      })
      const d = dayView(io, ymd)
      return { data: { date: ymd, entries: readActual(io.dataDir, ymd).entries, rows: d.rows }, text: lines.join("\n") }
    },
  },
  "did rm": {
    usage: "usman did rm [DATE] SPAN",
    summary: "Clear what was logged for a span (whole entries or parts of them).",
    run: (a, io) => {
      const { ymd, rest } = dated(a, io)
      if (rest.length !== 1) throw new UsageError("give one SPAN, e.g. 11:00-12:00")
      const [start, end] = span(rest[0], io.clock())
      const saved = writeActual(io.dataDir, { date: ymd, entries: carve(readActual(io.dataDir, ymd).entries, [{ start, end, title: "", source: "agent" }]) }, changeOf(a, io))
      return { data: { date: ymd, entries: saved.entries }, text: `Cleared ${start}-${end}.` }
    },
  },
  rule: {
    usage: "usman rule [DATE]",
    summary: "The rules that name ActivityWatch windows (first match wins), and the names a day's windows got without one, busiest first, to write rules for.",
    run: (a, io) => {
      const rules = readRules(io.dataDir)
      const named = unnamed(io, day(a.pos[0], io.clock()), rules)
      const text = rules.length ? rules.map((r, i) => `${String(i + 1).padStart(2)}  ${r.label}  ←  ${[r.app ? `app /${r.app}/` : "", r.title ? `title /${r.title}/` : ""].filter(Boolean).join(" and ")}`).join("\n") : "No rules yet: windows go by their app's name."
      return { data: { rules, named }, text: named.length ? `${text}\n\nNo rule yet (minutes, name, a window):\n${named.map((u) => `${String(u.minutes).padStart(4)}m  ${u.name.padEnd(24)} ${u.window}`).join("\n")}` : text }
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
      writeRules(io.dataDir, next, changeOf(a, io))
      return { data: { rules: next }, text: `Added rule ${has(a, "first") ? 1 : next.length}: ${rule.label}.` }
    },
  },
  "rule rm": {
    usage: "usman rule rm N",
    summary: "Remove rule N (from usman rule).",
    run: (a, io) => {
      const rules = readRules(io.dataDir)
      const n = Number(a.pos[0])
      if (!Number.isInteger(n) || n < 1 || n > rules.length) throw new UsageError(`give a rule number from 1 to ${rules.length}`)
      const gone = rules[n - 1]
      const next = rules.filter((_r, i) => i !== n - 1)
      writeRules(io.dataDir, next, changeOf(a, io))
      return { data: { removed: gone, rules: next }, text: `Removed rule ${n}: ${gone.label}.` }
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
      const r = syncPlanFile(io.dataDir, ymd, cache.calendar.events, sources, ymd === io.clock().ymd && got.events.length > 0)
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
  add: {
    usage: "usman add [DATE] NAME SPAN [--lane lever|habit|life] [--lever LABEL] [--card N] [--cal CAL] [--why TEXT]",
    summary: 'Add a block: add "Run" 17:00-18:00, add tomorrow "Deep work" 09:00-10:30 --lane lever. Without --lane it goes where that name went last time, else to levers. (--title, --start, --end and --kind work too.)',
    run: (a, io) => {
      const { ymd, rest } = dated(a, io)
      const at = rest.find((x) => SPAN.test(x))
      const name = rest.filter((x) => x !== at).join(" ")
      const given = rowFlags(a)
      const before = known(io.dataDir, addDays(ymd, 1)).get(nameOf(String(given.title ?? name)))
      const [start, end] = at ? span(at, io.clock()) : [undefined, undefined]
      if (!at && given.start === undefined) throw new UsageError('when? usman add "Run" 17:00-18:00')
      const raw = { title: name || undefined, start, end, kind: before?.kind ?? "lever", lever: before?.lever, card: before?.card, why: flag(a, "why"), ...given }
      return editPlan(io, a, ymd, (p) => {
        const row = checkRow(raw)
        p.rows.push(row)
        return `Added ${row.start}-${row.end} ${row.title}.`
      })
    },
  },
  edit: {
    usage: "usman edit [DATE] BLOCK [SPAN] [--title TEXT] [--lane lever|habit|life] [--lever ..] [--card ..] [--cal ..] [--skip | --missed] [--why TEXT] [--clear FIELD]",
    summary: "Change a block, found by name, start time or #position: edit Run 18:00-19:00. --skip: it couldn't happen (gym closed), so it doesn't count. --missed: it didn't happen. --why keeps the reason with the block. A calendar block keeps its new time or title here until the calendar has the same one. --clear unsets lever, card, cal, actual, skipped, missed, why, or moved/renamed (back to the calendar's).",
    run: (a, io) => {
      const { ymd, rest } = dated(a, io)
      const key = rest[0]
      if (!key) throw new UsageError("which block? Give its name, start time (13:20) or position (#3)")
      return editPlan(io, a, ymd, (p) => {
        const i = findBlock(p, key)
        const was = p.rows[i]
        // It didn't happen after all: what was logged for it goes, or it would still count as done.
        const logged = readActual(io.dataDir, ymd).entries
        const left = logged.filter((e) => e.source === "aw" || blockOf(e, p.rows) !== i)
        const unlog = has(a, "missed") && left.length < logged.length
        const merged: Record<string, unknown> = { ...was, ...rowFlags(a) }
        if (rest[1] !== undefined) {
          const at = span(rest[1], io.clock())
          merged.start = at[0]
          merged.end = at[1]
        }
        // A calendar block's new time or title is kept here until the calendar has it too.
        if (was.event !== undefined && (merged.start !== was.start || merged.end !== was.end)) merged.moved = true
        if (was.event !== undefined && merged.title !== was.title) merged.renamed = true
        if (has(a, "skip")) {
          merged.skipped = true
          merged.missed = undefined
        }
        if (has(a, "missed")) {
          merged.missed = true
          merged.skipped = undefined
        }
        // The reason it was planned isn't the reason it was skipped, so a new answer drops the old one.
        const answered = (was.skipped !== merged.skipped && has(a, "skip")) || (was.missed !== merged.missed && has(a, "missed"))
        merged.why = flag(a, "why") ?? (answered ? undefined : was.why)
        for (const f of a.flags.clear || []) {
          if (!["lever", "card", "cal", "actual", "moved", "skipped", "missed", "renamed", "why"].includes(f)) throw new UsageError(`--clear takes lever, card, cal, actual, skipped, missed, why, moved or renamed, not ${f}`)
          delete merged[f]
        }
        p.rows[i] = checkRow(merged)
        if (unlog) writeActual(io.dataDir, { date: ymd, entries: left }, changeOf(a, io))
        const note = p.rows[i].moved ? " Kept here; the calendar still has the old time." : was.moved && !p.rows[i].moved ? " The next sync puts it back at the calendar's time." : ""
        return `Changed ${p.rows[i].start}-${p.rows[i].end} ${p.rows[i].title}.${note}`
      })
    },
  },
  move: {
    usage: "usman move BLOCK DATE [SPAN] [--from DATE] [--why TEXT]",
    summary: 'Take a block to another day, with its lane, lever and task: move Math tomorrow, move Math +2 16:00-17:00 (or just 16:00, which keeps its length). --from is the day it is on now, today unless given. A calendar event stays where it is in the calendar; here the block goes its own way and sync brings no second one.',
    run: (a, io) => {
      const [key, to, at] = a.pos
      if (!key || !to || a.pos.length > 3) throw new UsageError("which block, and to what day? usman move Math tomorrow 16:00-17:00")
      const from = day(flag(a, "from"), io.clock())
      const ymd = day(to, io.clock())
      if (from === ymd) throw new UsageError("it's on that day already; usman edit changes its time")
      const old = planFor(io, from)
      const i = findBlock(old, key)
      const was = old.rows[i]
      let [start, end] = [was.start, was.end]
      if (at !== undefined && /^\d{1,2}:\d{2}$/.test(at)) {
        start = at.length === 4 ? `0${at}` : at
        const stop = toMin(start) + toMin(was.end) - toMin(was.start)
        if (stop > 1439) throw new DataError("row.end", `${was.title} wouldn't end before midnight; give both times`)
        end = hm(stop)
      } else if (at !== undefined) [start, end] = span(at, io.clock())
      const why = flag(a, "why")
      const events = loadCache(io.dataDir).calendar.events
      const moved = moveBlock(io.dataDir, from, blockKey(was), ymd, toMin(start), toMin(end), events, changeOf(a, io))
      if (why !== undefined) putBlock(io.dataDir, ymd, blockKey(moved), { why }, events, changeOf(a, io))
      const row = checkRow(moved)
      const saved = planFor(io, ymd)
      return { data: { from, date: ymd, plan: saved }, text: `Moved ${row.title} to ${longDate(ymd).replace(/,.*$/, "")} ${row.start}.` }
    },
  },
  rm: {
    usage: "usman rm [DATE] BLOCK",
    summary: "Take a block off the day, found by name, start time or #position. A calendar event stays in the calendar, and sync doesn't bring it back.",
    run: (a, io) => {
      const { ymd, rest } = dated(a, io)
      if (!rest[0]) throw new UsageError("which block? Give its name, start time (13:20) or position (#3)")
      return editPlan(io, a, ymd, (p) => {
        const [gone] = p.rows.splice(findBlock(p, rest[0]), 1)
        if (gone.event !== undefined) p.removed = [...(p.removed ?? []), gone.event]
        return `Removed ${gone.start}-${gone.end} ${gone.title}.`
      })
    },
  },
  set: {
    usage: "usman set [DATE] [--reminder TEXT] [--signal TEXT] [--next TEXT] [--signal-status done|open]",
    summary: "Set the day's footer reminder, signal (today's limiting factor), next (the one action that removes it), or mark the signal done or open again. '' clears a text field. A new signal text starts open.",
    run: (a, io) =>
      editPlan(io, a, day(a.pos[0], io.clock()), (p) => {
        const reminder = flag(a, "reminder")
        const signal = flag(a, "signal")
        const next = flag(a, "next")
        const status = flag(a, "signal-status")
        if (reminder === undefined && signal === undefined && next === undefined && status === undefined)
          throw new UsageError("give --reminder, --signal, --next or --signal-status")
        if (status !== undefined && status !== "done" && status !== "open") throw new UsageError("--signal-status takes done or open")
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
        const set = [reminder !== undefined ? "reminder" : "", signal !== undefined ? "signal" : "", next !== undefined ? "next" : "", status !== undefined ? `signal ${status}` : ""]
        return `Set ${set.filter(Boolean).join(" and ")}.`
      }),
  },
  put: {
    usage: "usman put DATE < plan.json",
    summary: 'Replace a whole day from JSON on stdin: {"reminder": "...", "signal": "...", "next": "...", "rows": [...]}.',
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
      const saved = writePlan(io.dataDir, checkPlan({ ...(obj as object), date: ymd }, ymd), changeOf(a, io))
      return { data: { date: ymd, plan: saved }, text: `Wrote ${saved.rows.length} blocks for ${ymd}.` }
    },
  },
  habit: {
    usage: "usman habit",
    summary: "Each habit with its current and best streak and recent days.",
    run: (_a, io) => {
      const now = io.clock()
      const s = shownStreaks(io)
      const list = s.habits.map((h) => {
        const st = habitStats(h, now.ymd, 14)
        return { name: h.name, card: h.card ?? null, current: st.current, best: st.best, last: h.days.slice(-14) }
      })
      return { data: { habits: list }, text: list.map((h) => `${h.name.padEnd(24)} ${String(h.current).padStart(2)}d  best ${h.best}`).join("\n") || "No habits yet." }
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
      writeStreaks(io.dataDir, s, changeOf(a, io))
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
      writeStreaks(io.dataDir, s, changeOf(a, io))
      return { data: { removed: name }, text: `Removed ${name}.` }
    },
  },
  score: {
    usage: "usman score",
    summary: "The compounding position p, day by day, and its one-line read.",
    run: (_a, io) => {
      const sc = scoreView(shownStreaks(io), io.clock())
      const text = [`p ${sc.p.toFixed(4)}  ${sc.changePct >= 0 ? "+" : ""}${sc.changePct.toFixed(2)}% since ${sc.gameStart}`, sc.note, ...sc.days.map((d) => `${d.date}  s ${d.score.toFixed(3)}  p ${d.p.toFixed(4)}${d.missed ? "  missed" : ""}`)].join("\n")
      return { data: sc, text }
    },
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
          skipped: "true when it couldn't happen for a reason outside the plan: left out of the day's score (edit --skip, or x on the dashboard)",
          missed: "true when the person said it didn't happen (edit --missed): no evidence overrides it and it isn't asked about",
          renamed: "true when its title was changed here and the calendar still has another: sync keeps this title until they match",
          why: "the last reason given for the block (--why on add or edit): why it was planned, skipped or missed",
        },
        config: {
          file: "<data folder>/config.json, readable only by you (0600). Change it with usman init, usman config set, usman calendar add/rm",
          name: "your first name, optional",
          timeZone: "IANA zone, e.g. America/New_York; default: the system's",
          start: "YYYY-MM-DD the compounding game starts (p = 1.0); default: the first day anything was logged",
          ics: [{ name: "calendar name on blocks", url: "private iCal link (a secret; shown redacted)", kind: KINDS, cards: "true/false: whether (card N) in titles links a card", color: "#rrggbb" }],
          hey: { bin: "path to the hey CLI, optional", calendars: { "<HEY calendar id>": { name: "text", kind: KINDS, cards: "boolean", color: "#rrggbb" } } },
          cardsUrl: "a link with {n} for the card number, e.g. https://example.com/cards/{n}",
          fizzy: { board: "Fizzy board id", columns: "no longer used", bin: "path to the fizzy CLI, optional" },
          private: { label: "what private windows show as", patterns: "regexes on window titles ActivityWatch must never show" },
          units: "km (default) or mi, for workouts imported from now on",
          lastfm: { user: "Last.fm user name", key: "API key (a secret; shown hidden). Set both with usman connect lastfm" },
          playing: "true to note the songs this Mac plays (YouTube in a browser, Spotify, Music) while the dashboard is open (usman connect playing on)",
          ai: { on: "true/false, default true", bin: "the program that answers, default claude", model: "the model it's told to use, optional" },
        },
        plan: {
          file: "<data folder>/plan-YYYY-MM-DD.json",
          reminder: "text, optional",
          signal: "text, optional: today's limiting factor, one line ('' or null = unset)",
          next: "text, optional: the one next action that removes it, one line ('' or null = unset)",
          signalDone: "true once the signal was dealt with, optional. Set it with set --signal-status done",
          removed: "calendar event ids taken off this day (rm); sync doesn't bring them back",
          signalStatus: "in usman day / now --json: open (not done yet), done, missed (an earlier day, never marked done), or null without a signal",
          rows: "row[]",
          json: "usman day --json gives signal and next (null when unset); usman now --json gives signal and nextAction (its next is the next block)",
        },
        actual: {
          file: "<data folder>/actual-YYYY-MM-DD.json",
          entries: [{ start: "HH:MM", end: "HH:MM, after start", title: "text", source: SOURCES, block: "the id of the block it was, or none; set by usman did", why: "the reason given with usman did --why" }],
          note: "What really happened, apart from the plan. Write it with usman did. The newest wins where two overlap, except that two planned blocks can both be done in the same hour.",
        },
        seen: {
          file: "<data folder>/seen-YYYY-MM-DD.json: what ActivityWatch saw, saved by the dashboard and usman day; made again as needed, never edited",
        },
        outcome: {
          of: "each row in usman day --json",
          outcome: { done: "it happened", missed: "someone said it didn't", skipped: "it couldn't, so it doesn't count", ask: "it's over and nobody said: ask the person, don't guess", ahead: "not over yet" },
          how: { you: "a person or agent said so", seen: "the computer's windows named it for at least half its length", usual: "assumed: confirmed three times running with the person in the same place" },
        },
        streaks: {
          file: "<data folder>/streaks.json",
          levers: { days: [{ date: "YYYY-MM-DD", score: "0..1", items: [{ name: "text", result: RESULTS }] }] },
          habits: [{ name: "text", card: "number, optional", days: [{ date: "YYYY-MM-DD", result: RESULTS }] }],
        },
        tasks: {
          file: "<data folder>/tasks.json. Change it with usman task …; a block's card is a task's number",
          next: "the next task's number; numbers are never used again",
          tasks: [{ n: "number", title: "text", column: COLUMNS, project: "text, optional", notes: "text, may have several lines, optional", due: "YYYY-MM-DD, optional", star: "true when it matters most: shown first, optional", steps: [{ text: "text", done: "boolean" }], comments: [{ at: "UTC ISO", who: ["you", "agent"], text: "text" }], created: "UTC ISO", finished: "UTC ISO, while it's in done" }],
          order: "within a column: starred first, then the file's order; done is newest first",
        },
        traces: {
          file: "<data folder>/traces-YYYY-MM-DD.json, what the connectors recorded on the local day it ended. Written by usman import, sync-layers and photo; not for editing",
          traces: [{ id: "text", layer: LAYERS, start: "UTC ISO", end: "UTC ISO", title: "text", detail: "text", stats: [{ label: "text", value: "text" }], series: "numbers evenly spaced from start to end", seriesName: "text", bands: [{ start: "UTC ISO", end: "UTC ISO", name: "a sleep stage or an app" }], path: "x, y, x, y… from 0 to 1: a route's shape without its place", photo: "a file name in photos/", block: "the id of the block it was put on by hand, or empty: then its time says where it belongs" }],
        },
        log: {
          file: "<data folder>/log/YYYY-MM.jsonl, one event a line, append-only; the first saved version of each day's plan is in log/first/plan-YYYY-MM-DD.json",
          event: { at: "real time, UTC ISO", local: "the same in the app's time zone", who: ["you", "agent", "sync"], why: "text or absent", what: ["plan", "actual", "streaks", "rules", "tasks"], day: "YYYY-MM-DD the change was to", simulated: "true when NOW faked the clock", changes: [{ item: ["row", "field", "entry", "lever-day", "habit", "rules", "task"], key: "a block's id, a field name, an entry's start, a date, a habit's name", before: "state before, absent if new", after: "state after, absent if removed" }] },
          flags: "Every command that writes takes --why TEXT (the person's reason, in their words) and --by you|agent (default: you at a terminal, agent otherwise).",
          ids: "Every block gets a permanent id (b_...) on its first save; it survives moves, renames and syncs. Leave it out for a new block; keep it when you rewrite a day with put.",
        },
        dates: "YYYY-MM-DD, today, tomorrow, yesterday, +N, -N",
        exitCodes: { 0: "ok", 1: "runtime error", 2: "bad usage", 3: "data broke a rule; nothing written" },
        commands: Object.entries(COMMANDS).map(([name, c]) => ({ name, usage: c.usage, summary: c.summary })),
      }
      return { data, text: JSON.stringify(data, null, 2) }
    },
  },
}

/** The commands a person needs day to day, in the order they'd need them; the rest is setup and agents' tools. */
const DAILY = ["now", "day", "add", "edit", "rm", "did", "task", "score", "habit"]
const EXAMPLES: Record<string, string> = {
  now: "usman now                              what's on, what's next",
  day: "usman day [yesterday]                  the plan and what really happened",
  add: 'usman add "Run" 17:00-18:00            add a block',
  edit: "usman edit Run 18:00-19:00             move it (--lane habit, --skip, --missed)",
  rm: "usman rm Run                           take it off",
  did: 'usman did Run 17:20-18:00              log what you did, and when',
  task: 'usman task                             the task board (task add "Call the bank" --due fri)',
  score: "usman score                            the curve, day by day",
  habit: "usman habit                            streaks (habit add NAME)",
}
export function help(): string {
  const rest = Object.keys(COMMANDS).filter((k) => !DAILY.includes(k.split(" ")[0]))
  return [
    "usman                                    the dashboard (press ? there for its keys)",
    "",
    ...DAILY.map((k) => EXAMPLES[k]),
    "",
    `Also: ${rest.join(", ")}.`,
    "usman help COMMAND explains one. --json on any command gives one JSON object. New here? usman init",
  ].join("\n")
}

/** Older names that still work, so an agent's habits don't break. */
const ALIASES: Record<string, string> = { "plan add": "add", "plan edit": "edit", "plan rm": "rm", "plan set": "set", "plan put": "put", actual: "day", habits: "habit", rules: "rule", aw: "rule", calendars: "calendar", check: "doctor", where: "doctor" }
const GONE: Record<string, string> = {
  close: "days score themselves now. Say what got done with usman did NAME, or usman edit NAME --missed",
  "habit log": "habits score themselves from their blocks. Say it with usman did NAME",
  "plan copy": "use usman add; a block remembers its lane by name",
  days: "use usman score, which lists every day",
}

/** Runs one command line; returns the exit code. */
export function runCli(argv: string[], io: Io): number {
  let json = argv.includes("--json")
  try {
    if (!argv.length || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
      const topic = argv.slice(1).filter((x) => !x.startsWith("--")).join(" ")
      const c = COMMANDS[ALIASES[topic] ?? topic]
      if (json) io.out(JSON.stringify({ ok: true, help: c ? { name: topic, usage: c.usage, summary: c.summary } : help() }))
      else io.out(c ? `${c.usage}\n\n${c.summary}` : help())
      return 0
    }
    const two = argv.length > 1 ? `${argv[0]} ${argv[1]}` : ""
    const typed = COMMANDS[two] || ALIASES[two] || GONE[two] ? two : argv[0]
    if (GONE[typed]) throw new UsageError(`usman ${typed} is gone: ${GONE[typed]}`)
    const name = ALIASES[typed] ?? typed
    const cmd = COMMANDS[name]
    if (!cmd) throw new UsageError(`unknown command "${argv[0]}". Run usman help`)
    const a = parse([...argv.slice(typed.split(" ").length), ...(typed === "check" || typed === "where" ? ["--offline"] : [])])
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
