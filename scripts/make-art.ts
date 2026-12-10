// Turns the source picture in assets/src/ into small PPM files the app dithers at run time.
// macOS `sips` crops and converts to BMP; this script reads the BMP and box-downsamples it.
// Run: node scripts/make-art.ts
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = join(import.meta.dirname, "..")
const src = join(root, "assets", "src", "hands-of-god-and-adam.png")
const tmp = mkdtempSync(join(tmpdir(), "usman-art-"))

/** BMP (24 or 32 bit, uncompressed) to RGB rows, top first. */
function readBmp(path: string) {
  const b = readFileSync(path)
  const off = b.readUInt32LE(10)
  const w = b.readInt32LE(18)
  const hRaw = b.readInt32LE(22)
  const h = Math.abs(hRaw)
  const bpp = b.readUInt16LE(28)
  const stride = Math.ceil((w * bpp) / 32) * 4
  const rgb = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++) {
    const sy = hRaw > 0 ? h - 1 - y : y
    for (let x = 0; x < w; x++) {
      const p = off + sy * stride + x * (bpp / 8)
      rgb.set([b[p + 2], b[p + 1], b[p]], (y * w + x) * 3)
    }
  }
  return { w, h, rgb }
}

function shrink(img: { w: number; h: number; rgb: Uint8Array }, f: number) {
  const w = Math.floor(img.w / f)
  const h = Math.floor(img.h / f)
  const out = new Uint8Array(w * h * 3)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 3; c++) {
        let s = 0
        for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) s += img.rgb[((y * f + dy) * img.w + x * f + dx) * 3 + c]
        out[(y * w + x) * 3 + c] = Math.round(s / (f * f))
      }
  return { w, h, rgb: out }
}

function make(name: string, crop: [number, number, number, number] | null, factor: number) {
  const bmp = join(tmp, name + ".bmp")
  const args = ["-s", "format", "bmp", src, "--out", bmp]
  if (crop) args.unshift("--cropToHeightWidth", String(crop[0]), String(crop[1]), "--cropOffset", String(crop[2]), String(crop[3]))
  execFileSync("sips", args, { stdio: "ignore" })
  const img = shrink(readBmp(bmp), factor)
  const head = Buffer.from(`P6\n${img.w} ${img.h}\n255\n`)
  writeFileSync(join(root, "assets", name + ".ppm"), Buffer.concat([head, Buffer.from(img.rgb)]))
  console.log(`assets/${name}.ppm ${img.w}x${img.h}`)
}

// The hands of God and Adam, whole (356x234).
make("hands", null, 1)
