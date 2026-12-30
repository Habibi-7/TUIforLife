// The thin strip beside the hours: what the day was like, a cell of color and a cell of signs a row.
// Heart rate runs from lavender to red, a night's sleep is blue and darker the deeper it was, and
// music, workouts and photos leave a sign where they happened.
import { type Color, type Frame, text } from "tui"
import { hm } from "./model.ts"
import { LAV, LEVER, RED, TXT } from "./theme.ts"
import { minutesOn, type Trace } from "./traces.ts"

/** The strip's width with the gap before it. */
export const STRIP = 3
/** Calm to racing. */
const HEART: Color[] = ["#4750b0", "#7681ea", "#9aa5ff", "#d9a0c8", "#ff8a95", "#ff4d5e"]
const STAGE: Record<string, Color> = { Deep: "#2f4fa8", Light: "#4a74dc", REM: "#7aa5ff", Awake: "#e0b060" }

/** One row of the strip: its colors, its sign, and what pointing at it says. */
export interface StripRow {
  color: Color | null
  sign: string
  signColor: Color
  tip: string
  /** The trace a click opens. */
  trace: Trace | null
}

/** What was recorded in the minutes from `a` to `b` of a day. */
export function stripRow(traces: Trace[], ymd: string, a: number, b: number): StripRow {
  let color: Color | null = null
  let sign = ""
  let signColor: Color = TXT.secondary
  let trace: Trace | null = null
  const lines: string[] = []
  for (const t of traces) {
    const s = minutesOn(ymd, t.start)
    const e = minutesOn(ymd, t.end)
    if (s >= b || (s === e ? e < a : e <= a)) continue
    if (t.layer === "sleep") {
      const mid = (Math.max(a, s) + Math.min(b, e)) / 2
      const band = t.bands.find((x) => minutesOn(ymd, x.start) <= mid && minutesOn(ymd, x.end) > mid)
      color = STAGE[band ? band.name : "Light"] ?? STAGE.Light
      lines.push(`${t.title}${band ? `: ${band.name}` : ""}`)
      trace = t
    } else if (t.layer === "health" && t.series.length) {
      const at = (m: number) => Math.max(0, Math.min(t.series.length - 1, Math.round(((m - s) / Math.max(1, e - s)) * (t.series.length - 1))))
      const part = t.series.slice(at(Math.max(a, s)), at(Math.min(b, e)) + 1)
      const mean = part.reduce((x, v) => x + v, 0) / Math.max(1, part.length)
      const lo = Math.min(...t.series)
      const hi = Math.max(...t.series, lo + 1)
      color = HEART[Math.min(HEART.length - 1, Math.floor(((mean - lo) / (hi - lo)) * HEART.length))]
      lines.push(`${t.seriesName.split(",")[0]} ${Math.round(mean)}`)
      if (!trace) trace = t
    } else if (t.layer === "music") {
      if (!sign) {
        sign = "♪"
        signColor = LAV
      }
      lines.push(`${t.title}${t.detail ? `, ${t.detail}` : ""}`)
      if (!trace) trace = t
    } else if (t.layer === "workout" || t.layer === "photo") {
      // These are rarer, so they win the row.
      sign = t.layer === "workout" ? "▲" : "▣"
      signColor = t.layer === "workout" ? RED : LEVER
      lines.unshift(t.title)
      trace = t
    }
  }
  return { color, sign, signColor, tip: lines.length ? [`${hm(Math.max(0, a))}`, ...lines.slice(0, 5)].join("\n") : "", trace }
}

/** Draws one row at `x`, `y`. */
export function drawStripRow(frame: Frame, x: number, y: number, r: StripRow): void {
  text(frame, x, y, " ".repeat(STRIP), 0)
  if (r.color) text(frame, x + 1, y, "▌", { fg: r.color })
  if (r.sign) text(frame, x + 2, y, r.sign, { fg: r.signColor })
}
