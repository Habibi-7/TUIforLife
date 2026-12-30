// Setup and connections: config.json, calendars from secret links, permissions, older files.
import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fetched, heyEvent, TEST_CONFIG } from "./setup.ts"
import type { Io } from "../src/args.ts"
import { runCli } from "../src/cli.ts"
import { checkConfig, configPath, readConfig } from "../src/config.ts"
import { makeClock, type Row } from "../src/model.ts"
import { checkRow, planPath, readPlan, syncPlan } from "../src/store.ts"

const SECRET = "https://calendar.google.com/calendar/ical/sam%40example.com/private-0123456789abcdef/basic.ics"

function run(dataDir: string, line: string[], more: Partial<Io> = {}) {
  let out = ""
  let err = ""
  const code = runCli([...line, "--json"], { dataDir, clock: makeClock("2026-12-09T13:30"), out: (s) => (out += s), err: (s) => (err += s), stdin: () => "", ...more })
  return { code, json: JSON.parse(out), out, err }
}
const fresh = () => join(mkdtempSync(join(tmpdir(), "usman-cfg-")), "data")

test("init makes a private folder and config; no config at all still works", () => {
  const d = fresh()
  assert.equal(run(d, ["now"]).code, 0, "works with no setup")
  const r = run(d, ["init", "--name", "Sam", "--tz", "Europe/Berlin"])
  assert.equal(r.code, 0)
  assert.equal(r.json.config.timeZone, "Europe/Berlin")
  assert.equal(statSync(d).mode & 0o777, 0o700)
  assert.equal(statSync(configPath(d)).mode & 0o777, 0o600)
  assert.equal(run(d, ["init", "--tz", "Mars/Olympus"]).code, 3)
  assert.equal(readConfig(d).name, "Sam", "a second init keeps what it isn't given")
  // A folder that already existed, open to others: doctor fails it, init tightens it.
  chmodSync(d, 0o755)
  assert.equal(run(d, ["doctor", "--offline"], { hasCommand: () => true }).code, 3)
  assert.equal(run(d, ["init"]).code, 0)
  assert.equal(statSync(d).mode & 0o777, 0o700)
})

test("calendar add: a secret link read from stdin is stored privately and never printed", () => {
  const d = fresh()
  const r = run(d, ["calendar", "add", "School", "--ics", "-", "--kind", "open"], { stdin: () => SECRET + "\n" })
  assert.equal(r.code, 0)
  assert.ok(!r.out.includes("private-0123456789abcdef"), "not in the output")
  assert.ok(r.out.includes("calendar.google.com/…(hidden)"))
  assert.equal(readConfig(d).ics[0].url, SECRET, "stored whole")
  assert.equal(statSync(configPath(d)).mode & 0o777, 0o600)
  for (const cmd of [["calendars"], ["config"], ["schema"]]) assert.ok(!run(d, cmd).out.includes("private-0123"), `${cmd} hides it`)
  // webcal:// works; other schemes and duplicates don't.
  assert.equal(run(d, ["calendar", "add", "Work", "--ics", "webcal://example.com/a.ics"]).code, 0)
  assert.equal(readConfig(d).ics[1].url, "https://example.com/a.ics")
  assert.equal(run(d, ["calendar", "add", "Bad", "--ics", "file:///etc/passwd"]).code, 3)
  assert.equal(run(d, ["calendar", "add", "school", "--ics", "https://example.com/b.ics"]).code, 3)
  assert.equal(run(d, ["calendar", "rm", "Work"]).code, 0)
  assert.deepEqual(run(d, ["calendars"]).json.calendars.map((c: { name: string }) => c.name), ["School"])
})

test("a broken config is a data error naming the field; check reports it", () => {
  const d = fresh()
  run(d, ["init"])
  writeFileSync(configPath(d), JSON.stringify({ timeZone: "America/New_York", cardsUrl: "https://x.com/no-placeholder" }))
  const r = run(d, ["config"])
  assert.equal(r.code, 3)
  assert.equal(r.json.error.field, "config.cardsUrl")
  assert.equal(run(d, ["check"]).code, 3)
  assert.throws(() => checkConfig({ ics: [{ name: "A", url: "https://a/x", color: "red" }] }), /color/)
})

test("config set: cards link, the card board, private windows", () => {
  const d = fresh()
  assert.equal(run(d, ["config", "set", "cardsUrl", "https://cards.example.com/{n}"]).code, 0)
  assert.equal(run(d, ["config", "set", "fizzy.columns", '["Now"]']).code, 2, "board first")
  assert.equal(run(d, ["config", "set", "fizzy.board", "b1"]).code, 0)
  assert.equal(run(d, ["config", "set", "fizzy.columns", '["Now"]']).code, 0)
  assert.equal(run(d, ["config", "set", "private.patterns", '["^Diary"]']).code, 0)
  const c = readConfig(d)
  assert.deepEqual([c.cardsUrl, c.fizzy?.board], ["https://cards.example.com/{n}", "b1"])
  assert.deepEqual([c.fizzy?.columns, c.private.patterns], [["Now"], ["^Diary"]])
  assert.equal(run(d, ["config", "set", "fizzy.board", ""]).code, 0)
  assert.equal(readConfig(d).fizzy, undefined, "'' turns the card panel off")
  assert.equal(run(d, ["config", "set", "nope", "x"]).code, 2)
})

test("doctor: says what's set up, offline, without links", () => {
  const d = fresh()
  run(d, ["init"])
  run(d, ["calendar", "add", "School", "--ics", SECRET])
  const r = run(d, ["doctor", "--offline"], { hasCommand: () => true })
  assert.equal(r.code, 0)
  const names = r.json.checks.map((c: { name: string }) => c.name)
  for (const n of ["data folder", "config", "time zone", "curl", "card links"]) assert.ok(names.includes(n), n)
  assert.ok(!r.out.includes("private-0123"))
  const broken = run(d, ["doctor", "--offline"], { hasCommand: () => false })
  assert.equal(broken.code, 3, "a missing tool fails the check")
})

test("sync: no calendars is a usage error; a calendar that fails leaves the plan alone", () => {
  const d = fresh()
  run(d, ["plan", "add", "today", "--start", "09:00", "--end", "10:00", "--title", "Tennis", "--kind", "open"])
  assert.equal(run(d, ["sync"]).code, 2)
  const before = readFileSync(planPath(d, "2026-12-09"), "utf8")
  const r = run(d, ["sync"], { config: TEST_CONFIG, fetchEvents: () => ({ events: [], sources: [], errors: ["HEY: timed out"] }) })
  assert.equal(r.code, 1)
  assert.match(r.json.error.message, /left alone/)
  assert.equal(readFileSync(planPath(d, "2026-12-09"), "utf8"), before)
  assert.equal(run(d, ["sync"], { config: TEST_CONFIG, fetchEvents: () => fetched([heyEvent(5, "Tennis", "14:00", "15:00")]) }).code, 0)
  assert.equal(readPlan(d, "2026-12-09")!.rows[0].event, "hey:5")
})

test("older files: a bare HEY event number reads as hey:N; blocks of a disconnected calendar stay", () => {
  const d = fresh()
  run(d, ["plan", "add", "today", "--start", "09:00", "--end", "10:00", "--title", "Class", "--kind", "open"])
  const raw = JSON.parse(readFileSync(planPath(d, "2026-12-09"), "utf8"))
  raw.rows[0].event = 184488871
  writeFileSync(planPath(d, "2026-12-09"), JSON.stringify(raw))
  const plan = readPlan(d, "2026-12-09")!
  assert.equal(plan.rows[0].event, "hey:184488871")
  // Only an iCal calendar is set up now: the HEY block is left as it is, not deleted.
  const s = syncPlan(plan, [], "2026-12-09", ["ics:School"])
  assert.deepEqual(s.plan.rows.map((r: Row) => r.title), ["Class"])
  assert.equal(syncPlan(plan, [], "2026-12-09", ["hey"]).plan.rows.length, 0, "while HEY is set up, a vanished event takes its block")
  assert.equal(statSync(planPath(d, "2026-12-09")).mode & 0o777, 0o600, "data files are private")
})

test("fixed was a kind once: files, calendars and commands that still say it mean life", () => {
  const d = fresh()
  assert.equal(checkRow({ start: "09:00", end: "10:00", title: "Class", kind: "fixed" }).kind, "open")
  assert.equal(checkConfig({ ics: [{ name: "School", url: "https://example.com/a.ics", kind: "fixed" }] }).ics[0].kind, "open")
  assert.equal(run(d, ["add", "today", "Class", "09:00-10:00", "--lane", "fixed"]).code, 0)
  assert.equal(readPlan(d, "2026-12-09")?.rows[0].kind, "open")
})
