// What every command shares: its input and output, its arguments, and who a change is by.
import type { AwDay } from "./aw.ts"
import type { Config } from "./config.ts"
import { by, type Change } from "./log.ts"
import { addDays, type Wall } from "./model.ts"
import type { Fetched } from "./sources.ts"
import { isDate } from "./store.ts"

export interface Io {
  dataDir: string
  clock: () => Wall
  out: (s: string) => void
  err: (s: string) => void
  /** Standard input as text, for `usman put`. */
  stdin: () => string
  /** The person's setup. Read from config.json when left out. */
  config?: Config
  /** Fetches every configured calendar (read-only), for `usman sync` and `usman doctor`. Left out in tests that don't need it. */
  fetchEvents?: (c: Config, ymd: string) => Fetched
  /** Whether a command can be run, for `usman doctor`. */
  hasCommand?: (cmd: string) => boolean
  /** Reads ActivityWatch (read-only) for a day's guesses. Left out in tests that don't need it. */
  fetchAw?: (ymd: string) => AwDay
  /** A person is typing this, not an agent: changes are theirs unless --by says otherwise. */
  person?: boolean
  /** Older data folders that usman no longer reads, from findDataDir. */
  stray?: string[]
}

export class UsageError extends Error {}

/** argv split into positionals and --flags. A flag may repeat (`--item a --item b`). */
export interface Args {
  pos: string[]
  flags: Record<string, string[]>
}

export const BOOL_FLAGS = ["json", "force", "help", "first", "all", "offline", "skip", "missed", "star"]

export function parse(argv: string[]): Args {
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

export const flag = (a: Args, name: string) => (a.flags[name] ? a.flags[name][a.flags[name].length - 1] : undefined)
export const has = (a: Args, name: string) => flag(a, name) === "true"
/** Who is making a change (--by you|agent; a person at a terminal is "you", anything else "agent") and why (--why). */
export function changeOf(a: Args, io: Io): Change {
  const who = flag(a, "by") ?? flag(a, "source") ?? (io.person ? "you" : "agent")
  if (who !== "you" && who !== "agent") throw new UsageError("--by takes you or agent")
  return by(who, flag(a, "why"))
}

/** "today", "tomorrow", "yesterday", "+2", "-1" or YYYY-MM-DD. */
export function day(s: string | undefined, now: Wall): string {
  if (!s || s === "today") return now.ymd
  if (s === "tomorrow") return addDays(now.ymd, 1)
  if (s === "yesterday") return addDays(now.ymd, -1)
  if (/^[+-]\d+$/.test(s)) return addDays(now.ymd, Number(s))
  if (isDate(s)) return s
  throw new UsageError(`"${s}" is not a date (YYYY-MM-DD, today, tomorrow, yesterday, +N, -N)`)
}

export type Handler = (a: Args, io: Io) => { data: Record<string, unknown>; text: string }
/** A command: how it's typed, what it does, and what runs it. */
export interface Command {
  usage: string
  summary: string
  run: Handler
}
