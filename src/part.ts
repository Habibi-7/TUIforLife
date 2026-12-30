// How the dashboard's big parts plug in: the task board, the layers of one block, and asking.
// view.ts makes each with a Host, gives it a rectangle to draw in and the keys while it's open.
import type { Frame, Key, Rect } from "tui"
import type { Wall } from "./model.ts"

/** What a part may ask of the dashboard. */
export interface Host {
  dataDir: string
  clock: () => Wall
  /** One line in the footer for a few seconds. */
  say: (text: string) => void
  redraw: () => void
  /**
   * Runs one change to the data files and shows the line it returns. One u takes all of it back.
   * If it throws, nothing is kept and the reason is shown. True when it worked.
   */
  change: (run: () => string) => boolean
  /** Back to the plan, on this day with this block (its blockKey) selected; "" selects none. */
  goBlock: (day: string, block: string) => void
  /** The same, with the form that changes the block open. */
  editBlock: (day: string, block: string) => void
  /** Closes the part that's open. */
  close: () => void
}

/** Something on screen a person can point at: what asking reads, and what it was about. */
export interface Thing {
  x: number
  y: number
  columns: number
  rows: number
  kind: "block" | "time" | "did" | "task" | "habit" | "day" | "card" | "text"
  /** How a command names it: a block's id or start, a task's number, a date, a habit's name; for a time, DATE HH:MM-HH:MM. */
  ref: string
  /** What it says, in one line. */
  text: string
}

/** A column of hours on screen: which day it is, and what time each of its rows starts at. */
export interface Hours {
  day: string
  x: number
  columns: number
  y: number
  rows: number
  /** The minute the first row starts at, and the minutes in a row. */
  from: number
  scale: number
}
/** What Space offers for the selected thing: its name, each key with what it does, and where to open. */
export interface PartMenu {
  title: string
  lines: [string, string][]
  x: number
  y: number
}

export interface Part {
  draw: (frame: Frame, r: Rect) => void
  /** Every key and mouse report while it's open. True when something changed; false for a move over nothing. */
  keys: (key: Key, frame: Frame) => boolean
  /** What it drew last that can be pointed at. */
  things: () => Thing[]
  /** The hours it drew last, if it has any: a time can be picked there. */
  hours: () => Hours[]
  /** The menu for what's selected, or null when nothing is. */
  menu: () => PartMenu | null
  /** The footer's hints, most needed first. */
  hints: () => [string, string][]
  /** Whether letters are going into a text field, so v, q and the others don't leave. */
  typing: () => boolean
  /** Whether something is under way that needs its own keys (typing, or a drag): their hints show even when hints are hidden. */
  busy: () => boolean
}
