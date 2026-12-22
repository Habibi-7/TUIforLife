// The small form behind n (new), e (edit) and l (log): a few one-line fields, filled in already, so
// most of the time Enter is all it takes. Pure: view.ts opens it, draws it and saves what it holds.
import type { Key } from "tui"
import { hm, toMin } from "./model.ts"

export interface Choice {
  value: string
  label: string
}
export interface Field {
  name: string
  text: string
  /** Untouched since it was filled in: the first letter typed replaces it all. */
  fresh: boolean
  /** Picked with ←→ instead of typed, when there are any. */
  choices: Choice[]
  pick: number
  hint: string
  /** Set on a time while it's edited part by part; null for other fields, and while a time is typed as "45m" or "+15". */
  time: TimeEdit | null
}
/** "13:40-14:30" as four parts: start hour, start minute, end hour, end minute. */
export interface TimeEdit {
  part: number
  start: number
  end: number
  /** The end as it was last set itself: the start only pushes it when it would pass it. */
  setEnd: number
  length: number
  /** On a new block the end follows the start, until the end is set. */
  follow: boolean
  /** Digits typed into this part so far. */
  digits: string
  /** Everything typed since the last arrow, in case it turns out to be "45m". */
  typed: string
}
export interface Form {
  what: "new" | "edit" | "log" | "day" | "why"
  title: string
  day: string
  /** The block it's about (blockKey), or "". */
  block: string
  fields: Field[]
  at: number
  error: string
}
export const textField = (name: string, text: string, hint: string): Field => ({ name, text, fresh: true, choices: [], pick: 0, hint, time: null })
export const choiceField = (name: string, choices: Choice[], value: string, hint: string): Field => ({ name, text: "", fresh: true, choices, pick: Math.max(0, choices.findIndex((c) => c.value === value)), hint, time: null })
export const timeField = (name: string, start: string, end: string, follow: boolean, hint: string): Field => ({ name, text: `${start}-${end}`, fresh: true, choices: [], pick: 0, hint, time: timeEdit(start, end, follow) })
export const valueOf = (f: Form, name: string): string => {
  const x = f.fields.find((y) => y.name === name)
  if (!x) return ""
  return x.choices.length ? x.choices[x.pick].value : x.text.trim()
}

const timeEdit = (start: string, end: string, follow: boolean): TimeEdit => {
  const a = toMin(start)
  const b = toMin(end)
  return { part: 0, start: a, end: b, setEnd: b, length: Math.max(5, b - a), follow, digits: "", typed: "" }
}
/** Puts another time in the field, as if it had opened with it. */
export function setTime(x: Field, start: string, end: string): void {
  x.text = `${start}-${end}`
  x.time = timeEdit(start, end, x.time ? x.time.follow : false)
}
const LAST = 1439
/** Moves the start; the end follows on a new block, else it only gives way when the start would pass it. */
function moveStart(t: TimeEdit, to: number): void {
  t.start = to
  t.end = Math.min(LAST, t.follow || to >= t.setEnd ? to + t.length : t.setEnd)
}
function moveEnd(t: TimeEdit, to: number): void {
  t.end = to
  t.setEnd = to
  t.follow = false
  if (to > t.start) t.length = to - t.start
}
/** ↑↓: an hour, or to the next 5 minutes, carrying over. The end stays after the start. */
function step(t: TimeEdit, up: boolean): void {
  const isEnd = t.part >= 2
  const was = isEnd ? t.end : t.start
  const to = t.part % 2 === 0 ? was + (up ? 60 : -60) : up ? Math.floor(was / 5) * 5 + 5 : Math.ceil(was / 5) * 5 - 5
  if (to < 0 || to > LAST || (isEnd && to <= t.start)) return
  if (isEnd) moveEnd(t, to)
  else if (to < LAST) moveStart(t, to)
}
/** A digit overwrites the part it's on; once the part can't take another, the next one is up. */
function digit(t: TimeEdit, d: string): void {
  const hour = t.part % 2 === 0
  const n = Number(t.digits + d)
  if (n > (hour ? 23 : 59)) return
  const was = t.part >= 2 ? t.end : t.start
  const to = hour ? n * 60 + (was % 60) : Math.floor(was / 60) * 60 + n
  if (t.part >= 2) moveEnd(t, to)
  else moveStart(t, to)
  t.digits += d
  if (t.digits.length === 2 || n > (hour ? 2 : 5)) {
    t.digits = ""
    t.part = Math.min(3, t.part + 1)
  }
}
/** One typed character in a time: false when it's the start of another way to write it ("+15", "45m", "1h30"). */
function typeTime(t: TimeEdit, ch: string, now: number): boolean {
  if (/[0-9]/.test(ch)) digit(t, ch)
  else if (ch === ":") {
    // Only an hour with one digit is still waiting for it: "9" and "13" already went on to the minutes.
    if (t.digits && t.part % 2 === 0) t.part++
    t.digits = ""
  } else if (ch === "-" && t.typed) {
    if (t.part < 2) t.part = 2
    t.digits = ""
  } else if (ch === "n") {
    if (t.part >= 2) moveEnd(t, now)
    else moveStart(t, now)
    t.digits = ""
  } else if (/[+hm-]/.test(ch)) return false
  else return true
  t.typed += ch
  return true
}

/** The first known name that starts with what's typed, for the grey completion; "" when there's none. */
export function complete(typed: string, names: string[]): string {
  const t = typed.trimStart().toLowerCase()
  if (t.length < 2) return ""
  return names.find((n) => n.toLowerCase().startsWith(t) && n.length > t.length) ?? ""
}

/** One key in the form. "save" and "cancel" are for the caller; "edit" means it was handled here. */
export function formKey(f: Form, key: Key, names: string[], now: number): "save" | "cancel" | "edit" {
  const x = f.fields[f.at]
  const n = f.fields.length
  if (key.name === "escape") return "cancel"
  if (key.name === "enter") return "save"
  f.error = ""
  const t = x.time
  if (t && key.name !== "tab") {
    if (key.name === "up" || key.name === "down") step(t, key.name === "up")
    else if (key.name === "left" || key.name === "backspace") t.part = Math.max(0, t.part - 1)
    else if (key.name === "right") t.part = Math.min(3, t.part + 1)
    else if (key.name === "home") t.part = 0
    else if (key.name === "end") t.part = 3
    else if ((key.name === "char" && !key.ctrl) || key.name === "paste") {
      for (const ch of key.text ?? "") {
        if (x.time === null) x.text += ch
        else if (!typeTime(t, ch, now)) {
          x.text = t.typed + ch
          x.time = null
        }
      }
      x.fresh = false
      if (x.time) x.text = `${hm(t.start)}-${hm(t.end)}`
      return "edit"
    } else return "edit"
    t.digits = ""
    t.typed = ""
    x.text = `${hm(t.start)}-${hm(t.end)}`
    x.fresh = false
    return "edit"
  }
  if (t) {
    // Coming back to the field starts at its first part again.
    t.part = 0
    t.digits = ""
    t.typed = ""
  }
  if (key.name === "tab" || key.name === "down") f.at = (f.at + (key.shift ? n - 1 : 1)) % n
  else if (key.name === "up") f.at = (f.at + n - 1) % n
  else if (x.choices.length) {
    const step = key.name === "left" ? -1 : key.name === "right" || key.text === " " ? 1 : 0
    if (step) {
      x.pick = (x.pick + step + x.choices.length) % x.choices.length
      x.fresh = false
    }
  } else if (key.name === "right" || key.name === "end") {
    const whole = x.name === "What" && !x.fresh ? complete(x.text, names) : ""
    if (whole) x.text = whole
    x.fresh = false
  } else if (key.name === "left" || key.name === "home") x.fresh = false
  else if (key.name === "backspace") {
    x.text = key.alt || key.ctrl ? "" : x.text.slice(0, -1)
    x.fresh = false
  } else if (key.name === "char" && key.ctrl) {
    if (key.text === "u") x.text = ""
  } else if (key.name === "char" || key.name === "paste") {
    const typed = (key.text ?? "").replace(/[\r\n]+/g, " ")
    // "+15" and "-30" shift the time that's there; anything else typed first replaces it.
    x.text = x.fresh ? typed : x.text + typed
    x.fresh = false
  }
  return "edit"
}
