// Asking: press the key, point at something or circle it, say what should happen, and it does.
// The screen stays as it is under a loop drawn in dots and one floating bar. What you type goes to
// the model with what you pointed at; the usman commands it answers with are checked against a
// short list (ask-allow.ts) and run as one change, so one u takes all of it back.
import { existsSync } from "node:fs"
import { join } from "node:path"
import { type Color, createCanvas, createDrag, createInputHistory, createSpring, createTextEditing, createTransition, type Frame, type Key, type Rect, text, textRowOf, type TextRow, truncate, widthOf, wrapTextRows } from "tui"
import { allowAll, type Allowed, Refused } from "./ask-allow.ts"
import { around, covered, place, suggestions } from "./ask-bar.ts"
import { circled, drawLoop, light, type Point, sameThing, thingAt, wordsUnder } from "./ask-loop.ts"
import { type Answer, compose, emptyDay, flat, type Picked, readAnswer, type Turn } from "./ask-prompt.ts"
import { dayName, shortDate, toMin } from "./model.ts"
import type { Host, Thing } from "./part.ts"
import { dirStamp, isDate, writeSecure } from "./store.ts"
import { BOX_BG, boxAt, LAV, NOWHERE, RED, TXT, within, wrap } from "./theme.ts"

/** Sends a prompt to the model and gives back its answer as text. */
export type Think = (prompt: string) => Promise<string>
export interface AskHost extends Host {
  /** Everything on screen that can be pointed at, as last drawn. */
  things: () => Thing[]
  /** The day on screen. */
  day: () => string
  /** The block that's selected (its blockKey), or "": what "this" is when nothing was pointed at. */
  selected?: () => string
  /** Runs one usman command as the agent, and returns its exit code and what it printed. */
  run: (argv: string[]) => { code: number; out: string }
  /** Null when no model is set up. */
  think: Think | null
}
export interface Ask {
  open: () => void
  isOpen: () => boolean
  /** Over everything else. */
  draw: (frame: Frame) => void
  keys: (key: Key, frame: Frame) => boolean
}

const PICK_BG: Color = "#343a8c"
const HOVER_BG: Color = "#2a2945"
const CHIP_BG: Color = "#2c3070"
/** What changed, fading back into the page. */
const GLOW: Color[] = ["#1b1c3d", "#2c3070", "#4750b0"]
const HINT = "Circle something, click it, or just type"
const TOLD = "What's on this screen is sent to Claude through your claude command."
const SETUP = ["Asking isn't set up yet.", "1  Install Claude Code, run claude once and sign in", "2  usman config set ai.on true", "3  Open usman again"]
const RESULT_MS = 5000
const MOST_ROWS = 4
const MOST_ANSWER = 8
/** How often an answer may read more before it has to act. */
const LOOKS = 2
/** The loop's longest line, in points: past this the oldest detail goes. */
const LONGEST = 500

/** Something in the bar that a click acts on. */
interface Spot {
  rect: Rect
  what: "chip" | "suggest" | "input"
  at: number
}
interface Chip {
  at: number
  label: string
  row: number
  x: number
}

const askPath = (dir: string): string => join(dir, "ask.json")

export function createAsk(host: AskHost): Ask {
  // typing: the bar takes text. busy: the model has it. told: an answer, or how to set asking up, until a key.
  let mode: "closed" | "typing" | "busy" | "told" = "closed"
  let picked: Picked[] = []
  /** The words under each plain spot, read before anything is drawn over them. */
  let under: { thing: Thing; words: string }[] = []
  let loop: Point[] = []
  let drawing = false
  let hover: Thing | null = null
  let hoverLine = -1
  let value = ""
  let cursor = 0
  let offers: string[] = []
  /** A question the model asked back; what's typed next answers it. */
  let question = ""
  let error = ""
  let lines: string[] = []
  let firstTime = false
  let turns: Turn[] = []
  /** Counts what was sent and what was given up: an answer to an older one is dropped. */
  let turn = 0
  let looks = 0
  let retried = false
  let prompt = ""
  const past: string[] = []
  let spots: Spot[] = []

  // The bar: from one rectangle to another on a spring.
  const grow = createSpring(1, { stiffness: 340, damping: 27 })
  let from: Rect = NOWHERE
  let home: Rect = NOWHERE
  let shown: Rect = NOWHERE
  let homeKey = ""
  let above = false
  let moved = 0
  const canvas = createCanvas("braille")

  // After a change: its line for a while, and a glow on what's new on the page.
  let result = ""
  let resultUntil = 0
  let resultStamp = 0
  let resultAt: Rect = NOWHERE
  let before: string[] | null = null
  let fresh: string[] = []
  const glow = createTransition(0, { duration: 1400 })
  let waiting = false

  const editing = createTextEditing()
  const put = (s: string): void => {
    value = s
    cursor = s.length
  }
  const history = createInputHistory({ entries: () => past, read: () => value, write: (s: string) => put(s) })

  // ---------- what's picked ----------
  /** The day a block is on: the page's day, or on a page of several days the one whose column it's in. */
  function dayOf(t: Thing, all: Thing[]): string {
    if (t.kind === "day") return isDate(t.ref) ? t.ref : ""
    const days = all.filter((d) => d.kind === "day" && isDate(d.ref))
    if (!days.length) return host.day()
    const mid = t.x + t.columns / 2
    const over = days.filter((d) => mid >= d.x && mid < d.x + d.columns)
    return over.length === 1 ? over[0].ref : ""
  }
  function pick(list: Thing[], more: boolean): void {
    const all = host.things()
    const next = more ? picked.slice() : []
    for (const t of list) {
      const i = next.findIndex((p) => sameThing(p.thing, t))
      if (i < 0) next.push({ thing: t, day: dayOf(t, all), words: under.find((u) => sameThing(u.thing, t) && u.thing.x === t.x && u.thing.y === t.y)?.words ?? "" })
      else if (more && list.length === 1) next.splice(i, 1)
    }
    picked = next
    changedPick()
  }
  function changedPick(): void {
    moved++
    const one = picked.length === 1 ? picked[0] : null
    const now = host.clock()
    const end = one && one.thing.kind === "block" ? /^\d\d:\d\d-(\d\d:\d\d)/.exec(one.thing.text) : null
    const over = one !== null && end !== null && one.day !== "" && (one.day < now.ymd || (one.day === now.ymd && toMin(end[1]) <= now.min))
    const day = !picked.length ? host.day() : one && one.thing.kind === "day" ? one.day : ""
    const was = offers
    offers = suggestions(picked.map((p) => p.thing), over, day !== "" && emptyDay(host.dataDir, day))
    // An offer taken for the last pick isn't something you typed.
    if (was.includes(value)) put("")
  }
  /** ←→ in an empty bar walk through what's on the page, for hands that stay on the keys. */
  function walk(by: number): void {
    const all = host.things().filter((t) => t.kind !== "text").sort((a, b) => a.y - b.y || a.x - b.x)
    if (!all.length) return
    const at = picked.length ? all.findIndex((t) => sameThing(t, picked[picked.length - 1].thing)) : -1
    loop = []
    pick([all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]], false)
  }

  const drag = createDrag({
    cancelOnEscape: true,
    onStart: (s) => {
      loop = [{ x: s.x, y: s.y }]
      drawing = true
      hover = null
    },
    onMove: (s) => {
      const last = loop[loop.length - 1]
      if (last.x === s.x && last.y === s.y) return
      loop.push({ x: s.x, y: s.y })
      if (loop.length > LONGEST) loop = loop.filter((_p, i) => i % 2 === 0)
    },
    onEnd: (s, canceled) => {
      drawing = false
      const more = s.key.shift || s.key.alt
      const end: Rect = { x: s.x, y: s.y, columns: 1, rows: 1 }
      if (canceled) {
        loop = []
        return
      }
      // A hand that barely moved meant a click.
      if (loop.every((p) => Math.abs(p.x - s.startX) <= 1 && p.y === s.startY)) {
        loop = []
        const t = thingAt(host.things(), s.startX, s.startY)
        pick(t ? [t] : more ? picked.map((p) => p.thing) : [], more && t !== null)
      } else pick(circled(host.things(), loop), more)
      from = end
      grow.set(0)
      grow.to(1)
    },
  })

  // ---------- asking and doing ----------
  function open(): void {
    mode = host.think === null ? "told" : "typing"
    lines = host.think === null ? SETUP : []
    picked = []
    loop = []
    drawing = false
    hover = null
    hoverLine = -1
    question = ""
    error = ""
    result = ""
    turns = []
    put("")
    history.reset()
    firstTime = !existsSync(askPath(host.dataDir))
    // It opens where it belongs, not from where it last was.
    homeKey = ""
    grow.set(1)
    changedPick()
  }
  function close(): void {
    drag.cancel()
    mode = "closed"
    turn++
    loop = []
    picked = []
  }
  function send(): void {
    const words = value.trim()
    if (!words) return
    if (firstTime) {
      // They've seen where it goes, and sent it. Not being able to remember that only means saying it again.
      try {
        writeSecure(askPath(host.dataDir), JSON.stringify({ told: new Date().toISOString() }) + "\n")
      } catch {
        // Shown again next time.
      }
      firstTime = false
    }
    if (past[past.length - 1] !== words) past.push(words)
    history.reset()
    if (!question) turns = []
    turns.push({ who: "person", text: words })
    prompt = words
    question = ""
    error = ""
    looks = 0
    retried = false
    mode = "busy"
    think()
  }
  /** Sends the exchange so far; only the answer to the latest one counts. */
  function think(): void {
    const mine = ++turn
    const done = (then: () => void): void => {
      if (mine !== turn || mode !== "busy") return
      then()
      host.redraw()
    }
    let all = ""
    try {
      all = compose(host.dataDir, host.clock(), host.day(), picked, host.selected ? host.selected() : "", turns)
    } catch (err) {
      fail((err as Error).message)
      return
    }
    if (!host.think) return
    host.think(all).then(
      (out: string) => done(() => hear(readAnswer(out))),
      (err: unknown) => done(() => fail((err as Error).message)),
    )
  }
  /** Back to the bar with what was typed, and why it didn't work. */
  function fail(why: string): void {
    mode = "typing"
    // Which field broke the rule is for programs.
    error = flat(why.replace(/^(Nothing changed: )?[a-z]+(\[\d+\])?(\.[a-zA-Z]+)*: /, "$1"), 240)
    turns = []
    put(prompt)
    moved++
  }
  /** Sends the model its mistake, once. */
  function again(said: string, why: string): void {
    if (retried) return fail(`Nothing changed: ${why}`)
    retried = true
    turns.push({ who: "you", text: said }, { who: "usman", text: `That didn't work, and nothing was changed: ${why}` })
    think()
  }
  function hear(a: Answer | null): void {
    if (!a) return again("(not the JSON that was asked for)", "Claude's answer couldn't be read.")
    if (a.ask) {
      turns.push({ who: "you", text: a.ask })
      question = a.ask
      mode = "typing"
      put("")
      moved++
      return
    }
    if (!a.commands.length) {
      mode = "told"
      lines = [a.say]
      moved++
      return
    }
    const said = JSON.stringify(a.commands)
    let kinds: Allowed[]
    try {
      kinds = allowAll(a.commands)
    } catch (err) {
      const why = (err as Error).message
      // Something that isn't on the list at all gets no second try: that's no slip of the pen.
      if (err instanceof Refused && err.never) return fail(`Nothing changed: ${why}.`)
      return again(said, why)
    }
    if (kinds.some((k) => k.reads)) {
      if (looks++ >= LOOKS) return fail("Claude kept looking things up and never answered. Try asking for less at once.")
      const out = a.commands.filter((_c, i) => kinds[i].reads).map((c) => `usman ${c.join(" ")}\n${host.run(c).out}`)
      turns.push({ who: "you", text: said }, { who: "usman", text: `${out.join("\n")}${kinds.every((k) => k.reads) ? "" : "\nOnly the reading was done. Now give the changes."}` })
      think()
      return
    }
    act(a, said)
  }
  /** Runs an answer's commands as one change; if one fails, none of them stay. */
  function act(a: Answer, said: string): void {
    const was = host.things().filter((t) => t.kind !== "text").map((t) => t.text)
    let why = ""
    let line = ""
    const ok = host.change(() => {
      let first = ""
      for (const c of a.commands) {
        const r = host.run(c)
        if (r.code !== 0) {
          why = flat(r.out.replace(/^usman: /, ""), 200) || `usman ${c[0]} failed`
          throw new Error(why)
        }
        if (!first) first = flat(r.out.split("\n")[0], 120)
      }
      line = lineFor(a, first)
      return line
    })
    if (!ok) return again(said, why || "it couldn't be saved")
    result = line
    resultUntil = -1
    resultStamp = dirStamp(host.dataDir)
    resultAt = shown
    before = was
    close()
  }
  /** What happened, in one line. One command speaks for itself; several go by the model's words and their number. */
  function lineFor(a: Answer, first: string): string {
    const n = a.commands.length
    const c = a.commands[0]
    if (n > 1) return `${flat(a.say || first, 100).replace(/[.\s]+$/, "")} (${n} changes). u undoes it.`
    const elsewhere = isDate(c[1]) && c[1] !== host.day() ? `, ${dayName(c[1])} ${shortDate(c[1])}` : ""
    return `${(first || a.say || "Done").replace(/[.\s]+$/, "")}${elsewhere}. u undoes it.`
  }

  // ---------- drawing ----------
  /** The chips' places in `room` columns: rows of them, three at most. */
  function chips(room: number): Chip[] {
    const out: Chip[] = []
    let x = 0
    let row = 0
    for (let i = 0; i < picked.length; i++) {
      const label = ` ${truncate(picked[i].words || flat(picked[i].thing.text) || picked[i].thing.kind, Math.min(30, room - 4))} × `
      const w = widthOf(label)
      if (x > 0 && x + w > room) {
        x = 0
        row++
      }
      if (row === 2 && i < picked.length - 1 && x + w + 9 > room) {
        out.push({ at: -1, label: `+${picked.length - i} more`, row, x })
        break
      }
      out.push({ at: i, label, row, x })
      x += w + 1
    }
    return out
  }
  const offering = (): boolean => mode === "typing" && !question && !error && (value === "" || offers.includes(value))
  /** How many rows the bar needs inside its border. */
  function rowsFor(room: number): number {
    const c = chips(room)
    const chipRows = c.length ? c[c.length - 1].row + 1 : 0
    if (mode === "told") return wrap(lines.join(" "), room).length && lines.length > 1 ? lines.length : Math.min(MOST_ANSWER, wrap(lines[0] ?? "", room).length) + 1
    if (mode === "busy") return chipRows + 2
    return chipRows + (firstTime ? wrap(TOLD, room).length : 0) + (question ? wrap(question, room).length : 0) + Math.min(MOST_ROWS, wrapTextRows(value, room - 1).length) + (error ? Math.min(3, wrap(error, room).length) : 0) + (offering() ? offers.length : 0)
  }
  /** Where the bar belongs now, sending it there when that changed. */
  function settle(frame: Frame): Rect {
    const W = frame.rect.columns
    const H = frame.rect.rows
    const free = !picked.length && loop.length < 2
    const keep = picked.map((p): Rect => ({ x: p.thing.x, y: p.thing.y, columns: p.thing.columns, rows: p.thing.rows }))
    let columns = Math.min(62, W - 2)
    let rows = Math.min(H, rowsFor(columns - 4) + 2)
    const key = `${W}x${H} ${moved} ${mode === "told"}`
    if (key !== homeKey || rows > home.rows) {
      const old = shown
      if (free) {
        home = { x: Math.floor((W - columns) / 2), y: H - rows, columns, rows }
        above = true
      } else {
        const near = around([...keep, ...loop.map((p): Rect => ({ x: p.x, y: p.y, columns: 1, rows: 1 }))])
        home = place(frame.rect, columns, rows, keep, near)
        // No room at this width without covering something: a narrower bar may have it.
        for (let w = columns - 8; w >= 34 && covered(home, keep); w -= 8) {
          const r = Math.min(H, rowsFor(w - 4) + 2)
          const tryAt = place(frame.rect, w, r, keep, near)
          if (!covered(tryAt, keep)) home = tryAt
        }
        above = home.y + home.rows <= near.y
      }
      if (homeKey && old.columns && grow.value > 0.5) {
        from = old
        if (old.x !== home.x || old.y !== home.y || old.columns !== home.columns) {
          grow.set(0)
          grow.to(1)
        }
      }
      homeKey = key
    }
    columns = home.columns
    rows = Math.min(H, rowsFor(columns - 4) + 2)
    // A shorter bar stays against what it's about.
    return { x: home.x, y: above ? home.y + home.rows - rows : home.y, columns, rows }
  }
  function drawBar(frame: Frame): void {
    const to = settle(frame)
    const g = grow.update(frame)
    const mix = (a: number, b: number): number => Math.round(a + (b - a) * g)
    const columns = Math.max(4, Math.min(frame.rect.columns, mix(from.columns, to.columns)))
    const rows = Math.max(3, Math.min(frame.rect.rows, mix(from.rows, to.rows)))
    shown = g === 1 ? to : { x: Math.max(0, Math.min(frame.rect.columns - columns, mix(from.x, to.x))), y: Math.max(0, Math.min(frame.rect.rows - rows, mix(from.y, to.y))), columns, rows }
    const r = boxAt(frame, shown, "Ask")
    // Too small yet to read: just the box, on its way.
    if (shown.columns < to.columns - 6 || shown.rows < to.rows - 1) return
    fill(frame, r)
  }
  function fill(frame: Frame, r: Rect): void {
    const bg = BOX_BG
    let y = r.y
    const row = (s: string, fg: Color, bold = false): void => {
      text(frame, r.x, y++, s, { fg, bg, bold }, r)
    }
    if (mode === "told") {
      if (lines.length > 1) lines.forEach((l, i) => row(l, i ? TXT.primary : LAV, !i))
      else {
        const all = wrap(lines[0] ?? "", r.columns)
        all.slice(0, MOST_ANSWER).forEach((l, i) => row(i === MOST_ANSWER - 1 && all.length > MOST_ANSWER ? `${truncate(l, r.columns - 1)}…` : l, TXT.primary))
        row("any key closes", TXT.faint)
      }
      return
    }
    if (firstTime) for (const l of wrap(TOLD, r.columns)) row(l, "#e0b060")
    const c = chips(r.columns)
    for (const k of c) {
      text(frame, r.x + k.x, y + k.row, k.label, k.at < 0 ? { fg: TXT.faint, bg } : { fg: TXT.primary, bg: CHIP_BG }, r)
      if (k.at >= 0) spots.push({ rect: { x: r.x + k.x, y: y + k.row, columns: widthOf(k.label), rows: 1 }, what: "chip", at: k.at })
    }
    if (c.length) y += c[c.length - 1].row + 1
    if (mode === "busy") {
      row(truncate(prompt, r.columns), TXT.secondary)
      const x = wave(frame, r.x, y)
      text(frame, x + 1, y, "working", { fg: TXT.faint, bg }, r)
      text(frame, r.x + r.columns - 10, y, "esc cancel", { fg: TXT.faint, bg }, r)
      return
    }
    if (question) for (const l of wrap(question, r.columns)) row(l, LAV, true)
    drawInput(frame, { x: r.x, y, columns: r.columns, rows: MOST_ROWS })
    y += Math.min(MOST_ROWS, wrapTextRows(value, r.columns - 1).length)
    if (error) for (const l of wrap(error, r.columns).slice(0, 3)) row(l, RED)
    if (!offering()) return
    offers.forEach((o, i) => {
      const on = value === o || hoverLine === i
      spots.push({ rect: { x: r.x, y, columns: r.columns, rows: 1 }, what: "suggest", at: i })
      if (i === 0 && !value) text(frame, r.x + r.columns - 3, y, "tab", { fg: TXT.faint, bg }, r)
      row(`› ${truncate(o, r.columns - 7)}`, on ? LAV : TXT.secondary)
    })
  }
  function drawInput(frame: Frame, r: Rect): void {
    const all: TextRow[] = wrapTextRows(value, r.columns - 1)
    const at = textRowOf(all, cursor)
    const top = Math.max(0, Math.min(at - MOST_ROWS + 1, all.length - MOST_ROWS))
    const many = Math.min(MOST_ROWS, all.length)
    for (let i = 0; i < many; i++) text(frame, r.x, r.y + i, value.slice(all[top + i].start, all[top + i].end), { fg: TXT.primary, bg: BOX_BG, bold: true }, r)
    if (!value) text(frame, r.x + 1, r.y, truncate(question ? "Your answer" : picked.length ? "What should happen?" : HINT, r.columns - 1), { fg: TXT.faint, bg: BOX_BG }, r)
    spots.push({ rect: { x: r.x, y: r.y, columns: r.columns, rows: many }, what: "input", at: top })
    frame.cursor = { x: r.x + widthOf(value.slice(all[at].start, cursor)), y: r.y + at - top, shape: "bar" }
  }
  /** A slow swell of dots while the model works. */
  function wave(frame: Frame, x: number, y: number): number {
    const step = [0x2840, 0x28c0, 0x28e4, 0x28f6]
    for (let i = 0; i < 6; i++) {
      const h = (Math.sin(frame.time / 420 - i * 0.75) + 1) / 2
      text(frame, x + i, y, String.fromCodePoint(step[Math.min(3, Math.floor(h * 4))]), { fg: h > 0.5 ? LAV : "#4750b0", bg: BOX_BG })
    }
    // Eight frames a second is enough for something this slow.
    if (!waiting) {
      waiting = true
      setTimeout(() => {
        waiting = false
        host.redraw()
      }, 125)
    }
    return x + 6
  }
  function drawResult(frame: Frame): void {
    if (resultUntil < 0) resultUntil = frame.time + RESULT_MS
    // Undone, or changed again since: the line isn't true any more.
    if (frame.time >= resultUntil || dirStamp(host.dataDir) !== resultStamp) {
      result = ""
      return
    }
    const W = frame.rect.columns
    const columns = Math.min(W - 2, widthOf(result) + 4)
    const x = Math.max(0, Math.min(W - columns, resultAt.x))
    // The footer says it too: the bar leaves it in view.
    const y = Math.max(0, Math.min(frame.rect.rows - 6, resultAt.y))
    const r = boxAt(frame, { x, y, columns, rows: 3 }, "Ask")
    text(frame, r.x, r.y, truncate(result, r.columns), { fg: TXT.primary, bg: BOX_BG }, r)
  }
  /** The blocks and tasks that weren't there before the change. */
  function drawGlow(frame: Frame): void {
    if (before) {
      const was = before
      fresh = host.things().filter((t) => t.kind !== "text" && !was.includes(t.text)).map((t) => t.text)
      before = null
      glow.set(fresh.length ? 1 : 0)
      glow.to(0)
    }
    if (!glow.moving) return
    const v = glow.update(frame)
    if (v <= 0.02) return
    const bg = GLOW[Math.min(GLOW.length - 1, Math.floor(v * GLOW.length))]
    for (const t of host.things()) if (t.kind !== "text" && fresh.includes(t.text)) light(frame, t, bg)
  }
  function draw(frame: Frame): void {
    spots = []
    drawGlow(frame)
    if (mode === "closed") {
      if (result) drawResult(frame)
      return
    }
    if (mode === "typing") under = host.things().filter((t) => t.kind === "text").map((t) => ({ thing: t, words: wordsUnder(frame, t) }))
    if (hover && !drawing) light(frame, hover, HOVER_BG)
    for (const p of picked) light(frame, p.thing, PICK_BG)
    if (drawing) {
      for (const t of loop.length > 3 ? circled(host.things(), loop) : []) light(frame, t, HOVER_BG)
      drawLoop(frame, canvas, loop, LAV, true)
      return
    }
    drawLoop(frame, canvas, loop, "#5560cc", false)
    drawBar(frame)
  }

  // ---------- keys and mouse ----------
  function mouse(key: Key, frame: Frame): boolean {
    const m = key.mouse
    if (!m) return false
    if (mode === "told" && m.action === "press") {
      close()
      return true
    }
    if (mode !== "typing") return false
    const spot = spots.find((s) => within(s.rect, m.x, m.y))
    const onBar = within(shown, m.x, m.y)
    if (m.action === "move") {
      const t = onBar ? null : thingAt(host.things(), m.x, m.y)
      const line = spot && spot.what === "suggest" ? spot.at : -1
      const same = line === hoverLine && (t === null ? hover === null : hover !== null && sameThing(t, hover) && t.x === hover.x && t.y === hover.y)
      hover = t
      hoverLine = line
      return !same
    }
    if (m.action !== "press" || m.button !== "left") return false
    if (!onBar) return drag.mouse(key, frame)
    if (!spot) return true
    if (spot.what === "chip") {
      picked = picked.filter((_p, i) => i !== spot.at)
      if (!picked.length) loop = []
      changedPick()
    } else if (spot.what === "suggest") put(offers[spot.at] ?? "")
    else {
      const rows = wrapTextRows(value, spot.rect.columns - 1)
      const row = rows[Math.min(rows.length - 1, spot.at + m.y - spot.rect.y)]
      cursor = row.start
      // To the character under the pointer, wide ones counted as they show.
      while (cursor < row.end && widthOf(value.slice(row.start, cursor + 1)) <= m.x - spot.rect.x) cursor++
    }
    return true
  }
  function keys(key: Key, frame: Frame): boolean {
    if (key.name === "mouse") return mouse(key, frame)
    if (mode === "told") {
      close()
      return true
    }
    if (mode === "busy") {
      if (key.name !== "escape") return false
      // What was typed comes back, to change and send again.
      turn++
      turns = []
      mode = "typing"
      put(prompt)
      return true
    }
    // Typing waits for nothing: the bar is where it's going.
    grow.set(1)
    hover = null
    if (key.name === "escape" || (key.name === "char" && key.ctrl && key.base === "k" && !value)) {
      close()
      return true
    }
    if (key.name === "enter" || key.name === "newline") {
      send()
      return true
    }
    if (key.name === "tab") {
      if (!offering() || !offers.length) return false
      const n = offers.length
      const at = offers.indexOf(value)
      put(offers[at < 0 ? (key.shift ? n - 1 : 0) : (at + (key.shift ? n - 1 : 1)) % n])
      return true
    }
    if (!value && !question && (key.name === "left" || key.name === "right")) {
      walk(key.name === "left" ? -1 : 1)
      return true
    }
    if (key.name === "backspace" && !value && picked.length) {
      picked = picked.slice(0, -1)
      if (!picked.length) loop = []
      changedPick()
      return true
    }
    if (history.keys(key)) return true
    const next = editing.edit({ value, cursor }, key)
    if (!next) return false
    if (next.value !== value) {
      error = ""
      history.reset()
    }
    value = next.value.slice(0, 2000)
    cursor = Math.min(next.cursor, value.length)
    return true
  }

  return { open, isOpen: (): boolean => mode !== "closed", draw, keys }
}
