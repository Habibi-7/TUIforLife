// What the connectors that ask a service share: one request through curl, reading its JSON without
// trusting it, and the keys to each account in connections.json.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { isMissing, type Runner } from "./connect-common.ts"
import type { AllOf } from "./model.ts"
import { writeSecure } from "./store.ts"

// ---------- one request ----------
export interface Ask {
  url: string
  /** "Authorization: Bearer …" and the like. They hold secrets. */
  headers: string[]
  /** What to send, or null to only get. */
  body: string | null
}
export interface Answer {
  /** The HTTP status; 0 when there was none. */
  status: number
  /** The answer read as JSON, or null when it isn't JSON. */
  json: unknown
  /** The answer as it came. It can hold a secret: never put it in an error. */
  text: string
}
/** Text inside a quoted value of curl's config, where only these mean something. */
const quoted = (s: string): string => `"${s.replace(/[\r\n]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
/**
 * Asks a service. The address, headers and body reach curl on standard input, so a key is never in
 * the process list; and no error repeats what was sent or answered.
 */
export function ask(name: string, q: Ask, run: Runner): Answer {
  const lines = curlHead(q)
  // Without --data it's a GET. An empty body still makes a POST.
  if (q.body !== null) lines.push(`data-raw = ${quoted(q.body)}`)
  let out: string
  try {
    out = run("curl", curlArgs(q.url, 30), lines.join("\n") + "\n", 35000)
  } catch (err) {
    throw new Error(`${name}: ${isMissing(err) ? "needs curl, which wasn't found" : "couldn't reach the server"}`)
  }
  return readCurl(out)
}
/** curl's arguments: its config, with the address and the key, comes on standard input. Plain http is only for this computer. */
export const curlArgs = (url: string, seconds: number): string[] => ["-sS", "--max-time", String(seconds), "--proto", /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(url) ? "=http" : "=https", "-A", "usman", "-w", "\\n%{http_code}", "-K", "-"]
/** The address and headers, as lines of curl's config. */
export const curlHead = (q: Ask): string[] => [`url = ${quoted(q.url)}`].concat(q.headers.map((h) => `header = ${quoted(h)}`))
/** What curl printed: the answer, then its status on the last line. */
export function readCurl(out: string): Answer {
  const cut = out.lastIndexOf("\n")
  const status = Number(out.slice(cut + 1)) || 0
  const text = out.slice(0, Math.max(0, cut))
  let json: unknown = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status, json, text }
}

// ---------- reading an answer ----------
export const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : [])
export const textOf = (v: unknown): string => (typeof v === "string" ? v : "")
/** A number, also from text ("72"): Google sends whole numbers that way. 0 when it's neither. */
export function numOf(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : 0
  return Number.isFinite(n) ? n : 0
}
/** An instant from ms, or from a date and time that's in UTC even when it doesn't say so. NaN when it's neither. */
export function utcOf(v: unknown): number {
  if (typeof v === "number") return v > 0 ? v : NaN
  const s = textOf(v).trim().replace(" ", "T")
  if (!s) return NaN
  if (/^\d{12,}$/.test(s)) return Number(s)
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`)
}

// ---------- the keys ----------
/** Garmin: the key made on Garmin Connect, and the day's pass it was traded for. */
export interface GarminKeys {
  key: string
  token: string
  /** When the pass runs out, ms. */
  until: number
}
/** Google Health: the person's own Google app, and the sign-in it got. */
export interface GoogleKeys {
  id: string
  secret: string
  /** "" until signed in. */
  refresh: string
  token: string
  until: number
}
/** Asking with a key: the service, its address and model, and the key ("" for a model on this computer that wants none). */
export interface AiKey {
  /** A name in SERVICES (src/think-web.ts), or "other" for an address of their own. */
  service: string
  url: string
  model: string
  key: string
}
/** Every field is a secret: never printed, logged or put in an error. */
export interface Keys {
  garmin: GarminKeys | null
  google: GoogleKeys | null
  /** Null while asking goes through the claude command. */
  ai: AiKey | null
}
export const keysPath = (dir: string): string => join(dir, "connections.json")

/** The keys, or none. A broken file is none: connecting again writes a new one. */
export function readKeys(dir: string): Keys {
  let raw: Record<string, unknown> = {}
  if (existsSync(keysPath(dir))) {
    try {
      raw = objOf(JSON.parse(readFileSync(keysPath(dir), "utf8")))
    } catch {
      raw = {}
    }
  }
  const g = objOf(raw.garmin)
  const o = objOf(raw.google)
  const garmin: GarminKeys | null = textOf(g.key) ? { key: textOf(g.key), token: textOf(g.token), until: numOf(g.until) } : null
  const google: GoogleKeys | null = textOf(o.id) ? { id: textOf(o.id), secret: textOf(o.secret), refresh: textOf(o.refresh), token: textOf(o.token), until: numOf(o.until) } : null
  const i = objOf(raw.ai)
  const ai: AiKey | null = textOf(i.url) && textOf(i.model) ? { service: textOf(i.service), url: textOf(i.url), model: textOf(i.model), key: textOf(i.key) } : null
  return { garmin, google, ai }
}
const writeKeys = (dir: string, k: Keys): void => writeSecure(keysPath(dir), JSON.stringify(k, null, 2) + "\n")
export function saveGarmin(dir: string, garmin: GarminKeys | null): void {
  const was = readKeys(dir)
  const k: AllOf<Keys> = { garmin, google: was.google, ai: was.ai }
  writeKeys(dir, k)
}
export function saveGoogle(dir: string, google: GoogleKeys | null): void {
  const was = readKeys(dir)
  const k: AllOf<Keys> = { garmin: was.garmin, google, ai: was.ai }
  writeKeys(dir, k)
}
export function saveAi(dir: string, ai: AiKey | null): void {
  const was = readKeys(dir)
  const k: AllOf<Keys> = { garmin: was.garmin, google: was.google, ai }
  writeKeys(dir, k)
}
