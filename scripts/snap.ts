// Renders usman headlessly at the three target sizes and saves plain text to test/snapshots/.
// The calendars and cards are stubbed, so it runs offline. Run: npm run snap
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createTestApp } from "tui"
import { TEST_CONFIG, quiet } from "../test/setup.ts"
import { makeClock } from "../src/model.ts"
import { createUsman } from "../src/view.ts"

const root = join(import.meta.dirname, "..")
const out = join(root, "test", "snapshots")
mkdirSync(out, { recursive: true })
const keys = (process.env.KEYS || "").split(",").filter(Boolean)
const sizes = process.argv.length > 2 ? process.argv.slice(2).map((s) => s.split("x").map(Number)) : [[140, 45], [120, 40], [100, 30]]
for (const [columns, rows] of sizes) {
  const usman = createUsman({
    dataDir: join(root, "examples", "data"),
    assetsDir: join(root, "assets"),
    clock: makeClock(process.env.NOW || "2026-12-09T13:30"),
    config: TEST_CONFIG,
    fetchEvents: quiet.fetchEvents,
    fetchCards: quiet.fetchCards,
    open: async () => {},
  })
  const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
  for (const k of keys) app.press(k)
  const screen = app.screen().map((l) => l.replace(/\s+$/, "")).join("\n") + "\n"
  writeFileSync(join(out, `${columns}x${rows}.txt`), screen)
  if (process.env.PRINT !== "0") console.log(`----- ${columns}x${rows}\n${screen}`)
}
