// usman: the daily dashboard, and a CLI for agents.
//   usman            opens the dashboard
//   usman <command>  reads or changes the data (usman help lists the commands)
// Run with `node app.ts`, or build a native binary with `npx scriptc build app.ts -o usman`.
// NOW="2026-12-09T13:30" fakes the clock (wall time in your configured time zone).
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { runApp } from "tui"
import { fetchAw, fetchAwSync } from "./src/aw.ts"
import { runCli } from "./src/cli.ts"
import { applyConfig, type Config, defaultConfig, readConfig } from "./src/config.ts"
import { makeClock } from "./src/model.ts"
import { fetchCards, fetchEvents, fetchEventsSync, openUrl } from "./src/sources.ts"
import { findDataDir } from "./src/store.ts"
import { createUsman } from "./src/view.ts"

const home = findDataDir({
  env: process.env.USMAN_DATA,
  xdg: process.env.XDG_DATA_HOME,
  home: process.env.HOME || homedir(),
  appDirs: [dirname(process.argv[1] || ""), dirname(process.execPath)],
})
const dataDir = home.dir
if (home.movedFrom) process.stderr.write(`usman: moved your data from ${home.movedFrom} to ${dataDir} (a link stays at the old path)\n`)
const args = process.argv.slice(2)
// The person's setup. A broken config.json: commands report it (exit 3); the dashboard runs on defaults and says so.
let config: Config = defaultConfig()
let configError: string | null = null
try {
  config = readConfig(dataDir)
} catch (err) {
  configError = (err as Error).message
}
applyConfig(config)
const clock = makeClock(process.env.NOW)
/** Whether a command is on the PATH (or is a path that exists). */
const hasCommand = (cmd: string) => {
  if (cmd.includes("/")) return existsSync(cmd)
  try {
    execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", cmd], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

if (args.length) {
  const code = runCli(args, {
    dataDir,
    stray: home.stray,
    config: configError ? undefined : config,
    fetchEvents: fetchEventsSync,
    hasCommand,
    fetchAw: fetchAwSync,
    clock,
    person: process.stdout.isTTY === true,
    out: (s) => process.stdout.write(s + "\n"),
    err: (s) => process.stderr.write(s + "\n"),
    stdin: () => readFileSync("/dev/stdin", "utf8"),
  })
  process.exit(code)
}

// The art ships in assets/ beside the app or the binary.
const assetsDir = [dirname(process.argv[1] || ""), dirname(process.execPath)].map((d) => join(d, "assets")).find((d) => existsSync(d))
const usman = createUsman({
  dataDir,
  assetsDir,
  clock,
  config,
  configError,
  fetchEvents: (ymd) => fetchEvents(config, ymd),
  fetchCards: () => fetchCards(config),
  fetchAw,
  open: openUrl,
  writeCache: true,
})
// The wheel scrolls the lanes (clicks and the wheel only; Shift- or Option-drag still selects text).
const app = runApp({ view: usman.view, keys: usman.keys, mouse: { motion: false } })
// Redraw every second: the clock ticks, and files an agent changed are re-read.
// Every 5 minutes it also fetches the calendars and cards again, and a fetch brings the day's plan up to date.
const tick = setInterval(() => {
  usman.tick()
  app.redraw()
}, 1000)
usman.start(
  () => app.redraw(),
  () => {
    clearInterval(tick)
    app.stop()
  },
)
await app.done()
clearInterval(tick)
process.exit(0)
