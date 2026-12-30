// The layers of one block, in three dimensions: blocked time, the event on it, its tasks on that,
// and beside them a wallet of what else was going on then. This file keeps the state, the motion,
// the keys and the mouse; stack-scene.ts draws the planes and stack-cards.ts the cards.
import { createDrag, createSpring, type DragSample, type Frame, type Key, type Rect, type Spring, text, truncate, widthOf } from "tui"
import { by } from "./log.ts"
import { hint, hintsFor } from "./keys.ts"
import type { Host, Hours, Part, PartMenu, Thing } from "./part.ts"
import { readTasks, type Task, taskOf, type TaskStep, writeTasks } from "./tasks.ts"
import { LAV, NOWHERE, RED, S, within, wrap } from "./theme.ts"
import type { Trace } from "./traces.ts"
import { blockKey, type Row, toMin } from "./model.ts"
import { type Card, cardsOf, cardText, createPictures, drawCard, type Span, wantRows } from "./stack-cards.ts"
import { clamp, overlap } from "./stack-dots.ts"
import { drawScene, type LayerSpec, planeAt, type SceneSpec, type SceneSpots, stripsFor, type StripSpec } from "./stack-scene.ts"

/** Another block of the day at the same time: its place among them, and what it is. */
export interface Beside {
  i: number
  key: string
  row: Row
}
export const besideOf = (row: Row, i: number): Beside => ({ i, key: blockKey(row), row })
export interface StackData {
  day: string
  /** The block itself. */
  row: Row
  /** Its place among the day's blocks and what was recorded between them (-1: the night before), and how many there are. */
  at: number
  of: number
  /** The time kept around it: the block it sits in, or buffers right before and after. Its own times when there's none. */
  blockedStart: string
  blockedEnd: string
  /** What that time is called: "Travel", the containing block's title, or "". */
  blockedTitle: string
  /** Its task, when it's linked to one: the steps are what goes on top. */
  task: Task | null
  /** The words for something recorded, not planned: a night's own hours, or a stretch without an event; "" for a block. */
  night: string
  /** What else is planned at the same time. */
  beside: Beside[]
  /** What else was recorded while it ran, in stacking order: the wallet's cards. */
  cards: Trace[]
  /** Why its task or cards couldn't be read, or nothing. */
  error?: string
}
export interface Stack extends Part {
  /** Shows another block, or the same one after its data changed. */
  show: (d: StackData) => void
  /** The step d would tick, or "". */
  picked: () => string
}
export interface StackHost extends Host {
  /** Shows the block before (-1) or after (1). */
  step: (by: number) => void
}

/** Sharing more minutes than this puts a block on the pile; and the most there can be under this one. */
const ENOUGH = 10
const MOST_UNDER = 3
/** Two clicks this close together are one double-click. */
const DOUBLE_MS = 400
/** Side by side from this many columns; below it the wallet goes under the planes. */
const WIDE = 90

/** One card on its way: its top row and height inside the wallet, and how far it's out toward the reader. */
interface Moving {
  id: string
  y: Spring
  rows: Spring
  out: Spring
}
/** A place on screen that takes a click. */
interface Hit {
  at: Rect
  /** The card's place in the wallet. */
  i: number
}
/** One block of the pile, and the floor it's on or going to. */
interface Floor {
  key: string
  y: Spring
}
interface Place {
  y: number
  rows: number
}

/** "35m", "2h", "1h 15m". */
function spell(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`
}

/** Where every card of a wallet `H` rows tall belongs, with card `open` out (-1 for none), which wants `want` rows. */
export function walletPlaces(n: number, H: number, open: number, want: number): Place[] {
  const out: Place[] = []
  if (open < 0) {
    const peek = clamp(Math.floor((H - 2) / Math.max(1, n)), 1, 5)
    for (let i = 0; i < n; i++) out.push({ y: i * peek, rows: i === n - 1 ? Math.max(2, Math.min(peek + 3, H - i * peek)) : peek + 1 })
    return out
  }
  // The rest tuck together at the bottom, only their edges showing.
  const peek = (n - 1) * 2 <= H * 0.22 ? 2 : 1
  const tucked = H - (n - 1) * peek
  let j = 0
  for (let i = 0; i < n; i++) {
    if (i === open) out.push({ y: 0, rows: Math.max(3, Math.min(want, tucked)) })
    else out.push({ y: tucked + j++ * peek, rows: peek + 1 })
  }
  return out
}

/** Ticks or unticks a task's step, and says so. Throws when the file changed under it. */
function tick(dir: string, n: number, i: number, step: TaskStep): string {
  const all = readTasks(dir)
  const task = all.tasks.find((t) => t.n === n)
  if (!task || !task.steps[i] || task.steps[i].text !== step.text) throw new Error("That step changed meanwhile. Try again.")
  const done = !task.steps[i].done
  const steps = task.steps.map((s, k): TaskStep => (k === i ? { text: s.text, done } : { text: s.text, done: s.done }))
  writeTasks(dir, { next: all.next, tasks: all.tasks.map((t) => (t.n === n ? taskOf(t, { steps }) : t)) }, by("you"))
  const left = steps.filter((s) => !s.done).length
  return `${done ? "Done" : "Open again"}: ${step.text}. ${left ? `${left} of ${steps.length} left.` : "That was the last step."}`
}

export function createStack(host: StackHost): Stack {
  let data: StackData | null = null
  let shown = ""
  let span: Span = { day: "", from: 0, to: 0 }
  let cards: Card[] = []
  /** The wallet: the open card's id, the one last on top, and how far its list is scrolled. */
  let open = ""
  let front = ""
  let scroll = 0
  let movers: Moving[] = []
  let sized = ""
  /** A block's first frame: its cards are dealt, and the footer, drawn before this, still has the last block's hints. */
  let fresh = false
  /** The step d ticks, by its place in the task. */
  let pick = 0
  /** What the pointer rests on: "event", "s2" (a step), "c0" (a card), "". */
  let over = ""
  let lastClick = 0
  /** The blocks at this time, bottom first and this one last, each springing to its floor. */
  let pile: Floor[] = []
  /** The ones whose planes had no room for their names, as last drawn: the line above names them. */
  let unnamed: string[] = []
  /** Whether there's room to float the planes. */
  let floats = false
  const pics = createPictures(host.dataDir)

  // The planes. Each rises on its own spring; a pointed-at one has a second, smaller one.
  const rise = createSpring(0, { stiffness: 120, damping: 14, precision: 0.002 })
  const strips: Spring[] = [0, 1, 2, 3, 4].map((i): Spring => createSpring(0, { stiffness: 150 - i * 14, damping: 14, precision: 0.002 }))
  const hovers: Spring[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((): Spring => createSpring(0, { stiffness: 260, damping: 22, precision: 0.002 }))
  const slide = createSpring(0, { stiffness: 190, damping: 24, precision: 0.001 })
  const turn = createSpring(0, { stiffness: 160, damping: 18, precision: 0.001 })
  const tilt = createSpring(0, { stiffness: 160, damping: 18, precision: 0.001 })
  const drag = createDrag({
    onMove: (s: DragSample) => {
      turn.set(clamp(turn.value + s.stepX * 0.012, -0.4, 0.5))
      tilt.set(clamp(tilt.value + s.stepY * 0.035, -0.3, 0.4))
    },
  })

  // What was drawn last, for the mouse and for pointing.
  let spots: SceneSpots | null = null
  let sceneAt: Rect = NOWHERE
  /** The step the first strip shows. */
  let firstStrip = 0
  let stripCount = 0
  let hits: Hit[] = []
  let rows: { at: Rect; step: number }[] = []
  let arrows: { at: Rect; by: number }[] = []
  let found: Thing[] = []

  const steps = (): TaskStep[] => data?.task?.steps ?? []

  function show(d: StackData): void {
    const key = `${d.day} ${blockKey(d.row)}`
    const before = data
    data = d
    span = { day: d.day, from: toMin(d.row.start), to: Math.max(toMin(d.row.start) + 1, toMin(d.row.end)) }
    const next = cardsOf(d.cards, span)
    if (key === shown) {
      cards = next
      stackUp(d)
      if (open && !cards.some((c) => c.id === open)) open = ""
      pick = clamp(pick, 0, Math.max(0, steps().length - 1))
      return
    }
    cards = next
    const stepped = before !== null && before.day === d.day && shown !== ""
    // One that was right under it only rises to the top; the rest stay where they are.
    const risen = stepped && pile.some((f) => f.key === blockKey(d.row))
    if (!risen) pile = []
    unnamed = []
    stackUp(d)
    shown = key
    // A night is all about its card, so it's out from the start.
    open = d.night && cards.length ? cards[0].id : ""
    front = ""
    scroll = 0
    over = ""
    pick = Math.max(0, steps().findIndex((s) => !s.done))
    // Coming from the block before or after, the planes only dip and slide in from that side of the day.
    if (!risen) rise.set(stepped ? 0.45 : 0)
    rise.to(1)
    for (const s of strips) s.set(stepped ? 0.3 : 0)
    for (const h of hovers) h.set(0)
    if (!risen) slide.set(stepped && before ? (d.at >= before.at ? 0.16 : -0.16) : 0)
    slide.to(0)
    movers = []
    fresh = true
  }

  // ---------- the planes ----------
  /** The other blocks that get a plane: they share more than ten minutes with this one, the longest shared first. */
  function layers(d: StackData): Beside[] {
    const shared = (b: Beside): number => Math.min(toMin(b.row.end), toMin(d.row.end)) - Math.max(toMin(b.row.start), toMin(d.row.start))
    return d.beside.filter((b) => b.row.kind !== "buffer" && shared(b) > ENOUGH).sort((a, b) => shared(b) - shared(a) || a.i - b.i).slice(0, MOST_UNDER).sort((a, b) => a.i - b.i)
  }
  /** Puts the pile in order: this block on top, new ones at the bottom, and the rest as they were. */
  function stackUp(d: StackData): void {
    const own = blockKey(d.row)
    const keys = layers(d).map((b): string => b.key)
    const kept = pile.filter((f) => f.key !== own && keys.includes(f.key))
    const fresh = keys.filter((k) => !kept.some((f) => f.key === k)).map((k): Floor => ({ key: k, y: createSpring(0, { stiffness: 150, damping: 17, precision: 0.002 }) }))
    const mine = pile.find((f) => f.key === own)
    const next = [...fresh, ...kept, mine ?? { key: own, y: createSpring(0, { stiffness: 150, damping: 17, precision: 0.002 }) }]
    const before = pile
    next.forEach((f, i) => {
      if (before.includes(f)) f.y.to(i)
      else f.y.set(i)
    })
    pile = next
  }
  /** Moves the pointed-at planes' springs; the last two are the event's and the bottom plane's. */
  function lifted(i: number, id: string, frame: Frame): number {
    hovers[i].to(over === id ? 1 : 0)
    return hovers[i].update(frame)
  }
  function planes(frame: Frame, r: Rect, d: StackData): void {
    const all = steps()
    stripCount = Math.min(all.length, stripsFor(r.rows))
    firstStrip = clamp(pick - Math.floor(stripCount / 2), 0, all.length - stripCount)
    const lift = rise.update(frame)
    const list: StripSpec[] = []
    let moving = rise.moving
    for (let i = 0; i < stripCount; i++) {
      // The steps leave once the event is on its way, one after the other.
      if (lift > 0.4 + i * 0.09 || !rise.moving) strips[i].to(1)
      const s = all[firstStrip + i]
      list.push({ text: s.text, done: s.done, on: firstStrip + i === pick, lift: strips[i].update(frame) + 0.35 * lifted(i, `s${firstStrip + i}`, frame) })
      moving = moving || strips[i].moving
    }
    const others = layers(d)
    const starts = [d.blockedStart, ...others.map((b): string => b.row.start)].sort()
    const ends = [d.blockedEnd, ...others.map((b): string => b.row.end)].sort()
    const keptStart = starts[0]
    const keptEnd = ends[ends.length - 1]
    const a = toMin(keptStart)
    const all_ = Math.max(1, toMin(keptEnd) - a)
    const part = (m: number): number => clamp((m - a) / all_, 0, 1)
    const floorOf = (key: string): number => pile.find((f) => f.key === key)?.y.update(frame) ?? 0
    const under = others.map((b, i): LayerSpec => ({ id: `b${b.i}`, title: b.row.title, times: `${b.row.start}-${b.row.end}`, kind: b.row.kind, from: part(toMin(b.row.start)), to: part(toMin(b.row.end)), floor: floorOf(b.key), lift: lifted(7 + i, `b${b.i}`, frame) }))
    const floor = floorOf(blockKey(d.row))
    const hidden = all.length - stripCount
    const turned = turn.update(frame)
    const tilted = tilt.update(frame)
    const slid = slide.update(frame)
    moving = moving || turn.moving || tilt.moving || slide.moving || pile.some((f) => f.y.moving)
    const spec: SceneSpec = {
      kept: d.blockedTitle && d.blockedTitle !== d.row.title ? `Blocked time, ${d.blockedTitle}` : "Blocked time",
      keptStart,
      keptEnd,
      title: d.row.title,
      times: `${d.row.start}-${d.row.end}`,
      from: part(span.from),
      to: part(span.to),
      strips: list,
      under,
      floor,
      more: hidden > 0 ? `+${hidden} more step${hidden === 1 ? "" : "s"}` : "",
      kind: d.at < 0 ? "habit" : d.row.kind,
      turn: turned,
      tilt: tilted,
      lift: lift + 0.25 * lifted(5, "event", frame),
      keptLift: lifted(6, "kept", frame),
      slide: slid,
    }
    spots = drawScene(frame, r, spec)
    if (!moving && spots.unnamed.join() !== unnamed.join()) {
      unnamed = spots.unnamed
      frame.animate()
    }
    for (const p of spots.planes) thing(p.id, p.box, d)
  }
  /** What a plane is to someone pointing at it. */
  function thing(id: string, at: Rect, d: StackData): void {
    const place = { x: at.x, y: at.y, columns: at.columns, rows: at.rows }
    if (id === "event") found.push({ x: place.x, y: place.y, columns: place.columns, rows: place.rows, kind: "block", ref: blockKey(d.row), text: `${d.row.start}-${d.row.end} ${d.row.title}` })
    else if (id === "kept") found.push({ x: place.x, y: place.y, columns: place.columns, rows: place.rows, kind: "text", ref: "", text: `Blocked time ${d.blockedStart}-${d.blockedEnd} ${d.blockedTitle}`.trim() })
    else if (id.startsWith("b")) {
      const b = d.beside.find((x) => `b${x.i}` === id)
      if (b) found.push({ x: place.x, y: place.y, columns: place.columns, rows: place.rows, kind: "block", ref: b.key, text: `${b.row.start}-${b.row.end} ${b.row.title}` })
    } else {
      const i = firstStrip + Number(id)
      const s = steps()[i]
      if (s && d.task) found.push({ x: place.x, y: place.y, columns: place.columns, rows: place.rows, kind: "task", ref: String(d.task.n), text: `Step ${i + 1} of ${d.task.title}, ${s.done ? "done" : "open"}: ${s.text}` })
    }
  }
  /** The same layers as plain lines, where there's no room to float them. */
  function flat(frame: Frame, r: Rect, d: StackData): void {
    let y = r.y
    const put = (id: string, words: string, style: typeof S.title, right: string): void => {
      if (y >= r.y + r.rows) return
      const x = text(frame, r.x, y, truncate(words, Math.max(1, r.columns - right.length - 2)), style, r)
      if (right) text(frame, x + 2, y, right, S.faint, r)
      thing(id, { x: r.x, y, columns: r.columns, rows: 1 }, d)
      y++
    }
    const all = steps()
    const room = Math.max(0, r.rows - 2)
    stripCount = Math.min(all.length, all.length > room ? Math.max(0, room - 1) : room)
    firstStrip = clamp(pick - Math.floor(stripCount / 2), 0, all.length - stripCount)
    for (let i = 0; i < stripCount; i++) {
      const k = firstStrip + i
      const s = all[k]
      rows.push({ at: { x: r.x, y, columns: r.columns, rows: 1 }, step: k })
      put(`${i}`, `    ${s.done ? "■" : "□"} ${s.text}`, k === pick ? S.title : s.done ? S.faint : S.primary, "")
    }
    if (stripCount < all.length) put("", `    +${all.length - stripCount} more`, S.faint, "")
    put("event", `  ${d.row.title}`, S.title, `${d.row.start}-${d.row.end}`)
    put("kept", "Blocked time", S.secondary, `${d.blockedStart}-${d.blockedEnd} ${d.blockedTitle}`.trim())
  }

  function heading(frame: Frame, r: Rect, d: StackData): void {
    const place = d.at < 0 ? "night" : `${d.at + 1} of ${d.of}`
    const right = r.x + r.columns - place.length - 4
    text(frame, r.x, r.y, truncate(d.row.title, Math.max(1, right - r.x - 2)), S.title, r)
    text(frame, right, r.y, "▴", d.at > 0 ? S.key : S.faint, r)
    text(frame, right + 2, r.y, place, S.faint, r)
    text(frame, right + 3 + place.length, r.y, "▾", d.at < d.of - 1 ? S.key : S.faint, r)
    arrows = [
      { at: { x: right - 1, y: r.y, columns: 3, rows: 1 }, by: -1 },
      { at: { x: right + 2 + place.length, y: r.y, columns: 3, rows: 1 }, by: 1 },
    ]
    if (r.rows < 2) return
    const all = steps()
    const done = all.filter((s) => s.done).length
    const words = [d.night || `${d.row.start}-${d.row.end}`, d.night ? "" : spell(span.to - span.from), d.row.cal ?? "", d.task && d.task.title !== d.row.title ? d.task.title : "", all.length ? `${done} of ${all.length} steps done` : ""].filter(Boolean).join("   ")
    text(frame, r.x, r.y + 1, truncate(words, r.columns), S.secondary, r)
    const rest = inLine(d)
    if (!rest.length || r.rows < 3) return
    // Other blocks at this time: a click looks into that one instead.
    let x = text(frame, r.x, r.y + 2, "At the same time", { fg: LAV }, r) + 2
    for (const b of rest) {
      const label = truncate(`${b.row.start}-${b.row.end} ${b.row.title}`, Math.max(1, r.x + r.columns - x))
      const end = text(frame, x, r.y + 2, label, { fg: LAV, underline: true }, r)
      arrows.push({ at: { x, y: r.y + 2, columns: end - x, rows: 1 }, by: b.i - d.at })
      x = end + 3
      if (x > r.x + r.columns - 8) break
    }
  }
  /** Which of them are named in a line instead: the ones with no plane of their own, all of them where there's no room for planes. */
  function inLine(d: StackData): Beside[] {
    if (!floats) return d.beside
    const on = layers(d).map((b): number => b.i)
    return d.beside.filter((b) => !on.includes(b.i) || unnamed.includes(`b${b.i}`))
  }
  /** Why there are no steps on top, or what broke. */
  function note(d: StackData): string {
    if (d.error) return d.error
    return !d.task || d.task.steps.length ? "" : "This task has no steps yet. Press v to add some."
  }

  // ---------- the wallet ----------
  /** Springs a card to its place, at once when the wallet itself changed size. */
  function wallet(frame: Frame, r: Rect): void {
    // Cards past the last row that fits can't be reached, so they're counted instead.
    const n = Math.min(cards.length, Math.max(1, r.rows - 2))
    const at = cards.findIndex((c) => c.id === open)
    const places = walletPlaces(n, r.rows, at < n ? at : -1, at >= 0 ? wantRows(cards[at], r.columns, pics) : 0)
    const size = `${r.columns}x${r.rows} ${n}`
    if (movers.length !== n || movers.some((m, i) => m.id !== cards[i].id)) {
      // Dealt from below, the later ones a little behind.
      movers = []
      for (let i = 0; i < n; i++) {
        const soft = 190 - Math.min(6, i) * 14
        const y = createSpring(fresh ? r.rows : places[i].y, { stiffness: soft, damping: 21 })
        movers.push({ id: cards[i].id, y, rows: createSpring(places[i].rows, { stiffness: 210, damping: 24 }), out: createSpring(0, { stiffness: 210, damping: 24, precision: 0.004 }) })
      }
      sized = size
    }
    if (sized !== size) {
      for (let i = 0; i < n; i++) {
        movers[i].y.set(places[i].y)
        movers[i].rows.set(places[i].rows)
      }
      sized = size
    }
    let still = true
    for (let i = 0; i < n; i++) {
      const m = movers[i]
      m.y.to(places[i].y)
      m.rows.to(places[i].rows)
      m.out.to(i === at ? 1 : 0)
      m.y.update(frame)
      m.rows.update(frame)
      m.out.update(frame)
      if (m.y.moving || m.rows.moving || m.out.moving) still = false
    }
    const top = movers.findIndex((m) => m.id === front && (m.out.value > 0.06 || m.id === open))
    hits = []
    const paint = (i: number): void => {
      const m = movers[i]
      const c = cards[i]
      const inset = r.columns >= 36 ? Math.round(2 * (1 - clamp(m.out.value, 0, 1))) : 0
      const box: Rect = { x: r.x + inset, y: r.y + Math.round(m.y.value), columns: r.columns - inset * 2, rows: Math.max(1, Math.round(m.rows.value)) }
      const full = i === at ? places[i].rows : Math.max(3, Math.min(wantRows(c, r.columns, pics), r.rows - (n - 1)))
      drawCard(frame, { card: c, key: i < 9 ? `${i + 1}` : "", at: box, full, open: m.out.value, still, lit: over === `c${i}`, scroll: i === at ? scroll : 0, span }, r, pics)
      hits.unshift({ at: overlap(box, r), i })
    }
    for (let i = 0; i < n; i++) if (i !== top) paint(i)
    if (top >= 0) paint(top)
    for (const h of hits) found.push({ x: h.at.x, y: h.at.y, columns: h.at.columns, rows: h.at.rows, kind: "card", ref: cards[h.i].traces[0].id, text: cardText(cards[h.i]) })
    if (n < cards.length) text(frame, r.x + r.columns - 10, r.y + r.rows - 1, ` +${cards.length - n} more `, S.faint, r)
  }
  /** An open pocket with nothing in it. */
  function pocket(frame: Frame, r: Rect): void {
    const h = Math.min(r.rows, 9)
    const w = r.columns
    if (h < 3 || w < 12) return
    const edge = { fg: "#3a3860" as const }
    text(frame, r.x, r.y, `╭${"╌".repeat(w - 2)}╮`, edge, r)
    for (let y = 1; y < h - 1; y++) {
      text(frame, r.x, r.y + y, "┆", edge, r)
      text(frame, r.x + w - 1, r.y + y, "┆", edge, r)
    }
    text(frame, r.x, r.y + h - 1, `╰${"╌".repeat(w - 2)}╯`, edge, r)
    const inner: Rect = { x: r.x + 3, y: r.y + 1, columns: w - 6, rows: h - 2 }
    const lines = wrap("Nothing else was recorded then. Connectors fill this:", inner.columns)
    const y0 = inner.y + Math.max(0, Math.floor((inner.rows - lines.length - 1) / 2))
    lines.forEach((l, i) => text(frame, inner.x, y0 + i, l, S.secondary, inner))
    text(frame, inner.x, y0 + lines.length, "usman connect", { fg: LAV, bold: true }, inner)
  }

  function draw(frame: Frame, r: Rect): void {
    const d = data
    spots = null
    sceneAt = NOWHERE
    hits = []
    rows = []
    arrows = []
    found = []
    if (!d || r.rows < 1 || r.columns < 12) return
    const wide = r.columns >= WIDE
    const left: Rect = wide ? { x: r.x, y: r.y, columns: Math.floor(r.columns * 0.58) - 2, rows: r.rows } : r
    const under = wide ? 0 : clamp(cards.length ? cards.length + 2 : 5, 3, Math.max(3, Math.floor(r.rows * 0.45)))
    floats = left.columns >= 40 && left.rows - 3 - under - (note(d) ? 1 : 0) >= 14
    heading(frame, left, d)
    if (r.rows < 4) return
    // Under the planes, a narrow wallet takes a row a card; an open card comes out over everything.
    const words = note(d)
    const top = d.beside.length ? 3 : 2
    const scene: Rect = { x: left.x, y: left.y + top, columns: left.columns, rows: Math.max(0, left.rows - top - under - (words ? 1 : 0)) }
    sceneAt = scene
    if (floats) planes(frame, scene, d)
    else flat(frame, { x: scene.x, y: scene.y + (scene.rows > 5 ? 1 : 0), columns: scene.columns, rows: scene.rows - (scene.rows > 5 ? 1 : 0) }, d)
    if (words) text(frame, left.x, scene.y + scene.rows, truncate(words, left.columns), d.error ? { fg: RED } : S.faint, r)

    const x = wide ? r.x + Math.floor(r.columns * 0.58) + 1 : r.x
    const columns = r.x + r.columns - x
    if (wide) {
      const count = cards.length ? `${cards.length} card${cards.length === 1 ? "" : "s"}` : ""
      text(frame, x, r.y, "MEANWHILE", S.section, r)
      text(frame, x + columns - count.length, r.y, count, S.faint, r)
    }
    const out = !wide && (open !== "" || movers.some((m) => m.out.moving))
    const pocketAt: Rect = wide ? { x, y: r.y + 2, columns, rows: r.rows - 2 } : out ? { x, y: r.y, columns, rows: r.rows } : { x, y: r.y + r.rows - under, columns, rows: under }
    if (pocketAt.rows < 2) return
    if (cards.length) wallet(frame, pocketAt)
    else pocket(frame, pocketAt)
    if (fresh) frame.animate()
    fresh = false
  }

  // ---------- keys and mouse ----------
  function toggle(i: number): boolean {
    if (i < 0 || i >= cards.length) return false
    const id = cards[i].id
    open = open === id ? "" : id
    front = id
    scroll = 0
    return true
  }
  function tickStep(i: number): boolean {
    const task = data?.task
    const s = steps()[i]
    if (!task || !s) {
      host.say(task ? "This task has no steps." : "This block has no task.")
      return true
    }
    pick = i
    if (host.change(() => tick(host.dataDir, task.n, i, s))) {
      // A press pushes the strip down; its spring brings it back.
      const spring = strips[i - firstStrip]
      if (spring) spring.velocity = -5
      if (spring) spring.moving = true
    }
    return true
  }
  function choose(by: number): boolean {
    const n = steps().length
    if (!n) return false
    pick = clamp(pick + by, 0, n - 1)
    return true
  }

  function mouse(key: Key, frame: Frame): boolean {
    const m = key.mouse
    if (!m) return false
    const card = hits.find((h) => within(h.at, m.x, m.y))
    const plane = !card && spots && within(sceneAt, m.x, m.y) ? planeAt(spots, m.x, m.y) : ""
    const row = card ? undefined : rows.find((x) => within(x.at, m.x, m.y))
    if (m.action === "move" || m.action === "drag") {
      const next = card ? `c${card.i}` : plane === "" ? "" : plane === "event" || plane === "kept" || plane.startsWith("b") ? plane : `s${firstStrip + Number(plane)}`
      if (next === over) return false
      over = next
      return true
    }
    if (m.action === "scroll-up" || m.action === "scroll-down") {
      if (!card || cards[card.i].id !== open) return false
      const c = cards[card.i]
      const most = Math.max(0, c.traces.reduce((n, t) => n + Math.max(1, t.bands.length), 0) - 3)
      const next = clamp(scroll + (m.action === "scroll-up" ? -1 : 1), 0, most)
      if (next === scroll) return false
      scroll = next
      return true
    }
    if (m.action !== "press" || m.button !== "left") return false
    if (card) return toggle(card.i)
    const arrow = arrows.find((a) => within(a.at, m.x, m.y))
    if (arrow) {
      host.step(arrow.by)
      return true
    }
    if (row) return tickStep(row.step)
    if (plane.startsWith("b") && data) {
      host.step(Number(plane.slice(1)) - data.at)
      return true
    }
    if (plane !== "" && plane !== "event" && plane !== "kept") return tickStep(firstStrip + Number(plane))
    if (!spots || !within(sceneAt, m.x, m.y)) return false
    const now = Date.now()
    if (now - lastClick < DOUBLE_MS) {
      lastClick = 0
      turn.to(0)
      tilt.to(0)
      return true
    }
    lastClick = now
    drag.mouse(key, frame)
    return true
  }

  return {
    show,
    draw,
    keys: (key: Key, frame: Frame): boolean => {
      if (key.name === "mouse") return mouse(key, frame)
      const ch = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""
      if (key.name === "escape") {
        if (open && !data?.night) open = ""
        else host.close()
        return true
      }
      if (/^[1-9]$/.test(ch)) return toggle(Number(ch) - 1)
      if (key.name === "up" || key.name === "down" || ch === "k" || ch === "j") {
        host.step(key.name === "up" || ch === "k" ? -1 : 1)
        return true
      }
      if (key.name === "left") return choose(-1)
      if (key.name === "right") return choose(1)
      // With no steps it's the block that's done, which is the plan's to say.
      if (ch === "d" && steps().length) return tickStep(pick)
      if (ch === "0") {
        turn.to(0)
        tilt.to(0)
        return true
      }
      return false
    },
    things: (): Thing[] => found,
    hints: (): [string, string][] => {
      const out: [string, string][] = hintsFor("↑↓")
      if (cards.length) out.push(hint("1-9"))
      if (steps().length) out.push(["←→", "step"])
      if (!data?.night) out.push(...hintsFor("d", "space", "⏎", "e", "i", "u"))
      if (spots) out.push(["drag", "turn it"])
      out.push(...hintsFor("esc", "?"))
      return out
    },
    hours: (): Hours[] => [],
    // Space offers what can be done to the block, and that's the plan's menu.
    menu: (): PartMenu | null => null,
    picked: (): string => steps()[pick]?.text ?? "",
    typing: (): boolean => false,
    busy: (): boolean => false,
  }
}
