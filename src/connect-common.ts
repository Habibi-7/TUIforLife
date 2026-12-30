// What the connectors share: running other programs, reading XML without a parser, wall times as
// instants, the words on a card, and when each connector last brought something in.
import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { zoned } from "./model.ts"
import { DataError, writeSecure } from "./store.ts"

// ---------- other programs ----------
/** Runs a program (never a shell) with `input` on its standard input; gives what it printed, throws when it fails. */
export type Runner = (cmd: string, args: string[], input: string, timeoutMs: number) => string
/** The same without waiting, for the dashboard. */
export type AsyncRunner = (cmd: string, args: string[], timeoutMs: number) => Promise<string>

export const runProgram: Runner = (cmd, args, input, timeoutMs) =>
  String(execFileSync(cmd, args, { encoding: "utf8", input, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, cwd: homedir(), stdio: ["pipe", "pipe", "pipe"] }))
export const runProgramAsync: AsyncRunner = (cmd, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 1024 * 1024, cwd: homedir() }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout))
    })
  })
/** Whether a failure was the program not being installed. */
export const isMissing = (err: unknown): boolean => (err as { code?: string }).code === "ENOENT"

// ---------- time ----------
/** A wall time in the app's time zone as an instant (ms). `min` may be past 1440 or below 0. */
export function wallToMs(ymd: string, min: number, sec = 0): number {
  const wall = Date.parse(`${ymd}T00:00:00Z`) + min * 60000 + sec * 1000
  // The offset is looked up twice: the first guess can land on the other side of a clock change.
  const at = wall - offsetAt(wall)
  return wall - offsetAt(at)
}
function offsetAt(ms: number): number {
  const w = zoned(new Date(ms))
  return Date.parse(`${w.ymd}T00:00:00Z`) + w.min * 60000 + w.sec * 1000 - Math.floor(ms / 1000) * 1000
}
export const isoOf = (ms: number): string => new Date(ms).toISOString()
export const dayOf = (ms: number): string => zoned(new Date(ms)).ymd

// ---------- XML ----------
// Exports are read tag by tag with indexOf: it's fast, and broken input can't make it hang.
/** An attribute of a tag, or "" when it isn't there. */
export function attr(tag: string, name: string): string {
  let at = tag.indexOf(` ${name}="`)
  let quote = '"'
  if (at < 0) {
    at = tag.indexOf(` ${name}='`)
    quote = "'"
  }
  if (at < 0) return ""
  const from = at + name.length + 3
  const to = tag.indexOf(quote, from)
  return to < 0 ? "" : plain(tag.slice(from, to))
}
/** Text with its XML escapes undone. */
export function plain(s: string): string {
  if (!s.includes("&")) return s
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/gi, (whole: string, e: string): string => {
    const k = e.toLowerCase()
    if (k === "amp") return "&"
    if (k === "lt") return "<"
    if (k === "gt") return ">"
    if (k === "quot") return '"'
    if (k === "apos") return "'"
    const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole
  })
}
/** One line fit for the screen: no control characters, not too long. */
export function line(s: string, max = 120): string {
  // eslint-disable-next-line no-control-regex
  const one = s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e]+/g, " ").trim()
  return one.length > max ? one.slice(0, max - 1) + "…" : one
}

// ---------- numbers on a card ----------
export type Units = "km" | "mi"
const MILE = 1609.344
const pad = (n: number): string => String(n).padStart(2, "0")
/** 27:04, or 1:42:00. */
export function clockTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}
/** 7h 14m, or 45m. */
export function hoursMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`
}
export const distanceText = (meters: number, units: Units): string => `${(meters / (units === "mi" ? MILE : 1000)).toFixed(2)} ${units}`
export const climbText = (meters: number, units: Units): string => (units === "mi" ? `${Math.round(meters * 3.28084)} ft` : `${Math.round(meters)} m`)
export const paceText = (meters: number, seconds: number, units: Units): string => `${clockTime(seconds / (meters / (units === "mi" ? MILE : 1000)))} /${units}`
export const speedText = (meters: number, seconds: number, units: Units): string => `${((meters / seconds) * (3600 / (units === "mi" ? MILE : 1000))).toFixed(1)} ${units === "mi" ? "mph" : "km/h"}`
export const thousands = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/** The first index in sorted `t` at or past `at`. */
export function lowerBound(t: number[], at: number): number {
  let lo = 0
  let hi = t.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (t[mid] < at) lo = mid + 1
    else hi = mid
  }
  return lo
}
/**
 * Samples from start to end as at most `most` evenly spaced averages, one per `everyMs` or wider.
 * A gap is filled with a straight line between the averages beside it.
 */
export function evenly(t: number[], v: number[], start: number, end: number, everyMs: number, most: number): number[] {
  const a = lowerBound(t, start)
  const b = lowerBound(t, end + 1)
  if (b - a < 2 || end <= start) return []
  const n = Math.max(2, Math.min(most, Math.floor((end - start) / everyMs) + 1))
  const sum = new Array<number>(n).fill(0)
  const count = new Array<number>(n).fill(0)
  for (let i = a; i < b; i++) {
    const k = Math.round(((t[i] - start) / (end - start)) * (n - 1))
    sum[k] += v[i]
    count[k]++
  }
  const out: number[] = []
  let last = -1
  for (let k = 0; k < n; k++) {
    if (!count[k]) continue
    const value = sum[k] / count[k]
    for (let g = last + 1; g < k; g++) out.push(last < 0 ? value : out[last] + ((value - out[last]) * (g - last)) / (k - last))
    out.push(value)
    last = k
  }
  while (out.length < n && out.length) out.push(out[out.length - 1])
  return out.map((x) => Math.round(x * 10) / 10)
}

// ---------- when each connector last ran ----------
const marksPath = (dir: string): string => join(dir, "connectors.json")
/** When each connector last brought something in, by name: "YYYY-MM-DD HH:MM". A broken file is no dates. */
export function readMarks(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(marksPath(dir))) return out
  try {
    const raw = JSON.parse(readFileSync(marksPath(dir), "utf8")) as Record<string, unknown>
    for (const [k, v] of Object.entries(raw)) if (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v)) out[k] = v
  } catch {
    // Only dates to show: not worth stopping for.
  }
  return out
}
/** Notes a run, or forgets it with "". */
export function mark(dir: string, name: string, when: string): void {
  const all = readMarks(dir)
  if (when) all[name] = when
  else delete all[name]
  writeSecure(marksPath(dir), JSON.stringify(all, null, 2) + "\n")
}

/** A source that can't be read: a data error, so the command exits 3 and nothing is written. */
export const unreadable = (what: string, why: string): DataError => new DataError(what, why)
