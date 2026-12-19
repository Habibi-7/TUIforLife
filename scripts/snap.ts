// Rewrites test/snapshots/ from the dashboard as it draws now. Run it after a change to the screen
// that you meant, then read the diff: npm test fails while a snapshot differs. Run: npm run snap
import { mkdirSync, writeFileSync } from "node:fs"
import { SIZES, SNAPSHOTS, renderScreen, snapshotFile } from "../test/screen.ts"

mkdirSync(SNAPSHOTS, { recursive: true })
for (const [columns, rows] of SIZES) writeFileSync(snapshotFile(columns, rows), renderScreen(columns, rows))
console.log(`wrote ${SIZES.length} snapshots; review them with git diff test/snapshots`)
