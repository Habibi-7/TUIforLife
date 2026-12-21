---
name: usman
description: Read and change the person's daily plan, what got done, habit streaks and compounding score through the usman CLI. Use when they ask what's on now or next, what a day looks like, to plan or replan a day, to move, add, skip or remove a block, to mark something done, or how their compounding p is doing.
---

# usman

`usman` is the person's daily plan dashboard. They watch it in a terminal; you change it with the CLI. The dashboard re-reads its files every second, so your change shows on their screen right away.

## Install

If `usman` is not on PATH:

```sh
git clone https://github.com/Habibi-7/TUIforLife ~/.local/share/usman-app && ~/.local/share/usman-app/install.sh
usman init --json
```

Run `~/.local/share/usman-app/install.sh` again to update. It needs Node.js 24+. Then `usman doctor --json` shows what's connected. Everything beyond the plan is optional: calendars (`usman calendar add NAME --ics -`, the private iCal link piped in on stdin; Google: Settings → the calendar → Integrate calendar → Secret address in iCal format), card links (`usman config set cardsUrl URL-with-{n}`), ActivityWatch.

## Rules

- Change data only with `usman` commands. Never edit the data files (in `usman where`) by hand.
- Add `--json` to every command. Read `ok`; on failure, read `error.message` and `error.field`.
- Exit codes: `0` ok, `1` runtime error, `2` bad usage (fix the command), `3` the data broke a rule (nothing was written).
- Times are 24-hour `HH:MM`. Dates are `YYYY-MM-DD`, `today`, `tomorrow`, `yesterday`, `+N` or `-N`.
- Find a block by its start time (`09:00`) or position (`'#3'`). If two blocks share a start time, the error names both positions.
- Ask before `plan put` or `plan copy --force` over a day that already has a plan, and before `habit rm`: they replace or delete the person's data.
- `usman schema --json` lists every command, flag and data format. Check it before guessing.
- **Every change is logged, so say why.** Each write appends an event to the change log (who, why, the real time, the raw state before and after). Pass `--why` with the person's reason *in their own words* whenever they gave one ("class ran late", "too tired", "avoiding it"): the reason exists only at the moment of the change and can't be added later. Pass `--by you` when the decision was the person's (they asked for this change), and leave the default `--by agent` when it was yours (you proposed or decided it). `usman did` takes `--source you|agent` the same way. Don't invent a reason they didn't give.
- Calendar links are secrets: never echo, log or paste one into a command line. Pipe it: `pbpaste | usman calendar add NAME --ics - --json`.
- Blocks have a permanent `id` (`b_...`). Never invent one; when you rewrite a day with `plan put`, keep each block's `id` from `usman day --json` so its history stays one block.

## Jobs

```sh
usman now --json                                   # current block, next block, day progress, p
usman day tomorrow --json                          # a day's blocks: past, current, upcoming
usman sync --json                                  # pull the calendars now; the plan then matches them
usman doctor --json                                # what's connected and working

usman plan copy today tomorrow --json              # start tomorrow from today
usman plan add tomorrow --start 09:00 --end 10:30 --title "Deep work" --kind lever --lever Build --card 33 --json
usman plan edit tomorrow 09:00 --end 11:00 --json
usman plan edit tomorrow '#3' --clear card --json
usman plan rm tomorrow 09:00 --json
usman plan set tomorrow --mode Play --reminder "Water the plants" --json
usman plan set today --signal "Exam prep keeps slipping" --next "Book 90 min for calculus" --json   # '' clears either
usman plan set today --signal-status done --json   # "signal's done" ('open' undoes it)
usman plan put 2026-12-12 --json < plan.json       # replace a whole day

usman did 11:00-11:30 "Library shift" 11:30-12:00 Lunch --json   # what actually happened (today unless a date comes first)
usman did yesterday 21:00-22:00 "Volleyball" --json
usman did 14:00-now "Usman dashboard" --json       # up to the current minute
usman did rm 11:15-11:45 --json                    # clear part of what was recorded
usman actual --json                                # each planned block with what really happened
usman aw --json                                    # ActivityWatch's guesses, and names without a rule (busiest first)
usman rule add "Usman project" --app Rex --title usman --json   # name windows (case-blind regexes; first match wins)
usman rules --json
usman rule rm 2 --json

usman plan edit today 07:00 --skip --why "Gym closed" --by you --json   # couldn't happen: left out of the score
usman close today --item "Weekly report=Partly" --json   # optional: overrides the day's lever score
usman habit log Writing Partly --json              # optional: overrides the habit's day (today unless --date)
usman score --json                                 # p over time
usman check --json                                 # validate every file
```

## The change log

`usman log [DATE] --json` lists every change to that day's plan and what happened, oldest first; `--all` adds streaks and rules and every day. Use it to answer "what did I move this week, and why", "which levers slip", "how much did today drift from this morning's plan". The first version of each day's plan is in `log/first/plan-DATE.json`; replaying the events from it rebuilds every version. Events hold raw states, so compute conclusions (moved, slipped, late) when you read them.

```sh
usman plan add today --start 16:00 --end 16:40 --title "Run solo" --kind habit --by you --why "Restless after class" --json
usman did 11:00-11:30 "Library shift" --source you --why "Only had half an hour" --json
usman log today --json
usman log --all --json
```

## Labeling what happened

ActivityWatch guesses come with plain names: a site ("X"), a terminal session ("usman-tui"), or an app. You can give them better ones, two ways:

- **One stretch:** write over it with `usman did`. It replaces the guess for that span only.
  `usman did 11:30-11:36 "Reading on X" --json`
- **Every time, from now on:** add a rule. `--title` is matched against the window title and the tab's URL; `--app` against the app. Case-blind regexes, first match wins, `--first` puts a rule ahead of the others.
  `usman rule add "Reading on X" --title 'x\.com/[^/]+/status' --first --json` (a post or article)
  `usman rule add "Scrolling X" --title 'x\.com/home' --json` (the feed)
  `usman rule add "Usman project" --app Rex --title usman --json`

Name things as activities ("Reading on X", "Usman project", "Email"), not sites or URLs. Start from `usman aw --json`: its `named` list is the names that have no rule yet, busiest first, each with a sample window. Propose rules to the person and add the ones they agree to; a rule changes how every past and future day is labeled. Relabeling one stretch they just described needs no asking.

## Data

- **Block:** `start`, `end`, `title`, `kind` (`fixed`, `lever`, `habit`, `open`, `buffer`; it picks the dashboard lane), and optionally `cal` (the calendar's name), `lever`, `card` (a card or task number; links through `cardsUrl`), `actual`, `skipped` (true when it couldn't happen for a reason outside the plan: left out of the score), `event` (the calendar event it mirrors, `hey:<id>` or `ics:<calendar>:<uid>@<start>`; set by sync), `moved` (true when its time was changed here and the calendar still has another) and `id` (permanent, `b_...`).
- **What happened:** kept apart from the plan in `actual-YYYY-MM-DD.json`, entries of `start`, `end`, `title`, `source` (`you`, `agent`, or `aw` for an ActivityWatch guess). Entries never overlap: a newer one replaces the overlapped part of older ones. When the person tells you what they did instead of the plan, record it with `usman did`, not `plan edit`: the plan stays the plan. The person can also press `d` on a block in the dashboard: that writes the same kind of entry (`source: "you"`) over the block's span, and the list view turns it green ✓. A past block counts as done when you or the person wrote an entry that matches it (any length: finishing early is done), or when ActivityWatch's matching guesses cover at least half of it. Where nobody wrote anything, ActivityWatch's guesses fill in (`source: "aw"`), named by the rules in `rules.json`, else by site (browser), session or folder (terminal) or app, and after the planned block they overlap when their windows mention it; anything written with `usman did` beats them. To label them better, see Labeling what happened. Window titles the person marked private (`config.private.patterns`) show only as their private label: don't try to recover them.
- **Day:** `mode` (`Grind` or `Play`), optional `reminder`, optional `signal` (today's limiting factor) and `next` (the one action that removes it), `rows`. `day --json` returns `signal`/`next`/`signalStatus`; `now --json` returns `signal`/`signalStatus`/`nextAction` (`next` there is the next block); `null` when unset. `signalStatus` is `open` until marked done, `done` after, `missed` for an earlier day never marked. When the person says they dealt with the signal, mark it done. A new signal text starts open.
- **Score, without logging:** a day's lever score is its `lever` blocks marked done out of those that count (skipped ones and, today, ones not over yet don't); a habit is Done on a day when a block with its card (or a `habit` block with its name) is marked done. So when the person did something, mark it done (`usman did`); when it couldn't happen for a reason outside their control, skip it (`plan edit --skip`), not remove it. ActivityWatch's guesses don't count toward the score.
- **Streaks:** `streaks.json` holds the habits (name, card) and only the overrides: closes (`levers.days`: date, score 0..1, items `Done`, `Partly` or `No`) and habit logs. Both are optional; use them when the person wants a Partly or to correct a day.
- **Setup:** `config.json` (`usman config --json`): time zone, `start`, calendars, `cardsUrl`, an optional Fizzy board, private window patterns. Change it only with `usman init`, `usman config set`, `usman calendar add/rm`: it can hold secret links.
- **p:** starts at 1.0 on the configured `start` day. Each day multiplies it by `1 + 0.01 × (2s − 1)`, with `s = 0.7 × lever score + 0.3 × habit average` (or whichever the day has). A day with nothing planned counts as `s = 0`; a day where everything was skipped leaves p as it was.

The calendar owns the times and titles of blocks that came from it: each sync (`usman sync`, or the dashboard every 5 minutes) rewrites the plan to match and keeps each block's lever, kind, card and actual by its `event` id. Don't `plan edit` the title of a block with an `event`; the next sync undoes it. Its time you can change: the block gets `moved: true` and sync keeps the new time until the calendar has the same one (then the mark goes). usman doesn't touch the calendar, so `moved` means the calendar still has the old time; update the event there yourself if the person wants their calendar kept in step. `--clear moved` hands it back to the calendar's time. The CLI never writes to a calendar or card board.

All data lives in one folder that every copy of usman shares: `$USMAN_DATA`, else `$XDG_DATA_HOME/usman`, else `~/.local/share/usman`. `usman where` prints it. `NOW=2026-12-09T13:30` fakes the clock for a command.
