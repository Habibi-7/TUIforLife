// The docs can't drift from the code: every usman command they show exists, and the field lists
// in `usman schema` and the skill name every field a block and a day plan have.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { runCli } from "../src/cli.ts"
import { makeClock, rowOf } from "../src/model.ts"
import { newPlan } from "../src/store.ts"

const root = join(import.meta.dirname, "..")
const DOCS = ["README.md", "AGENTS.md", "skills/usman/SKILL.md"]
const read = (f: string) => readFileSync(join(root, f), "utf8")

function schema(): { row: Record<string, unknown>; plan: Record<string, unknown>; commands: { name: string }[] } {
  let out = ""
  const code = runCli(["schema", "--json"], { dataDir: root, clock: makeClock("2026-12-09T13:30"), out: (s) => (out += s), err: () => {}, stdin: () => "" })
  assert.equal(code, 0)
  return JSON.parse(out)
}
/** Every field a block has, from the one builder that must list them all. */
const ROW_FIELDS = Object.keys(rowOf({ start: "09:00", end: "10:00", title: "", kind: "open" }))
/** Every field a day plan has, but its date (the file's name holds it). */
const PLAN_FIELDS = Object.keys(newPlan("2026-12-09")).filter((k) => k !== "date")

/** The code in a doc: fenced blocks and `inline` spans. */
function code(doc: string): string[] {
  const fenced = [...doc.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1])
  const inline = [...doc.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
  return [...fenced, ...inline]
}

test("every usman command the docs show exists", () => {
  const names = new Set([...schema().commands.map((c) => c.name), "help"])
  const bad: string[] = []
  for (const f of DOCS)
    for (const c of code(read(f)))
      for (const m of c.matchAll(/(?:^|[\s|;&(])usman ([a-z]+)(?![\w'])(?: ([a-z]+)(?![\w']))?/gm)) {
        const two = m[2] ? `${m[1]} ${m[2]}` : ""
        if (!names.has(two) && !names.has(m[1])) bad.push(`${f}: usman ${two || m[1]}`)
      }
  assert.deepEqual(bad, [], "the docs show commands usman doesn't have")
})

test("usman schema describes every field of a block and a day plan", () => {
  const s = schema()
  assert.deepEqual(Object.keys(s.row).sort(), [...ROW_FIELDS].sort(), "schema.row vs the Row type")
  for (const k of PLAN_FIELDS) assert.ok(k in s.plan, `schema.plan has no ${k}`)
})

test("the skill's Block line names every field a block has", () => {
  const line = read("skills/usman/SKILL.md").split("\n").find((l) => l.startsWith("- **Block:**"))
  const missing = ROW_FIELDS.filter((k) => !line?.includes(`\`${k}\``))
  assert.deepEqual(missing, [], "add them to the Block line in skills/usman/SKILL.md")
})
