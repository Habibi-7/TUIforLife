# usman for agents

usman is a daily plan dashboard. People look at it in a terminal; agents read and change its data with the `usman` CLI. The dashboard re-reads the files every second, so a change you make shows up on the person's screen without a restart.

## Rules

- Change data only through `usman` commands. Don't edit the data files by hand: the CLI validates every write and writes atomically, and a broken file makes the dashboard fall back to the calendar for that day.
- Add `--json` to every command. You get exactly one JSON object on stdout: `{"ok": true, ...}` or `{"ok": false, "error": {"kind", "message", "field"}}`.
- Check the exit code: `0` ok, `1` runtime error, `2` bad usage (fix the command), `3` the data broke a rule (nothing was written; `error.field` says which field).
- Times are 24-hour `HH:MM`. Dates are `YYYY-MM-DD`, or `today`, `tomorrow`, `yesterday`, `+N`, `-N`.
- The CLI never writes to anyone's calendar or card board. Only `usman sync` and `usman doctor` read the calendars, read-only.
- The person's calendar owns the titles of the blocks that come from it (they have an `event`), and their times unless the block was moved here. A sync (the dashboard does one every 5 minutes, or run `usman sync`) rewrites the day's plan to match the calendars, keeping each block's lever, kind, card and actual by its `event` id. Its title follows the calendar always. Its time can be changed here (`plan edit --start/--end`, or `e` on the dashboard): the block gets `moved: true`, and sync keeps that time until the calendar has the same one, then drops the mark. usman never changes the calendar itself, so a `moved` block means the calendar still has the old time; if the person asked you to keep their calendar in step, update the event there (its `event` id says which). `--clear moved` hands the block back to the calendar's time. Use `plan add` for blocks that exist only in the plan. With no calendar connected, every block is the plan's own.
- Calendar links (`--ics`) are secrets: never echo, log or paste one. Pipe it in (`pbpaste | usman calendar add NAME --ics - --json`); usman only ever shows the host.
- `usman schema --json` describes every command and data format. Use it rather than guessing.
- **Every change is logged, so say why.** Each write appends an event to the change log (who, why, the real time, the raw state before and after). Pass `--why` with the person's reason *in their own words* whenever they gave one ("class ran late", "too tired", "avoiding it"): the reason exists only at the moment of the change and can't be added later. Pass `--by you` when the decision was the person's (they asked for this change), and leave the default `--by agent` when it was yours (you proposed or decided it). `usman did` takes `--source you|agent` the same way. Don't invent a reason they didn't give.
- Blocks have a permanent `id` (`b_...`), set on their first save and kept through moves, renames and syncs. Never invent one; keep it when you rewrite a day with `plan put`.

## Common jobs

```sh
usman init --json                                  # first run: private data folder + config.json (time zone, start date)
usman doctor --json                                # what's set up, and what's broken
usman calendars --json                             # connected calendars (links hidden)
pbpaste | usman calendar add School --ics - --json # connect a calendar from its private iCal link (Google, Outlook, iCloud…)
usman config set cardsUrl 'https://example.com/cards/{n}' --json   # where card numbers link
usman sync --json                                  # pull the calendars now; the plan then matches them

usman now --json                                   # current block, next block, day progress, p
usman day tomorrow --json                          # a day's blocks with state: past, current, upcoming

usman plan copy today tomorrow --json              # start tomorrow from today (drops actuals)
usman plan add tomorrow --start 09:00 --end 10:30 --title "Deep work" --kind lever --lever Build --card 33 --json
usman plan edit tomorrow 09:00 --end 11:00 --json  # find a block by start time...
usman plan edit tomorrow '#3' --clear card --json  # ...or by position
usman plan rm tomorrow 09:00 --json
usman plan set tomorrow --mode Play --reminder "Water the plants" --json
usman plan set today --signal "Exam prep keeps slipping" --next "Book 90 min for calculus" --json   # '' clears either
usman plan set today --signal-status done --json   # the signal was dealt with ('open' undoes it)
usman plan put 2026-12-12 --json < plan.json       # replace a whole day: {"mode", "reminder", "signal", "next", "rows": [...]}

usman did 11:00-11:30 "Library shift" 11:30-12:00 Lunch --json   # what actually happened (today unless a date comes first)
usman did yesterday 21:00-22:00 "Volleyball" --json
usman did 14:00-now "Usman dashboard" --json       # up to the current minute
usman did rm 11:15-11:45 --json                    # clear part of what was recorded
usman actual --json                                # each planned block with what really happened
usman aw --json                                    # ActivityWatch's guesses, and names without a rule (busiest first)
usman rule add "Usman project" --app Rex --title usman --json   # name windows (case-blind regexes; first match wins)
usman rules --json
usman rule rm 2 --json

usman log today --json                             # the day's change log: who changed what, when, why
usman close today --item "Weekly report=Done" --item "Reading=Partly" --json   # the evening close
usman habit log Writing Done --json                # today by default; --date for another day
usman habit add "Cold shower" --card 60 --json
usman score --json                                 # the compounding position p, day by day
usman check --json                                 # validate every file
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

## The data

- **Block (row):** `start`, `end`, `title`, `kind` (`fixed`, `lever`, `habit`, `open`, `buffer`; it picks the dashboard lane), and optionally `cal` (the calendar's name), `lever` (its name), `card` (a card or task number; links through `cardsUrl`), `actual` (what really happened), `event` (the calendar event it mirrors, `hey:<id>` or `ics:<calendar>:<uid>@<start>`; set by sync), `moved` (true when its time was changed here and the calendar still has another).
- **What happened:** `actual-YYYY-MM-DD.json` holds `entries` (`start`, `end`, `title`, `source`: `you`, `agent`, or `aw`). Apart from the plan, so a HEY sync never touches it. Newer entries replace the overlapped part of older ones. Record reality with `usman did`, never by editing the plan. On the dashboard, `d` marks the focused block done the same way (an entry by `you` over the block's span), and `d` again removes it. Where nobody wrote anything, ActivityWatch's guesses fill in (`source: "aw"`), named by the rules in `rules.json`, else by site (browser), session or folder (terminal) or app, and after the planned block they overlap when their windows mention it; anything written with `usman did` beats them. To label them better, see Labeling what happened. Window titles the person marked private (`config.private.patterns`) show only as their private label: don't try to recover them.
- **Plan:** `plan-YYYY-MM-DD.json` holds `mode` (`Grind` or `Play`), an optional `reminder`, an optional `signal` (today's limiting factor, one line) and `next` (the one action that removes it), and `rows`. Signal and next are day-level like mode: sync and `plan copy` keep them. The signal has a status: `open` until marked done (`--signal-status done`, or `s` on the dashboard), `done` after, and `missed` once its day is over without being marked. A new signal text and `plan copy` start it open. It doesn't count toward p. `usman day --json` gives them as `signal`, `next` and `signalStatus`; `usman now --json` as `signal`, `signalStatus` and `nextAction` (its `next` is the next block). Both are `null` when unset.
- **Streaks:** `streaks.json` holds the lever closes (`levers.days`: date, score 0..1, items with `Done`, `Partly` or `No`) and the habits (name, card, days).
- **Setup:** `config.json` (`usman config --json`): `timeZone`, `start`, calendars, `cardsUrl`, optional Fizzy board, private window patterns. Change it with `usman init`, `usman config set`, `usman calendar add/rm`; never by hand (it can hold secret links).
- **p:** starts at 1.0 on the configured `start` day (the day the person ran `usman init`). Each closed day multiplies it by `1 + 0.01 × (2s − 1)`, where `s = 0.7 × lever score + 0.3 × habit average`. A day with no close counts as `s = 0` (−1%), so close every day.

Data lives in one folder that every copy of usman shares: `$USMAN_DATA`, else `$XDG_DATA_HOME/usman`, else `~/.local/share/usman`. `usman where` prints it. `NOW=2026-12-09T13:30` fakes the clock.
