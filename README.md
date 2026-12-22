# usman

A one-screen daily dashboard for the life game: today's plan as a layered calendar, a compounding curve, a lever heat map, and habit streaks, in lavender and red, textured with dot-matrix dithering. Built with [tui](https://tui-sdk.dev/docs) and compiled to a native binary with scriptc.

The same binary is a CLI, so agents (and you) can read and change the plan without touching code. See [the skill](skills/usman/SKILL.md); to change the code, [AGENTS.md](AGENTS.md).

## Install

Needs Node.js 24+ and macOS or Linux.

```sh
git clone https://github.com/Habibi-7/TUIforLife ~/.local/share/usman-app && ~/.local/share/usman-app/install.sh
usman init                   # private data folder and config.json; asks nothing, prints next steps
usman                        # open the dashboard
```

The installer builds a native binary (or falls back to Node), links `usman` into `~/.local/bin`, and links the agent skill into `~/.claude/skills/usman` when `~/.claude` exists. Run `install.sh` again to update.

Give it to an agent (Claude Code, Codex, Cursor and others): `npx skills@latest add Habibi-7/TUIforLife --skill=usman`. The skill installs the CLI on first use. See [skills/usman/SKILL.md](skills/usman/SKILL.md).

## Set it up (all optional)

usman works with nothing connected: press `n` on the dashboard, or have your agent plan the day. Each connection below is read-only and can be added or removed any time; `usman doctor` checks them.

| Connection | Set it up | What it adds |
| --- | --- | --- |
| A calendar (Google, Outlook, iCloud, Fastmail…) | `pbpaste \| usman calendar add School --ics -` | Its events become blocks; the plan follows the calendar's times and titles |
| HEY calendar | `usman calendar add School --hey 12345` (needs the `hey` CLI) | The same, read with `hey event week` |
| Card links | `usman config set cardsUrl 'https://example.com/cards/{n}'` | `o` on a block with a card opens it |
| Fizzy card panel | `usman config set fizzy.board BOARD_ID` (needs the `fizzy` CLI) | `f` shows the board's Today and In Progress cards |
| ActivityWatch | Install and run [ActivityWatch](https://activitywatch.net) | Blocks it clearly saw mark themselves done, and the actual view (`a`) fills in the rest of the day |
| Private windows | `usman config set private.patterns '["^Diary"]'` | Matching window titles never show |

**Google Calendar:** open Google Calendar's settings, pick the calendar under "Settings for my calendars", then **Integrate calendar → Secret address in iCal format**. Copy it and run `pbpaste | usman calendar add NAME --ics -` (the `-` reads it from the clipboard pipe, so it stays out of your shell history). Add each calendar you want as its own name: `School`, `Work`… Options: `--kind fixed|lever|habit|open|buffer` (the lane; default `fixed`), `--cards off` (don't read `(card N)` from titles), `--color '#5560cc'`. Google refreshes these links every few hours, so a just-made event can take a while to show.

The secret address is a password to your calendar. usman stores it only in `config.json` (readable only by you), never prints it, and never sends it anywhere but to the calendar itself. See [SECURITY.md](SECURITY.md).

## Run it

```sh
usman                        # the dashboard
NOW=2026-12-09T13:30 usman   # fake the clock (your time zone's wall time); it keeps ticking from there
```

To try the sample day: `USMAN_DATA=$(mktemp -d) sh -c 'cp examples/data/* "$USMAN_DATA" && NOW=2026-12-09T13:30 node app.ts'`.

Working on the code:

```sh
npm run build                # npx scriptc build app.ts -o usman
npm test                     # headless dashboard tests and CLI tests
npm run check                # type-checks app, tests and scripts; fails where the native build would act unlike Node
npm run smoke                # after build: the same CLI session under ./usman and Node must match exactly
npm run privacy              # fails if a tracked file could expose someone's data
npm run see                  # print the dashboard as plain text (-- 100x30 --keys j,enter --now 2026-12-09T09:00)
npm run snap                 # rewrite test/snapshots/ (npm test fails while the screen differs from them)
npm run art                  # rebuild assets/*.ppm from assets/src/ (macOS sips)
```

The binary needs `icudt78l.dat` (time zone and date data) in the same folder. Data lives in one private folder that every copy of usman shares: `~/.local/share/usman`, or `$XDG_DATA_HOME/usman`, or `$USMAN_DATA` if set. `usman doctor` prints it. Your data never lives in the repo.

## The CLI

```sh
usman now                         # what's on now and next, and p
usman day [yesterday]             # the plan and what really happened
usman add "Run" 17:00-18:00       # --lane fixed, lever, habit or life
usman edit Run 18:00-19:00        # or --lane habit, --skip, --missed
usman rm Run
usman did Run 17:20-18:00         # what you did, and when; did Run is "done as planned"
usman score                       # the curve, day by day
usman habit                       # streaks
usman help                        # the rest: setup, and tools for agents
```

Add `--json` for one JSON object on stdout. Exit codes: 0 ok, 1 runtime error, 2 bad usage, 3 the data broke a rule (nothing written). Every write is validated and atomic, and the dashboard re-reads changed files within a second. `usman schema --json` describes everything for agents.

## Keys

| Key | Does |
| --- | --- |
| n / double-click an empty spot | New block. Known names complete themselves (→ takes the suggestion) and bring their lane and length |
| e / Enter / double-click a block | Change its title, time or lane. |
| In a time | ← → pick the hour or minute, ↑ ↓ change it (minutes by 5), digits overwrite it, `n` is now. On a new block the end follows the start until you set it. `45m`, `1h30` and `+15` work too. Tab goes to the next line |
| , / . and - / = | 15 minutes earlier / later; 15 minutes shorter / longer |
| 1 2 3 4 | Put it in Fixed, Lever, Habit or Life. usman remembers the lane for that name |
| D / Delete | Take it off the day. A calendar event stays in your calendar and doesn't come back here |
| u | Undo, as many steps as you made |
| d | Done; again takes it back |
| l | Log what really happened, and when: on a block, or anything unplanned |
| c | Confirm the ? blocks one by one: y yes, n no, l at another time, x couldn't, space later |
| w | Why: the reason, in your words, for the selected block. It's also an optional line when you add, edit or log; x and a "no" ask for it by themselves (Enter leaves it empty) |
| x | Skip: it couldn't happen (gym closed), so it doesn't count; again counts it again |
| ← / → / t | Previous day / next day / today |
| ↑ / ↓ or k / j | Select a block, in time order across lanes |
| m / s | The day's signal, reminder and mode / mark the signal done, or open again |
| a / v | What really happened, over the faded plan / the flat list |
| g / f | The curve's scale: so far, 1 year, 1 year log, first 30 days / the card panel |
| o | Open the block's card in the browser (needs `cardsUrl`) |
| Wheel / PgUp / PgDn | Scroll the lanes through the whole day |
| r | Refresh calendars, cards and ActivityWatch now (it also does every 5 minutes) |
| ? | All keys |
| q or Ctrl+C | Quit |

## Did it happen?

Every past block gets a sign, from the strongest proof there is:

1. **✓ you said so** (`d`, `l`, `c`, or an agent's `usman did`). What you log is tied to the block itself, so its name, time and later renames don't matter.
2. **✓ the computer saw it:** windows naming the block for at least half its length.
3. **≈ assumed:** you confirmed this block three times running while in the same place (away from the computer for a run, in an app no other block uses). One "no" brings the question back.
4. **? nobody knows.** Press `c`. Only levers and habits are asked about.

✗ is only for what you said didn't happen, and – for what couldn't. ActivityWatch can't see a run or a dinner; that's what 3 and `c` are for.

## The screen

- **Header:** date, mode (GRIND red, PLAY lavender), clock, today's lever score (its levers marked done so far; `—` before any is over), and how much of the day has gone: a dotted bar from midnight to midnight, filled up to now with a red edge, and its percentage. Under it, Now and Next, and, when the plan has one, the day's Signal (its limiting factor) with its status: `· open`, green `✓ done` once marked (s, or an agent), red `✗ missed` once the day is over unmarked. The lanes start a row lower. The signal's next action stays in the data for agents but isn't drawn, so the only Next on screen is the next block.
- **Layered calendar:** a time axis with one lane per layer. FIXED (`fixed`), LEVERS (`lever`), HABITS (`habit`), LIFE (`open`, `buffer`), and ACTUAL when any row has `actual`. Empty lanes hide. The grid runs midnight to midnight and opens on 07:00-23:00, at the finest of 10, 15, 20 or 30 minutes a row that fits that window; the rest is a scroll away. A block's first row is `HH:MM Title`; its body is a field of braille dots in its calendar's color, dense on the left and thinning out (red for the current block). Two blocks that would share a row in a lane: the earlier one's tail is trimmed, or the later one is pushed down a row, keeping its real start time. The red now line crosses every lane but never covers text.
- **Side panel**, top to bottom: the hands of God and Adam from Michelangelo's *Creation of Adam*, Atkinson-dithered in braille dots; COMPOUNDING; LEVERS (8 weeks); HABITS, a heat strip per habit with its current and best streak; then the day's REMINDER at the bottom right (in the footer when the panel isn't showing). Below 120 columns the chart and lever grid sit side by side under the plan. Below 80 columns the app asks for a wider window.
- **List view (v):** one row per block, with the same signs as the lanes (see "Did it happen?").
- **Actual view (a):** the plan stays as it is, a little lighter and with its current block not red; what actually happened lies over it in solid red bars, each in the lane of the block it overlaps most, with how long it lasted. ✓ means it matched the plan, → that it replaced it, + that nothing was planned. ActivityWatch guesses are blue with a dashed edge, so they never pass for what you or an agent wrote (red): usman reads its local server (read-only) on each refresh, turns windows into stretches of 5 minutes or more, names them by `rules.json`, else by what they were: the site for a browser (from the tab's URL if the ActivityWatch web extension is installed, else the tab title), the session or folder for a terminal, else the app; and a stretch whose windows mention the planned block it overlaps takes that block's name, skips locked and AFK time, and shows windows matching `private.patterns` only by their private label.
- **Footer:** the selected block in full; the reminder (below 120 columns) beside any notice (a refresh, a failed fetch, a plan file that broke a rule); key help. On narrow windows the hints for g, a and v hide first; the keys still work.

Dithering is dot-matrix: braille characters give 2x4 dots a cell with dark gaps between them. `src/pixels.ts` has the 8x8 Bayer thresholds, the dot canvas, dithered dot fields, and Atkinson dither for pictures.

## The compounding curve

Every day moves a position `p`, starting at 1.0 on the day you start (`usman init` sets it; `usman config set start DATE` changes it). Nothing has to be logged: the score comes from the plan and what happened (above).

- `lever` = the day's `lever` blocks marked done, out of those that count. A skipped block (`x`) doesn't count; a block not over yet doesn't count until it's done; a ? counts as not done until you answer it.
- `habits` = each habit planned that day (a block with its card, or a `habit` block with its name): Done 1 if marked done, else 0. A skipped habit doesn't count and doesn't break its streak.
- Day score `s = 0.7 × lever + 0.3 × habits`, or whichever the day has. A day with neither is missed (`s = 0`), unless everything on it was skipped: then `p` stays where it was.
- `p = p × (1 + 0.01 × (2s − 1))`: a full day is +1%, a half day is flat, a missed day is −1%.
- A day closed by hand in an older version keeps the score it was given.

The chart draws `p` in red against "every day full", `1.01^t`: 37.8× after a year, while the real curve hugs 1.00 for weeks. That's the point (after Peter Kaufman on compounding): dogged, incremental, constant progress over a very long time frame. The log view turns steady 1% into a straight line, with `0.99^t` below it. It opens on "so far", zoomed to the days you've played. Under the chart: `p`, its change since the start, and a one-line read of the last 7 days.

## Where the data comes from

| Source | Read with | Used for |
| --- | --- | --- |
| `plan-YYYY-MM-DD.json` | none | The timeline, when the file exists, kept in step with your calendars (below) |
| Calendars (`usman calendar`) | `curl` on each iCal link; `hey event week <date> --json` for HEY | The timeline when there is no plan file. Times are shown in your time zone (`config.timeZone`) |
| Card board (optional) | `fizzy card list --board <id> --all --quiet` | The card panel |
| ActivityWatch (optional) | its local server | The actual view's guesses |
| `streaks.json` | none | Lever heat map and habit streaks |

Every fetch runs in the background with a timeout. If one fails, the footer says so and the app keeps going with the last good data in `cache.json`, and the plan isn't touched until every calendar answers again.

On a day without a plan file, calendar events become read-only rows in their calendar's lane (`--kind`, default `fixed`). A title with "(card N)" links card N and makes the block a `lever`, unless that calendar has `--cards off`.

## Plan file: `plan-YYYY-MM-DD.json`

```json
{
  "date": "2026-12-10",
  "mode": "Grind",
  "rows": [
    { "start": "08:00", "end": "09:30", "title": "Tennis", "kind": "fixed" },
    { "start": "11:00", "end": "12:00", "title": "Weekly report", "kind": "lever", "lever": "Build", "card": 33 },
    { "start": "16:00", "end": "16:40", "title": "Run solo", "kind": "habit", "card": 53, "actual": "Ran 4.8 km" }
  ]
}
```

- `mode`: `Grind` (red) or `Play` (lavender).
- `reminder` (optional): a line shown above the key help.
- `signal`, `next` (optional): today's limiting factor and the one next action that removes it. The signal shows under Now/Next with its status; `next` is for agents. Set them with `usman set DATE --signal TEXT --next TEXT` (`''` clears).
- `signalDone` (optional): `true` once the signal was dealt with. Set it with `usman set DATE --signal-status done` (or `open`), or `s` on the dashboard. A new signal text starts it open. It doesn't count toward p.
- `start`, `end`: always 24-hour, zero-padded `HH:MM`. Rows are sorted by start time, so their order in the file doesn't matter.
- `kind`: `fixed`, `lever` (lavender, bold), `habit`, `open` or `buffer`. It picks the lane.
- `cal` (optional): the calendar's name (any short text; sync sets it). It colors the block's dithered body.
- `lever` (optional): the lever's name, shown beside the title.
- `card` (optional): a card or task number. `o` opens `cardsUrl` with the number in place of `{n}`.
- `actual` (optional): what really happened, shown in the ACTUAL lane at the block's start.
- `why` (optional): the last reason given for the block: why it was planned, skipped or missed. What you log has its own `why`.
- `event` (optional): the calendar event the block mirrors (`hey:123`, `ics:School:…`). Set by the sync; don't write it by hand. Older files with a bare number read as `hey:<number>`.

Your calendar is the source of truth for times and titles. Each fetch (on start, on r, every 5 minutes, or `usman sync`) rewrites the day's plan file to match it: blocks follow their event by its id (`event`), so a moved or renamed event moves or renames its block and keeps its lever, kind, card and actual; new events join, in the lane that name had last; deleted ones go. What you changed here wins: a block you moved, renamed or took off stays that way (`moved`, `renamed`, and the day's `removed` list). Blocks with no `event` exist only in the plan and stay until you remove them, and so do blocks from a calendar you disconnected.

### Adding tomorrow's plan

```sh
usman add tomorrow "Tennis" 08:00-09:30 --lane fixed
usman add tomorrow "Run solo" 16:00-16:40 --lane habit --card 53
```

Or press → and `n` on the dashboard. A plan file that breaks a rule is ignored (the footer says why) and the dashboard falls back to the calendar for that day; `usman doctor` finds it.

## Streaks file: `streaks.json`

Habits are defined here (`usman habit add NAME --card N`). The days below were recorded by older versions and still win. Every other day is scored from its plan, live, and never written here.

```json
{
  "levers": {
    "days": [
      { "date": "2026-12-08", "score": 0.67, "items": [
        { "name": "Weekly report", "result": "Partly" },
        { "name": "Usman first step", "result": "Done" }
      ] }
    ]
  },
  "habits": [
    { "name": "Writing", "card": 50, "days": [
      { "date": "2026-12-07", "result": "Done" },
      { "date": "2026-12-08", "result": "Done" }
    ] }
  ]
}
```

- `result` is `Done` (1), `Partly` (0.5) or `No` (0). A lever day's `score` is 0 to 1; the heat map colors it by that score.
- A habit's current streak counts Done days back from today. If today isn't logged yet, it counts from yesterday. A Partly or missing day ends a streak.
- The sparkline beside each habit shows the last 14 days.

## The change log

Every save of a plan, of what happened, of streaks or of rules appends one event to `<data folder>/log/YYYY-MM.jsonl`: the real time (and the same in local time), who made it (`you` for the dashboard's keys and `--by you`, `you` or `agent` from the CLI: you at a terminal, an agent otherwise, `sync` for the calendar), why (`--why`, when given), and the raw state of each changed block, field or record before and after. A save that changes nothing logs nothing. The first saved version of each day's plan is kept in `log/first/plan-YYYY-MM-DD.json`, so replaying the events rebuilds every version the day went through. Blocks carry a permanent `id` (`b_...`) from their first save, so a move or rename is the same block, not a removal and an addition. A run with `NOW` set marks its events `simulated`. Logging never blocks a save.

`usman log [DATE]` shows a day's changes; `--all` shows everything, streaks and rules included; `--json` gives the raw events.

The log stores facts, not conclusions: what counts as "moved late" or "slipped" is decided when it's read, so new questions can be asked of old days.

## How the code is laid out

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
- `scripts/check.ts`, `scripts/native-smoke.ts`: the type and native-build gates (`npm run check`, `npm run smoke`).
- `scripts/privacy-check.ts`: run in CI with gitleaks; keeps personal data out of the repo.

MIT licensed. See [LICENSE](LICENSE).
