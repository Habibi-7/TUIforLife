// Fails when a tracked file could expose someone's data: emails, home-folder paths, secret
// calendar links, data files, tokens. Run before every commit and in CI: npm run privacy
// A personal deny-list (names, ids you never want in the repo) can live OUTSIDE the repo, one
// word per line, in $USMAN_PRIVACY_DENYLIST or ~/.config/usman/privacy-denylist.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const files = String(execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" })).split("\n").filter(Boolean)
const problems: string[] = []

// Files that are someone's data, wherever they are (examples/ holds the made-up sample).
const DATA_FILE = /(^|\/)(plan-\d{4}-\d{2}-\d{2}\.json|actual-\d{4}-\d{2}-\d{2}\.json|traces-\d{4}-\d{2}-\d{2}\.json|streaks\.json|tasks\.json|import-fizzy\.json|rules\.json|config\.json|connections\.json|cache\.json|\.env(\..*)?)$|(^|\/)log\/.*\.jsonl?$/
for (const f of files) if (DATA_FILE.test(f) && !f.startsWith("examples/data/")) problems.push(`${f}: looks like personal data; keep it out of the repo`)

const ALLOWED_EMAILS = /^(noreply@anthropic\.com|[^@]+@example\.(com|org|net)|[^@]+@users\.noreply\.github\.com)$/i
const checks: { what: string; re: RegExp; ok?: (m: string) => boolean }[] = [
  { what: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ok: (m) => ALLOWED_EMAILS.test(m) || /%40example\.com/.test(m) },
  { what: "home-folder path", re: /\/(Users|home)\/(?!runner\b)[A-Za-z0-9._-]+\//g },
  { what: "secret calendar link", re: /calendar\.google\.com\/calendar\/ical\/[^\s"'`]+\/private-[0-9a-f]{8,}/g, ok: (m) => /example\.com/.test(m) && /private-0123456789abcdef/.test(m) },
  { what: "secret calendar link", re: /(outlook\.(office365|live)\.com\/owa\/calendar\/[0-9a-f-]{20,}|p\d+-caldav\.icloud\.com\/published\/[^\s"'`]+)/g },
  { what: "token", re: /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9-]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g },
]

const denyPath = process.env.USMAN_PRIVACY_DENYLIST || join(homedir(), ".config", "usman", "privacy-denylist")
const deny = existsSync(denyPath)
  ? readFileSync(denyPath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
  : []

const SKIP = /\.(png|ppm|jpg|jpeg|gif|dat)$|^package-lock\.json$|^scripts\/privacy-check\.ts$/
for (const f of files) {
  if (SKIP.test(f) || !existsSync(f)) continue
  const text = readFileSync(f, "utf8")
  const lineOf = (i: number) => text.slice(0, i).split("\n").length
  for (const c of checks) {
    for (const m of text.matchAll(c.re)) if (!c.ok || !c.ok(m[0])) problems.push(`${f}:${lineOf(m.index ?? 0)}: ${c.what}`)
  }
  const lower = text.toLowerCase()
  for (const w of deny) {
    const i = lower.indexOf(w.toLowerCase())
    if (i >= 0) problems.push(`${f}:${lineOf(i)}: a word from your private deny-list`)
  }
}

if (problems.length) {
  console.error(`privacy check failed (${problems.length}):\n  ${problems.join("\n  ")}`)
  process.exit(1)
}
console.log(`privacy check passed: ${files.length} files${deny.length ? `, ${deny.length} private words` : ""}`)
