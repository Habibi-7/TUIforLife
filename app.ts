// usman: the daily dashboard, and a CLI for agents.
//   usman            opens the dashboard
//   usman <command>  reads or changes the data (usman help lists the commands)
// Run with `node app.ts`, or build a native binary with `npx scriptc build app.ts -o usman`.
// NOW="2026-12-09T13:30" fakes the clock (wall time in your configured time zone).
import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { runApp } from "tui"
import { fetchAw, fetchAwSync } from "./src/aw.ts"
import { runCli } from "./src/cli.ts"
import { applyConfig, type Config, defaultConfig, readConfig } from "./src/config.ts"
import { followPlaying } from "./src/connect-music.ts"
import { readKeys } from "./src/connect-web.ts"
import { addDays, makeClock } from "./src/model.ts"
import { fetchEvents, fetchEventsSync, openUrl, pickPictures } from "./src/sources.ts"
import { findDataDir } from "./src/store.ts"
import { createThinker } from "./src/think.ts"
import { createWebThinker, labelOf } from "./src/think-web.ts"
import { addTraces } from "./src/traces.ts"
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

// What the Mac's Music and Spotify apps play, asked every 20 seconds, only when turned on.
const music = config.playing && process.platform === "darwin" ? followPlaying((t) => {
  try {
    addTraces(dataDir, [t])
  } catch {
    // A broken traces file is shown where the layers are; a song isn't worth stopping for.
  }
}) : null
// Garmin, Google Health and Last.fm: brought in now, every 15 minutes and on r, by a second usman, so a slow
// answer never holds up the screen. The day's file is read again when it changes.
let syncing: Promise<string> | null = null
/** Today and yesterday, or the one day given. Answers with what went wrong, or "". */
const bringIn = (day: string): Promise<string> => {
  const keys = readKeys(dataDir)
  if (process.env.NOW || configError || (!keys.garmin && !(keys.google && keys.google.refresh) && !config.lastfm)) return Promise.resolve("")
  // One at a time: another day waits for the round that's running, the same days share it.
  if (syncing) return day ? syncing.then((): Promise<string> => bringIn(day)) : syncing
  const self = /\.[jt]s$/.test(process.argv[1] || "") ? [process.argv[1]] : []
  const asked = new Promise<string>((resolve) => {
    execFile(process.execPath, self.concat(["sync-layers"], day ? [day] : []), { encoding: "utf8", timeout: 5 * 60000, maxBuffer: 1024 * 1024, env: { ...process.env, USMAN_DATA: dataDir } }, (err, stdout, stderr) => {
      syncing = null
      // The first line is what came in; a service that failed has its own line after it.
      const wrong = err ? stderr.trim() || "the connectors didn't answer" : stdout.trim().split("\n").slice(1).join("; ")
      resolve(wrong.replace(/^usman: /, "").replace(/\n/g, "; "))
    })
  })
  syncing = asked
  return asked
}
// The art ships in assets/ beside the app or the binary.
const assetsDir = [dirname(process.argv[1] || ""), dirname(process.execPath)].map((d) => join(d, "assets")).find((d) => existsSync(d))
// Asking goes to the service they gave a key for, or else through their own claude command.
const aiKey = readKeys(dataDir).ai
const usman = createUsman({
  dataDir,
  assetsDir,
  clock,
  config,
  configError,
  fetchEvents: (ymd) => fetchEvents(config, ymd),
  fetchAw,
  syncAll: (ymd: string): Promise<string> => {
    if (music) void music.poll()
    return bringIn(ymd < addDays(clock().ymd, -1) ? ymd : "")
  },
  think: !config.ai.on ? null : aiKey ? createWebThinker(aiKey) : createThinker({ bin: config.ai.bin ?? "claude", model: config.ai.model }),
  asks: aiKey ? `${labelOf(aiKey)} with your key` : undefined,
  open: openUrl,
  pickPictures: process.platform === "darwin" ? pickPictures : undefined,
  writeCache: true,
})
// The mouse with its motion: blocks are dragged, and the menu follows the pointer. Shift- or Option-drag still selects text.
const app = runApp({ view: usman.view, keys: usman.keys, mouse: true })
// Redraw every second: the clock ticks, and files an agent changed are re-read.
// Every 5 minutes it also fetches the calendars again, and a fetch brings the day's plan up to date.
const tick = setInterval(() => {
  usman.tick()
  app.redraw()
}, 1000)
if (music) void music.poll()
const listen = setInterval(() => {
  if (music) void music.poll()
}, 20000)
void bringIn("")
const bring = setInterval(() => {
  void bringIn("")
}, 15 * 60000)
usman.start(
  () => app.redraw(),
  () => {
    clearInterval(tick)
    app.stop()
  },
)
await app.done()
clearInterval(tick)
clearInterval(listen)
clearInterval(bring)
if (music) music.stop()
process.exit(0)
