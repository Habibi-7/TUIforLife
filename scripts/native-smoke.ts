// Runs the same CLI session under Node (node app.ts) and the native binary (./usman, from
// npm run build) on two copies of the sample data, and fails unless both give the same output,
// the same exit codes and the same files. The tests only run under Node; this is what checks
// the binary people install. It also walks the dashboard through every key in both builds. Run: npm run build && npm run smoke [-- path/to/binary]
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = join(import.meta.dirname, "..")
const binary = process.argv[2] ?? join(root, "usman")
if (!existsSync(binary)) {
  console.error(`no native binary at ${binary}; run npm run build first`)
  process.exit(1)
}

// Reads and writes on the sample day, a new day, the config, what happened, and two failures.
const session: string[][] = [
  ["day", "2026-12-09"],
  ["now"],
  ["score"],
  ["check"],
  ["schema"],
  ["plan", "set", "2026-12-09", "--signal", "Smoke test", "--next", "Compare outputs"],
  ["plan", "set", "2026-12-09", "--reminder", ""],
  ["plan", "add", "2026-12-10", "--start", "09:00", "--end", "10:30", "--title", "Deep work", "--kind", "lever", "--lever", "Build", "--card", "33"],
  ["plan", "edit", "2026-12-10", "09:00", "--end", "11:00"],
  ["plan", "edit", "2026-12-09", "11:00", "--skip"],
  ["score"],
  ["add", "2026-12-11", "Deep work", "09:00-10:00"],
  ["edit", "2026-12-11", "Deep", "10:00-11:00", "--lane", "habit"],
  ["rm", "2026-12-09", "22:50"],
  ["move", "Math", "2026-12-12", "16:00", "--from", "2026-12-09"],
  ["did", "2026-12-09", "Biology", "10:05-10:50", "--why", "Bus was late"],
  ["edit", "2026-12-09", "Usman project", "--missed", "--why", "Too tired"],
  ["did", "rm", "2026-12-09", "10:05-10:10"],
  ["did", "2026-12-09", "11:00-11:30", "Library shift", "11:30-12:00", "Lunch"],
  ["config", "set", "name", "Sam"],
  ["config", "set", "fizzy.board", "b1"],
  ["config", "set", "fizzy.columns", '["Now","Next"]'],
  ["config"],
  ["habit", "add", "Juggling"],
  ["habit"],
  ["score"],
  ["day", "2026-12-11"],
  ["plan", "edit", "2026-12-09", "99:00", "--end", "10:00"],
  ["plan", "add", "2026-12-12", "--start", "10:00", "--end", "09:00", "--title", "Backwards"],
]

// Block ids are random; everything else must match exactly.
const normalize = (s: string) => s.replace(/\bb_[a-z0-9]+\b/g, "b_ID").replace(/\/[^\s"]*usman-smoke-[^/\s"]+/g, "<data>")

interface Ran {
  status: number | null
  stdout: string
  stderr: string
  error: string
}
/** Runs a program without waiting in line: both builds, and both screen sizes, go at the same time. */
function start(command: string, args: string[], timeout: number, env: Record<string, string | undefined> = process.env): Promise<Ran> {
  return new Promise((done) => {
    const p = spawn(command, args, { cwd: root, env, timeout, stdio: ["ignore", "pipe", "pipe"] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    p.stdout?.on("data", (b: Buffer) => out.push(b))
    p.stderr?.on("data", (b: Buffer) => err.push(b))
    const end = (status: number | null, error: string) => done({ status, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), error })
    p.on("error", (e) => end(null, String(e)))
    p.on("close", (code, signal) => end(code, signal ? `stopped by ${signal}` : ""))
  })
}

async function runAll(command: string[], label: string) {
  const data = mkdtempSync(join(tmpdir(), `usman-smoke-${label}-`))
  cpSync(join(root, "examples", "data"), data, { recursive: true })
  const env = { PATH: process.env.PATH, HOME: data, USMAN_DATA: data, NOW: "2026-12-09T13:30", TZ: "America/New_York" }
  const results: { args: string[]; code: number | null; out: string; err: string }[] = []
  // One after another: each command reads what the ones before it wrote.
  for (const args of session) {
    const r = await start(command[0], [...command.slice(1), ...args, "--json"], 30000, env)
    results.push({ args, code: r.status, out: normalize(r.stdout), err: r.error })
  }
  const files = Object.fromEntries(
    readdirSync(data)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => [f, normalize(readFileSync(join(data, f), "utf8"))]),
  )
  return { results, files }
}

const built = mkdtempSync(join(tmpdir(), "usman-walk-build-"))
const SIZES = ["140x45", "100x30"]
const walkAll = async (command: string, args: string[]): Promise<Ran> => {
  const parts = await Promise.all(SIZES.map((size) => start(command, [...args, size], 120000)))
  const bad = parts.find((p) => p.status !== 0)
  return { status: bad ? (bad.status ?? 1) : 0, stdout: parts.map((p) => p.stdout).join(""), stderr: parts.map((p) => p.stderr || p.error).join(""), error: "" }
}
const [node, native, a, { make, b }] = await Promise.all([
  runAll([process.execPath, join(root, "app.ts")], "node"),
  runAll([binary], "native"),
  walkAll(process.execPath, [join(root, "scripts", "walk.ts")]),
  start(join(root, "node_modules", ".bin", "scriptc"), ["build", join(root, "scripts", "walk.ts"), "-o", join(built, "walk")], 600000).then(async (make) => ({ make, b: make.status === 0 ? await walkAll(join(built, "walk"), []) : make })),
])

const problems: string[] = []
node.results.forEach((n, i) => {
  const b = native.results[i]
  const cmd = `usman ${n.args.join(" ")}`
  if (n.err || b.err) problems.push(`${cmd}: did not run (${n.err || b.err})`)
  if (n.code !== b.code) problems.push(`${cmd}: exit ${n.code} under Node, ${b.code} native`)
  if (n.out !== b.out) problems.push(`${cmd}: output differs\n    node:   ${n.out.slice(0, 300)}\n    native: ${b.out.slice(0, 300)}`)
})
for (const f of new Set([...Object.keys(node.files), ...Object.keys(native.files)])) {
  if (node.files[f] !== native.files[f]) problems.push(`${f}: written differently by Node and native`)
}

// The dashboard: every key and form (scripts/walk.ts), compiled and under Node, screen by screen.
let screens = 0
if (make.status !== 0) problems.push(`scripts/walk.ts didn't compile: ${(make.stderr + make.stdout).slice(-600)}`)
else {
  if (a.status !== 0) problems.push(`the dashboard walk failed under Node: ${a.stderr.slice(-600)}`)
  if (b.status !== 0) problems.push(`the dashboard crashed in the native build: ${b.stderr.slice(0, 600)}`)
  const [as, bs] = [a.stdout.split("----- "), b.stdout.split("----- ")]
  screens = as.length - 1
  const at = as.findIndex((s, i) => s !== bs[i])
  if (at >= 0) {
    const [x, y] = [as[at].split("\n"), (bs[at] ?? "").split("\n")]
    const line = x.findIndex((l, i) => l !== y[i])
    problems.push(`dashboard screen ${at} (${x[0]}) differs, line ${line}\n    node:   ${x[line]}\n    native: ${y[line] ?? "(nothing)"}`)
  }
}
rmSync(built, { recursive: true, force: true })

const expectFail = session.length - 2
if (node.results.slice(0, expectFail).some((r) => r.code !== 0)) problems.push(`a command that should succeed failed under Node: ${node.results.filter((r, i) => i < expectFail && r.code !== 0).map((r) => r.args.join(" ")).join("; ")}`)
if (node.results.slice(expectFail).some((r) => r.code === 0)) problems.push("a command that should fail succeeded")

if (problems.length) {
  console.error(`native smoke failed (${problems.length}):\n  ${problems.join("\n  ")}`)
  process.exit(1)
}
console.log(`native smoke passed: ${session.length} commands, ${Object.keys(node.files).length} files and ${screens} dashboard screens identical under Node and ${binary.replace(root + "/", "")}`)
