// Prints the dashboard as it draws now, without saving anything: how to look at the screen
// without a terminal. Run: npm run see [-- COLSxROWS ...] [--keys j,j,enter] [--now 2026-12-09T09:00] [--data DIR]
import { SIZES, renderScreen } from "../test/screen.ts"

const args = process.argv.slice(2)
let keys: string[] = []
let now: string | undefined
let data: string | undefined
const sizes: [number, number][] = []
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === "--keys") keys = (args[++i] ?? "").split(",").filter(Boolean)
  else if (a === "--now") now = args[++i]
  else if (a === "--data") data = args[++i]
  else if (/^\d+x\d+$/.test(a)) {
    const [c, r] = a.split("x").map(Number)
    sizes.push([c, r])
  } else {
    console.error(`usage: npm run see -- [COLSxROWS ...] [--keys a,b] [--now YYYY-MM-DDTHH:MM] [--data DIR]; got ${a}`)
    process.exit(2)
  }
}
for (const [columns, rows] of sizes.length ? sizes : SIZES.slice(0, 1)) {
  console.log(`----- ${columns}x${rows}${keys.length ? ` after ${keys.join(",")}` : ""}`)
  process.stdout.write(renderScreen(columns, rows, keys, now, data))
}
