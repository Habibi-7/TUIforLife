// What the board's two halves share: a text field being typed in, and lines of text built first and
// drawn after, so a card can be measured before there's a place for it.
import { createMultilineEditing, createTextEditing, type Frame, type Key, type Rect, type StyleInput, text, textIndexAt, textRowOf, widthOf, wrapTextRows } from "tui"

/** Text being typed. */
export interface TextBox {
  value: string
  cursor: number
  /** The column ↑↓ keep to; -1 takes it from the cursor. */
  goal: number
  /** What it held when it was opened. */
  was: string
  /** Whether it can hold more than one line. */
  multi: boolean
  /** Untouched since it was filled in: the first letter typed replaces it all. */
  fresh: boolean
}
export const boxOf = (value: string, multi: boolean, fresh: boolean): TextBox => ({ value, cursor: value.length, goal: -1, was: value, multi, fresh: fresh && value !== "" })

const oneLine = createTextEditing()
const manyLines = createMultilineEditing()
/** One key into the text, wrapped `width` wide. False when it isn't an edit, like ↑ on the first row. */
export function typeIn(b: TextBox, key: Key, width: number): boolean {
  if (b.fresh && ((key.name === "char" && !key.ctrl && !key.alt) || key.name === "paste")) {
    b.value = ""
    b.cursor = 0
  }
  b.fresh = false
  if (b.multi || key.name === "up" || key.name === "down") {
    const next = manyLines.edit({ value: b.value, cursor: b.cursor, goal: b.goal }, width, key)
    if (!next) return false
    b.value = next.value
    b.cursor = next.cursor
    b.goal = next.goal
    return true
  }
  const next = oneLine.edit({ value: b.value, cursor: b.cursor }, key)
  if (!next) return false
  b.value = next.value
  b.cursor = next.cursor
  b.goal = -1
  return true
}

export interface Seg {
  x: number
  s: string
  style: StyleInput
}
/** One line to draw, `x` counted from its left edge. */
export interface Line {
  segs: Seg[]
  /** What a click on it is about, and which one. */
  act: string
  i: number
  /** For typed text: where this row starts in the value, and the column its text starts at. */
  from: number
  to: number
  left: number
  /** The cursor's column, or -1. */
  cursor: number
  /** Whether it belongs to what has the focus. */
  on: boolean
}
export const lineOf = (segs: Seg[], act = "", i = 0, on = false): Line => ({ segs, act, i, from: 0, to: 0, left: 0, cursor: -1, on })
export const seg = (x: number, s: string, style: StyleInput): Seg => ({ x, s, style })

/** `value` wrapped into lines from column `x`, with the cursor on its row when a box is being typed in. */
export function textLines(value: string, x: number, width: number, style: StyleInput, act: string, i: number, box: TextBox | null): Line[] {
  const rows = wrapTextRows(value, Math.max(1, width))
  const at = box ? textRowOf(rows, box.cursor) : -1
  return rows.map((r, k): Line => {
    const s = value.slice(r.start, r.end).replace(/\s+$/, "")
    const cursor = box && k === at ? x + Math.min(width - 1, widthOf(value.slice(r.start, box.cursor))) : -1
    return { segs: [seg(x, s, style)], act, i, from: r.start, to: r.end, left: x, cursor, on: box !== null }
  })
}
/** The place in `value` a click at `column` of a line lands on. */
export const clickAt = (value: string, l: { from: number; to: number; left: number }, column: number): number => textIndexAt(value, { start: l.from, end: l.to }, Math.max(0, column - l.left))

export function drawLine(frame: Frame, l: Line, x: number, y: number, clip: Rect, bg: StyleInput | null): void {
  for (const s of l.segs) text(frame, x + s.x, y, s.s, bg ? { ...s.style, bg: s.style.bg ?? bg.bg } : s.style, clip)
}
