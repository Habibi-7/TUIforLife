// The dashboard must draw exactly what test/snapshots/ holds. A change to the screen that you
// meant: run npm run snap and read the diff before committing it.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { SIZES, renderScreen, snapshotFile } from "./screen.ts"

for (const [columns, rows] of SIZES) {
  test(`the dashboard at ${columns}x${rows} matches its snapshot`, () => {
    const want = readFileSync(snapshotFile(columns, rows), "utf8")
    assert.equal(renderScreen(columns, rows), want, `screen differs from test/snapshots/${columns}x${rows}.txt; if you meant it, run npm run snap`)
  })
}
