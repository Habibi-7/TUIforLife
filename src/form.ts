// The small form behind n (new), e (edit) and l (log): a few one-line fields, filled in already, so
// most of the time Enter is all it takes. Pure: view.ts opens it, draws it and saves what it holds.
import type { Key } from "tui"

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
export const textField = (name: string, text: string, hint: string): Field => ({ name, text, fresh: true, choices: [], pick: 0, hint })
export const choiceField = (name: string, choices: Choice[], value: string, hint: string): Field => ({ name, text: "", fresh: true, choices, pick: Math.max(0, choices.findIndex((c) => c.value === value)), hint })
export const valueOf = (f: Form, name: string): string => {
  const x = f.fields.find((y) => y.name === name)
  if (!x) return ""
  return x.choices.length ? x.choices[x.pick].value : x.text.trim()
}

/** The first known name that starts with what's typed, for the grey completion; "" when there's none. */
export function complete(typed: string, names: string[]): string {
  const t = typed.trimStart().toLowerCase()
  if (t.length < 2) return ""
  return names.find((n) => n.toLowerCase().startsWith(t) && n.length > t.length) ?? ""
}

/** One key in the form. "save" and "cancel" are for the caller; "edit" means it was handled here. */
export function formKey(f: Form, key: Key, names: string[]): "save" | "cancel" | "edit" {
  const x = f.fields[f.at]
  const n = f.fields.length
  if (key.name === "escape") return "cancel"
  if (key.name === "enter") return "save"
  f.error = ""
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
