// What asking may do. A model's answer is only text until it passes here: each command has to be on
// this list by name, with these flags and nothing else. The titles and notes a model reads can come
// from other people, so what they talk it into must stay small, visible and undone with one u.

/** One command an answer may use. */
export interface Allowed {
  name: string
  usage: string
  /** Its flags; every one takes a value, but for those in `bare`. */
  flags: string[]
  bare: string[]
  /** It only reads: its output goes back to the model. */
  reads: boolean
  /** It takes something away. */
  removes: boolean
}

const PLAN = ["title", "lane", "lever", "card", "why"]
const TASK = ["project", "due", "notes"]
export const ALLOWED: Allowed[] = [
  { name: "add", usage: "add DATE NAME START-END [--lane lever|habit|life] [--lever LABEL] [--card TASK_NUMBER] [--why TEXT]", flags: ["lane", "lever", "card", "why"], bare: [], reads: false, removes: false },
  { name: "edit", usage: "edit DATE BLOCK [START-END] [--title TEXT] [--lane lever|habit|life] [--lever LABEL] [--card TASK_NUMBER] [--skip | --missed] [--why TEXT] [--clear lever|card|skipped|missed|why]", flags: [...PLAN, "clear"], bare: ["skip", "missed"], reads: false, removes: false },
  { name: "move", usage: "move BLOCK NEW_DATE [START | START-END] --from DATE   (to another day; the block keeps everything else)", flags: ["from", "why"], bare: [], reads: false, removes: false },
  { name: "rm", usage: "rm DATE BLOCK", flags: ["why"], bare: [], reads: false, removes: true },
  { name: "did", usage: "did DATE BLOCK [START-END]   or   did DATE START-END TITLE   (what really happened; never the future)", flags: ["for", "why"], bare: [], reads: false, removes: false },
  { name: "did rm", usage: "did rm DATE START-END   (clears what was written down for that time)", flags: [], bare: [], reads: false, removes: true },
  { name: "set", usage: "set DATE [--reminder TEXT] [--signal TEXT] [--next TEXT] [--signal-status done|open]", flags: ["reminder", "signal", "next", "signal-status"], bare: [], reads: false, removes: false },
  { name: "habit add", usage: "habit add NAME [--card TASK_NUMBER]", flags: ["card"], bare: [], reads: false, removes: false },
  { name: "task add", usage: "task add TITLE [--column not-now|maybe|today|in-progress|habits] [--project NAME] [--due DATE] [--notes TEXT] [--star] [--step TEXT, repeatable]", flags: [...TASK, "column", "step"], bare: ["star"], reads: false, removes: false },
  { name: "task edit", usage: "task edit N [--title TEXT] [--project NAME] [--due DATE] [--notes TEXT] [--star on|off]", flags: [...TASK, "title", "star"], bare: [], reads: false, removes: false },
  { name: "task move", usage: "task move N not-now|maybe|today|in-progress|habits|done", flags: [], bare: [], reads: false, removes: false },
  { name: "task done", usage: "task done N", flags: [], bare: [], reads: false, removes: false },
  { name: "task step", usage: "task step N TEXT   (adds one step)", flags: [], bare: [], reads: false, removes: false },
  { name: "task check", usage: "task check N STEP_NUMBER", flags: [], bare: [], reads: false, removes: false },
  { name: "task comment", usage: "task comment N TEXT", flags: [], bare: [], reads: false, removes: false },
  { name: "task rm", usage: "task rm N", flags: [], bare: [], reads: false, removes: true },
  { name: "day", usage: "day DATE   (reads a day in full, with what happened)", flags: [], bare: [], reads: true, removes: false },
  { name: "now", usage: "now", flags: [], bare: [], reads: true, removes: false },
  { name: "score", usage: "score   (the compounding score, day by day)", flags: [], bare: [], reads: true, removes: false },
  { name: "task show", usage: "task show N   (a task with its notes, steps and comments)", flags: [], bare: [], reads: true, removes: false },
]
export const MOST_COMMANDS = 40
export const MOST_REMOVALS = 10
const LONGEST = 2000

/** Why a command may not run. `never` is for one that isn't on the list at all: no second try. */
export class Refused extends Error {
  never: boolean
  constructor(message: string, never: boolean) {
    super(message)
    this.never = never
  }
}

const shown = (argv: string[]): string => `usman ${argv.slice(0, 2).join(" ")}`.replace(/[^\x20-\x7e]/g, "?").slice(0, 40)

/**
 * The entry a command goes by, or a Refused. It reads the arguments just as cli.ts does, so
 * nothing means one thing here and another there: "did rm" is its own command, and not "did".
 */
export function allow(argv: string[]): Allowed {
  const two = argv.length > 1 ? `${argv[0]} ${argv[1]}` : ""
  const a = ALLOWED.find((x) => x.name === two) ?? ALLOWED.find((x) => x.name === argv[0])
  if (!a || (a.name === argv[0] && (argv[1] === "rm" || argv[1] === "add"))) throw new Refused(`asking may not run "${shown(argv)}"`, true)
  for (let i = a.name.split(" ").length; i < argv.length; i++) {
    const v = argv[i]
    // Escape codes would reach the terminal of whoever lists this later.
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(v)) throw new Refused(`"${shown(argv)}" has control characters in it`, false)
    if (v.length > LONGEST) throw new Refused(`"${shown(argv)}" has a text over ${LONGEST} characters`, false)
    if (v === "-" || v === "--") throw new Refused(`"${shown(argv)}" can't read from anywhere else`, false)
    if (!v.startsWith("--")) continue
    const eq = v.indexOf("=")
    const name = eq < 0 ? v.slice(2) : v.slice(2, eq)
    if (a.bare.includes(name) && eq < 0) continue
    if (!a.flags.includes(name)) throw new Refused(`"${shown(argv)}" can't take --${name.replace(/[^a-z-]/gi, "?").slice(0, 20)}`, false)
    // The value is the next word, whatever it looks like, so it's checked here and not as a flag.
    const value = eq < 0 ? argv[++i] : v.slice(eq + 1)
    if (value === undefined) throw new Refused(`--${name} needs a value`, false)
    if (value === "-" || value.startsWith("--") || value.length > LONGEST || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)) throw new Refused(`--${name} can't be that`, false)
  }
  return a
}

/** Checks a whole answer before any of it runs. */
export function allowAll(commands: string[][]): Allowed[] {
  if (commands.length > MOST_COMMANDS) throw new Refused(`that's ${commands.length} changes at once, and ${MOST_COMMANDS} is the most`, false)
  const all = commands.map((c) => allow(c))
  const gone = all.filter((a) => a.removes).length
  if (gone > MOST_REMOVALS) throw new Refused(`that would remove ${gone} things at once, and ${MOST_REMOVALS} is the most`, false)
  return all
}
