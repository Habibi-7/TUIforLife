// The tube beside the hours: what was recorded during the selected block, as a wallet standing at
// the block's time, and one at each time something was recorded with nothing planned. Its cards lie close on each other, only their icons showing. 1-9 open one: its
// words run up it, and it grows downwards and pushes the cards under it down, for as long as it's open.
import { createImage, drawImage, type Frame, freeImage, type Image, type Rect, text, updateImage } from "tui"
import { light } from "./cells.ts"
import { CELL, iconMask, iconOf, SIGNS } from "./icons.ts"
import { fitted, lengthOfText, type Line, spell, TALL, upright } from "./letters.ts"
import { hm } from "./model.ts"
import { type Card, songsOf } from "./stack-cards.ts"
import { inkOf, mix } from "./stack-dots.ts"
import { type Layer, minutesOn } from "./traces.ts"

/** Inside the tube, and the tube with the gap on both sides. */
const INNER = 4
export const STRIP = INNER + 2
/** The empty tube. */
const SLOT = 0x1b1a2e
const WHITE = 0xffffff
/** A closed card's rows, and the most that words run up an open one. */
const EDGE = 1.12
const OPEN_ROWS = 13
/** Each kind's light: the cards are this color thinly over the tube, their edges and words brighter. */
const GLOW = new Map<Layer, number>([["music", 0xff5cc0], ["workout", 0x3fe08f], ["health", 0xff5f74], ["sleep", 0x8493ff], ["photo", 0xb9c2ee], ["computer", 0x4cc0ff]])
const glowOf = (l: Layer): number => GLOW.get(l) ?? WHITE

/** What was recorded during the selected block, or during a stretch without one. */
export interface Wallet {
  /** Whose cards these are. */
  key: string
  cards: Card[]
  /** The block's first row in the tube; it can lie outside of it. */
  first: number
  /** The block's day and start, in minutes: a card that began earlier says this. */
  day: string
  from: number
}
/** A card being opened (`t` from 0 to 1) or closed again. */
export interface Opening {
  /** The wallet it's in. */
  key: string
  id: string
  t: number
}
/** A wallet where it stands: its top, and each card's height, in rows. */
export interface Laid {
  y: number
  heights: number[]
}
/** The words on an open card: its name with its figure, and more beside it. */
interface Words {
  full: string
  more: string
}
const cellOf = (frame: Frame): { width: number; height: number } => frame.cellSize ?? CELL
/** Pixels to a step of the letters' grid. */
const unitOf = (width: number): number => width * 0.088

function wordsOf(c: Card, w: Wallet, cell: { width: number; height: number }): Words {
  const unit = unitOf(cell.width)
  const began = minutesOn(w.day, c.traces[0].start)
  const at = ((((c.layer === "sleep" ? began : c.traces[0].block ? w.from : Math.max(w.from, began)) % 1440) + 1440) % 1440)
  const rest = c.layer === "music" && c.title.endsWith(" songs") ? [songsOf(c.traces, w.day).map((s) => s.title).join(", ")] : c.traces[0].stats.map((s) => s.value).filter((v) => v !== c.figure).slice(0, 2)
  const long = OPEN_ROWS * cell.height
  const title = spell(c.title) || c.layer
  return { full: fitted(`${title} · ${spell(c.figure)}`, unit, long), more: fitted(spell([hm(at), ...rest].join(" · ")), unit, long) }
}
/** The heights the cards want, cut to what the tube has: `keep` is the open one. */
function fit(want: number[], rows: number, keep: number): number[] {
  const edge = Math.min(1, rows / want.length)
  const out = want.map(() => edge)
  let left = rows - edge * want.length
  for (const i of [keep, ...want.map((_, k) => k).filter((k) => k !== keep)]) {
    if (i < 0) continue
    const more = want[i] - edge
    if (more <= left) out[i] = want[i]
    else if (i === keep) out[i] = edge + left
    left -= out[i] - edge
  }
  return out
}
/** Where the wallet stands in a tube of `rows` rows: at its block, or as much higher as it needs to fit. */
export function layWallet(w: Wallet, open: Opening[], rows: number, cell: { width: number; height: number } = CELL): Laid {
  const unit = unitOf(cell.width)
  const words = w.cards.map((c) => wordsOf(c, w, cell))
  const shut = words.map(() => EDGE)
  const closed = fit(shut, rows, -1)
  const heights = closed.slice()
  const topFor = (list: number[]): number => Math.max(0, Math.min(w.first, rows - Math.ceil(list.reduce((a, b) => a + b, 0) - 0.001)))
  let y = topFor(closed)
  const was = y
  for (const o of open) {
    const i = w.cards.findIndex((c) => c.id === o.id)
    if (i < 0) continue
    const tall = EDGE + 0.25 + Math.max(lengthOfText(words[i].full, unit), lengthOfText(words[i].more, unit)) / cell.height
    const then = fit(shut.map((h, k) => (k === i ? tall : h)), rows, i)
    then.forEach((h, k) => {
      heights[k] += (h - closed[k]) * o.t
    })
    y += (topFor(then) - was) * o.t
  }
  return { y: Math.max(0, y), heights }
}

/** The rows a wallet covers, whole ones: two pictures can't share a row. */
const rowsOf = (l: Laid): number => Math.ceil(l.heights.reduce((a, b) => a + b, 0) - 0.001)
/**
 * Where each wallet stands, from the top down: at its own time, lower while one above it needs the
 * room, higher when the tube ends. With too little room for all, the last ones without an event go;
 * `own` is the selected block's and stays. Null is one that isn't shown.
 */
export function layAll(wallets: Wallet[], open: Opening[], rows: number, own: string, cell: { width: number; height: number } = CELL): (Laid | null)[] {
  const mine = (w: Wallet): Opening[] => open.filter((o) => o.key === w.key)
  let shown = wallets.map((_w, i): number => i)
  const need = (i: number): number => rowsOf(layWallet(wallets[i], [], rows, cell))
  while (shown.length > 1 && shown.reduce((a, i) => a + need(i), 0) > rows) {
    const goes = shown.filter((i) => wallets[i].key !== own)
    const last = goes[goes.length - 1]
    shown = shown.filter((i) => i !== last)
  }
  const out = wallets.map((): Laid | null => null)
  if (shown.length === 1) {
    out[shown[0]] = layWallet(wallets[shown[0]], mine(wallets[shown[0]]), rows, cell)
    return out
  }
  let y = 0
  for (const i of shown) {
    // An open card has what the others leave it.
    const others = shown.reduce((a, k) => a + (k === i ? 0 : need(k)), 0)
    const l = layWallet(wallets[i], mine(wallets[i]), rows - others, cell)
    const at = Math.max(y, Math.min(wallets[i].first, rows))
    out[i] = { y: at, heights: l.heights }
    y = at + rowsOf(l)
  }
  let end = rows
  for (const i of shown.slice().reverse()) {
    const l = out[i]
    if (!l) continue
    const at = Math.max(0, Math.min(l.y, end - rowsOf(l)))
    out[i] = { y: at, heights: l.heights }
    end = at
  }
  return out
}

/** The wallet as a picture of `rows` rows, starting `off` rows into it: each card over the one behind it, its upper corners round. */
function walletPixels(wallet: Wallet, l: Laid, open: Opening[], cell: { width: number; height: number }, off: number, rows: number): Uint8Array {
  const w = Math.max(1, Math.round(cell.width * INNER))
  const row = Math.max(1, Math.round(cell.height))
  const h = rows * row
  const unit = unitOf(cell.width)
  const out = new Uint8Array(w * h * 4)
  const put = (x: number, y: number, color: number, a: number): void => {
    if (a <= 0 || x < 0 || x >= w || y < 0 || y >= h) return
    const at = (y * w + x) * 4
    const under = out[at + 3] / 255
    const all = a + under * (1 - a)
    for (let k = 0; k < 3; k++) out[at + k] = Math.round((((color >> (16 - 8 * k)) & 255) * a + out[at + k] * under * (1 - a)) / all)
    out[at + 3] = Math.round(all * 255)
  }
  const r = Math.round(w * 0.14)
  let y0 = off * row
  const end = Math.round(y0 + l.heights.reduce((a, b) => a + b, 0) * row) - 1
  wallet.cards.forEach((c, i) => {
    const from = Math.round(y0)
    y0 += l.heights[i] * row
    const last = i === l.heights.length - 1
    // Down behind the next card, which has round corners to look past.
    const foot = Math.min(end, Math.round(y0))
    const to = last ? end : Math.min(end, foot + r)
    const ink = glowOf(c.layer)
    const t = Math.max(0, ...open.filter((o) => o.id === c.id).map((o) => o.t))
    const face = mix(SLOT, ink, FACE + 0.08 * t)
    const rim = mix(SLOT, ink, 0.55 + 0.2 * t)
    const line = Math.max(1, Math.round(row * 0.045))
    for (let y = Math.max(0, from); y < Math.min(h, to); y++)
      for (let x = 0; x < w; x++) {
        const dx = Math.max(r - x - 0.5, x + 0.5 - (w - r), 0)
        const dy = Math.max(r - (y - from) - 0.5, y + 0.5 - (to - r), 0)
        // How far in from the card's edge: the first pixels are its bright rim.
        const deep = dx && dy ? r - Math.hypot(dx, dy) : Math.min(x + 0.5, w - x - 0.5, y - from + 0.5, to - y - 0.5)
        put(x, y, deep < line ? rim : face, dx && dy ? Math.max(0, Math.min(1, deep + 0.5)) : 1)
      }
    const edge = Math.min(row * 1.2, l.heights[i] * row)
    const side = Math.round(Math.min(row * 0.7, edge * 0.8))
    const bright = mix(ink, WHITE, 0.35)
    if (side < 8) return
    const mask = iconMask(iconOf(c.traces[0]), side)
    const ix = Math.round((w - side) / 2)
    const iy = from + Math.round((edge - side) / 2)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) put(ix + x, iy + y, bright, mask[y * side + x] / 255)
    if (t <= 0) return
    const words = wordsOf(c, wallet, cell)
    // Words start at the card's foot and run up to its icon; what's above comes out as the card grows.
    const write = (words: Line, x: number, color: number, a: number): void => {
      const top = foot - Math.round(row * 0.14) - words.h
      for (let y = Math.max(0, Math.ceil(from + row * 1.06) - top); y < words.h; y++)
        for (let k = 0; k < words.w; k++) {
          const on = words.mask[y * words.w + k]
          if (on) put(x + k, top + y, color, (on / 255) * a)
        }
    }
    write(upright(words.full, unit, true), Math.round(w / 2 - (TALL * 1.06 + 1) * unit), mix(ink, WHITE, 0.82), Math.min(1, t * 2))
    write(upright(words.more, unit, false), Math.round(w / 2 + unit * 0.6), mix(ink, WHITE, 0.3), Math.max(0, t * 1.6 - 0.6))
  })
  return out
}
/** How much of its color a card has over the tube. */
const FACE = 0.2

export interface Tube {
  at: Rect
  /** From the top down. None: nothing was recorded, and the tube is empty. */
  wallets: Wallet[]
  /** The key of the selected block's. */
  own: string
  open: Opening[]
  /** Only signs and flat color, for a page that's dimmed. */
  plain: boolean
}
export interface TubeDrawer {
  /** Draws the tube; returns each wallet's cards' places in it, none for one that isn't shown. */
  draw: (frame: Frame, v: Tube) => Rect[][]
}
export function createTube(): TubeDrawer {
  /** Wallets at rest, by what's on them, and the two that can move at once, sent again every frame. */
  const still = new Map<string, Image>()
  const moving: Image[] = []
  function picture(frame: Frame, w: Wallet, l: Laid, open: Opening[], off: number, rows: number, slot: number): Image {
    const full = cellOf(frame)
    const moves = open.some((o) => o.t < 1)
    // Sent every frame while it moves: at half the size, a quarter of the bytes.
    const half = moves && full.width >= 14
    const cell = half ? { width: Math.round(full.width / 2), height: Math.round(full.height / 2) } : full
    const wide = Math.max(1, Math.round(cell.width * INNER))
    const tall = rows * Math.max(1, Math.round(cell.height))
    if (moves) {
      const px = walletPixels(w, l, open, cell, off, rows)
      const had = moving[slot]
      if (had) updateImage(had, px, wide, tall)
      const img = had ?? createImage(px, wide, tall)
      moving[slot] = img
      return img
    }
    const key = `${wide}x${tall} ${open.map((o) => o.id).join()} ${w.cards.map((c, i) => `${c.layer}${iconOf(c.traces[0])}${l.heights[i].toFixed(2)}${Object.values(wordsOf(c, w, cell)).join("|")}`).join(" ")}`
    const had = still.get(key)
    if (had) return had
    if (still.size >= 40) {
      for (const old of still.values()) freeImage(frame, old)
      still.clear()
    }
    const img = createImage(walletPixels(w, l, open, cell, off, rows), wide, tall)
    still.set(key, img)
    return img
  }
  /** Without pictures: each card's color on its rows, and its sign on the first. */
  function flat(frame: Frame, w: Wallet, spots: Rect[]): void {
    spots.forEach((s, i) => {
      const c = w.cards[i]
      const bg = inkOf(mix(SLOT, glowOf(c.layer), FACE))
      for (let k = 0; k < s.rows; k++) text(frame, s.x, s.y + k, " ".repeat(INNER), { bg })
      if (s.rows) text(frame, s.x, s.y, "▔".repeat(INNER), { fg: inkOf(mix(SLOT, glowOf(c.layer), 0.55)), bg })
      if (s.rows) text(frame, s.x + 1, s.y, SIGNS[iconOf(c.traces[0])], { fg: inkOf(glowOf(c.layer)), bg })
    })
  }
  return {
    draw: (frame: Frame, v: Tube): Rect[][] => {
      const at = v.at
      const x = at.x + 1
      for (let i = 0; i < at.rows; i++) {
        text(frame, at.x, at.y + i, " ".repeat(at.columns), 0)
        text(frame, x, at.y + i, " ".repeat(INNER), { bg: inkOf(SLOT) })
        const ends = i === 0 ? ["▗", "▖"] : i === at.rows - 1 ? ["▝", "▘"] : []
        if (ends.length) text(frame, x, at.y + i, ends[0], { fg: inkOf(SLOT) })
        if (ends.length) text(frame, x + INNER - 1, at.y + i, ends[1], { fg: inkOf(SLOT) })
      }
      if (at.rows <= 0) return v.wallets.map((): Rect[] => [])
      const opening = v.open.filter((o) => o.t > 0)
      const laid = layAll(v.wallets, opening, at.rows, v.own, cellOf(frame))
      let slot = 0
      return v.wallets.map((wallet, n): Rect[] => {
        const l = laid[n]
        if (!l || !wallet.cards.length) return []
        const open = opening.filter((o) => o.key === wallet.key && wallet.cards.some((c) => c.id === o.id))
        const spots: Rect[] = []
        let from = l.y
        for (const h of l.heights) {
          const y0 = Math.min(at.rows, Math.round(from))
          from += h
          spots.push({ x, y: at.y + y0, columns: INNER, rows: Math.max(0, Math.min(at.rows, Math.round(from)) - y0) })
        }
        if (v.plain || !frame.graphics) flat(frame, wallet, spots)
        else {
          const y = Math.floor(l.y + 0.001)
          const box: Rect = { x, y: at.y + y, columns: INNER, rows: Math.min(at.rows, Math.ceil(from - 0.001)) - y }
          if (box.rows > 0) {
            drawImage(frame, box, picture(frame, wallet, l, open, l.y - y, box.rows, slot))
            light(frame, box, inkOf(SLOT))
            if (open.some((o) => o.t < 1)) slot++
          }
        }
        return spots
      })
    },
  }
}
