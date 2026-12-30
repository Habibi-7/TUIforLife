// The levers' and habits' squares as pictures. Run: npm test
import assert from "node:assert/strict"
import { test } from "node:test"
import { squarePixels } from "../src/squares.ts"

test("a square is as wide as it's tall, with a gap around it and rounded corners", () => {
  for (const [w, h] of [[48, 34], [32, 34], [16, 34], [8, 17]]) {
    const px = squarePixels("#9aa5ff", w, h)
    const alpha = (x: number, y: number) => px[(y * w + x) * 4 + 3]
    const mid = [Math.floor(w / 2), Math.floor(h / 2)]
    let wide = 0
    let tall = 0
    for (let x = 0; x < w; x++) if (alpha(x, mid[1])) wide++
    for (let y = 0; y < h; y++) if (alpha(mid[0], y)) tall++
    assert.equal(wide, tall, `${w}x${h}`)
    assert.ok(tall < h - 2, "a gap above and below")
    assert.deepEqual([...px.slice((mid[1] * w + mid[0]) * 4, (mid[1] * w + mid[0]) * 4 + 4)], [0x9a, 0xa5, 0xff, 255])
    const x0 = Math.floor((w - wide) / 2)
    const y0 = Math.floor((h - tall) / 2)
    assert.ok(alpha(x0, y0) < 255, "the corner is rounded")
  }
})
