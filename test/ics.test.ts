// The iCalendar reader: repeats, skipped and moved occurrences, time zones, daylight saving.
import assert from "node:assert/strict"
import { test } from "node:test"
import { icsEvents } from "../src/ics.ts"

const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n")
const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n")
const day = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`)
const NY = "America/New_York"
const starts = (text: string, from: string, to: string, home = NY) => icsEvents(text, "School", day(from), day(to), home).map((e) => `${e.starts_at.slice(0, 16)} ${e.title}`)

test("ics: a weekly class on Mon/Wed/Fri, with a skipped day, across a daylight-saving change", () => {
  const text = cal(
    ev(
      "UID:psych-101",
      "SUMMARY:Intro to Psychology",
      "DTSTART;TZID=America/New_York:20261026T100000",
      "DTEND;TZID=America/New_York:20261026T105000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
      "EXDATE;TZID=America/New_York:20261104T100000",
    ),
  )
  // Clocks go back on Nov 1, 2026: 10:00 is 14:00Z before, 15:00Z after.
  assert.deepEqual(starts(text, "2026-10-30", "2026-11-07"), [
    "2026-10-30T14:00 Intro to Psychology",
    "2026-11-02T15:00 Intro to Psychology",
    "2026-11-06T15:00 Intro to Psychology",
  ])
  const one = icsEvents(text, "School", day("2026-11-02"), day("2026-11-03"), NY)[0]
  assert.equal(one.ends_at, "2026-11-02T15:50:00.000Z")
  assert.equal(one.calendar.id, "ics:School")
  assert.equal(one.id, "ics:School:psych-101@2026-11-02T15:00:00.000Z", "each occurrence has its own stable id")
})

test("ics: a moved occurrence, a cancelled one, COUNT and UNTIL", () => {
  const text = cal(
    ev("UID:gym", "SUMMARY:Gym", "DTSTART:20261207T230000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY;COUNT=4"),
    // Tuesday's gym session moved to 01:00Z and renamed.
    ev("UID:gym", "RECURRENCE-ID:20261208T230000Z", "SUMMARY:Gym (late)", "DTSTART:20261209T010000Z", "DTEND:20261209T020000Z"),
    // Thursday's cancelled.
    ev("UID:gym", "RECURRENCE-ID:20261210T230000Z", "SUMMARY:Gym", "STATUS:CANCELLED", "DTSTART:20261210T230000Z", "DTEND:20261211T000000Z"),
    ev("UID:club", "SUMMARY:Club", "DTSTART:20261201T180000Z", "DTEND:20261201T190000Z", "RRULE:FREQ=WEEKLY;UNTIL=20261208T180000Z"),
  )
  assert.deepEqual(starts(text, "2026-12-01", "2026-12-31"), [
    "2026-12-01T18:00 Club",
    "2026-12-07T23:00 Gym",
    "2026-12-08T18:00 Club",
    "2026-12-09T01:00 Gym (late)",
    "2026-12-09T23:00 Gym",
  ])
})

test("ics: monthly on the 2nd Tuesday and the last Friday; yearly; every other week", () => {
  const text = cal(
    ev("UID:m1", "SUMMARY:Board meeting", "DTSTART;TZID=America/New_York:20260113T090000", "DTEND;TZID=America/New_York:20260113T100000", "RRULE:FREQ=MONTHLY;BYDAY=2TU"),
    ev("UID:m2", "SUMMARY:Payday", "DTSTART;TZID=America/New_York:20260130T120000", "DTEND;TZID=America/New_York:20260130T121500", "RRULE:FREQ=MONTHLY;BYDAY=-1FR"),
    ev("UID:y1", "SUMMARY:Birthday dinner", "DTSTART;TZID=America/New_York:20251212T190000", "DTEND;TZID=America/New_York:20251212T210000", "RRULE:FREQ=YEARLY"),
    ev("UID:w2", "SUMMARY:1:1", "DTSTART;TZID=America/New_York:20261130T150000", "DTEND;TZID=America/New_York:20261130T153000", "RRULE:FREQ=WEEKLY;INTERVAL=2"),
  )
  assert.deepEqual(starts(text, "2026-12-01", "2027-01-01"), [
    "2026-12-08T14:00 Board meeting",
    "2026-12-13T00:00 Birthday dinner", // 19:00 on Dec 12 in New York
    "2026-12-14T20:00 1:1",
    "2026-12-25T17:00 Payday",
    "2026-12-28T20:00 1:1",
  ])
})

test("ics: floating times use the person's zone; Windows zone names; all-day skipped; folded, escaped text", () => {
  const text = cal(
    ev("UID:f", "SUMMARY:Floating", "DTSTART:20261209T090000", "DTEND:20261209T093000"),
    ev("UID:w", "SUMMARY:From Outlook", 'DTSTART;TZID="Pacific Standard Time":20261209T090000', 'DTEND;TZID="Pacific Standard Time":20261209T100000'),
    ev("UID:a", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261209", "DTEND;VALUE=DATE:20261210"),
    ev("UID:t", "SUMMARY:Study\\, then a long title that the calendar app", " folded onto a second line", "DTSTART:20261209T200000Z", "DTEND:20261209T210000Z"),
  )
  assert.deepEqual(starts(text, "2026-12-09", "2026-12-10", "America/Chicago"), [
    "2026-12-09T15:00 Floating",
    "2026-12-09T17:00 From Outlook",
    "2026-12-09T20:00 Study, then a long title that the calendar appfolded onto a second line",
  ])
})

test("ics: garbage and empty feeds give no events instead of throwing", () => {
  assert.deepEqual(icsEvents("", "X", 0, Date.now(), NY), [])
  assert.deepEqual(icsEvents("<html>Not found</html>", "X", 0, Date.now(), NY), [])
  assert.deepEqual(icsEvents(cal(ev("UID:x", "SUMMARY:No start")), "X", 0, Date.now(), NY), [])
})
