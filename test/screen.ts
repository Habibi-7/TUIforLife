// The dashboard drawn headlessly as plain text: the one renderer behind the snapshot test,
// npm run snap (rewrite the snapshots) and npm run see (look at a screen without saving it).
// The calendars and cards are stubbed and ActivityWatch is off, so it runs offline and the same everywhere.
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestApp } from "tui"
import { TEST_CONFIG, quiet } from "./setup.ts"
import { makeClock } from "../src/model.ts"
import { createUsman } from "../src/view.ts"

const root = join(import.meta.dirname, "..")
/** The sizes the dashboard is designed for, and the snapshot files' names. */
export const SIZES: [number, number][] = [[140, 45], [120, 40], [100, 30]]
export const SNAPSHOTS = join(root, "test", "snapshots")
export const snapshotFile = (columns: number, rows: number): string => join(SNAPSHOTS, `${columns}x${rows}.txt`)

/** The example data (or the folder `from`) at `columns`×`rows` after pressing `keys`, trailing spaces trimmed. */
export function renderScreen(columns: number, rows: number, keys: string[] = [], now = "2026-12-09T13:30", from = join(root, "examples", "data")): string {
  // Some keys save, so they get a copy: the example data stays as it is.
  const dataDir = mkdtempSync(join(tmpdir(), "usman-screen-"))
  cpSync(from, dataDir, { recursive: true })
  const usman = createUsman({
    dataDir,
    assetsDir: join(root, "assets"),
    clock: makeClock(now),
    config: TEST_CONFIG,
    fetchEvents: quiet.fetchEvents,
    open: async () => {},
  })
  const app = createTestApp({ columns, rows, view: usman.view, keys: usman.keys })
  // "wait" lets what's moving come to rest; "+8" goes on by 8 frames.
  for (const k of keys) {
    if (/^\+\d+$/.test(k)) for (let i = 0; i < Number(k); i++) app.advance(16)
    else if (k === "wait") for (let i = 0; i < 150; i++) app.advance(16)
    else app.press(k)
  }
  const out = app.screen().map((l) => l.replace(/\s+$/, "")).join("\n") + "\n"
  rmSync(dataDir, { recursive: true, force: true })
  return out
}
