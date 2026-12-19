// Shared test setup: a made-up person's config, applied before any test runs. New York is UTC-5
// in December, so 14:00Z is 09:00. HEY calendars 101-104 stand in for School, Self-Study, Work, Personal.
import { applyConfig, checkConfig, type Config } from "../src/config.ts"
import type { CalEvent } from "../src/model.ts"
import type { Fetched } from "../src/sources.ts"

export const TEST_CONFIG: Config = checkConfig({
  name: "Sam",
  timeZone: "America/New_York",
  start: "2026-12-08",
  hey: {
    calendars: {
      "101": { name: "School", kind: "fixed", cards: false },
      "102": { name: "Self-Study", kind: "fixed" },
      "103": { name: "Work", kind: "fixed" },
      "104": { name: "Personal", kind: "open" },
    },
  },
  cardsUrl: "https://cards.example.com/c/{n}",
  fizzy: { board: "board1" },
  private: { label: "Journal", patterns: ["(^|[\\s/|(])J\\d+\\b", "[Jj]ournals?/"] },
})
applyConfig(TEST_CONFIG)

/** A HEY event on Dec 9, 2026, times in UTC. */
export const heyEvent = (id: number, title: string, start: string, end: string, cal = 104): CalEvent => ({
  id: `hey:${id}`,
  title,
  starts_at: `2026-12-09T${start}:00Z`,
  ends_at: `2026-12-09T${end}:00Z`,
  calendar: { id: `hey:${cal}`, name: "" },
})
/** A fetch where HEY answered with `events`. */
export const fetched = (events: CalEvent[] = []): Fetched => ({ events, sources: ["hey"], errors: [] })
/** The dashboard's fetchers, answering nothing. */
/**
 * The value, or a failed test saying what's missing. Use it on app.find(...) and other maybes:
 * unlike assert.ok, it also tells the type checker the value is there (npm run check).
 */
export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`missing: ${what}`)
  return value
}
export const quiet = { fetchEvents: async () => fetched(), fetchCards: async () => [] }
