// Asking with a key instead of the `claude` command: Anthropic, OpenAI, Gemini, OpenRouter, or any
// address that answers the way OpenAI's chat completions do, such as a model on this computer. The
// answer is only words, exactly as from `claude`: src/ask-allow.ts decides what it may do.
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Think } from "./ask.ts"
import { isMissing, type Runner } from "./connect-common.ts"
import { type AiKey, type Answer, type Ask, ask, curlArgs, curlHead, listOf, objOf, readCurl, textOf } from "./connect-web.ts"
import { SCHEMA, SYSTEM, TIMEOUT_MS } from "./think.ts"

/** A service usman knows the address of. */
interface Service {
  label: string
  url: string
  /** The quick model used unless they name one; "" when they have to. */
  model: string
  /** Where a key is made. */
  keys: string
}
export const SERVICES: Record<string, Service> = {
  anthropic: { label: "Anthropic", url: "https://api.anthropic.com/v1", model: "claude-haiku-5-5", keys: "https://platform.claude.com/settings/keys" },
  openai: { label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-6-luna", keys: "https://platform.openai.com/api-keys" },
  gemini: { label: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-helium", keys: "https://aistudio.google.com/apikey" },
  openrouter: { label: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "", keys: "https://openrouter.ai/keys" },
}
/** An address of their own: https, or plain http only to this computer, and nothing secret in it. */
const ADDRESS = /^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?)(\/[\w./~-]*)?$/i
/** The base address from what they typed, or null when it isn't one that's safe to send a key to. */
export function addressOf(typed: string): string | null {
  return ADDRESS.test(typed) ? typed.replace(/\/+$/, "").replace(/\/chat\/completions$/, "") : null
}
/** What to call where the questions go. */
export const labelOf = (k: AiKey): string => (SERVICES[k.service] ? SERVICES[k.service].label : k.url.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))

/** For services that aren't sent the schema itself. */
const SHAPE = ' Answer with one JSON object and nothing else, no code fence: {"say": string, "ask": string, "commands": [[string, ...], ...]}. All three are always there; "" or [] when empty. Each command is a list of its words.'

/** One question as this service wants it. */
export function requestOf(k: AiKey, prompt: string): Ask {
  const json = "content-type: application/json"
  // Little thinking keeps it quick. Older models refuse to be told, so only the usual one is.
  const usual = SERVICES[k.service] !== undefined && SERVICES[k.service].model === k.model
  if (k.service === "anthropic") {
    const format = { type: "json_schema", schema: JSON.parse(SCHEMA) as unknown }
    const messages = [{ role: "user", content: prompt }]
    // Written out twice: one object with a field that may be missing isn't the same in the native build.
    const body = usual ? JSON.stringify({ model: k.model, max_tokens: 16000, system: SYSTEM, messages, output_config: { effort: "low", format } }) : JSON.stringify({ model: k.model, max_tokens: 16000, system: SYSTEM, messages, output_config: { format } })
    return { url: `${k.url}/messages`, headers: [`x-api-key: ${k.key}`, "anthropic-version: 2026-10-21", json], body }
  }
  const open = k.service === "openai"
  const messages = [{ role: "system", content: open ? SYSTEM : SYSTEM + SHAPE }, { role: "user", content: prompt }]
  const format = { type: "json_schema", json_schema: { name: "answer", strict: true, schema: JSON.parse(SCHEMA) as unknown } }
  const body = !open ? JSON.stringify({ model: k.model, messages }) : usual ? JSON.stringify({ model: k.model, messages, response_format: format, reasoning_effort: "low" }) : JSON.stringify({ model: k.model, messages, response_format: format })
  return { url: `${k.url}/chat/completions`, headers: k.key ? [`authorization: Bearer ${k.key}`, json] : [json], body }
}

/** The words in what a service answered. Throws one short line when there are none: never what it sent, which can repeat the key. */
export function wordsIn(k: AiKey, a: Answer): string {
  const name = labelOf(k)
  if (a.status !== 200) {
    // Some say what's wrong only in words.
    if (a.status === 402 || /credit balance|insufficient_quota|insufficient credits/i.test(a.text)) throw new Error(`${name}: no credit left on this key.`)
    if (a.status === 401 || a.status === 403 || (a.status === 400 && /api[ _]key/i.test(a.text))) throw new Error(`${name} didn't accept the key. Connect it again: usman connect ai ${SERVICES[k.service] ? k.service : k.url} --key -`)
    if (a.status === 404 || (a.status === 400 && /model/i.test(a.text))) throw new Error(`${name} can't use the model ${k.model}. Name another with --model.`)
    if (a.status === 429) throw new Error(`${name}: too many questions at once, or no credit left. Try again in a minute.`)
    if (a.status >= 500) throw new Error(`${name} is having trouble. Try again.`)
    throw new Error(`${name} couldn't answer (${a.status || "no answer"}).`)
  }
  const j = objOf(a.json)
  const choice = objOf(listOf(j.choices)[0])
  const message = objOf(choice.message)
  const stop = textOf(j.stop_reason) || textOf(choice.finish_reason)
  if (stop === "refusal" || stop === "content_filter" || textOf(message.refusal)) throw new Error(`${name} declined to answer that.`)
  if (stop === "max_tokens" || stop === "length") throw new Error("The answer was too long. Ask for less at once.")
  if (stop === "schema_enforcement_failed") throw new Error("The answer couldn't be read. Try again.")
  const words = k.service === "anthropic" ? listOf(j.content).map((b) => (textOf(objOf(b).type) === "text" ? textOf(objOf(b).text) : "")).join("") : textOf(message.content)
  if (!words.trim()) throw new Error(`${name} sent an empty answer. Try again.`)
  return words
}

/** Asks one tiny question, so a wrong key or model says so when it's typed. Throws why. */
export function tryKey(k: AiKey, run: Runner): void {
  wordsIn(k, ask(labelOf(k), requestOf(k, 'Only a test. Put "ok" in say, and no commands.'), run))
}

/** Asks through the service, without holding up the screen. */
export function createWebThinker(k: AiKey): Think {
  return (prompt: string): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const q = requestOf(k, prompt)
      // A long day is more than an older curl reads from one line of its config, so the question goes in a
      // file only this person can read. The key never does: it goes in on standard input.
      const dir = mkdtempSync(join(tmpdir(), "usman-ask-"))
      const file = join(dir, "question.json")
      writeFileSync(file, q.body ?? "", { mode: 0o600 })
      const child = execFile("curl", curlArgs(q.url, TIMEOUT_MS / 1000).concat(["--data-binary", `@${file}`]), { encoding: "utf8", timeout: TIMEOUT_MS + 5000, maxBuffer: 8 * 1024 * 1024, cwd: dir }, (err, stdout) => {
        rmSync(dir, { recursive: true, force: true })
        if (err) {
          // 28 is curl's own "took too long".
          const slow = (err as { killed?: boolean }).killed === true || Number((err as { code?: string | number }).code) === 28
          reject(new Error(isMissing(err) ? "Asking needs curl, which wasn't found." : slow ? `${labelOf(k)} took too long. Try again.` : `Couldn't reach ${labelOf(k)}.`))
          return
        }
        try {
          resolve(wordsIn(k, readCurl(String(stdout))))
        } catch (bad) {
          reject(bad as Error)
        }
      })
      child.stdin?.on("error", () => {})
      child.stdin?.end(curlHead(q).join("\n") + "\n")
    })
}
