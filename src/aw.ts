// ActivityWatch, read-only: what the computer saw, turned into guesses at what happened.
// Reads the local server's window, AFK and browser-tab buckets (GET http://localhost:5600/api/0/...) with curl,
// and never writes to it. Guesses are recomputed on each read; only what a person or agent writes
// with `usman did` is stored, and it always beats a guess.
import { execFile, execFileSync } from "node:child_process"
import { addDays, blockKey, hm, type Row, toMin, zoned } from "./model.ts"
import type { Actual, NameRule as Rule } from "./store.ts"

const AW_URL = "http://localhost:5600/api/0"

interface AwEvent {
  timestamp: string
  duration: number
  data: { app?: string; title?: string; status?: string; url?: string }
}

/** One day of ActivityWatch: windows, AFK, and browser tabs (from the web watcher, if installed). */
export interface AwDay {
  win: AwEvent[]
  afk: AwEvent[]
  web: AwEvent[]
}

/** Apps that mean nobody is at the computer. */
const AWAY_APPS = ["loginwindow", "ScreenSaverEngine"]
/** Apps whose windows are web pages: named by the site, not the app. */
const BROWSERS = /^(aside|google chrome|chrome|chromium|arc|brave browser|safari|firefox|microsoft edge|orion|dia)$/i
/** Apps whose windows are terminal sessions: named by the session or the folder. */
const TERMINALS = /^(rex|terminal|iterm2?|ghostty|warp|alacritty|kitty|wezterm)$/i
/** A stretch shorter than this is folded into its neighbors; one still shorter is dropped. */
const MIN_STRETCH = 5

/** The span of instants to ask for, wide enough to hold the whole local day in any US zone. */
function window(ymd: string): { start: string; end: string } {
  return { start: `${ymd}T00:00:00Z`, end: `${addDays(ymd, 1)}T12:00:00Z` }
}

function urls(ymd: string): { buckets: string; events: (bucket: string) => string } {
  const w = window(ymd)
  return {
    buckets: `${AW_URL}/buckets/`,
    events: (b) => `${AW_URL}/buckets/${encodeURIComponent(b)}/events?start=${w.start}&end=${w.end}&limit=-1`,
  }
}

const CURL = ["-s", "-f", "-m", "5"]

interface Bucket {
  last_updated?: string
}

/** The window and AFK watchers, and the web watcher updated most recently (a browser can have two). */
function pick(buckets: Record<string, Bucket>): { win: string; afk: string; web: string } {
  const names = Object.keys(buckets)
  const win = names.find((n) => n.startsWith("aw-watcher-window"))
  const afk = names.find((n) => n.startsWith("aw-watcher-afk"))
  const webs = names.filter((n) => n.startsWith("aw-watcher-web")).sort((a, b) => String(buckets[b].last_updated ?? "").localeCompare(String(buckets[a].last_updated ?? "")))
  if (!win) throw new Error("ActivityWatch: no window watcher")
  return { win, afk: afk ?? "", web: webs[0] ?? "" }
}

/** A day of ActivityWatch, waiting for it (for the CLI). */
export function fetchAwSync(ymd: string): AwDay {
  const u = urls(ymd)
  const get = (url: string) => JSON.parse(String(execFileSync("/usr/bin/curl", [...CURL, url], { encoding: "utf8", timeout: 8000, maxBuffer: 64 * 1024 * 1024 })))
  try {
    const b = pick(get(u.buckets) as Record<string, Bucket>)
    return {
      win: get(u.events(b.win)) as AwEvent[],
      afk: b.afk ? (get(u.events(b.afk)) as AwEvent[]) : [],
      web: b.web ? (get(u.events(b.web)) as AwEvent[]) : [],
    }
  } catch (err) {
    throw new Error(`ActivityWatch: ${(err as Error).message.split("\n")[0].slice(0, 60)}`)
  }
}

/** The same, in the background (for the dashboard). */
export async function fetchAw(ymd: string): Promise<AwDay> {
  const u = urls(ymd)
  const get = (url: string) =>
    new Promise<unknown>((resolve, reject) =>
      execFile("/usr/bin/curl", [...CURL, url], { encoding: "utf8", timeout: 8000, maxBuffer: 64 * 1024 * 1024 }, (err, out) => {
        if (err) reject(new Error("ActivityWatch: not reachable"))
        else {
          try {
            resolve(JSON.parse(String(out)))
          } catch {
            reject(new Error("ActivityWatch: unexpected output"))
          }
        }
      }),
    )
  const b = pick((await get(u.buckets)) as Record<string, Bucket>)
  const none = Promise.resolve([] as unknown)
  const [win, afk, web] = await Promise.all([get(u.events(b.win)), b.afk ? get(u.events(b.afk)) : none, b.web ? get(u.events(b.web)) : none])
  return { win: win as AwEvent[], afk: afk as AwEvent[], web: web as AwEvent[] }
}

let privateLabel = "Private"
let privatePatterns: RegExp[] = []
/** Window titles that must never show (config private.patterns), and what they show as instead. */
export function setPrivate(label: string, patterns: string[]) {
  privateLabel = label
  privatePatterns = patterns.map((p) => new RegExp(p))
}
/**
 * A window title as usman may see it. A title matching a private pattern (say, a diary's file
 * names) becomes just the private label, before any rule or output sees it.
 */
export function cleanTitle(title: string): string {
  return privatePatterns.some((re) => re.test(title)) ? privateLabel : title
}

/** Sites by host, where the host alone reads badly. */
const SITES: Record<string, string> = {
  "x.com": "X",
  "twitter.com": "X",
  "youtube.com": "YouTube",
  "app.fizzy.do": "Fizzy",
  "app.hey.com": "HEY",
  "hey.com": "HEY",
  "github.com": "GitHub",
  "claude.ai": "Claude",
  "chatgpt.com": "ChatGPT",
  "grok.com": "Grok",
  "docs.google.com": "Google Docs",
  "mail.google.com": "Gmail",
  "calendar.google.com": "Google Calendar",
  "drive.google.com": "Google Drive",
  "web.telegram.org": "Telegram",
  "reddit.com": "Reddit",
  "linkedin.com": "LinkedIn",
  "instagram.com": "Instagram",
  "chromewebstore.google.com": "Chrome Web Store",
}

/** A site's name from a URL: a known name, else the main part of the domain ("canvas.example.edu" → "Example"). */
export function siteOf(url: string): string {
  const m = /^[a-z]+:\/\/([^/:?#]+)/i.exec(url)
  if (!m) return ""
  const host = m[1].toLowerCase().replace(/^www\./, "")
  if (SITES[host]) return SITES[host]
  const parts = host.split(".")
  const base = parts.length >= 2 ? parts[parts.length - 2] : parts[0]
  const name = ["co", "com", "ac", "edu", "org"].includes(base) && parts.length >= 3 ? parts[parts.length - 3] : base
  return name ? name[0].toUpperCase() + name.slice(1) : host
}

/** A browser tab's site from its title, when there's no URL: "(3) Home / X - Google Chrome - Sam (Work)" → "X". */
export function siteOfTitle(title: string): string {
  const t = title
    .replace(/\s+-\s+(Audio playing|Camera or microphone recording|Camera recording|Microphone recording)(?=\s+-\s+)/gi, "")
    .replace(/\s+-\s+(Aside|Google Chrome|Chromium|Arc|Brave|Safari|Firefox|Microsoft Edge)\b.*$/i, "")
    .replace(/^\(\d+\)\s*/, "")
    .replace(/\s+-\s+Pinned$/i, "")
    .trim()
  const parts = t.split(/\s+[|/–—-]\s+/).filter(Boolean)
  return (parts[parts.length - 1] || t).trim()
}

/** A terminal window's work: its session name, or the folder it's in ("zsh ~/x/usman-tui - crisp-atoll" → "usman-tui"). */
export function sessionOf(title: string): string {
  const t = title.replace(/\s+-\s+[a-z]+-[a-z]+$/, "").trim()
  const path = /(?:^|\s)(~?\/[^\s]*)/.exec(t)
  if (path) {
    const seg = path[1].replace(/\/+$/, "").split("/").pop() || ""
    if (seg && seg !== "~") return seg
  }
  return t
}

/**
 * The label a window gets, the same every time for the same window: the first matching rule;
 * else for a browser the site (from the tab's URL when the web watcher saw it, else the title);
 * for a terminal its session or folder; else the app's name.
 */
export function labelOf(app: string, title: string, rules: Rule[], url = ""): string {
  for (const r of rules) {
    if (r.app && !new RegExp(r.app, "i").test(app)) continue
    if (r.title && !new RegExp(r.title, "i").test(`${title} ${url}`)) continue
    if (!r.app && !r.title) continue
    return r.label
  }
  if (title === privateLabel && privatePatterns.length) return privateLabel
  if (BROWSERS.test(app)) return siteOf(url) || siteOfTitle(title) || app
  if (TERMINALS.test(app)) return sessionOf(title) || app
  return app
}

/** Words too vague to say what something is about. */
const STOP = new Set(["with", "from", "this", "that", "your", "into", "about", "aside", "pinned", "school", "personal", "work", "home", "new", "tab", "untitled", "google", "chrome", "summary", "update", "the", "and", "for", "love", "friends"])
/** Words too common to name one block: they count while it's planned, not at any hour. */
const COMMON = new Set(["build", "learn", "read", "reading", "research", "write", "writing", "study", "practice", "project", "meeting", "review", "exam", "paper", "papers", "book", "guide", "full", "start", "plan", "prep", "report", "class", "homework", "lecture", "human", "topics", "lost", "final", "demo", "campus", "timed", "triage", "music", "speaking", "camera", "lunch", "dinner", "brunch", "gym", "workout", "call"])
/** Windows that list your blocks by name: looking at a task isn't doing it. */
const TRACKERS = /app\.fizzy\.do|\bfizzy\b|app\.hey\.com|calendar\.google|\bcalendar\b/i
/** Minutes around a block where its common words still count. */
const AROUND = 30
/** The words that say what something is about, for telling which planned block a window was. */
export function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 4 && !STOP.has(w))
}

/**
 * What the computer saw on a local day, as stretches: each minute goes to the label with the most
 * active seconds in it (away when the screen was locked or AFK said so); runs of a label become
 * stretches; blips under MIN_STRETCH minutes fold into the stretch before them, and gaps of a
 * minute or two inside one label close up. A minute whose windows name a planned block carries
 * that block's key: any word of its title while it's planned, or, for a block that isn't a habit,
 * a word that names only it ("herman") at any hour.
 */
export function awStretches(day: AwDay, ymd: string, rules: Rule[], plan: Row[] = []): Actual[] {
  const secs = new Map<number, Map<string, number>>()
  const away = new Map<number, number>()
  const seen = new Map<number, Set<string>>()
  // Local minute of the day for an instant.
  const offset = (() => {
    const noon = new Date(`${ymd}T17:00:00Z`)
    const z = zoned(noon)
    return z.min - (noon.getUTCHours() * 60 + noon.getUTCMinutes())
  })()
  const dayStart = Math.floor(new Date(`${ymd}T00:00:00Z`).getTime() / 60000)
  const spread = (ts: string, dur: number, add: (min: number, s: number) => void) => {
    let t = new Date(ts).getTime() / 1000
    const end = t + dur
    while (t < end) {
      const minuteEnd = (Math.floor(t / 60) + 1) * 60
      const step = Math.min(end, minuteEnd) - t
      const m = Math.floor(t / 60) + offset - dayStart
      if (m >= 0 && m < 1440) add(m, step)
      t += step
    }
  }
  const note = (m: number, text: string) => {
    let set = seen.get(m)
    if (!set) seen.set(m, (set = new Set()))
    for (const w of words(text)) set.add(w)
  }
  // The tab in front each minute, from the web watcher.
  const tabSecs = new Map<number, Map<string, number>>()
  for (const e of day.web) {
    const url = e.data.url ?? ""
    if (!url || /^chrome|^about:/.test(url)) continue
    spread(e.timestamp, e.duration, (m, s) => {
      let row = tabSecs.get(m)
      if (!row) tabSecs.set(m, (row = new Map()))
      row.set(url, (row.get(url) ?? 0) + s)
    })
  }
  const tab = (m: number) => {
    const row = tabSecs.get(m)
    let best = ""
    let most = 0
    if (row)
      for (const [u, s] of row)
        if (s > most) {
          most = s
          best = u
        }
    return best
  }
  for (const e of day.afk) if (e.data.status === "afk") spread(e.timestamp, e.duration, (m, s) => away.set(m, (away.get(m) ?? 0) + s))
  for (const e of day.win) {
    const app = e.data.app ?? ""
    if (AWAY_APPS.includes(app)) {
      spread(e.timestamp, e.duration, (m, s) => away.set(m, (away.get(m) ?? 0) + s))
      continue
    }
    const title = cleanTitle(e.data.title ?? "")
    const browser = BROWSERS.test(app)
    spread(e.timestamp, e.duration, (m, s) => {
      const url = browser ? tab(m) : ""
      const label = labelOf(app, title, rules, url)
      let row = secs.get(m)
      if (!row) secs.set(m, (row = new Map()))
      row.set(label, (row.get(label) ?? 0) + s)
      if (title !== privateLabel && !TRACKERS.test(`${title} ${url}`)) note(m, `${title} ${url}`)
    })
  }
  const minute: (string | null)[] = []
  for (let m = 0; m < 1440; m++) {
    const row = secs.get(m)
    let best: string | null = null
    let most = 0
    let total = 0
    if (row)
      for (const [label, s] of row) {
        total += s
        if (s > most) {
          most = s
          best = label
        }
      }
    minute.push(total >= 20 && (away.get(m) ?? 0) < 30 ? best : null)
  }
  // Which planned block each minute was, when its windows say so.
  const about: string[] = minute.map(() => "")
  const wanted = plan.map((r) => ({ key: blockKey(r), a: toMin(r.start), b: toMin(r.end), any: words(r.title), own: r.kind === "habit" ? [] : words(r.title).filter((w) => !COMMON.has(w)) }))
  for (let m = 0; m < 1440; m++) {
    const said = seen.get(m)
    if (minute[m] === null || !said) continue
    let near = Infinity
    for (const w of wanted) {
      const gap = m < w.a ? w.a - m : m >= w.b ? m - w.b + 1 : 0
      if (gap >= near || !(gap <= AROUND ? w.any : w.own).some((x) => said.has(x))) continue
      near = gap
      about[m] = w.key
    }
  }
  // A glance elsewhere inside one block's work is still that work.
  let from = -1
  for (let m = 0; m < 1440; m++) {
    if (!about[m]) continue
    if (from >= 0 && m - from <= MIN_STRETCH && about[from] === about[m]) for (let k = from + 1; k < m; k++) about[k] = about[m]
    from = m
  }
  // Runs of one label and block.
  interface Run {
    a: number
    b: number
    label: string
    block: string
  }
  const same = (x: Run, y: Run) => (x.block || y.block ? x.block === y.block : x.label === y.label)
  const runs: Run[] = []
  for (let m = 0; m < 1440; m++) {
    const l = minute[m]
    if (l === null) continue
    const r: Run = { a: m, b: m + 1, label: l, block: about[m] }
    const last = runs[runs.length - 1]
    if (last && same(last, r) && m - last.b <= 2) last.b = m + 1
    else runs.push(r)
  }
  // Fold blips into the stretch before them when they touch it; then join neighbors of one label.
  const out: Run[] = []
  for (const r of runs) {
    const last = out[out.length - 1]
    if (last && r.a - last.b <= 2 && (r.b - r.a < MIN_STRETCH || same(last, r))) last.b = r.b
    else out.push(r)
  }
  return out.filter((r) => r.b - r.a >= MIN_STRETCH).map((r): Actual => ({ start: hm(r.a), end: hm(Math.min(r.b, 1439)), title: r.label, source: "aw", block: r.block || undefined }))
}
