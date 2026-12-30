// The planes of one block, floating over each other: the time kept for it at the bottom, the event
// on that, and a strip for each step of its task on top. Depth is time: far is earlier. Only draws;
// stack.ts owns the motion and what the planes do.
import { type Frame, type Rect, text, truncate, widthOf } from "tui"
import { cameraAt, type Camera, clamp, drawPlane, drawSheet, inside, line, makeSheet, mark, mix, type Plane, project, shade, unproject } from "./stack-dots.ts"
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
  /** Steps there's no room for: "2 more". */
  more: string
  ramp: number[]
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
  /** "kept", "event", or a strip's place among those drawn: "0". */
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
}

const TURN = -0.2
const TILT = 0.72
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

export function drawScene(frame: Frame, r: Rect, spec: SceneSpec): SceneSpots {
  const sheet = makeSheet(r.columns, r.rows)
  const w = sheet.w
  const h = sheet.h
  // The planes fill the space at the resting angles, with room above for what floats.
  const rise = clamp(h * 0.17, 8, 26)
  const step = clamp(h * 0.022, 1.2, 3.2)
  const n = spec.strips.length
  const high = rise + (n ? rise * 0.75 + step * (n - 1) : 0)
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
  // The event keeps its place in that time, but never gets too thin to write on.
  const pad = D * 0.09
  const room = D - pad * 2
  const real = clamp(spec.to - spec.from, 0.01, 1)
  const size = Math.max(real, n ? 0.76 : 0.6)
  const start = real >= 1 ? 0 : (spec.from / (1 - real)) * (1 - size)
  const ey0 = kept.y0 + pad + room * start
  const event: Plane = { x0: -W / 2 + W * 0.13, y0: ey0, x1: W / 2 - W * 0.07, y1: ey0 + room * size, z: kept.z + rise * spec.lift, radius: 6 }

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

  // The day goes on before and after: the edges of its column, fading out.
  for (const x of [kept.x0, kept.x1])
    for (const side of [-1, 1]) {
      const from = side < 0 ? kept.y0 : kept.y1
      for (let k = 2; k < D * 0.4; k += 1.5) {
        const p = project(camera, x, from + side * k, 0)
        if (1 - k / (D * 0.4) > bayer(Math.floor(p.x), Math.floor(p.y))) mark(sheet, p.x, p.y, 0x3a3860, 0)
      }
    }

  const cals = spec.ramp.filter((c) => c >= 0)
  const bright = cals[cals.length - 1] ?? 0x8a94f5
  const dark = cals[0] ?? 0x343a8c
  // Blocked time: a dark haze with a grid of dots lying on it, so its tilt shows.
  drawPlane(sheet, camera, kept, { edge: 0x5d5a80, side: 0x2a2945, face: [0x24233f, 0x2a2945], thick: 2, dim: 0.95, rank: 10 }, [event], () => 0.16)
  for (let gx = kept.x0 + 6; gx < kept.x1 - 3; gx += 6)
    for (let gy = kept.y0 + 7; gy < kept.y1 - 4; gy += 8) {
      if (shade(event, gx, gy, kept.z) > 0.6) continue
      const p = project(camera, gx, gy, kept.z)
      mark(sheet, p.x, p.y, 0x7f7ba6, 11)
    }

  // The event: its calendar's color, lit from the far right, with a line each quarter of it.
  const ew = event.x1 - event.x0
  const eh = event.y1 - event.y0
  drawPlane(sheet, camera, event, { edge: mix(bright, 0xffffff, 0.35), side: dark, face: [mix(dark, 0, 0.35), dark, cals[1] ?? dark, bright], thick: 3, dim: 0.75, rank: 20 }, strips, (x, y) => {
    const u = (x - event.x0) / ew
    const v = (y - event.y0) / eh
    return 0.34 + 0.32 * u * (1 - v * 0.6) + 0.1 * (1 - v)
  })

  spec.strips.forEach((s, i) => {
    const p = strips[i]
    const edge = s.on ? 0xffffff : s.done ? 0x5d5a80 : 0x9aa5ff
    const face = s.done ? [0x2a2945, 0x3a3860] : s.on ? [0x343a8c, 0x4750b0, 0x7681ea] : [0x2c3070, 0x343a8c, 0x4750b0]
    drawPlane(sheet, camera, p, { edge, side: -1, face, thick: 0, dim: 0, rank: 40 + i * 4 }, [], (x) => (s.done ? 0.3 : 0.5 + (0.3 * (x - p.x0)) / (p.x1 - p.x0)))
  })
  drawSheet(frame, r.x, r.y, sheet, -1, r)

  // Names stay level and in the terminal's own letters: only the planes tilt.
  const cell = (x: number, y: number, z: number): { x: number; y: number } => {
    const p = project(camera, x, y, z)
    return { x: r.x + p.x / 2, y: r.y + p.y / 4 }
  }
  const say = (x: number, y: number, words: string, style: { fg: `#${string}`; bold: boolean }, most: number): void => {
    const s = truncate(words, Math.max(0, Math.min(most, r.x + r.columns - x - 1)))
    if (s) text(frame, x - 1, y, ` ${s} `, { fg: style.fg, bold: style.bold }, r)
  }
  /** The row a line of `len` cells can start on, near a plane's near left corner, and stay on the plane. */
  const near = (p: Plane, len: number, up: number): { x: number; y: number } => {
    const a = cell(p.x0, p.y1, p.z)
    const b = cell(p.x0 + len * 2 + 8, p.y1, p.z)
    return { x: Math.max(r.x + 1, Math.ceil(a.x) + 2), y: Math.floor(Math.min(a.y, b.y)) - up }
  }
  const eventW = Math.floor(ew / 2) - 8
  const keptText = `${spec.kept}  ${spec.keptStart}-${spec.keptEnd}`
  const k = near(kept, Math.min(keptText.length, 34), 1)
  const e = near(event, Math.max(Math.min(widthOf(spec.title), eventW), spec.times.length + spec.more.length), 2)
  // Below the event's near edge, side and all; when there's no row left for it there, the times by its corners say enough.
  const edgeAt = cell(event.x0 + 8, event.y1, event.z).y + 0.75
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
    text(frame, x - 1, y, s.done ? " ■ " : " □ ", { fg: s.on ? "#ffffff" : s.done ? TXT.secondary : LAV, bold: true }, r)
    text(frame, x + 2, y, `${label} `, { fg: s.on ? "#ffffff" : s.done ? TXT.secondary : TXT.primary, bold: s.on, strikethrough: false }, r)
  })

  const spot = (id: string, p: Plane): PlaneSpot => {
    const at = [cell(p.x0, p.y0, p.z), cell(p.x1, p.y0, p.z), cell(p.x0, p.y1, p.z), cell(p.x1, p.y1, p.z)]
    const x = Math.floor(Math.min(...at.map((q) => q.x)))
    const y = Math.floor(Math.min(...at.map((q) => q.y)))
    const right = Math.ceil(Math.max(...at.map((q) => q.x)))
    const bottom = Math.ceil(Math.max(...at.map((q) => q.y)))
    return { id, plane: p, box: { x: Math.max(r.x, x), y: Math.max(r.y, y), columns: Math.min(r.x + r.columns, right) - Math.max(r.x, x), rows: Math.min(r.y + r.rows, bottom) - Math.max(r.y, y) } }
  }
  const spots = strips.map((p, i): PlaneSpot => spot(`${i}`, p))
  spots.push(spot("event", event), spot("kept", kept))
  const out: SceneSpots = { camera, x: r.x, y: r.y, planes: spots }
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
