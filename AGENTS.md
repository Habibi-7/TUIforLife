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
- The CLI only reads calendars, card boards and the other connectors' sources; never add a write to them.
- What a model answers is untrusted: it runs only through `allowAll` in `src/ask-allow.ts`. Never add a command there that reads files, changes the setup or can't be undone with `u`.
- Calendar links (`--ics`), the Last.fm key and everything in `connections.json` are secrets: never print, log or put one in a test.
- Window titles matching `config.private.patterns` show only as the private label; don't add a path that recovers them.
- A key has one meaning. A page that needs a hint takes it from `src/keys.ts`; Space opens a menu and never changes anything.

## Where things are

Data is plain JSON in one folder (`usman doctor` prints it); `usman schema` describes every file. Try a change on the sample day, with a copy so nothing is saved over it:

```sh
export USMAN_DATA=$(mktemp -d) && cp -R examples/data/* "$USMAN_DATA" && NOW=2026-12-09T13:30 node app.ts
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
- `src/day-lay.ts`: the day's geometry: its scale, where blocks go, and what happened on the same rows.
- `src/keys.ts`: what each key means, once, for every page's hints and for `?`.
- `src/cells.ts`: what's drawn over a page: lighting, dimming, and the panel that grows out of a block.
- `src/tasks.ts`, `src/tasks-edit.ts`: the tasks file; the pure steps that change it, shared by the board and the CLI.
- `src/board.ts`, `src/board-card.ts`, `src/board-text.ts`: the task board, one card open, and the text fields and lines both use.
- `src/board-plan.ts`: planning a task from the board: finding a free time, and the picker.
- `src/cli-tasks.ts`, `src/tasks-import.ts`: `usman task …`, and the read-only copy from Fizzy.
- `src/part.ts`: what a page of the dashboard is given and has to offer (the board, the week, the layers).
- `src/week.ts`, `src/week-lay.ts`, `src/week-move.ts`: the week: drawing and keys, where blocks go, and changing any day's blocks.
- `src/stack.ts`, `src/stack-scene.ts`, `src/stack-cards.ts`, `src/stack-dots.ts`: a block's layers: keys and motion, the 3D planes, the cards, the dot drawing under both.
- `src/icons.ts`: the icons of what was recorded, drawn as pictures, with a sign for terminals without them.
- `src/squares.ts`: the levers' and habits' squares, as pictures where the terminal shows them.
- `src/loose.ts`: what was recorded between the events, for the tube.
- `src/traces.ts`, `src/strip.ts`: what was recorded on a day (`traces-*.json`), and the tube beside the hours with the selected block's.
- `src/letters.ts`: letters drawn as strokes, for the words that run up the tube's cards and the board's folded columns.
- `src/names.ts`: the folded columns' names, turned on their side as pictures, with letters under each other for terminals without them.
- `src/cli-connect.ts`, `src/connect-*.ts`: the connectors that write traces: Garmin, Google Health, Apple Health, workout files, music, photos. `connect-web.ts` is the one way to ask a service (secrets go to `curl` on standard input) and keeps the keys; `connect-body.ts` makes the cards of a heart rate day, a night and a workout.
- `src/ask.ts`, `src/ask-pick.ts`, `src/ask-bar.ts`, `src/ask-prompt.ts`: asking by pointing: the keys, picking things and times, the bar, and what the model is told.
- `src/ask-allow.ts`, `src/think.ts`, `src/think-web.ts`: the only commands an answer may run, the call to `claude`, which gets no tools, and the call to a service with the person's key instead.
- `src/theme.ts`, `src/args.ts`: colors and shared drawing helpers; the CLI's argument parsing.
- `src/compound.ts`: the compounding math and the curve's note.
- `src/pixels.ts`: dot-matrix drawing and picture dithering.
- `src/sources.ts`: the read-only fetches (iCal links, HEY), `open`, and `cache.json` (which also keeps the sizes dragged by hand).
- `assets/hands.ppm`: the art, made from `assets/src/hands-of-god-and-adam.png` by `npm run art`.
- `examples/data/`: a made-up person's sample day and streaks, used by the tests.
- `test/screen.ts`: the headless renderer behind the snapshot test, `scripts/snap.ts` and `scripts/see.ts`.
- `scripts/make-art.ts`: the art.
- `test/`: dashboard tests (`usman.test.ts`), CLI and store tests (`cli.test.ts`), using it by hand and the verdicts (`hands.test.ts`), the mouse, the block menu and the finder (`behaviors.test.ts`), setup and connections (`config.test.ts`), the iCal reader (`ics.test.ts`), the board and tasks (`board.test.ts`, `tasks.test.ts`), the week, the layers, the connectors and asking (`week.test.ts`, `stack.test.ts`, `connect.test.ts`, `connect-watch.test.ts`, `ask.test.ts`), the screen against its snapshots (`screen.test.ts`), random days for `carve` and `syncPlan` (`props.test.ts`), the docs against the code (`docs.test.ts`); `setup.ts` is the made-up person's config.
- `scripts/check.ts`, `scripts/native-smoke.ts`: the type and native-build gates (`npm run check`, `npm run smoke`). The smoke run walks through the dashboard's keys and forms too (`scripts/walk.ts`).
- `scripts/privacy-check.ts`: run in CI with gitleaks; keeps personal data out of the repo.

## Building

The binary needs `icudt78l.dat` (time zone and date data) in the same folder.

On macOS, if `npm run build` fails in `ld` with `unknown architecture arm64e`, build against an older SDK: `SDKROOT=$(ls -d /Library/Developer/CommandLineTools/SDKs/MacOSX2*.sdk | head -1) npm run build`. A failed build leaves the old `./usman`, which `npm run smoke` will happily test.
