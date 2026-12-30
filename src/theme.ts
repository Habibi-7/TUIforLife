// The look every part of the dashboard shares: colors, text styles, dither ramps, and the small
// drawing helpers. Neutral text on the terminal's own background, lavender and red, nothing else.
import { type Color, type Frame, type Key, type Rect, type StyleInput, text } from "tui"
import { calendarSetups, type Config } from "./config.ts"
import type { Cal } from "./model.ts"

// Lavender blue and red on the terminal's dark background. Everything else is a step of those two.
export const TXT = { primary: "#e9e7ff", secondary: "#a09cc6", faint: "#5d5a80" } as const
export const LAV = "#9aa5ff" as Color
export const RED = "#ff4d5e" as Color
/** What actually happened: red, a solid bar where the plan is dots. */
export const REAL = RED
export const REAL_DIM = "#a8434f" as Color
export const REAL_BG = "#2a1519" as Color
/** ActivityWatch's guesses: blue, apart from the red of what you or an agent wrote, and the plan's dots. */
export const GUESS = "#4fb3ff" as Color
/** The list view's verdict on past blocks: green when it happened, red when it didn't. */
export const DONE = "#4cc38a" as Color
export const MISSED = RED
/** A past block nobody answered for. */
export const ASK = "#e0b060" as Color
export const GUESS_DIM = "#3a7fb4" as Color
export const GUESS_BG = "#0f1f2d" as Color
/** Lever blocks: a soft red, lighter than the red of what happened and of now. */
export const LEVER: Color = "#ff8a95"
export const CUR_BG: Color = "#1d1c38"
/** The focused (selected) block: a dark shade on a light terminal, a lighter one on a dark terminal. */
export const SEL_BG: Color = "#17162b"
export const SEL_BG_DARK: Color = "#3d3b6e"
/** The bar beside the focused block. */
export const SEL_MARK_DARK: Color = "#ffffff"
export const SEL_MARK_LIGHT: Color = "#4750b0"
/** Whether a `#rrggbb` background is light. Unknown counts as dark. */
export function isLight(bg: string | null | undefined): boolean {
  const m = bg ? /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(bg) : null
  if (!m) return false
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5
}
/** Behind the form and the key list, on any terminal. */
export const BOX_BG: Color = "#17162b"
/** Dither ramps, dark to light, 0xrrggbb. -1 is empty: the terminal's own background. */
export const RAMP = {
  lav: [-1, 0x1b1c3d, 0x2c3070, 0x4750b0, 0x7681ea, 0x9aa5ff, 0xc9ceff, 0xeeeeff],
  red: [-1, 0x2a0c18, 0x55142a, 0x8f1f3a, 0xd23a52, 0xff4d5e, 0xff8a95],
  lever: [-1, 0x6a1f33, 0xa52e47, 0xe0475e, 0xff8a95],
  block: [-1, 0x343a8c, 0x5560cc, 0x8a94f5, 0xb4bbff],
  dim: [-1, 0x2a2945, 0x3a3860, 0x4d4b78],
}
/** Ramps for calendars with no color of their own, handed out in the config's order. */
export const CAL_RAMPS = [
  [-1, 0x6a1f33, 0xa52e47, 0xe0475e],
  [-1, 0x343a8c, 0x5560cc, 0x8a94f5],
  [-1, 0x5e2c56, 0x91467f, 0xc46aa8],
  [-1, 0x2f4fa8, 0x4a74dc, 0x7aa5ff],
  [-1, 0x1f4a4a, 0x2e7373, 0x4fb0a8],
  [-1, 0x5a4a1f, 0x8c7330, 0xc9a54a],
]
/** A ramp from one #rrggbb color: three steps darkening to the background. */
export function rampOf(hex: string): number[] {
  const c = parseInt(hex.slice(1), 16)
  const scale = (f: number) => (Math.round(((c >> 16) & 255) * f) << 16) | (Math.round(((c >> 8) & 255) * f) << 8) | Math.round((c & 255) * f)
  return [-1, scale(0.45), scale(0.7), c]
}
/** Each calendar's ramp for dithered block bodies, by the name blocks carry. */
export function calendarRamps(c: Config): Map<Cal, number[]> {
  const m = new Map<Cal, number[]>()
  calendarSetups(c).forEach((s, i) => m.set(s.name, s.color ? rampOf(s.color) : CAL_RAMPS[i % CAL_RAMPS.length]))
  return m
}
export const S = {
  title: { fg: TXT.primary, bold: true } as StyleInput,
  primary: { fg: TXT.primary } as StyleInput,
  secondary: { fg: TXT.secondary } as StyleInput,
  faint: { fg: TXT.faint } as StyleInput,
  lane: { fg: TXT.faint, bold: true } as StyleInput,
  section: { fg: TXT.secondary, bold: true } as StyleInput,
  hourRule: { fg: "#26253d" } as StyleInput,
  actual: { fg: TXT.faint, italic: true } as StyleInput,
  grind: { fg: RED, bold: true } as StyleInput,
  play: { fg: LAV, bold: true } as StyleInput,
  leverText: { fg: LEVER, bold: true } as StyleInput,
  score: { fg: LAV, bold: true } as StyleInput,
  nowLabel: { fg: RED, bold: true } as StyleInput,
  nowLine: { fg: RED } as StyleInput,
  free: { fg: LAV, bold: true } as StyleInput,
  red: { fg: RED, bold: true } as StyleInput,
  warn: { fg: "#ff8a95" } as StyleInput,
  key: { fg: TXT.secondary, bold: true } as StyleInput,
  signalLabel: { fg: "#d23a52", bold: true } as StyleInput,
}
/** Lever heat: empty, then the lavender ramp by score. */
export const HEAT: Color[] = ["#23223f", "#2c3070", "#4750b0", "#7681ea", "#c9ceff"]
export const heatColor = (score: number): Color => (score <= 0 ? HEAT[0] : score < 0.34 ? HEAT[1] : score < 0.67 ? HEAT[2] : score < 1 ? HEAT[3] : HEAT[4])

export const within = (r: Rect, x: number, y: number): boolean => x >= r.x && x < r.x + r.columns && y >= r.y && y < r.y + r.rows
export const NOWHERE: Rect = { x: 0, y: 0, columns: 0, rows: 0 }
/** A letter as the terminal would send it, for a menu line that stands for a key. */
export const charKey = (ch: string): Key => ({ name: "char", text: ch, ctrl: false, alt: false, shift: false, base: ch.toLowerCase(), event: "press", alone: false })
/** Words into lines of at most `w` columns; a word longer than a line is cut. */
export function wrap(s: string, w: number): string[] {
  const out: string[] = []
  let line = ""
  for (const word of s.split(/\s+/).filter(Boolean)) {
    if (!line) line = word.slice(0, w)
    else if (line.length + 1 + word.length <= w) line += " " + word
    else {
      out.push(line)
      line = word.slice(0, w)
    }
  }
  if (line) out.push(line)
  return out
}

/** A box over whatever is there, blanked first. Returns the space inside. */
export function boxAt(frame: Frame, at: Rect, title: string): Rect {
  const { x, y, columns: W, rows } = at
  const edge = { fg: LAV, bg: BOX_BG }
  text(frame, x, y, `╭─ ${title} ${"─".repeat(W)}`.slice(0, W - 1) + "╮", edge)
  for (let k = 1; k < rows - 1; k++) {
    text(frame, x, y + k, "│" + " ".repeat(W - 2) + "│", edge)
  }
  text(frame, x, y + rows - 1, "╰" + "─".repeat(W - 2) + "╯", edge)
  return { x: x + 2, y: y + 1, columns: W - 4, rows: rows - 2 }
}
