// Music: what Last.fm recorded (Spotify and Apple Music can both send plays there), and what the
// Music and Spotify apps on this Mac are playing now.
import { type AsyncRunner, dayOf, isMissing, isoOf, line, type Runner, runProgramAsync, wallToMs } from "./connect-common.ts"
import { addDays } from "./model.ts"
import { DataError } from "./store.ts"
import { type Trace, traceOf } from "./traces.ts"

// ---------- Last.fm ----------
/** The Last.fm account. The key is a secret, like a calendar link. */
export interface LastFm {
  user: string
  key: string
}
interface Play {
  title: string
  artist: string
  album: string
  /** When it started, ms. */
  at: number
}
/** What Last.fm's own error numbers mean, in our words: its text is never repeated, in case it holds the key. */
const LASTFM_ERRORS: Record<number, string> = {
  6: "no such user",
  10: "the key was refused: check it, then run usman connect lastfm again",
  17: "this user's listening is private (Last.fm → Settings → Privacy → Hide recent listening)",
  26: "the key was suspended",
  29: "too many requests: try again in a few minutes",
}
const failed = (why: string): Error => new Error(`Last.fm: ${why}`)

function parsePlays(out: string): { plays: Play[]; pages: number } {
  let j: Record<string, unknown>
  try {
    j = JSON.parse(out) as Record<string, unknown>
  } catch {
    throw failed("unexpected answer")
  }
  if (!j || typeof j !== "object") throw failed("unexpected answer")
  if (j.error !== undefined) throw failed(LASTFM_ERRORS[Number(j.error)] ?? `refused (error ${Number(j.error)})`)
  const recent = j.recenttracks as Record<string, unknown> | undefined
  if (!recent || typeof recent !== "object") throw failed("unexpected answer")
  // One play comes as an object, several as a list.
  const raw = recent.track === undefined ? [] : Array.isArray(recent.track) ? (recent.track as Record<string, unknown>[]) : [recent.track as Record<string, unknown>]
  const word = (v: unknown): string => {
    if (typeof v === "string") return line(v)
    const o = v as Record<string, unknown> | undefined
    return o && typeof o === "object" && typeof o["#text"] === "string" ? line(o["#text"] as string) : ""
  }
  const plays: Play[] = []
  for (const t of raw) {
    // The song playing right now has no date yet: it comes with the next sync.
    const date = t ? (t.date as Record<string, unknown> | undefined) : undefined
    const at = Number(date?.uts) * 1000
    const title = t ? word(t.name) : ""
    if (at > 0 && title) plays.push({ title, artist: word(t.artist), album: word(t.album), at })
  }
  const about = recent["@attr"] as Record<string, unknown> | undefined
  return { plays, pages: Number(about?.totalPages) || 1 }
}

const LONGEST = 7 * 60000
const USUAL = 210000
/** The songs that started on a local day. Last.fm doesn't say how long each ran: until the next one, or three and a half minutes. */
function playTraces(plays: Play[], ymd: string): Trace[] {
  const dayEnd = wallToMs(addDays(ymd, 1), 0)
  const list = plays.slice().sort((a, b) => a.at - b.at)
  const out: Trace[] = []
  for (let i = 0; i < list.length; i++) {
    const p = list[i]
    if (dayOf(p.at) !== ymd) continue
    const next = i + 1 < list.length ? list[i + 1].at : Infinity
    // Ends inside its day, so syncing again always finds it in the same file.
    const end = Math.max(p.at, Math.min(next - p.at <= LONGEST ? next : p.at + USUAL, dayEnd - 1000))
    out.push(songTrace(`lastfm:${p.at / 1000}:${p.title}`, p.title, p.artist, p.album, p.at, end))
  }
  return out
}
const songTrace = (id: string, title: string, artist: string, album: string, start: number, end: number): Trace =>
  traceOf({ id, layer: "music", start: isoOf(start), end: isoOf(end), title, detail: artist, stats: album ? [{ label: "Album", value: album }] : [] })

/** A day's songs from Last.fm. The address holds the key, so curl gets it on standard input: never in the process list, a log or an error. */
export function fetchPlays(l: LastFm, ymd: string, run: Runner): Trace[] {
  const from = Math.floor(wallToMs(ymd, 0) / 1000)
  // A little past midnight, to know when the day's last song ended.
  const to = Math.floor(wallToMs(addDays(ymd, 1), 0) / 1000) + 600
  const all: Play[] = []
  let pages = 1
  for (let page = 1; page <= pages && page <= 10; page++) {
    const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(l.user)}&api_key=${encodeURIComponent(l.key)}&format=json&limit=200&from=${from}&to=${to}&page=${page}`
    let out: string
    try {
      // No --fail: Last.fm says what's wrong in the body of a refusal.
      out = run("curl", ["-sS", "--max-time", "20", "--proto", "=https", "-A", "usman", "-K", "-"], `url = "${url}"\n`, 25000)
    } catch (err) {
      throw failed(isMissing(err) ? "needs curl, which wasn't found" : "couldn't reach the server")
    }
    const got = parsePlays(out)
    all.push(...got.plays)
    pages = got.pages
  }
  return playTraces(all, ymd)
}

// ---------- what's playing on this Mac ----------
export interface Song {
  /** "Music" or "Spotify". */
  app: string
  title: string
  artist: string
  album: string
  /** Its length and how far in it is, in seconds. */
  length: number
  position: number
}
/** The song being followed between polls; null song is silence. */
export interface Listening {
  song: Song | null
  start: number
  /** The last poll, ms. */
  last: number
}

const PLAYERS = [
  { app: "Spotify", id: "com.spotify.client" },
  { app: "Music", id: "com.apple.Music" },
]
// "is running" doesn't start an app, and it's asked again right before talking to it, in case it was just quit.
const script = (id: string): string =>
  [
    `if application id "${id}" is running then`,
    `  tell application id "${id}"`,
    `    if player state is playing then`,
    `      set s to character id 31`,
    `      set t to current track`,
    `      return (name of t) & s & (artist of t) & s & (album of t) & s & (duration of t) & s & player position`,
    `    end if`,
    `  end tell`,
    `end if`,
    `return ""`,
  ].join("\n")

/** What the Music or Spotify app is playing, or null. Only an app that's already open is asked; none is ever opened. */
export async function nowPlaying(run: AsyncRunner = runProgramAsync): Promise<Song | null> {
  for (const p of PLAYERS) {
    try {
      // pgrep fails when nothing by that exact name runs. Without it, asking for an app that isn't installed opens a window.
      await run("/usr/bin/pgrep", ["-x", p.app], 3000)
      const song = parseSong(p.app, await run("/usr/bin/osascript", ["-e", script(p.id)], 5000))
      if (song) return song
    } catch {
      // Not running, or not allowed to ask: the next one.
    }
  }
  return null
}
function parseSong(app: string, out: string): Song | null {
  const f = out.replace(/\n$/, "").split("\u001f")
  if (f.length !== 5 || !f[0].trim()) return null
  // A comma is the decimal point in some languages. Spotify gives its length in thousandths.
  const n = (s: string): number => Math.max(0, Number(s.trim().replace(",", ".")) || 0)
  return { app, title: line(f[0]), artist: line(f[1]), album: line(f[2]), length: app === "Spotify" ? n(f[3]) / 1000 : n(f[3]), position: n(f[4]) }
}

/** A song is only kept once it played this long: skipping through a list isn't listening. */
const HEARD = 30000
/** Longer than this without a poll (the Mac slept) and nobody knows what played: the song ends where it was last seen. */
const LOST = 120000
/**
 * One poll: what's followed now, and the song that just ended, if there was one worth keeping.
 * `now` null is silence. To finish on the way out, call it with null.
 */
export function heard(previous: Listening | null, now: Song | null, at: number): { listening: Listening; done: Trace | null } {
  const was = previous ? previous.song : null
  const lost = previous !== null && at - previous.last > LOST
  const same = was !== null && now !== null && !lost && was.app === now.app && was.title === now.title && was.artist === now.artist
  // The same song from the top again after most of it played is a second play, not someone rewinding.
  const again = same && was !== null && now !== null && now.position + 5 < was.position && now.position < 30 && previous !== null && was.length > 0 && previous.last - previous.start > was.length * 500
  if (same && !again && previous) return { listening: { song: now, start: previous.start, last: at }, done: null }
  let start = at
  if (now) {
    start = at - now.position * 1000
    // It can't have started before the last poll, when something else (or nothing) played.
    if (previous) start = Math.max(start, previous.last)
    start = Math.min(start, at)
  }
  let done: Trace | null = null
  if (was && previous) {
    // Between two songs the change is known; into silence, only that it still played at the last poll.
    const end = now && !lost ? start : previous.last
    if (end - previous.start >= HEARD) done = songTrace(`playing:${Math.round(previous.start / 1000)}:${was.title}`, was.title, was.artist, was.album, previous.start, end)
  }
  return { listening: { song: now, start, last: at }, done }
}

/** Follows what's playing: call poll every 20 seconds and stop on the way out. `save` gets each song once it ends. */
export interface Follower {
  poll: () => Promise<void>
  stop: () => void
}
export function followPlaying(save: (t: Trace) => void, run: AsyncRunner = runProgramAsync, clock: () => number = Date.now): Follower {
  let state: Listening | null = null
  let busy = false
  let stopped = false
  const step = (song: Song | null): void => {
    const next = heard(state, song, clock())
    state = next.listening
    if (next.done) save(next.done)
  }
  return {
    poll: async (): Promise<void> => {
      if (busy || stopped) return
      busy = true
      const song = await nowPlaying(run)
      busy = false
      if (!stopped) step(song)
    },
    stop: (): void => {
      if (stopped) return
      stopped = true
      step(null)
    },
  }
}

/** Fresh plays without the songs this Mac already noted itself: Last.fm hears the same ones. */
export function unheard(fresh: Trace[], had: Trace[]): Trace[] {
  const mine = had.filter((t) => t.id.startsWith("playing:"))
  return fresh.filter((f) => !mine.some((m) => m.title.toLowerCase() === f.title.toLowerCase() && Math.abs(Date.parse(m.start) - Date.parse(f.start)) < 180000))
}
