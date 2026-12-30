// Photos: a copy kept in <data>/photos without where it was taken, and a small PPM beside it that
// the dashboard can draw. The time comes from the camera's own note (EXIF) when there is one.
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, platform } from "node:os"
import { basename, extname, join } from "node:path"
import { dayOf, isMissing, isoOf, line, type Runner, runProgram, unreadable, wallToMs } from "./connect-common.ts"
import { zoned } from "./model.ts"
import { isDate, privateDir } from "./store.ts"
import { addTraces, photosDir, readTraces, removeTrace, type Trace, traceOf } from "./traces.ts"

const MAX_BYTES = 60 * 1024 * 1024
/** The preview's long side, in pixels. */
const PREVIEW = 480

// ---------- what kind of file ----------
const ascii = (b: Uint8Array, at: number, n: number): string => {
  let s = ""
  for (let i = at; i < at + n && i < b.length; i++) s += String.fromCharCode(b[i])
  return s
}
/** The picture's kind by its first bytes, as a file extension; "" when it isn't a picture. */
export function imageKind(b: Uint8Array): string {
  if (b.length < 16) return ""
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg"
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG") return "png"
  if (ascii(b, 0, 4) === "GIF8") return "gif"
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp"
  if (tiffOrder(b, 0)) return "tiff"
  if (ascii(b, 4, 4) === "ftyp") {
    const brand = ascii(b, 8, 4)
    if (["heic", "heix", "heim", "heis", "hevc", "mif1", "msf1"].includes(brand)) return "heic"
    if (brand === "avif") return "avif"
  }
  return ""
}

// ---------- EXIF ----------
// EXIF is a small TIFF inside the picture, in every format. It's found by its first bytes wherever it is.
/** "II" or "MM" at a TIFF's start: which way round its numbers are. "" when no TIFF starts here. */
function tiffOrder(b: Uint8Array, at: number): string {
  if (b[at] === 0x49 && b[at + 1] === 0x49 && b[at + 2] === 0x2a && b[at + 3] === 0) return "II"
  if (b[at] === 0x4d && b[at + 1] === 0x4d && b[at + 2] === 0 && b[at + 3] === 0x2a) return "MM"
  return ""
}
interface Tiff {
  at: number
  little: boolean
}
interface Entry {
  tag: number
  type: number
  count: number
  /** Where the entry is, and where its value is, in the file. */
  at: number
  value: number
  bytes: number
}
const u16 = (b: Uint8Array, at: number, little: boolean): number => (at + 2 > b.length ? 0 : little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
const u32 = (b: Uint8Array, at: number, little: boolean): number =>
  at + 4 > b.length ? 0 : little ? b[at] + b[at + 1] * 256 + b[at + 2] * 65536 + b[at + 3] * 16777216 : b[at] * 16777216 + b[at + 1] * 65536 + b[at + 2] * 256 + b[at + 3]
const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4]
/** One directory of a TIFF: its entries, none when it doesn't make sense. */
function directory(b: Uint8Array, t: Tiff, offset: number): Entry[] {
  const at = t.at + offset
  const n = u16(b, at, t.little)
  if (offset < 8 || !n || n > 512 || at + 2 + n * 12 > b.length) return []
  const out: Entry[] = []
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12
    const type = u16(b, e + 2, t.little)
    const count = u32(b, e + 4, t.little)
    if (type < 1 || type > 13) return []
    const bytes = count * SIZES[type]
    const value = bytes <= 4 ? e + 8 : t.at + u32(b, e + 8, t.little)
    out.push({ tag: u16(b, e, t.little), type, count, at: e, value, bytes })
  }
  return out
}
/** Every place a TIFF starts. A picture has one or two; the count is capped for files made to waste time. */
function tiffs(b: Uint8Array): Tiff[] {
  const out: Tiff[] = []
  for (let i = 0; i + 8 < b.length && out.length < 2000; i++) {
    if (b[i] !== 0x49 && b[i] !== 0x4d) continue
    const order = tiffOrder(b, i)
    if (order) out.push({ at: i, little: order === "II" })
  }
  return out
}
export interface Exif {
  /** How the camera was held: 1 to 8, as EXIF counts them. */
  orientation: number
  /** "2026-12-09 12:24:00" as the camera's clock said, or "". */
  taken: string
  /** "-05:00", or "" when the camera didn't say. */
  offset: string
}
export function readExif(b: Uint8Array): Exif {
  for (const t of tiffs(b)) {
    const first = directory(b, t, u32(b, t.at + 4, t.little))
    if (!first.length) continue
    let orientation = 1
    let taken = ""
    let offset = ""
    const text = (e: Entry): string => ascii(b, e.value, Math.min(e.bytes, 40)).split("\u0000")[0].trim()
    for (const e of first) {
      if (e.tag === 0x0112) orientation = u16(b, e.value, t.little)
      if (e.tag !== 0x8769) continue
      for (const x of directory(b, t, u32(b, e.value, t.little))) {
        if (x.tag === 0x9003) taken = text(x)
        else if (x.tag === 0x9011 || (x.tag === 0x9010 && !offset)) offset = text(x)
      }
    }
    const m = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(taken)
    return { orientation: orientation >= 1 && orientation <= 8 ? orientation : 1, taken: m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}` : "", offset: /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : "" }
  }
  return { orientation: 1, taken: "", offset: "" }
}

// ---------- taking the place out ----------
function find(b: Uint8Array, s: string, from: number): number {
  const c0 = s.charCodeAt(0)
  for (let i = from; i + s.length <= b.length; i++) {
    if (b[i] !== c0) continue
    let k = 1
    while (k < s.length && b[i + k] === s.charCodeAt(k)) k++
    if (k === s.length) return i
  }
  return -1
}
const blank = (b: Uint8Array, from: number, to: number, by: number): void => {
  for (let i = Math.max(0, from); i < to && i < b.length; i++) b[i] = by
}
/**
 * A copy of the picture without where it was taken. The bytes that say it are blanked in place, so
 * nothing else in the file moves: EXIF's GPS part, XMP and IPTC notes that name a place, and the
 * place in a clip a phone may append. A PNG's notes are left out whole.
 */
export function withoutPlace(original: Uint8Array): Uint8Array {
  const kind = imageKind(original)
  const b = kind === "png" ? plainPng(original) : new Uint8Array(original)
  for (const t of tiffs(b)) {
    let offset = u32(b, t.at + 4, t.little)
    // A TIFF can hold several pictures, one directory after another.
    for (let page = 0; page < 16 && offset; page++) {
      const list = directory(b, t, offset)
      if (!list.length) break
      for (const e of list) {
        if (e.tag !== 0x8825) continue
        const gpsAt = u32(b, e.value, t.little)
        const gps = directory(b, t, gpsAt)
        // The GPS part's own tags run from 0 to 31: anything else is picture data that looks like a TIFF.
        if (!gps.length || gps.some((g) => g.tag > 31)) continue
        for (const g of gps) {
          if (g.bytes > 4) blank(b, g.value, g.value + g.bytes, 0)
          blank(b, g.at, g.at + 12, 0)
        }
        blank(b, t.at + gpsAt, t.at + gpsAt + 2, 0)
      }
      offset = u32(b, t.at + offset + 2 + list.length * 12, t.little)
    }
  }
  for (let at = find(b, "<x:xmpmeta", 0); at >= 0; ) {
    const end = find(b, "</x:xmpmeta>", at)
    const to = end < 0 ? Math.min(b.length, at + 65536) : end + 12
    const note = b.subarray(at, to)
    if (["GPS", "City", "Location", "Country", "State"].some((w) => find(note, w, 0) >= 0)) blank(b, at, to, 32)
    at = find(b, "<x:xmpmeta", to)
  }
  for (let at = find(b, "\u00a9xyz", 0); at >= 0; at = find(b, "\u00a9xyz", at + 4)) {
    const n = u16(b, at + 4, false)
    if (n > 0 && n < 200 && (b[at + 8] === 43 || b[at + 8] === 45)) blank(b, at + 8, at + 8 + n, 32)
  }
  if (kind === "jpg") {
    let at = 2
    while (at + 4 < b.length && b[at] === 0xff && b[at + 1] !== 0xda) {
      const n = u16(b, at + 2, false)
      if (n < 2) break
      // IPTC (city, country) and the overflow part of a long XMP note.
      if (b[at + 1] === 0xed || (b[at + 1] === 0xe1 && find(b.subarray(at + 4, Math.min(b.length, at + 2 + n)), "http://ns.adobe.com/xmp/extension/", 0) === 0)) blank(b, at + 4, at + 2 + n, 0)
      at += 2 + n
    }
  }
  return b
}
/** A PNG without its text and EXIF chunks. */
function plainPng(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length)
  let n = 0
  const keep = (from: number, to: number): void => {
    for (let i = from; i < to; i++) out[n++] = b[i]
  }
  keep(0, 8)
  let at = 8
  while (at + 12 <= b.length) {
    const end = at + 12 + u32(b, at, false)
    if (end > b.length) break
    const name = ascii(b, at + 4, 4)
    if (!["eXIf", "iTXt", "tEXt", "zTXt"].includes(name)) keep(at, end)
    at = end
    if (name === "IEND") break
  }
  return out.slice(0, n)
}

// ---------- the preview ----------
export interface Pixels {
  w: number
  h: number
  rgb: Uint8Array
}
/** An uncompressed BMP, as sips writes them: 24 or 32 bits a pixel. */
export function readBmp(b: Uint8Array): Pixels {
  const bad = (): Error => unreadable("photo", "couldn't be turned into a preview")
  if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4d) throw bad()
  const from = u32(b, 10, true)
  const w = u32(b, 18, true)
  const signed = u32(b, 22, true)
  // A negative height means the rows run from the top.
  const down = signed > 0x7fffffff
  const h = down ? 4294967296 - signed : signed
  const bits = u16(b, 28, true)
  const packed = u32(b, 30, true)
  const size = bits / 8
  const row = Math.floor((bits * w + 31) / 32) * 4
  if ((bits !== 24 && bits !== 32) || (packed !== 0 && packed !== 3) || !w || !h || w > 4096 || h > 4096 || from + row * h > b.length) throw bad()
  // Which byte of a pixel is red, green and blue: said by three masks when packed is 3.
  const place = (at: number, usual: number): number => {
    if (packed !== 3 || bits !== 32) return usual
    const mask = u32(b, at, true)
    return mask === 0xff ? 0 : mask === 0xff00 ? 1 : mask === 0xff0000 ? 2 : mask === 0xff000000 ? 3 : usual
  }
  const r = place(54, 2)
  const g = place(58, 1)
  const bl = place(62, 0)
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    const line0 = from + (down ? y : h - 1 - y) * row
    for (let x = 0; x < w; x++) {
      const s = line0 + x * size
      const d = (y * w + x) * 3
      rgb[d] = b[s + r]
      rgb[d + 1] = b[s + g]
      rgb[d + 2] = b[s + bl]
    }
  }
  return { w, h, rgb }
}
/** The picture turned the way it was held. */
export function upright(p: Pixels, orientation: number): Pixels {
  if (orientation < 2 || orientation > 8) return p
  const swap = orientation >= 5
  const w = swap ? p.h : p.w
  const h = swap ? p.w : p.h
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Where this pixel is in the picture as stored.
      const sx = orientation === 2 || orientation === 3 ? p.w - 1 - x : orientation === 4 ? x : orientation === 5 || orientation === 6 ? y : p.w - 1 - y
      const sy = orientation === 2 ? y : orientation === 3 || orientation === 4 ? p.h - 1 - y : orientation === 5 || orientation === 8 ? x : p.h - 1 - x
      const s = (sy * p.w + sx) * 3
      const d = (y * w + x) * 3
      rgb[d] = p.rgb[s]
      rgb[d + 1] = p.rgb[s + 1]
      rgb[d + 2] = p.rgb[s + 2]
    }
  return { w, h, rgb }
}
function ppmOf(p: Pixels): Uint8Array {
  const head = `P6\n${p.w} ${p.h}\n255\n`
  const out = new Uint8Array(head.length + p.rgb.length)
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i)
  out.set(p.rgb, head.length)
  return out
}
/** The same picture saying it was held upright, so no tool turns it: some do and some don't, and usman turns it itself. */
function facingUp(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b)
  for (const t of tiffs(out))
    for (const e of directory(out, t, u32(out, t.at + 4, t.little)))
      if (e.tag === 0x0112 && e.type === 3 && e.count === 1) {
        blank(out, e.at + 8, e.at + 10, 0)
        out[e.at + (t.little ? 8 : 9)] = 1
      }
  return out
}
/** Makes the small PPM at `to` from a picture: the system's tool opens and shrinks it, the rest is done here. */
function preview(picture: Uint8Array, kind: string, to: string, orientation: number, mac: boolean, run: Runner): void {
  const src = `${to}.${kind}`
  const tmp = `${to}.bmp`
  // HEIC and AVIF hold their turn outside EXIF, and every tool applies that one.
  const turn = kind === "heic" || kind === "avif" ? 1 : orientation
  try {
    writeFileSync(src, turn > 1 ? facingUp(picture) : picture, { mode: 0o600 })
    if (mac) sipsBmp(src, tmp, run)
    else otherBmp(src, tmp, run)
    writeFileSync(to, ppmOf(upright(readBmp(readFileSync(tmp)), turn)), { mode: 0o600 })
  } finally {
    rmSync(src, { force: true })
    rmSync(tmp, { force: true })
  }
}
function sipsBmp(src: string, tmp: string, run: Runner): void {
  try {
    const size = run("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", src], "", 20000)
    const long = Math.max(Number(/pixelWidth: (\d+)/.exec(size)?.[1]) || 0, Number(/pixelHeight: (\d+)/.exec(size)?.[1]) || 0)
    if (!long) throw new Error("no size")
    // -Z would also blow a small picture up.
    run("/usr/bin/sips", (long > PREVIEW ? ["-Z", String(PREVIEW)] : []).concat(["-s", "format", "bmp", src, "--out", tmp]), "", 60000)
    if (!existsSync(tmp)) throw new Error("no picture")
  } catch {
    throw unreadable("photo", "is damaged, or a kind this Mac can't open")
  }
}
function otherBmp(src: string, tmp: string, run: Runner): void {
  const shrink = [`${src}[0]`, "-resize", `${PREVIEW}x${PREVIEW}>`, "-type", "TrueColor", `bmp3:${tmp}`]
  const scale = `scale='min(${PREVIEW},iw)':'min(${PREVIEW},ih)':force_original_aspect_ratio=decrease`
  const tools = [
    { cmd: "magick", args: shrink },
    { cmd: "convert", args: shrink },
    { cmd: "ffmpeg", args: ["-v", "error", "-nostdin", "-y", "-i", src, "-frames:v", "1", "-vf", scale, "-pix_fmt", "bgr24", "-c:v", "bmp", "-f", "image2", "-update", "1", tmp] },
  ]
  let found = false
  for (const t of tools) {
    try {
      run(t.cmd, t.args, "", 60000)
      if (existsSync(tmp) && statSync(tmp).size > 0) return
      found = true
    } catch (err) {
      found = found || !isMissing(err)
    }
  }
  throw unreadable("photo", found ? "is damaged, or a kind that can't be opened here" : "needs ImageMagick or ffmpeg to be shown: install one, then add it again")
}

// ---------- dropped files ----------
/** What a terminal types when files are dropped on it: paths in quotes, with escaped spaces, or as file:// links. */
export function droppedPaths(text: string): string[] {
  const whole = text.trim()
  if (!whole || whole.length > 20000) return []
  // Some terminals paste the bare path, spaces and all.
  if (whole.startsWith("/") && !whole.includes("\n") && existsSync(whole)) return [whole]
  const out: string[] = []
  let word = ""
  let quote = ""
  let some = false
  for (let i = 0; i < whole.length; i++) {
    const c = whole[i]
    if (quote) {
      if (c === quote) quote = ""
      else if (c === "\\" && quote === '"' && i + 1 < whole.length) word += whole[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      some = true
    } else if (c === "\\" && i + 1 < whole.length) {
      word += whole[++i]
      some = true
    } else if (/\s/.test(c)) {
      if (some) out.push(word)
      word = ""
      some = false
    } else {
      word += c
      some = true
    }
  }
  if (some) out.push(word)
  return out.map((p): string => {
    if (p.startsWith("file://")) {
      try {
        return decodeURIComponent(p.slice(7).replace(/^localhost/, ""))
      } catch {
        return p
      }
    }
    return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p
  })
}
const PICTURE = /\.(jpe?g|heic|heif|png|gif|webp|tiff?|avif)$/i
/** The pictures dropped on the terminal, or none when the pasted text is anything else. */
export function droppedPhotos(text: string): string[] {
  const all = droppedPaths(text)
  return all.length && all.every((p) => p.startsWith("/") && PICTURE.test(p) && existsSync(p)) ? all : []
}

// ---------- adding and removing ----------
export interface PhotoOptions {
  /** "YYYY-MM-DD HH:MM" in the app's time zone, over whatever the photo says. */
  at?: string
  /** The block it belongs to, by its blockKey: it stays with it, and `at` is only where it starts. */
  block?: string
  title?: string
  run?: Runner
  /** Whether macOS's own tools are there. */
  mac?: boolean
}
/** Two different 32-bit sums of the bytes as eight letters: enough to tell someone's photos apart. */
function shortHash(b: Uint8Array): string {
  let a = 0x811c9dc5
  let c = 5381
  for (let i = 0; i < b.length; i++) {
    a = Math.imul(a ^ b[i], 0x01000193)
    c = (Math.imul(c, 33) + b[i]) | 0
  }
  return (a >>> 0).toString(36).padStart(7, "0").slice(-5) + (c >>> 0).toString(36).padStart(7, "0").slice(-5)
}
function parseAt(s: string): number {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(s.trim())
  if (!m || !isDate(m[1]) || Number(m[2]) > 23 || Number(m[3]) > 59) throw unreadable("photo.at", 'must be like "2026-12-09 12:24"')
  return wallToMs(m[1], Number(m[2]) * 60 + Number(m[3]))
}
/** When the photo was taken: its own note, else what macOS knows, else the file's date. */
function takenAt(path: string, exif: Exif, mac: boolean, run: Runner): number {
  const wall = (s: string, offset: string): number => {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s)
    if (!m || !isDate(m[1])) return NaN
    if (offset) return Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${offset}`)
    return wallToMs(m[1], Number(m[2]) * 60 + Number(m[3]), Number(m[4]))
  }
  const t = wall(exif.taken, exif.offset)
  if (t > 0) return t
  if (mac) {
    try {
      const m = /creation: (\d{4}):(\d{2}):(\d{2} \d{2}:\d{2}:\d{2})/.exec(run("/usr/bin/sips", ["-g", "creation", path], "", 10000))
      const s = m ? wall(`${m[1]}-${m[2]}-${m[3]}`, "") : NaN
      if (s > 0) return s
    } catch {
      // The next one.
    }
    try {
      const m = /(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})/.exec(run("/usr/bin/mdls", ["-name", "kMDItemContentCreationDate", path], "", 10000))
      const s = m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : NaN
      if (s > 0) return s
    } catch {
      // The file's own date.
    }
  }
  return Math.round(statSync(path).mtimeMs)
}

/** Adds a photo to the day it was taken. The person's own file is only read. Returns the trace and its day. */
export function addPhoto(dataDir: string, path: string, opts: PhotoOptions = {}): { trace: Trace; day: string } {
  const run = opts.run ?? runProgram
  const mac = opts.mac ?? platform() === "darwin"
  const from = droppedPaths(path)[0] ?? ""
  const what = line(basename(from), 60) || "photo"
  if (!from || !existsSync(from)) throw unreadable(what, "no such file")
  const st = statSync(from)
  if (!st.isFile()) throw unreadable(what, "isn't a file")
  if (st.size > MAX_BYTES) throw unreadable(what, "is over 60 MB")
  const at = opts.at ? parseAt(opts.at) : NaN
  const original: Uint8Array = readFileSync(from)
  const kind = imageKind(original)
  if (!kind) throw unreadable(what, "isn't a photo usman can read (JPEG, HEIC, PNG, GIF, WebP, TIFF, AVIF)")
  const exif = readExif(original)
  const when = at > 0 ? at : takenAt(from, exif, mac, run)
  const hash = shortHash(original)
  const w = zoned(new Date(when))
  const name = `${w.ymd}-${String(Math.floor(w.min / 60)).padStart(2, "0")}${String(w.min % 60).padStart(2, "0")}-${hash}`
  const dir = photosDir(dataDir)
  privateDir(dataDir)
  privateDir(dir)
  const copy = join(dir, `${name}.${kind}`)
  const small = join(dir, `${name}.ppm`)
  const had = existsSync(small)
  try {
    const plain = withoutPlace(original)
    writeFileSync(copy, plain, { mode: 0o600 })
    chmodSync(copy, 0o600)
    preview(plain, kind, small, exif.orientation, mac, run)
  } catch (err) {
    if (!had) {
      rmSync(copy, { force: true })
      rmSync(small, { force: true })
    }
    throw err
  }
  const file = basename(from, extname(from))
  // IMG_1234 says nothing: only a name someone chose is a title.
  const chosen = /^(img|dsc|dscn|pxl|image|photo|screenshot|screen shot|[\d\s._-]+$)/i.test(file) || !file ? "Photo" : file.replace(/[_-]+/g, " ")
  const iso = isoOf(when)
  const trace = traceOf({ id: `photo:${hash}`, layer: "photo", start: iso, end: iso, title: line(opts.title ?? chosen, 80) || "Photo", photo: `${name}.ppm`, block: opts.block })
  // The same photo added again, perhaps at another time, moves instead of being there twice.
  const before = findPhotos(dataDir, trace.id)
  addTraces(dataDir, [trace])
  for (const b of before) {
    if (b.day !== dayOf(when)) removeTrace(dataDir, b.day, trace.id)
    if (b.trace.photo !== trace.photo) removeFiles(dataDir, b.trace.photo)
  }
  return { trace, day: dayOf(when) }
}
/** Every photo, or the ones `key` names: an id, a file name, or a title. */
export function findPhotos(dataDir: string, key = ""): { day: string; trace: Trace }[] {
  const out: { day: string; trace: Trace }[] = []
  if (!existsSync(dataDir)) return out
  const k = key.toLowerCase().replace(/^photo:/, "")
  for (const f of readdirSync(dataDir).sort()) {
    const m = /^traces-(\d{4}-\d{2}-\d{2})\.json$/.exec(f)
    if (!m) continue
    for (const t of readTraces(dataDir, m[1])) {
      if (t.layer !== "photo") continue
      if (!k || [t.id.replace("photo:", ""), t.photo, t.photo.replace(/\.ppm$/, ""), t.title.toLowerCase()].includes(k)) out.push({ day: m[1], trace: t })
    }
  }
  return out
}
/**
 * Deletes usman's copies that no day shows any more: photos taken off on the dashboard, where u can
 * still bring them back until the next day. A day that can't be read stops it, so nothing is lost.
 */
export function sweepPhotos(dataDir: string): void {
  const dir = photosDir(dataDir)
  if (!existsSync(dir)) return
  const used = new Set(findPhotos(dataDir).map((p) => p.trace.photo.replace(/\.ppm$/, "")))
  for (const f of readdirSync(dir)) {
    const m = /^(\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9]+)\.[a-z]+$/.exec(f)
    if (m && !used.has(m[1]) && Date.now() - statSync(join(dir, f)).mtimeMs > 24 * 3600000) rmSync(join(dir, f), { force: true })
  }
}
/** Takes a photo off its day and deletes usman's copy. The person's own file isn't touched. */
export function removePhoto(dataDir: string, day: string, t: Trace): void {
  removeTrace(dataDir, day, t.id)
  removeFiles(dataDir, t.photo)
}
function removeFiles(dataDir: string, photo: string): void {
  const dir = photosDir(dataDir)
  const stem = photo.replace(/\.ppm$/, "")
  // Only names usman made itself are deleted.
  if (!/^\d{4}-\d{2}-\d{2}-\d{4}-[a-z0-9]+$/.test(stem) || !existsSync(dir)) return
  for (const f of readdirSync(dir)) if (f.startsWith(`${stem}.`)) rmSync(join(dir, f), { force: true })
}
