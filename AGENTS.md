# Working on usman

usman is a terminal daily-plan dashboard (`src/view.ts`) and a CLI for agents (`src/cli.ts`) over plain JSON files (`src/store.ts`). This file is for changing the code. To read or change someone's plan with the CLI, follow [skills/usman/SKILL.md](skills/usman/SKILL.md) instead.

## Before you commit

Run these. CI runs the same, and a change isn't done while one fails.

```sh
npm test         # everything below in "What the checks catch" that's a test
npm run check    # types, native-build divergences, hand-copied blocks and plans
npm run build && npm run smoke   # after changing src/: the native binary must act exactly like Node
npm run privacy  # no one's data in a tracked file
```

`npm run see` prints the dashboard as text (`-- 100x30 --keys j,enter --now 2026-12-09T09:00`): look at the screen this way, not by guessing from the code.

## What the checks catch, and what to do

| Failure | Meaning | Fix |
|---|---|---|
| `screen differs from test/snapshots/…` | The dashboard draws something new | If you meant it: `npm run snap`, read `git diff test/snapshots`, commit them with the change |
| `property failed on seed N (replay: SEED=n …)` | `carve` or `syncPlan` broke a promise on a random day | Replay with the printed `SEED=n npm test`; fix the code, not the property |
| `a block copied field by field` / `a plan copied …` / `built without every field` | A `Row` or `PlanFile` made by hand | `rowOf(r, { ...changes })`, `planOf(p, { ...changes })`, `newPlan(date)`; a new literal is typed `AllOf<Row>` / `AllOf<PlanFile>` |
| `SC0001 Property 'x' is missing` | A field was added to `Row` or `PlanFile` | Add it to every place listed (the builders and validators), to `usman schema`, and to the Block line in the skill (`docs.test.ts` checks both) |
| `SC6014` (key order) | An object built in a different key order than its type, or a field assigned afterwards | Build it in one literal, fields in the type's order |
| `the docs show commands usman doesn't have` | A doc names a command that was renamed or removed | Fix the doc |
| `the dashboard crashed in the native build` | A key or form works under Node but not compiled, usually an object returned from a closure without its type | Annotate the closure's return type; a new key or form also goes in `scripts/walk.ts` |
| `native smoke … output differs` | The binary and Node disagree | `npm run check` names the construct; rebuild before trusting a smoke run |

## Rules no check covers yet

- Tests use the made-up person in `examples/data` and `test/setup.ts` (`TEST_CONFIG`), never real data. `NOW=` fakes the clock, `USMAN_DATA=` points at a data folder.
- The CLI only reads calendars and card boards; never add a write to them.
- Calendar links (`--ics`) are secrets: never print, log or put one in a test.
- Window titles matching `config.private.patterns` show only as the private label; don't add a path that recovers them.

## Where things are

Data is plain JSON in one folder (`usman doctor` prints it); `usman schema` describes every file. Try a change on the sample day, with a copy so nothing is saved over it:

```sh
export USMAN_DATA=$(mktemp -d) && cp examples/data/* "$USMAN_DATA" && NOW=2026-12-09T13:30 node app.ts
```

- `app.ts`: entry point. With arguments it runs the CLI; without, the dashboard, redrawn every second.
- `src/store.ts`: the data files: paths, validation, atomic writes, finding blocks. The only code that writes plans and streaks, and every write logs its change.
- `src/log.ts`: the change log: events, diffs, permanent block ids, the first version of each day.
- `src/cli.ts`: the commands, their JSON output and exit codes.
- `src/view.ts`: the dashboard. Its state is explicit: each fetch is `idle → loading → ok | failed`, the selection follows now until you move it, and the files are re-read when their modification times change.
- `src/form.ts`: the small form behind n, e, l and m.
- `src/happened.ts`: whether a block happened: the one verdict everything uses.
- `src/score.ts`: days, habits and the curve's numbers from those verdicts.
- `src/aw.ts`: ActivityWatch's windows as named stretches, tied to blocks.
- `src/config.ts`: `config.json`: time zone, start date, calendars, cards, private windows.
- `src/ics.ts`: a small iCalendar reader (repeating events, time zones, moved and cancelled occurrences).
- `src/model.ts`: time zone conversion, calendar events to blocks, streak math.
- `src/lanes.ts`: the layered calendar's geometry: lanes, scale, block rows.
- `src/compound.ts`: the compounding math and the curve's note.
- `src/pixels.ts`: dot-matrix drawing and picture dithering.
- `src/sources.ts`: the read-only fetches (iCal links, HEY, Fizzy), `open`, and `cache.json`.
- `assets/hands.ppm`: the art, made from `assets/src/hands-of-god-and-adam.png` by `npm run art`.
- `examples/data/`: a made-up person's sample day and streaks, used by the tests.
- `test/screen.ts`: the headless renderer behind the snapshot test, `scripts/snap.ts` and `scripts/see.ts`.
- `scripts/make-art.ts`: the art.
- `test/`: dashboard tests (`usman.test.ts`), CLI and store tests (`cli.test.ts`), using it by hand and the verdicts (`hands.test.ts`), setup and connections (`config.test.ts`), the iCal reader (`ics.test.ts`), the screen against its snapshots (`screen.test.ts`), random days for `carve` and `syncPlan` (`props.test.ts`), the docs against the code (`docs.test.ts`); `setup.ts` is the made-up person's config.
- `scripts/check.ts`, `scripts/native-smoke.ts`: the type and native-build gates (`npm run check`, `npm run smoke`). The smoke run walks through the dashboard's keys and forms too (`scripts/walk.ts`).
- `scripts/privacy-check.ts`: run in CI with gitleaks; keeps personal data out of the repo.

## Building

The binary needs `icudt78l.dat` (time zone and date data) in the same folder.

On macOS, if `npm run build` fails in `ld` with `unknown architecture arm64e`, build against an older SDK: `SDKROOT=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX2*.sdk | head -1) npm run build`. A failed build leaves the old `./usman`, which `npm run smoke` will happily test.
