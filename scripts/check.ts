// The static gate, run in CI and before every commit: npm run check
// - app.ts and all it imports must type-check, and must not behave differently once compiled
//   natively than under Node (scriptc's "divergences", e.g. SC6014 key order).
// - Tests and scripts must type-check. They only run under Node, so what scriptc can't compile
//   natively in them (SC2xxx) is fine; a TypeScript error is not.
// - Blocks and plans are copied only with rowOf and planOf.
// Node runs .ts files without checking their types, so without this nothing ever does.
import { execFile } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

const root = join(import.meta.dirname, "..")
const scriptc = join(root, "node_modules", ".bin", "scriptc")
const run = promisify(execFile)

interface Diagnostic {
  code: string
  category: string
  severity: string
  file: string
  line: number
  column: number
  message: string
}

async function coverage(entry: string, failOn: string[]): Promise<{ failed: boolean; diagnostics: Diagnostic[] }> {
  const args = ["coverage", entry, "--print", "diagnostics", ...failOn.flatMap((f) => ["--fail-on", f])]
  // scriptc exits 1 when it finds what --fail-on names; the JSON on stdout says what.
  const out = await run(scriptc, args, { cwd: root, maxBuffer: 64 << 20 }).catch((e: { stdout?: string; message: string }) => {
    if (!e.stdout) throw new Error(`scriptc coverage ${entry} failed: ${e.message}`)
    return { stdout: e.stdout, failed: true }
  })
  const { diagnostics } = JSON.parse(out.stdout) as { diagnostics: Diagnostic[] }
  return { failed: "failed" in out, diagnostics }
}

const where = (d: Diagnostic) => `${d.file.replace(root + "/", "")}:${d.line}:${d.column}`
const typeErrors = (ds: Diagnostic[]) => ds.filter((d) => d.severity === "error" && d.category === "invalid-source")

const nodeOnly = [
  ...readdirSync(join(root, "test")).filter((f) => f.endsWith(".ts")).map((f) => `test/${f}`),
  ...readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".ts")).map((f) => `scripts/${f}`),
]
// Four at a time: each is a compiler using several cores, and twenty at once stall the machine.
const jobs = [() => coverage("app.ts", ["divergences"]), ...nodeOnly.map((f) => () => coverage(f, []))]
const results: { failed: boolean; diagnostics: Diagnostic[] }[] = []
let next = 0
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (next < jobs.length) {
      const i = next++
      results[i] = await jobs[i]()
    }
  }),
)
const [app, ...rest] = results

const problems: string[] = []
for (const d of app.diagnostics) if (d.severity === "error" || d.category === "divergence") problems.push(`${where(d)}: ${d.code} ${d.message}`)
if (app.failed && !problems.length) problems.push("app.ts: scriptc coverage --fail-on divergences failed; run it to see why")
for (const r of rest) for (const d of typeErrors(r.diagnostics)) problems.push(`${where(d)}: ${d.code} ${d.message}`)
// A block or a day's plan is copied only with rowOf (model.ts) or planOf (store.ts): a literal
// that lists the fields again misses the next field added, and may list them in another order.
const COPIES = [
  { what: "a block copied field by field; use rowOf(r, { ...changes })", re: /\bstart: [\w?.]+\.start, end: [\w?.]+\.end, title: [^,]+, kind:/ },
  { what: "a plan copied field by field; use planOf(p, { ...changes })", re: /\brows: [^,]+, mode: [\w?.]+\.mode, reminder:/ },
  { what: "a block or plan copied with a spread; use rowOf or planOf", re: /\((r|row|p|plan|file)\): (Row|PlanFile) => \(\{ \.\.\./ },
  { what: "a block or plan built without every field; type it AllOf<Row> / AllOf<PlanFile>, or use rowOf / planOf", re: /: (Row|PlanFile) = \{/ },
]
const sources = ["app.ts", ...readdirSync(join(root, "src")).filter((f) => f.endsWith(".ts")).map((f) => `src/${f}`)]
for (const f of sources) {
  readFileSync(join(root, f), "utf8")
    .split("\n")
    .forEach((line, i) => {
      for (const c of COPIES) if (c.re.test(line)) problems.push(`${f}:${i + 1}: ${c.what}`)
    })
}
const unique = [...new Set(problems)]

if (unique.length) {
  console.error(`check failed (${unique.length}):\n  ${unique.join("\n  ")}`)
  process.exit(1)
}
console.log(`check passed: app.ts type-checks with no native divergences; ${nodeOnly.length} test and script files type-check; no block or plan copied by hand`)
