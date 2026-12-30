// The planes of one block, floating over each other: the time kept for it at the bottom, the event
// on that, and a strip for each step of its task on top. Depth is time: far is earlier. Only draws;
// stack.ts owns the motion and what the planes do.
import { type Color, type Frame, type Rect, text, truncate, widthOf } from "tui"
import { cameraAt, type Camera, clamp, drawPlane, drawSheet, inkOf, inside, makeSheet, mark, mix, type Plane, project, shade, type Skin, unproject } from "./stack-dots.ts"
import type { Kind } from "./model.ts"
import { bayer } from "./pixels.ts"
import { LAV, TXT } from "./theme.ts"

export interface StripSpec {
  text: string
  done: boolean
  /** The one x ticks. */
  on: boolean
  /** How far it has risen: 0 lies on the event, 1 floats in place, a little over 1 when pointed at. */
  lift: number
}
/** Another block at the same time. */
export interface LayerSpec {
  id: string
  title: string
  times: string
  kind: Kind
  from: number
  to: number
  /** How many planes it is above; and how far it's lifted when pointed at, 0 to 1. */
  floor: number
  lift: number
}
export interface SceneSpec {
  /** What the bottom plane says, and its times. */
  kept: string
  keptStart: string
  keptEnd: string
  title: string
  times: string
  /** Where the event starts and ends in the time kept for it, 0 to 1. */
  from: number
  to: number
  strips: StripSpec[]
  /** What else is planned then, each its own plane under the event. */
  under: LayerSpec[]
  /** How many planes the event is above: moves while another comes to the top. */
  floor: number
  /** Steps there's no room for: "2 more". */
  more: string
  kind: Kind
  /** Added to the resting angles, in radians. */
  turn: number
  tilt: number
  /** How far the event has risen, like a strip's. */
  lift: number
  /** How far the bottom plane has, only when pointed at: 0 or a little over. */
  keptLift: number
  /** How far along the day the planes still have to slide into place: a part of their depth. */
  slide: number
}
/** Where a plane was drawn, for the mouse and for pointing. */
export interface PlaneSpot {
  /** "kept", "event", another block's id ("b3"), or a strip's place among those drawn: "0". */
  id: string
  plane: Plane
  /** The cells around it. */
  box: Rect
}
export interface SceneSpots {
  camera: Camera
  /** The cell its dots start at. */
  x: number
  y: number
  /** Top one first. */
  planes: PlaneSpot[]
  /** The other blocks whose names had no free place on their planes. */
  unnamed: string[]
}

/** One plane to draw: what it looks like, what shades it, and how lit its face is at a point, 0 to 1. */
interface Solid {
  plane: Plane
  skin: Skin
  over: Plane[]
  value: (x: number, y: number) => number
  /** A grid of dots lying on it, so its tilt shows. */
  grid: boolean
}
/** Each kind's own colors, dark to light: red for levers, blue for habits, white for life. */
const PAPER: Record<Kind, number[]> = {
  lever: [0x4a1626, 0x8f1f3a, 0xe0475e, 0xff8a95],
  habit: [0x23265c, 0x343a8c, 0x5560cc, 0x9aa5ff],
  open: [0x3c3c48, 0x747484, 0xb4b4c4, 0xf4f4fa],
  buffer: [0x24233f, 0x2a2945, 0x3a3860, 0x4d4b78],
}
const TURN = -0.2
const TILT = 0.72
/** How far each plane floats over the one under it, in parts of the event's own height. */
const FLOOR = 0.85
/** How many strips fit over an event this tall, up to five. */
export const stripsFor = (rows: number): number => clamp(Math.floor((rows - 9) / 3.6), 1, 5)

/** The plane under a cell, or "" for none. */
export function planeAt(s: SceneSpots, x: number, y: number): string {
  for (const p of s.planes) {
    const at = unproject(s.camera, (x - s.x) * 2 + 1, (y - s.y) * 4 + 2, p.plane.z)
    if (inside(p.plane, at.x, at.y) >= 0) return p.id
  }
  return ""
}

/** Draws the planes and the words on them. */
export function drawScene(frame: Frame, r: Rect, spec: SceneSpec): SceneSpots {
  const w = r.columns * 2
  const h = r.rows * 4
  // The planes fill the space at the resting angles, with room above for what floats.
  const others = spec.under.length
  const rise = clamp(h * (others ? 0.13 : 0.17), 8, 26)
  const step = clamp(h * 0.022, 1.2, 3.2)
  const n = spec.strips.length
  const high = rise * (1 + others * FLOOR) + (n ? rise * 0.75 + step * (n - 1) : 0)
  const deep = Math.sin(TILT)
  const tall = Math.cos(TILT)
  const cos = Math.cos(TURN)
  const sin = -Math.sin(TURN)
  const roomW = w * 0.93
  const roomH = h * 0.95 - high * tall * 0.8
  const D = Math.max(20, (roomH - (roomW * sin * deep) / cos) / (cos * deep - (sin * sin * deep) / cos))
  const W = Math.max(30, (roomW - D * sin) / cos)
  const camera = cameraAt(w / 2, h / 2 + (high * tall) / 2.4, TURN + spec.turn, TILT + spec.tilt, 7 * Math.max(W, D))
  const drift = spec.slide * D

  const kept: Plane = { x0: -W / 2, y0: -D / 2 + drift, x1: W / 2, y1: D / 2 + drift, z: spec.keptLift * 6, radius: 7 }
  /** A block's plane: its place in that time, never too thin to write on, and a little to the right of the ones under it. */
  const pad = D * 0.09
  const room = D - pad * 2
  const placed = (from: number, to: number, least: number, floor: number, lift: number): Plane => {
    const real = clamp(to - from, 0.01, 1)
    const size = Math.max(real, least)
    const start = real >= 1 ? 0 : (from / (1 - real)) * (1 - size)
    const y0 = kept.y0 + pad + room * start
    const wide = others ? Math.min(0.3, 0.15 * others) : 0
    const aside = others ? wide * (floor / others) : 0.09
    return { x0: -W / 2 + W * (0.04 + aside), y0, x1: W / 2 - W * (others ? 0.03 + wide - aside : 0.07), y1: y0 + room * size, z: kept.z + rise * (1 + FLOOR * floor) * lift, radius: 6 }
  }
  const event = placed(spec.from, spec.to, others ? 0.5 : n ? 0.76 : 0.6, spec.floor, spec.lift)
  const under = spec.under.map((u): Plane => placed(u.from, u.to, 0.4, u.floor, Math.min(1, spec.lift) + 0.2 * u.lift))

  // Strips are three rows apart on screen, whatever the tilt squeezes. The furthest floats highest, like stairs.
  const tallest = clamp(h / 14, 9.5, 14)
  const thick = tallest / deep
  const pitch = (tallest + 4.5 - step * tall) / deep
  // Too many for the event leave its name alone and float past its far edge instead.
  const first = event.y0 + Math.min(6 / deep, event.y1 - event.y0 - 14 / deep - n * pitch)
  const strips: Plane[] = []
  for (let i = 0; i < n; i++) {
    const y0 = first + i * pitch
    const up = spec.strips[i].lift
    strips.push({ x0: event.x0 + W * 0.06, y0, x1: event.x1 + W * 0.035, y1: y0 + thick, z: event.z + 0.6 + (rise * 0.6 + step * (n - 1 - i)) * up, radius: 3 })
  }

  // ---------- what's painted, bottom first ----------
  const solids: Solid[] = []
  const order = spec.under.map((_u, i): number => i).sort((a, b) => spec.under[a].floor - spec.under[b].floor)
  /** The planes above a floor: they throw their shadow on it. */
  const above = (floor: number): Plane[] => order.filter((i) => spec.under[i].floor > floor).map((i): Plane => under[i]).concat(spec.floor > floor ? [event] : [])
  const lit = (p: Plane, base: number): ((x: number, y: number) => number) => (x: number, y: number): number => {
    const u = (x - p.x0) / (p.x1 - p.x0)
    const v = (y - p.y0) / (p.y1 - p.y0)
    return base + 0.32 * u * (1 - v * 0.6) + 0.1 * (1 - v)
  }
  // Blocked time: a dark haze with a grid of dots lying on it, so its tilt shows.
  solids.push({ plane: kept, skin: { edge: 0x5d5a80, side: 0x2a2945, face: [0x24233f, 0x2a2945], thick: 2, dim: 0.95, rank: 10 }, over: above(-1), value: (): number => 0.16, grid: true })
  const block = (p: Plane, kind: Kind, floor: number, rank: number, sunk: number): Solid => {
    const c = PAPER[kind].map((v): number => mix(v, 0x14131f, sunk))
    return { plane: p, skin: { edge: mix(c[3], 0xffffff, sunk ? 0 : 0.35), side: c[0], face: [mix(c[0], 0, 0.2), c[1], c[2], c[3]], thick: 3, dim: 0.75, rank }, over: above(floor), value: lit(p, sunk ? 0.24 : 0.34), grid: false }
  }
  let drawn = false
  for (const i of order) {
    const u = spec.under[i]
    if (!drawn && u.floor > spec.floor) {
      solids.push(block(event, spec.kind, spec.floor, 20 + solids.length * 3, 0))
      drawn = true
    }
    solids.push(block(under[i], u.kind, u.floor, 20 + solids.length * 3, 0.3))
  }
  if (!drawn) solids.push(block(event, spec.kind, spec.floor, 20 + solids.length * 3, 0))
  // The steps lie over the event.
  const own = solids.find((s) => s.plane === event)
  if (own) own.over.push(...strips)
  const tone = PAPER[spec.kind]
  spec.strips.forEach((s, i) => {
    const p = strips[i]
    const edge = s.on ? 0xffffff : s.done ? 0x5d5a80 : tone[3]
    const face = s.done ? [0x2a2945, 0x3a3860] : s.on ? [tone[1], mix(tone[1], tone[2], 0.6), tone[2]] : [tone[0], mix(tone[0], tone[1], 0.6), tone[1]]
    solids.push({ plane: p, skin: { edge, side: -1, face, thick: 0, dim: 0, rank: 60 + i * 4 }, over: [], value: (x: number): number => (s.done ? 0.3 : 0.5 + (0.3 * (x - p.x0)) / (p.x1 - p.x0)), grid: false })
  })
  dots(frame, r, camera, kept, solids)

  // Names stay level and in the terminal's own letters: only the planes tilt.
  const cell = (x: number, y: number, z: number): { x: number; y: number } => {
    const p = project(camera, x, y, z)
    return { x: r.x + p.x / 2, y: r.y + p.y / 4 }
  }
  const write = (x: number, y: number, words: string, fg: Color, bold: boolean): void => {
    text(frame, x, y, words, { fg, bold }, r)
  }
  const say = (x: number, y: number, words: string, style: { fg: Color; bold: boolean }, most: number): void => {
    const s = truncate(words, Math.max(0, Math.min(most, r.x + r.columns - x - 1)))
    if (s) write(x - 1, y, ` ${s} `, style.fg, style.bold)
  }
  /** The row a line of `len` cells can start on, near a plane's near left corner, and stay on the plane. */
  const near = (p: Plane, len: number, up: number): { x: number; y: number } => {
    const a = cell(p.x0, p.y1, p.z)
    const b = cell(p.x0 + len * 2 + 8, p.y1, p.z)
    return { x: Math.max(r.x + 1, Math.ceil(a.x) + 2), y: Math.floor(Math.min(a.y, b.y)) - up }
  }

  const spot = (id: string, p: Plane): PlaneSpot => {
    const at = [cell(p.x0, p.y0, p.z), cell(p.x1, p.y0, p.z), cell(p.x0, p.y1, p.z), cell(p.x1, p.y1, p.z)]
    const x = Math.floor(Math.min(...at.map((q) => q.x)))
    const y = Math.floor(Math.min(...at.map((q) => q.y)))
    const right = Math.ceil(Math.max(...at.map((q) => q.x)))
    const bottom = Math.ceil(Math.max(...at.map((q) => q.y)))
    return { id, plane: p, box: { x: Math.max(r.x, x), y: Math.max(r.y, y), columns: Math.min(r.x + r.columns, right) - Math.max(r.x, x), rows: Math.min(r.y + r.rows, bottom) - Math.max(r.y, y) } }
  }
  const spots = strips.map((p, i): PlaneSpot => spot(`${i}`, p))
  spots.push(spot("event", event))
  for (const i of order.slice().reverse()) spots.push(spot(spec.under[i].id, under[i]))
  spots.push(spot("kept", kept))
  const out: SceneSpots = { camera, x: r.x, y: r.y, planes: spots, unnamed: [] }

  /** The widest free stretch of a plane under others, on the row nearest the reader that has room for `want` cells. */
  const freeOn = (id: string, box: Rect, want: number): { x: number; y: number; len: number } => {
    let best = { x: 0, y: 0, len: 0 }
    for (let y = box.y + box.rows - 1; y >= box.y; y--) {
      let from = -1
      for (let x = box.x; x <= box.x + box.columns; x++) {
        const on = x < box.x + box.columns && planeAt(out, x, y) === id
        if (on && from < 0) from = x
        if (!on && from >= 0) {
          if (x - from > best.len) best = { x: from, y, len: x - from }
          from = -1
        }
      }
      if (best.len >= want) break
    }
    return best
  }
  for (const i of order) {
    const u = spec.under[i]
    const at = spots.find((s) => s.id === u.id)
    if (!at || spec.lift < 0.5) continue
    const words = `${u.title}  ${u.times}`
    const free = freeOn(u.id, at.box, widthOf(words) + 5)
    if (free.len < widthOf(u.title) + 4) out.unnamed.push(u.id)
    if (free.len >= 9) write(free.x + 2, free.y, truncate(words, free.len - 4), TXT.primary, false)
  }

  const eventW = Math.floor((event.x1 - event.x0) / 2) - 8
  const keptText = `${spec.kept}  ${spec.keptStart}-${spec.keptEnd}`
  const k = near(kept, Math.min(keptText.length, 34), 1)
  const e = near(event, Math.max(Math.min(widthOf(spec.title), eventW), spec.times.length + spec.more.length), 2)
  // Below the lowest near edge, side and all; when there's no row left for it there, the times by its corners say enough.
  const edgeAt = Math.max(...[event, ...under].map((p): number => cell(p.x0 + 8, p.y1, p.z).y)) + 0.75
  k.y = Math.max(k.y, Math.floor(edgeAt) + 1)
  if (k.y <= cell(kept.x0, kept.y1, kept.z).y) {
    say(k.x, k.y, spec.kept, { fg: TXT.secondary, bold: true }, Math.floor(W / 2) - 6)
    say(k.x + widthOf(spec.kept) + 1, k.y, `${spec.keptStart}-${spec.keptEnd}`, { fg: TXT.faint, bold: false }, Math.floor(W / 2) - 7 - widthOf(spec.kept))
  }
  say(e.x, e.y, spec.title, { fg: "#ffffff", bold: true }, eventW)
  say(e.x, e.y + 1, spec.times + (spec.more ? `   ${spec.more}` : ""), { fg: TXT.primary, bold: false }, eventW)
  spec.strips.forEach((s, i) => {
    const p = strips[i]
    if (s.lift < 0.3) return
    const most = Math.floor((p.x1 - p.x0) / 2) - 8
    const label = truncate(s.text, most - 2)
    const mid = cell(p.x0 + (widthOf(label) + 4), (p.y0 + p.y1) / 2, p.z)
    const x = Math.ceil(cell(p.x0, (p.y0 + p.y1) / 2, p.z).x) + 2
    const y = Math.floor(mid.y)
    write(x - 1, y, s.done ? " ■ " : " □ ", s.on ? "#ffffff" : s.done ? TXT.secondary : inkOf(tone[3]), true)
    write(x + 2, y, `${label} `, s.on ? "#ffffff" : s.done ? TXT.secondary : TXT.primary, s.on)
  })

  // The day runs toward the reader: when this time starts is by the far corner, when it ends by the
  // near one, unless something was turned over them.
  const far = cell(kept.x0, kept.y0, kept.z)
  const close = cell(kept.x0, kept.y1, kept.z)
  const corner = (x: number, y: number, words: string): void => {
    if (x < r.x || planeAt(out, x, y) !== "" || planeAt(out, x + words.length, y) !== "") return
    text(frame, x, y, words, { fg: TXT.faint }, r)
  }
  corner(Math.floor(far.x) - 1, Math.floor(far.y) - 1, spec.keptStart)
  corner(Math.floor(close.x) - 6, Math.floor(close.y) - 1, spec.keptEnd)
  return out
}

/** The planes as dots. */
function dots(frame: Frame, r: Rect, camera: Camera, kept: Plane, solids: Solid[]): void {
  const sheet = makeSheet(r.columns, r.rows)
  const D = kept.y1 - kept.y0
  // The day goes on before and after: the edges of its column, fading out.
  for (const x of [kept.x0, kept.x1])
    for (const side of [-1, 1]) {
      const from = side < 0 ? kept.y0 : kept.y1
      for (let k = 2; k < D * 0.4; k += 1.5) {
        const p = project(camera, x, from + side * k, 0)
        if (1 - k / (D * 0.4) > bayer(Math.floor(p.x), Math.floor(p.y))) mark(sheet, p.x, p.y, 0x3a3860, 0)
      }
    }
  for (const s of solids) {
    drawPlane(sheet, camera, s.plane, s.skin, s.over, s.value)
    if (!s.grid) continue
    for (let gx = kept.x0 + 6; gx < kept.x1 - 3; gx += 6)
      for (let gy = kept.y0 + 7; gy < kept.y1 - 4; gy += 8) {
        if (s.over.some((o) => shade(o, gx, gy, kept.z) > 0.6)) continue
        const p = project(camera, gx, gy, kept.z)
        mark(sheet, p.x, p.y, 0x7f7ba6, 11)
      }
  }
  drawSheet(frame, r.x, r.y, sheet, -1, r)
}
