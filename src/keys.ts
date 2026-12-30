// What each key means. A key has one meaning, and every page that has a use for it uses it for
// that: the footer's hints and the ? list are both made from this table.

/** The keys outside of text fields, by how the footer writes them, and the word beside them there. */
const LABELS: Record<string, string> = {
  "↑↓": "select",
  "←→": "sideways",
  "⇧+arrows": "move it",
  space: "menu",
  "⏎": "open",
  tab: "layers",
  esc: "back",
  n: "new",
  e: "edit",
  c: "copy",
  d: "done",
  x: "skip",
  D: "delete",
  u: "undo",
  l: "log",
  P: "add a photo",
  R: "remove its photo",
  o: "its task",
  p: "plan it",
  "*": "star",
  f: "filter",
  "/": "find",
  i: "ask",
  v: "tasks",
  W: "week",
  a: "happened",
  t: "today",
  "[ ]": "a week",
  z: "zoom",
  "1-9": "pull out a card",
  "?": "all keys",
  q: "quit",
}
/** A footer hint: the key and its one label. */
export function hint(key: string): [string, string] {
  const label = LABELS[key]
  if (label === undefined) throw new Error(`no meaning for the key ${key}`)
  return [key, label]
}
export const hintsFor = (...keys: string[]): [string, string][] => keys.map((k): [string, string] => hint(k))

/** Every key, for ?. */
export const HELP: [string, string][] = [
  ["↑↓  ←→", "select (the night is above the first block); sideways: day, column, step"],
  ["⇧ arrows", "move it: to another day, or another place on the board"],
  ["Space", "everything you can do to what's selected (or right-click it)"],
  ["Return  Esc", "open: a block's task (or its times, with none), a card; back"],
  ["n  e  D", "new; change it; delete (the delete key too)"],
  ["c", "copy it to the next day; during a drag, leave a copy there (or hold ⌥)"],
  ["d  x", "done, then not done, on any day; skip: it doesn't count"],
  ["u", "undo"],
  ["i  ⌃K", "pick anything on screen, hours too, and say what should happen"],
  ["Tab", "the layers of this block: its time, task and what you recorded"],
  ["P  R", "add a photo to this event (or drop it on the window); take one off"],
  ["1-9", "open a card in the tube, this block's first; pick from an open menu or the layers"],
  ["v  W  t", "tasks; the week; today"],
  ["[  ]", "a week back, a week on"],
  ["a", "what really happened, beside the plan"],
  ["l  w", "log what happened; write down why"],
  [",  .  -  =", "15 minutes earlier, later, shorter, longer"],
  ["<  >", "this block and all after it, 15 minutes earlier or later"],
  ["drag", "a block or its last row; > takes the rest along"],
  ["z Z 0", "zoom in, out, reset"],
  ["o  p  *", "open its task; pick a time for a task, right there; star it"],
  ["/  f", "find; show one project's tasks"],
  ["m  S", "the day's signal and reminder; signal done or open"],
  ["h", "levers and habits: the last 7, 14, 28, 60 or 90 days (or the wheel on them)"],
  ["g G V T", "the curve's scale; the curve, big; flat list; tasks beside the plan"],
  ["s", "show or hide the keys at the bottom"],
  ["mouse", "point, click a habit or day, wheel on hours or curve"],
  ["r  ?  q", "sync everything; this list; quit"],
  ["✓ ≈ ✗ –", "done, assumed done, not done, skipped"],
]
