// A made-up week around the sample day (Dec 7-13, 2026), for the week's tests: plans written the
// way usman writes them, in a copy of the example data.
import { cpSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { by } from "../src/log.ts"
import type { Kind } from "../src/model.ts"
import { checkRow, newPlan, planOf, writeActual, writePlan } from "../src/store.ts"

type Line = [start: string, end: string, title: string, kind: Kind, cal?: string, event?: string]
const WEEK: Record<string, Line[]> = {
  "2026-12-07": [
    ["09:00", "10:15", "Linear Algebra", "fixed", "School"],
    ["10:30", "12:30", "Thesis chapter two", "lever", "Self-Study"],
    ["13:00", "13:40", "Lunch", "open", "Personal"],
    ["14:00", "17:00", "Library shift", "fixed", "Work"],
    ["18:00", "18:45", "Run", "habit", "Personal"],
  ],
  "2026-12-08": [
    ["08:30", "09:00", "Writing", "habit"],
    ["10:00", "10:50", "Biology Lecture", "fixed", "School"],
    ["11:00", "13:00", "Report update", "lever", "Work"],
    ["14:30", "15:50", "Statistics & Data Analysis", "fixed", "School"],
    ["15:00", "15:30", "Call with the dentist", "open", "Personal"],
    ["16:30", "18:30", "Usman first step", "lever", "Self-Study"],
    ["21:00", "22:00", "Reading", "habit"],
  ],
  "2026-12-10": [
    ["09:00", "10:15", "Linear Algebra", "fixed", "School", "hey:41"],
    ["10:30", "12:00", "Thesis chapter two", "lever", "Self-Study"],
    ["12:00", "13:00", "Lunch with Priya", "open", "Personal", "hey:42"],
    ["14:00", "17:00", "Library shift", "fixed", "Work", "hey:43"],
    ["15:00", "16:00", "Weekly report", "lever", "Work"],
    ["17:30", "18:15", "Run", "habit", "Personal"],
  ],
  "2026-12-11": [
    ["08:00", "08:30", "Writing", "habit"],
    ["10:00", "10:50", "Biology Lecture", "fixed", "School"],
    ["11:00", "13:30", "Calculus exam prep", "lever", "School"],
    ["19:00", "22:00", "Dinner at Alex's", "open", "Personal"],
  ],
  "2026-12-12": [
    ["10:00", "13:00", "Usman project", "lever", "Self-Study"],
    ["15:00", "16:30", "Tennis with Alex", "fixed", "Personal"],
  ],
}

/** A temp data folder with the sample day and the week around it. */
export function weekData(): string {
  const dir = mkdtempSync(join(tmpdir(), "usman-week-"))
  cpSync(join(import.meta.dirname, "..", "examples", "data"), dir, { recursive: true })
  for (const [day, lines] of Object.entries(WEEK)) writePlan(dir, planOf(newPlan(day), { rows: lines.map(([start, end, title, kind, cal, event]) => checkRow({ start, end, title, kind, cal, event })) }), by("you"))
  writeActual(dir, { date: "2026-12-07", entries: [{ start: "10:30", end: "12:30", title: "Thesis chapter two", source: "you" }, { start: "18:00", end: "18:40", title: "Run", source: "you" }] }, by("you"))
  writeActual(dir, { date: "2026-12-08", entries: [{ start: "08:30", end: "09:00", title: "Writing", source: "you" }, { start: "16:30", end: "18:00", title: "Usman first step", source: "you" }] }, by("you"))
  return dir
}
