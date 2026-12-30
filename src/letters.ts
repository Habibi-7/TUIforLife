// Letters as pictures. A terminal can only write across, so words that run up a narrow card are
// drawn: each letter is a few strokes, and the whole line is turned on its side.

/**
 * Each letter's strokes on a grid: x, then y, one character each (0-9, then a, b, c…). Capitals
 * stand from 0 to c, small letters start at 4, tails end at g. "~" rounds a stroke's corners,
 * except where a point is given twice.
 */
const STROKES = new Map<string, string>([
  ["A", "0c408c 1878"], ["B", "000c ~004070764606 ~0646868c4c0c"], ["C", "~82804000060c4c8c8a"], ["D", "000c ~0040808c4c0c"],
  ["E", "80000c8c 0666"], ["F", "80000c 0666"], ["G", "~82804000060c4c8c868646"], ["H", "000c 808c 0686"], ["I", "000c"],
  ["J", "~60696c3c0c09"], ["K", "000c 8008 358c"], ["L", "000c7c"], ["M", "0c0058a0ac"], ["N", "0c008c80"],
  ["O", "~4000060c4c8c868040"], ["P", "000c ~004080874707"], ["Q", "~4000060c4c8c868040 599d"], ["R", "000c ~004080874707 478c"],
  ["S", "~828040000646868c4c0c0a"], ["T", "0080 404c"], ["U", "~00060c4c8c8680"], ["V", "004c80"], ["W", "003c629cc0"],
  ["X", "008c 800c"], ["Y", "004680 464c"], ["Z", "00800c8c"],
  ["0", "~4000060c4c8c868040"], ["1", "03303c"], ["2", "~03004080850c0c8c"], ["3", "~02004080863636868c4c0c0a"], ["4", "6c600999"],
  ["5", "~801010050545858c4c0c0a"], ["6", "~82804000060c4c8c85450508"], ["7", "00803c"], ["8", "~40000646868040 ~46060c4c8c8646"],
  ["9", "~0a0c4c8c86804000074787"],
  ["a", "~05043474787c ~7737070c3c7c79"], ["b", "000c ~06044474787c4c0c0a"], ["c", "~75743404080c3c7c7b"], ["d", "707c ~76743404080c3c7c7a"],
  ["e", "~0878787434040c3c7c7b"], ["f", "~5020242c 0454"], ["g", "~747c7g3g0g0f ~76743404080c3c7c7a"], ["h", "000c ~07044474787c"],
  ["i", "040c 0000"], ["j", "~34383g0g 3030"], ["k", "000c 640a 377c"], ["l", "000c"], ["m", "040c ~07043454585c ~575484a4a8ac"],
  ["n", "040c ~07044474787c"], ["o", "~4404080c4c8c888444"], ["p", "040g ~06044474787c4c0c0a"], ["q", "747g ~76743404080c3c7c7a"],
  ["r", "040c ~07043454"], ["s", "~656434040838686c3c0c0b"], ["t", "~212a2c5c 0454"], ["u", "747c ~04080c3c7c79"], ["v", "043c64"],
  ["w", "043c567ca4"], ["x", "047c 740c"], ["y", "044c 742g"], ["z", "04740c7c"],
  [".", "0c0c"], [",", "1c0e"], [":", "0505 0c0c"], ["-", "0757"], ["/", "0d70"], ["'", "0003"], ["(", "~3004083e"], [")", "~0034380e"],
  ["!", "0008 0c0c"], ["?", "~02004080864649 4c4c"], ["+", "0868 353b"], ["%", "0c90 1111 8b8b"], ["#", "1c30 6c80 0494 0888"], ["·", "0707"], ["…", "0c0c 4c4c 8c8c"],
])
/** Letters drawn as another one. */
const PLAIN = new Map<string, string>([["’", "'"], ["‘", "'"], ["“", "'"], ["”", "'"], ['"', "'"], ["–", "-"], ["—", "-"], ["&", "+"], ["[", "("], ["]", ")"], ["_", "-"], [";", ","]])
"àáâãäåçèéêëìíîïñòóôõöøùúûüýÿ".split("").forEach((ch, i) => {
  const to = "aaaaaaceeeeiiiinoooooouuuuyy"[i]
  PLAIN.set(ch, to)
  if (ch.toUpperCase().length === 1) PLAIN.set(ch.toUpperCase(), to.toUpperCase())
})
/** Between two letters, and a space's width. */
const GAP = 3.4
const SPACE = 3
/** A line's height: from a capital's top to under a tail. */
export const TALL = 16

/** A text in letters this file can draw: words in another script are left out. */
export function spell(s: string): string {
  return s
    .split(" ")
    .map((w) => [...w].map((ch) => PLAIN.get(ch) ?? ch))
    .filter((w) => w.length > 0 && w.every((ch) => STROKES.has(ch)))
    .map((w) => w.join(""))
    .join(" ")
}
interface Point {
  x: number
  y: number
}
const lines = new Map<string, Point[][]>()
/** A letter's strokes as short straight pieces. */
function linesOf(ch: string): Point[][] {
  const had = lines.get(ch)
  if (had) return had
  const out: Point[][] = []
  for (const stroke of (STROKES.get(ch) ?? "").split(" ")) {
    const round = stroke.startsWith("~")
    const s = round ? stroke.slice(1) : stroke
    const at: Point[] = []
    for (let i = 0; i + 1 < s.length; i += 2) at.push({ x: Number.parseInt(s[i], 36), y: Number.parseInt(s[i + 1], 36) })
    if (!at.length) continue
    if (!round) {
      out.push(at)
      continue
    }
    // Each point pulls the line towards it; it passes through the middles between them.
    const line: Point[] = [at[0]]
    let from = at[0]
    for (let i = 1; i < at.length - 1; i++) {
      const c = at[i]
      const to: Point = i === at.length - 2 ? at[i + 1] : { x: (c.x + at[i + 1].x) / 2, y: (c.y + at[i + 1].y) / 2 }
      for (let k = 1; k <= 8; k++) {
        const t = k / 8
        line.push({ x: from.x * (1 - t) * (1 - t) + 2 * c.x * t * (1 - t) + to.x * t * t, y: from.y * (1 - t) * (1 - t) + 2 * c.y * t * (1 - t) + to.y * t * t })
      }
      from = to
    }
    out.push(line)
  }
  lines.set(ch, out)
  return out
}
const widths = new Map<string, number>([[" ", SPACE]])
function wideOf(ch: string): number {
  const had = widths.get(ch)
  if (had !== undefined) return had
  let wide = 0
  for (const line of linesOf(ch)) for (const p of line) wide = Math.max(wide, p.x)
  widths.set(ch, wide)
  return wide
}
/** How long a line of text is, in pixels, with `unit` pixels to a step of the grid. */
export const lengthOfText = (s: string, unit: number): number => ([...s].reduce((n, ch) => n + wideOf(ch) + GAP, 0) + 1) * unit

/** A line of text lying on its side, read from the bottom up: how much of each pixel it covers, 0 to 255. */
export interface Line {
  /** Across the line, and along it. */
  w: number
  h: number
  mask: Uint8Array
}
const drawn = new Map<string, Line>()
export function upright(s: string, unit: number, bold: boolean): Line {
  const key = `${unit.toFixed(3)} ${bold} ${s}`
  const had = drawn.get(key)
  if (had) return had
  const half = unit * (bold ? 1.05 : 0.8)
  const w = Math.ceil((TALL + 2) * unit)
  const h = Math.ceil(lengthOfText(s, unit)) + 2
  const mask = new Uint8Array(w * h)
  let pen = 1.2
  for (const ch of s) {
    for (const line of ch === " " ? [] : linesOf(ch))
      for (let i = 0; i < Math.max(1, line.length - 1); i++) {
        // Along the text is up the picture, and down a letter is to the right.
        const a = line[i]
        const b = line[Math.min(line.length - 1, i + 1)]
        const ax = (a.y + 1) * unit
        const ay = h - (pen + a.x) * unit
        const bx = (b.y + 1) * unit
        const by = h - (pen + b.x) * unit
        const long = (bx - ax) * (bx - ax) + (by - ay) * (by - ay)
        for (let y = Math.max(0, Math.floor(Math.min(ay, by) - half - 1)); y < Math.min(h, Math.ceil(Math.max(ay, by) + half + 1)); y++)
          for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - half - 1)); x < Math.min(w, Math.ceil(Math.max(ax, bx) + half + 1)); x++) {
            const t = long ? Math.max(0, Math.min(1, ((x + 0.5 - ax) * (bx - ax) + (y + 0.5 - ay) * (by - ay)) / long)) : 0
            const far = Math.hypot(x + 0.5 - ax - t * (bx - ax), y + 0.5 - ay - t * (by - ay))
            const on = Math.round(Math.max(0, Math.min(1, half - far + 0.5)) * 255)
            if (on > mask[y * w + x]) mask[y * w + x] = on
          }
      }
    pen += wideOf(ch) + GAP
  }
  const out: Line = { w, h, mask }
  if (drawn.size > 200) drawn.clear()
  drawn.set(key, out)
  return out
}
/** `s` cut to at most `long` pixels, with "…" where it's cut. */
export function fitted(s: string, unit: number, long: number): string {
  if (lengthOfText(s, unit) <= long) return s
  const letters = [...s]
  while (letters.length && lengthOfText(`${letters.join("")}…`, unit) > long) letters.pop()
  return `${letters.join("").trimEnd()}…`
}
