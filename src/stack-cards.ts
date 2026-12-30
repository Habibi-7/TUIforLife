// The cards of the wallet: what one block's music, workout, heart rate, sleep and photos look like,
// closed (an edge) and open. A card is laid out for the size it will have when it's open and drawn
// through a clip, so it doesn't rearrange itself while it moves.
import { join } from "node:path"
import { createImage, drawImage, freeImage, type Frame, type Image, type Rect, type StyleInput, text, truncate, widthOf } from "tui"
import { hm } from "./model.ts"
import { bayer, loadPpm, type Picture } from "./pixels.ts"
import { big, bigWidth, clamp, drawFitted, drawSheet, type Fitted, fitPicture, flood, inkOf, line, makeSheet, mark, mix, overlap, type Sheet, smooth } from "./stack-dots.ts"
import { drawIcon, iconOf } from "./icons.ts"
import { type Layer, minutesOn, photosDir, type Stat, type Trace } from "./traces.ts"

/** One card: a trace, or all of a block's songs together. */
export interface Card {
  /** The trace's id, or "music". */
  id: string
  layer: Layer
  title: string
  /** The one figure on its edge. */
  figure: string
  traces: Trace[]
}
/** The block the cards are about, in minutes of its day. */
export interface Span {
  day: string
  from: number
  to: number
}

/** A card's colors: its paper, its ink, and a softer ink. */
interface Look {
  name: string
  paper: number
  ink: number
  soft: number
}
const LOOKS = new Map<Layer, Look>([
  ["music", { name: "Music", paper: 0x21152a, ink: 0xe08fc4, soft: 0x91467f }],
  ["workout", { name: "Workout", paper: 0x10241a, ink: 0x6fdc97, soft: 0x2c7a4d }],
  ["health", { name: "Health", paper: 0x26171f, ink: 0xff9aa4, soft: 0x91404f }],
  ["sleep", { name: "Sleep", paper: 0x12143a, ink: 0x9aa5ff, soft: 0x4750b0 }],
  ["photo", { name: "Photo", paper: 0x1b1a29, ink: 0xc9ceff, soft: 0x5d5a80 }],
  ["computer", { name: "Computer", paper: 0x0f1f2d, ink: 0x4fb3ff, soft: 0x3a7fb4 }],
])
const PLAIN: Look = { name: "", paper: 0x1b1a29, ink: 0xc9ceff, soft: 0x5d5a80 }
const lookOf = (l: Layer): Look => LOOKS.get(l) ?? PLAIN
const WHITE = 0xf1efff
const GREY = 0xa9a5cc
const DIM = 0x77739c

// ---------- what a card says ----------
/** "1h 05m", "10m 43s", "45s". */
export function lengthOf(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`
  if (s >= 60) return s % 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s / 60}m`
  return `${s}s`
}
const pad2 = (n: number): string => String(n).padStart(2, "0")
/** A time of day from minutes that may be before or after the day. */
const clock = (min: number): string => hm(((Math.round(min) % 1440) + 1440) % 1440)
const statOf = (t: Trace, ...names: string[]): Stat | undefined => {
  for (const n of names) {
    const s = t.stats.find((x) => x.label.toLowerCase() === n)
    if (s) return s
  }
  return undefined
}

export interface Song {
  title: string
  artist: string
  /** Minutes of the day, not rounded. */
  from: number
  to: number
}
const msOf = (start: string, end: string): number => Date.parse(end) - Date.parse(start)
/** Minutes of the day with their seconds: minutesOn drops them, and songs are short. */
const exactly = (day: string, iso: string): number => minutesOn(day, iso) + (Date.parse(iso) % 60000) / 60000
/** Every song: a listening session's own, else the trace itself. */
export function songsOf(traces: Trace[], day: string): Song[] {
  const out: Song[] = []
  for (const t of traces) {
    if (t.bands.length) for (const b of t.bands) out.push({ title: b.name, artist: t.detail, from: exactly(day, b.start), to: exactly(day, b.end) })
    else out.push({ title: t.title, artist: t.detail, from: exactly(day, t.start), to: exactly(day, t.end) })
  }
  return out.sort((a, b) => a.from - b.from)
}
/** Milliseconds of the songs that fall inside the block. */
export const listened = (songs: Song[], span: Span): number => songs.reduce((n, s) => n + Math.max(0, Math.min(s.to, span.to) - Math.max(s.from, span.from)) * 60000, 0)

export interface Reading {
  low: number
  mean: number
  high: number
  /** Evenly spaced over from..to. */
  values: number[]
  /** The part of the block it covers, in minutes of the day. */
  from: number
  to: number
}
/** A trace's numbers while the block ran, or null when none fall in it. */
export function readingOf(t: Trace, span: Span, points = 60): Reading | null {
  const n = t.series.length
  if (n < 2) return null
  const a = minutesOn(span.day, t.start)
  const b = minutesOn(span.day, t.end)
  const from = Math.max(a, span.from)
  const to = Math.min(b, span.to)
  if (to <= from || b <= a) return null
  const values: number[] = []
  let sum = 0
  let low = Infinity
  let high = -Infinity
  for (let i = 0; i < points; i++) {
    const at = ((from + ((to - from) * i) / (points - 1) - a) / (b - a)) * (n - 1)
    const k = Math.min(n - 2, Math.floor(at))
    const v = t.series[k] + (t.series[k + 1] - t.series[k]) * (at - k)
    values.push(v)
    sum += v
    low = Math.min(low, v)
    high = Math.max(high, v)
  }
  return { low: Math.round(low), mean: Math.round(sum / points), high: Math.round(high), values, from, to }
}
/** "Heart rate, bpm" is a name and a unit. */
const unitOf = (t: Trace): string => {
  const at = t.seriesName.indexOf(",")
  return at < 0 ? "" : t.seriesName.slice(at + 1).trim()
}
const seriesTitle = (t: Trace): string => {
  const at = t.seriesName.indexOf(",")
  return (at < 0 ? t.seriesName : t.seriesName.slice(0, at)).trim()
}

/** A computer trace's stretches added up by name, longest first. */
function totals(traces: Trace[]): { name: string; ms: number }[] {
  const sums = new Map<string, number>()
  for (const t of traces) {
    for (const b of t.bands) sums.set(b.name, (sums.get(b.name) ?? 0) + msOf(b.start, b.end))
    if (!t.bands.length) sums.set(t.title, (sums.get(t.title) ?? 0) + msOf(t.start, t.end))
  }
  const out: { name: string; ms: number }[] = []
  for (const [name, ms] of sums) out.push({ name, ms })
  return out.sort((a, b) => b.ms - a.ms)
}

function figureOf(t: Trace, span: Span): string {
  if (t.layer === "workout") return (statOf(t, "distance", "time", "duration") ?? t.stats[0])?.value ?? lengthOf(msOf(t.start, t.end))
  if (t.layer === "health") {
    const r = readingOf(t, span)
    return r ? `${r.mean} ${unitOf(t)}`.trim() : (t.stats[0]?.value ?? "")
  }
  if (t.layer === "sleep") return statOf(t, "asleep")?.value ?? lengthOf(msOf(t.start, t.end))
  if (t.layer === "photo") return clock(t.block ? span.from : minutesOn(span.day, t.start))
  return lengthOf(msOf(t.start, t.end))
}
/** The wallet's cards, in the order they were given; songs share one, where the first of them was. */
export function cardsOf(traces: Trace[], span: Span): Card[] {
  const out: Card[] = []
  const songs = traces.filter((t) => t.layer === "music")
  for (const t of traces) {
    if (t.layer !== "music") out.push({ id: t.id, layer: t.layer, title: t.title, figure: figureOf(t, span), traces: [t] })
    else if (t === songs[0]) {
      const all = songsOf(songs, span.day)
      out.push({ id: "music", layer: "music", title: all.length === 1 ? all[0].title : `${all.length} songs`, figure: lengthOf(listened(all, span)), traces: songs })
    }
  }
  return out
}
/** What a card says in one line, for pointing at it. */
export function cardText(c: Card): string {
  const t = c.traces[0]
  const more = c.layer === "music" ? c.traces.map((x) => `${x.title} by ${x.detail}`).join(", ") : t.stats.map((s) => `${s.label} ${s.value}`).join(", ")
  return `${lookOf(c.layer).name}: ${c.title}, ${c.figure}${more ? `. ${more}` : ""}`
}

// ---------- drawing ----------
/** The rows an open card wants at a width; it gets fewer when there aren't that many. */
export function wantRows(c: Card, columns: number, pics: Pictures): number {
  const t = c.traces[0]
  const w = columns - 6
  if (c.layer === "music") return 13 + songsOf(c.traces, "2000-01-01").length * 3
  if (c.layer === "workout") return t.path.length >= 4 ? 34 : 26
  if (c.layer === "health") return 21 + t.stats.length
  if (c.layer === "sleep") return 27 + Math.max(0, t.stats.length - 1)
  if (c.layer === "photo") {
    const p = pics.get(t.photo)
    return p ? Math.ceil((w * p.h) / p.w / 2) + 6 : 9
  }
  return 7 + totals(c.traces).length * 2
}

/** Decoded pictures, by file name: reading one takes longer than a frame. */
export interface Pictures {
  get: (name: string) => Picture | null
  /** The picture at a size, drawn once and kept. */
  fitted: (name: string, columns: number, rows: number) => Fitted | null
  /** The real picture, for a terminal that shows images. */
  image: (frame: Frame, name: string) => Image | null
}
export function createPictures(dataDir: string): Pictures {
  const kept = new Map<string, Picture | null>()
  let fit: Fitted | null = null
  let fitFor = ""
  let img: Image | null = null
  let imgFor = ""
  const get = (name: string): Picture | null => {
    const had = kept.get(name)
    if (had !== undefined) return had
    const pic = name ? loadPpm(join(photosDir(dataDir), name)) : null
    if (kept.size >= 6) kept.clear()
    kept.set(name, pic)
    return pic
  }
  return {
    get,
    fitted: (name: string, columns: number, rows: number): Fitted | null => {
      const key = `${name} ${columns}x${rows}`
      if (key === fitFor) return fit
      const pic = get(name)
      fit = pic ? fitPicture(pic, columns, rows) : null
      fitFor = key
      return fit
    },
    image: (frame: Frame, name: string): Image | null => {
      if (name === imgFor) return img
      const pic = get(name)
      if (img) freeImage(frame, img)
      img = null
      imgFor = name
      if (!pic) return null
      const rgba = new Uint8Array(pic.w * pic.h * 4)
      for (let i = 0; i < pic.w * pic.h; i++) {
        rgba[i * 4] = pic.rgb[i * 3]
        rgba[i * 4 + 1] = pic.rgb[i * 3 + 1]
        rgba[i * 4 + 2] = pic.rgb[i * 3 + 2]
        rgba[i * 4 + 3] = 255
      }
      img = createImage(rgba, pic.w, pic.h)
      return img
    },
  }
}

export interface CardView {
  card: Card
  /** Its key, 1 to 9, or "" past that. */
  key: string
  /** Where it is now; `rows` is how much of it there is so far. */
  at: Rect
  /** The rows it has once it's open: what its inside is laid out for. */
  full: number
  /** 0 closed, 1 open. */
  open: number
  /** Whether it stopped moving. */
  still: boolean
  lit: boolean
  /** Rows its list is scrolled down. */
  scroll: number
  span: Span
}

/** Draws one card. Everything stays inside its own rect and the wallet's. */
export function drawCard(frame: Frame, v: CardView, wallet: Rect, pics: Pictures): void {
  const { at, card } = v
  const clip = overlap(at, wallet)
  if (clip.columns < 8 || clip.rows <= 0) return
  const look = lookOf(card.layer)
  const paper = v.lit ? mix(look.paper, 0xffffff, 0.06) : look.paper
  const border = mix(look.soft, look.ink, v.lit || v.open > 0.5 ? 0.7 : 0.15)
  flood(frame, at, paper, clip)
  const edge: StyleInput = { fg: inkOf(border), bg: inkOf(paper) }
  const W = at.columns
  text(frame, at.x, at.y, `╭${"─".repeat(W - 2)}╮`, edge, clip)
  for (let y = 1; y < at.rows - 1; y++) {
    text(frame, at.x, at.y + y, "│", edge, clip)
    text(frame, at.x + W - 1, at.y + y, "│", edge, clip)
  }
  if (at.rows > 1) text(frame, at.x, at.y + at.rows - 1, `╰${"─".repeat(W - 2)}╯`, edge, clip)

  // Its edge says what it is even when nothing else of it shows.
  const bg = inkOf(paper)
  let x = at.x + 2
  if (v.key) x = text(frame, x, at.y, ` ${v.key} `, { fg: inkOf(paper), bg: inkOf(look.ink), bold: true }, clip)
  x = drawIcon(frame, text(frame, x, at.y, " ", { bg }, clip), at.y, iconOf(card.traces[0]), look.ink, paper, clip)
  x = text(frame, x, at.y, ` ${look.name} `, { fg: inkOf(look.ink), bg, bold: true }, clip)
  const figure = ` ${card.figure} `
  const right = at.x + W - 2 - widthOf(figure)
  const name = truncate(card.title, Math.max(0, right - x - 2))
  if (name && name.toLowerCase() !== look.name.toLowerCase()) text(frame, x, at.y, `${name} `, { fg: inkOf(GREY), bg }, clip)
  if (right > x) text(frame, right, at.y, figure, { fg: inkOf(WHITE), bg, bold: true }, clip)

  const body: Rect = { x: at.x + 3, y: at.y + 2, columns: W - 6, rows: v.full - 3 }
  const inner = overlap({ x: at.x + 1, y: at.y + 1, columns: W - 2, rows: at.rows - 2 }, wallet)
  if (inner.rows <= 0 || body.columns < 12) return
  const p: Paper = { frame, r: body, clip: inner, paper, look }
  if (v.open < 0.25) {
    closedFace(p, card, v.span)
    return
  }
  if (card.layer === "music") musicFace(p, card, v)
  else if (card.layer === "workout") workoutFace(p, card.traces[0], v.span)
  else if (card.layer === "health") healthFace(p, card.traces[0], v.span)
  else if (card.layer === "sleep") sleepFace(p, card.traces[0], v.span)
  else if (card.layer === "photo") photoFace(p, card.traces[0], v, pics)
  else computerFace(p, card, v.scroll)
}

/** What a face draws on. */
interface Paper {
  frame: Frame
  r: Rect
  clip: Rect
  paper: number
  look: Look
}
function put(p: Paper, x: number, y: number, words: string, fg: number, bold = false): number {
  return text(p.frame, x, y, words, { fg: inkOf(fg), bg: inkOf(p.paper), bold }, p.clip)
}
function putRight(p: Paper, right: number, y: number, words: string, fg: number, bold = false): void {
  put(p, right - widthOf(words), y, words, fg, bold)
}
/** Label left, value right, dots between them so the eye keeps its row. */
function statRow(p: Paper, y: number, label: string, value: string): void {
  const right = p.r.x + p.r.columns
  const end = put(p, p.r.x, y, truncate(label, Math.floor(p.r.columns / 2)), GREY)
  const from = right - widthOf(value)
  put(p, end + 1, y, "·".repeat(Math.max(0, from - end - 2)), mix(p.paper, p.look.ink, 0.28))
  put(p, from, y, value, WHITE, true)
}
/** The two times under a chart. */
function axis(p: Paper, y: number, from: number, to: number): void {
  put(p, p.r.x, y, clock(from), DIM)
  putRight(p, p.r.x + p.r.columns, y, clock(to), DIM)
}
/** "12:08-12:20 · River loop". */
function whenLine(t: Trace, span: Span): string {
  // Put on the block by hand: it has the block's time, wherever that moved.
  if (t.block) return clock(span.from)
  const a = clock(minutesOn(span.day, t.start))
  const b = clock(minutesOn(span.day, t.end))
  return [a === b ? a : `${a}-${b}`, t.detail].filter(Boolean).join("  ")
}

/** Under a closed card's edge: when it was, and a strip of its color. */
function closedFace(p: Paper, c: Card, span: Span): void {
  const y = p.clip.y
  const t = c.traces[0]
  const songs = c.layer === "music" ? songsOf(c.traces, span.day) : []
  const words = songs.length ? `${clock(songs[0].from)}  ${songs.map((s) => s.title).join(", ")}` : whenLine(t, span)
  put(p, p.r.x - 1, y, truncate(words, p.r.columns), DIM)
  const s = makeSheet(p.clip.columns, Math.max(1, p.clip.rows - 1))
  for (let sy = 0; sy < s.h; sy++)
    for (let sx = 0; sx < s.w; sx++) if (0.42 * (sx / s.w) * (1 - sy / Math.max(8, s.h * 1.2)) > bayer(sx, sy)) mark(s, sx, sy, p.look.soft, 0)
  drawSheet(p.frame, p.clip.x, y + 1, s, p.paper, p.clip)
}

/** A song's beat at a moment, 0 to 1: made up from its name, always the same for the same song. */
function beat(name: string, k: number): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  h = Math.imul(h ^ k, 2654435761)
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  const noise = ((h ^ (h >>> 13)) >>> 0) / 4294967295
  return clamp(0.34 + 0.24 * Math.sin(k * 0.5 + name.length) + 0.62 * (noise - 0.3), 0.14, 1)
}
function musicFace(p: Paper, c: Card, v: CardView): void {
  const { r } = p
  const songs = songsOf(c.traces, v.span.day)
  const x1 = put(p, r.x, r.y, songs.length === 1 ? "1 song" : `${songs.length} songs`, WHITE, true)
  put(p, x1 + 2, r.y, `${lengthOf(listened(songs, v.span))} listened`, GREY)
  // Where in the block each played, as bars that rise while it does.
  const tall = r.rows >= 14 ? 5 : 3
  const s = makeSheet(r.columns, tall)
  const minutes = Math.max(1, v.span.to - v.span.from)
  for (let col = 0; col < s.columns; col++) {
    const at = v.span.from + ((col + 0.5) / s.columns) * minutes
    const k = songs.findIndex((o) => at >= o.from && at < o.to)
    if (k < 0) {
      mark(s, col * 2, s.h - 1, p.look.soft, 0)
      continue
    }
    const top = Math.max(2, Math.round(beat(songs[k].title, col) * s.h))
    for (let d = 0; d < top; d++) {
      const f = d / s.h
      const ink = mix(p.look.soft, k % 2 ? 0xc9ceff : 0xffb3df, 0.25 + f)
      mark(s, col * 2, s.h - 1 - d, ink, d)
    }
  }
  drawSheet(p.frame, r.x, r.y + 2, s, p.paper, p.clip)
  axis(p, r.y + 2 + tall, v.span.from, v.span.to)
  // The songs, each with its time and artist.
  const y0 = r.y + tall + 4
  const room = r.y + r.rows - y0
  const each = room >= songs.length * 3 - 1 ? 3 : room >= songs.length * 2 ? 2 : 1
  const fit = Math.max(1, Math.floor((room + (each === 3 ? 1 : 0)) / each))
  const from = clamp(v.scroll, 0, Math.max(0, songs.length - fit))
  for (let i = 0; i < fit && from + i < songs.length; i++) {
    const o = songs[from + i]
    const y = y0 + i * each
    if (i === fit - 1 && from + fit < songs.length) {
      put(p, r.x + 7, y, `${songs.length - from - i} more`, DIM)
      break
    }
    const long = Math.round((o.to - o.from) * 60)
    const len = `${Math.floor(long / 60)}:${pad2(long % 60)}`
    put(p, r.x, y, clock(Math.floor(o.from)), p.look.ink)
    const most = r.columns - 8 - len.length - 1
    const end = put(p, r.x + 7, y, truncate(o.title, most), WHITE, true)
    if (each > 1) put(p, r.x + 7, y + 1, truncate(o.artist, r.columns - 7), GREY)
    else if (o.artist && most - (end - r.x - 7) > 6) put(p, end + 2, y, truncate(o.artist, most - (end - r.x - 7) - 2), GREY)
    putRight(p, r.x + r.columns, y, len, DIM)
  }
}

/** A line over a dithered area, filling `rows` rows from `y`. `inks` go from the bottom of the chart to its top. */
function chart(p: Paper, y: number, rows: number, values: number[], inks: number[], from = 0, to = 1): void {
  if (values.length < 2 || rows < 1) return
  const s: Sheet = makeSheet(p.r.columns, rows)
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const room = Math.max(6, hi - lo)
  const mid = (hi + lo) / 2
  const yOf = (v: number): number => (s.h - 1) * (0.94 - 0.86 * ((v - mid) / room + 0.5))
  const x0 = Math.round(from * (s.w - 1))
  const x1 = Math.max(x0 + 1, Math.round(to * (s.w - 1)))
  const inkAt = (dy: number): number => inks[clamp(Math.floor((1 - dy / s.h) * inks.length), 0, inks.length - 1)]
  let before = -1
  for (let x = x0; x <= x1; x++) {
    const at = ((x - x0) / (x1 - x0)) * (values.length - 1)
    const k = Math.min(values.length - 2, Math.floor(at))
    const top = yOf(values[k] + (values[k + 1] - values[k]) * (at - k))
    for (let dy = Math.ceil(top) + 2; dy < s.h; dy++) if (0.6 * (1 - (dy - top) / (s.h * 0.95)) > bayer(x, dy)) mark(s, x, dy, mix(p.paper, inkAt(dy), 0.62), 1)
    line(s, x, before < 0 ? top : before, x, top, inkAt(top), 5)
    mark(s, x, top + 1, inkAt(top), 5)
    before = top
  }
  drawSheet(p.frame, p.r.x, y, s, p.paper, p.clip)
}
const HEAT = [0x8f1f3a, 0xd23a52, 0xff4d5e, 0xff8a95, 0xffc2c8]

/** How many of these fit side by side as big figures. */
function figuresFit(columns: number, stats: Stat[]): number {
  let x = 0
  let n = 0
  for (const s of stats) {
    const m = /^([\d:.-]+)\s*(.*)$/.exec(s.value)
    if (!m) break
    const wide = Math.max(bigWidth(m[1]), widthOf(s.label) + (m[2] ? widthOf(m[2]) + 1 : 0))
    if (x + wide > columns) break
    x += wide + 4
    n++
  }
  return n
}
/** Big figures side by side, each with what it is and its unit under it. Give it only what figuresFit counted. */
function figures(p: Paper, y: number, stats: Stat[]): void {
  let x = p.r.x
  for (const s of stats) {
    const m = /^([\d:.-]+)\s*(.*)$/.exec(s.value)
    if (!m) return
    const wide = Math.max(bigWidth(m[1]), widthOf(s.label) + (m[2] ? widthOf(m[2]) + 1 : 0))
    big(p.frame, x, y, m[1], WHITE, p.paper, p.clip)
    const end = put(p, x, y + 3, s.label, p.look.ink)
    if (m[2]) put(p, end + 1, y + 3, m[2], GREY)
    x += wide + 4
  }
}

function workoutFace(p: Paper, t: Trace, span: Span): void {
  const { r } = p
  put(p, r.x, r.y, truncate(t.title, r.columns), WHITE, true)
  put(p, r.x, r.y + 1, truncate(whenLine(t, span), r.columns), GREY)
  const best = [statOf(t, "distance"), statOf(t, "time", "duration"), statOf(t, "pace", "speed"), statOf(t, "energy", "calories")].filter((s): s is Stat => s !== undefined).slice(0, 3)
  const whole: Span = { day: span.day, from: minutesOn(span.day, t.start), to: minutesOn(span.day, t.end) }
  const beats = readingOf(t, whole, 80)
  const first = best.slice(0, figuresFit(r.columns, best))
  const others = t.stats.filter((s) => !first.includes(s))
  // The figures keep their rows; the route takes most of what's left, then the chart, then the other stats.
  const spare = r.rows - 3 - 5
  const routed = t.path.length >= 4 && spare >= 6
  const charted = !beats ? 0 : routed ? (spare >= 19 ? 5 : spare >= 14 ? 3 : 0) : Math.min(10, spare - 3 - Math.min(others.length, Math.max(0, spare - 6)))
  const chartRows = charted >= 2 ? charted : 0
  const chartAll = chartRows ? chartRows + 3 : 0
  // The pace always shows, big or not.
  const least = spare >= 7 ? best.length - first.length : 0
  const statRows = Math.min(others.length, Math.max(least, spare - chartAll - (routed ? 7 : 0)))
  let y = r.y + 3
  if (routed) {
    const rows = Math.max(3, spare - chartAll - (statRows ? statRows + 1 : 0))
    route(p, y, rows, t)
    y += rows + 1
  }
  figures(p, y, first)
  y += 5
  if (beats && chartRows) {
    const end = put(p, r.x, y, seriesTitle(t) || "Heart rate", GREY)
    putRight(p, r.x + r.columns, y, `${beats.low}-${beats.high} ${unitOf(t)}`.trim(), WHITE, true)
    if (end > r.x) chart(p, y + 1, chartRows, beats.values, HEAT)
    axis(p, y + 1 + chartRows, whole.from, whole.to)
    y += chartRows + 3
  }
  for (const s of others) {
    if (y >= r.y + r.rows) break
    statRow(p, y, s.label, s.value)
    y++
  }
}
/** A route, its shape kept, warmer where the heart beat faster. A ring where it starts, a disc where it ends. */
function route(p: Paper, y: number, rows: number, t: Trace): void {
  const s = makeSheet(p.r.columns, rows)
  // The map it's drawn on: a faint grid.
  for (let gy = 2; gy < s.h; gy += 6) for (let gx = 2; gx < s.w; gx += 6) mark(s, gx, gy, mix(p.paper, p.look.ink, 0.2), 0)
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (let i = 0; i + 1 < t.path.length; i += 2) {
    x0 = Math.min(x0, t.path[i])
    x1 = Math.max(x1, t.path[i])
    y0 = Math.min(y0, t.path[i + 1])
    y1 = Math.max(y1, t.path[i + 1])
  }
  const scale = Math.min((s.w - 10) / Math.max(0.001, x1 - x0), (s.h - 6) / Math.max(0.001, y1 - y0))
  const px = (i: number): number => s.w / 2 + (t.path[i * 2] - (x0 + x1) / 2) * scale
  const py = (i: number): number => s.h / 2 + (t.path[i * 2 + 1] - (y0 + y1) / 2) * scale
  const n = Math.floor(t.path.length / 2)
  const lo = t.series.length ? Math.min(...t.series) : 0
  const hi = t.series.length ? Math.max(...t.series) : 1
  // Clear a way through the grid first, then draw it two dots wide.
  for (let i = 0; i + 1 < n; i++)
    for (const o of [-2, -1, 2, 3]) {
      line(s, px(i) + o, py(i), px(i + 1) + o, py(i + 1), -1, 0)
      line(s, px(i), py(i) + o, px(i + 1), py(i + 1) + o, -1, 0)
    }
  for (let i = 0; i + 1 < n; i++) {
    const v = t.series.length ? ((t.series[Math.floor((i / n) * t.series.length)] - lo) / Math.max(1, hi - lo)) ** 1.5 : 0.6
    const ink = HEAT[clamp(Math.floor(v * HEAT.length), 1, HEAT.length - 1)]
    line(s, px(i), py(i), px(i + 1), py(i + 1), ink, 2)
    line(s, px(i) + 1, py(i), px(i + 1) + 1, py(i + 1), ink, 2)
  }
  drawSheet(p.frame, p.r.x, y, s, p.paper, p.clip)
  const cellX = (i: number): number => p.r.x + Math.floor(px(i) / 2)
  const cellY = (i: number): number => y + Math.floor(py(i) / 4)
  const loop = Math.abs(cellX(0) - cellX(n - 1)) + Math.abs(cellY(0) - cellY(n - 1)) <= 2
  put(p, cellX(0), cellY(0), "◉", WHITE, true)
  if (!loop) put(p, cellX(n - 1), cellY(n - 1), "●", WHITE, true)
  // The names go beside their marks, on the side where the route isn't; with no room, the mark is enough.
  const free = (x: number, row: number, n: number): boolean => {
    if (x < p.r.x || x + n > p.r.x + p.r.columns) return false
    for (let dx = (x - p.r.x) * 2; dx < (x - p.r.x + n) * 2; dx++) for (let dy = (row - y) * 4; dy < (row - y) * 4 + 4; dy++) if (s.rank[dy * s.w + dx] === 2 && s.ink[dy * s.w + dx] >= 0) return false
    return true
  }
  const label = (i: number, words: string): void => {
    const right = cellX(i) + 2
    const left = cellX(i) - 1 - words.length
    if (free(right, cellY(i), words.length)) put(p, right, cellY(i), words, GREY)
    else if (free(left, cellY(i), words.length)) put(p, left, cellY(i), words, GREY)
  }
  label(0, loop ? "start, finish" : "start")
  if (!loop) label(n - 1, "finish")
}

function healthFace(p: Paper, t: Trace, span: Span): void {
  const { r } = p
  const got = readingOf(t, span, Math.max(20, r.columns))
  put(p, r.x, r.y, truncate(t.title, r.columns), WHITE, true)
  put(p, r.x, r.y + 1, truncate(`${clock(span.from)}-${clock(span.to)}  ${t.detail}`, r.columns), GREY)
  let y = r.y + 3
  if (got) {
    const end = big(p.frame, r.x, y, `${got.mean}`, WHITE, p.paper, p.clip)
    put(p, end + 1, y + 2, unitOf(t), GREY)
    put(p, r.x, y + 3, "average in this block", p.look.ink)
    const right = r.x + r.columns
    putRight(p, right, y, `high ${got.high}`, HEAT[3], true)
    putRight(p, right, y + 2, `low ${got.low}`, GREY, true)
    y += 5
    const rows = clamp(r.rows - (y - r.y) - 2 - t.stats.length, 2, 12)
    const all = Math.max(1, span.to - span.from)
    chart(p, y, rows, got.values, HEAT, (got.from - span.from) / all, (got.to - span.from) / all)
    axis(p, y + rows, span.from, span.to)
    y += rows + 2
  } else {
    put(p, r.x, y, "No readings while this ran.", GREY)
    y += 2
  }
  for (const s of t.stats) {
    if (y >= r.y + r.rows) break
    statRow(p, y, s.label, s.value)
    y++
  }
}

const STAGES = ["Awake", "REM", "Light", "Deep"]
const STAGE_INK = [0xff9aa4, 0xc9ceff, 0x7681ea, 0x4750b0]
function sleepFace(p: Paper, t: Trace, span: Span): void {
  const { r, clip } = p
  // The night: dusk at the top going dark, with a few stars that stay put.
  const sky = Math.min(11, Math.max(5, r.rows - 12))
  const s = makeSheet(r.columns + 4, sky)
  const inks = [0x23276a, 0x343a8c, 0x4750b0, 0x7681ea]
  for (let y = 0; y < s.h; y++)
    for (let x = 0; x < s.w; x++) {
      const v = 0.92 * (1 - smooth(-0.15, 0.95, y / s.h + 0.1 * Math.sin(x / 17) - (0.14 * x) / s.w))
      if (v > bayer(x, y)) mark(s, x, y, inks[clamp(Math.floor(v * inks.length), 0, inks.length - 1)], 1)
    }
  drawSheet(p.frame, r.x - 2, r.y - 1, s, p.paper, clip)
  for (let i = 0; i < 11; i++) {
    const x = r.x + ((i * i * 13 + i * 29 + 21) % Math.max(1, r.columns))
    const y = r.y + 2 + ((i * 7 + i * i * 3) % Math.max(1, sky - 3))
    put(p, x, y, i % 4 === 0 ? "✦" : "·", i % 3 ? 0xc9ceff : 0xffffff)
  }
  const asleep = statOf(t, "asleep")
  const long = asleep ? asleep.value : lengthOf(msOf(t.start, t.end))
  const m = /^(\d+)h\s*(\d+)m$/.exec(long)
  const y0 = r.y + sky - 5
  if (m) {
    // Blank behind the figure, so the night doesn't run through it.
    const wide = bigWidth(m[1]) + bigWidth(m[2]) + 6
    flood(p.frame, { x: r.x - 1, y: y0, columns: wide + 2, rows: 4 }, p.paper, clip)
    const a = big(p.frame, r.x, y0, m[1], WHITE, p.paper, clip)
    put(p, a + 1, y0 + 2, "h", GREY)
    const b = big(p.frame, a + 4, y0, m[2], WHITE, p.paper, clip)
    put(p, b + 1, y0 + 2, "m", GREY)
  } else put(p, r.x, y0 + 2, long, WHITE, true)
  const from = exactly(span.day, t.start)
  const to = exactly(span.day, t.end)
  put(p, r.x, y0 + 3, `asleep  ${clock(from)}-${clock(to)} `, p.look.ink)
  let y = r.y + sky
  const left = r.y + r.rows - y
  // The stages, one row each: how deep the night went.
  if (t.bands.length && left >= 6) {
    const labels = 7
    const w = r.columns - labels
    const each = left >= 9 + t.stats.length ? 2 : 1
    const c = makeSheet(w, STAGES.length * each)
    const xOf = (iso: string): number => clamp(((exactly(span.day, iso) - from) / Math.max(1, to - from)) * (c.w - 1), 0, c.w - 1)
    STAGES.forEach((name, i) => {
      put(p, r.x, y + i * each, name, STAGE_INK[i] === 0x4750b0 ? 0x7681ea : STAGE_INK[i])
      for (let gx = 0; gx < c.w; gx += 4) mark(c, gx, i * each * 4 + 2, 0x2c3070, 0)
    })
    let last = -1
    for (const b of t.bands) {
      const i = STAGES.findIndex((n) => n.toLowerCase() === b.name.toLowerCase())
      if (i < 0) continue
      const a = Math.round(xOf(b.start))
      const z = Math.max(a + 1, Math.round(xOf(b.end)) - 1)
      const mid = i * each * 4 + 1
      if (last >= 0) line(c, a, Math.min(last, mid) + 1, a, Math.max(last, mid) + 1, 0x4a4f96, 1)
      for (let x = a; x <= z; x++) for (let k = 0; k < 3; k++) mark(c, x, mid + k, STAGE_INK[i], 4)
      last = mid
    }
    drawSheet(p.frame, r.x + labels, y, c, p.paper, clip)
    y += STAGES.length * each
    put(p, r.x + labels, y, clock(from), DIM)
    putRight(p, r.x + r.columns, y, clock(to), DIM)
    y += 2
  }
  for (const st of t.stats) {
    if (st === asleep) continue
    if (y >= r.y + r.rows) break
    statRow(p, y, st.label, st.value)
    y++
  }
}

function photoFace(p: Paper, t: Trace, v: CardView, pics: Pictures): void {
  const { r } = p
  const rows = Math.max(1, r.rows - 3)
  const f = pics.fitted(t.photo, r.columns, rows)
  const under = r.y + (f ? f.rows : 1)
  if (!f) put(p, r.x, r.y, truncate(t.photo ? `Can't show ${t.photo}: it's missing, or not a picture this can read.` : "No picture with this one.", r.columns), GREY)
  else {
    const at: Rect = { x: r.x + Math.floor((r.columns - f.columns) / 2), y: r.y, columns: f.columns, rows: f.rows }
    // A terminal that shows real pictures gets one once the card is still: it can't be clipped on the way.
    const whole = v.still && overlap(at, p.clip).rows === at.rows
    const img = whole && p.frame.graphics ? pics.image(p.frame, t.photo) : null
    if (img) drawImage(p.frame, at, img)
    else drawFitted(p.frame, at.x, at.y, f, p.clip)
  }
  put(p, r.x, under + 1, truncate(t.title, r.columns), WHITE, true)
  put(p, r.x, under + 2, truncate(whenLine(t, v.span), r.columns), GREY)
}

function computerFace(p: Paper, c: Card, scroll: number): void {
  const { r } = p
  const all = totals(c.traces)
  const most = Math.max(1, all[0]?.ms ?? 1)
  put(p, r.x, r.y, truncate(c.title, r.columns), WHITE, true)
  put(p, r.x, r.y + 1, `${lengthOf(all.reduce((n, a) => n + a.ms, 0))} at the computer`, GREY)
  const fit = Math.max(1, Math.floor((r.rows - 3) / 2))
  const from = clamp(scroll, 0, Math.max(0, all.length - fit))
  for (let i = 0; i < fit && from + i < all.length; i++) {
    const y = r.y + 3 + i * 2
    if (i === fit - 1 && from + fit < all.length) {
      put(p, r.x, y, `${all.length - from - i} more`, DIM)
      break
    }
    const a = all[from + i]
    statRow(p, y, a.name, lengthOf(a.ms))
    const s = makeSheet(r.columns, 1)
    for (let x = 0; x < (s.w * a.ms) / most; x++) for (let d = 0; d < 2; d++) if (0.9 - (0.5 * x) / s.w > bayer(x, d)) mark(s, x, d, p.look.ink, 0)
    drawSheet(p.frame, r.x, y + 1, s, p.paper, p.clip)
  }
}
