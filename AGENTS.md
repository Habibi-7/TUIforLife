# Working on usman

usman is a terminal daily-plan dashboard (`src/view.ts`) and a CLI for agents (`src/cli.ts`) over plain JSON files (`src/store.ts`). This file is for changing the code. To read or change someone's plan with the CLI, follow [skills/usman/SKILL.md](skills/usman/SKILL.md) instead. The README has the file map ("How the code is laid out").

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

On macOS, if `npm run build` fails in `ld` with `unknown architecture arm64e`, build against an older SDK: `SDKROOT=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX2*.sdk | head -1) npm run build`. A failed build leaves the old `./usman`, which `npm run smoke` will happily test.
