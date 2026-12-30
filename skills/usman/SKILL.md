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

- Change data only with `usman` commands. Never edit the data files (`usman doctor` shows where they are) by hand.
- Add `--json` to every command. Read `ok`; on failure, read `error.message` and `error.field`.
- Exit codes: `0` ok, `1` runtime error, `2` bad usage (fix the command), `3` the data broke a rule (nothing was written).
- Times are 24-hour `HH:MM`. Dates are `YYYY-MM-DD`, `today`, `tomorrow`, `yesterday`, `+N` or `-N`.
- Find a block by name (`Run` finds "Run with Alex"), start time (`09:00`) or position (`'#3'`). If two match, the error names both positions.
- Ask before `put` over a day that already has a plan, and before `habit rm`: they replace or delete the person's data.
- `usman schema --json` lists every command, flag and data format. Check it before guessing.
- **Every change is logged, so say why.** Each write appends an event to the change log (who, why, the real time, the raw state before and after). Pass `--why` with the person's reason *in their own words* whenever they gave one ("class ran late", "too tired", "avoiding it"): the reason exists only at the moment of the change and fades fast. It's kept with the block or the log too, and the person sees it on the dashboard. Pass `--by you` when the decision was the person's (they asked for this change), and leave the default `--by agent` when it was yours (you proposed or decided it). Don't invent a reason they didn't give.
- Calendar links are secrets: never echo, log or paste one into a command line. Pipe it: `pbpaste | usman calendar add NAME --ics - --json`.
- Blocks have a permanent `id` (`b_...`). Never invent one; when you rewrite a day with `put`, keep each block's `id` from `usman day --json` so its history stays one block.

## Jobs

```sh
usman now --json                                   # current block, next block, day progress, p
usman day tomorrow --json                          # a day's blocks, each with its outcome and what really happened
usman sync --json                                  # pull the calendars now; the plan then matches them
usman doctor --json                                # what's connected and working

usman add tomorrow "Deep work" 09:00-10:30 --lane lever --card 33 --json   # lane: lever, habit, life
usman edit tomorrow "Deep work" 09:00-11:00 --json # a block goes by name, start time (09:00) or position ('#3')
usman edit tomorrow '#3' --clear card --json
usman move Math tomorrow 16:00 --json               # to another day, keeping everything else (--from DATE)
usman rm tomorrow "Deep work" --json               # a calendar event taken off stays off
usman set tomorrow --reminder "Water the plants" --json
usman set today --signal "Exam prep keeps slipping" --next "Book 90 min for calculus" --json   # '' clears either
usman set today --signal-status done --json        # "signal's done" ('open' undoes it)
usman put 2026-12-12 --json < plan.json            # replace a whole day

usman did Run --json                               # done as planned
usman did Run 17:20-18:00 --json                   # done, at its real time; saying it again corrects it
usman did 11:00-11:30 "Helped a friend move" --for none --json   # not a planned block
usman did 14:00-now "Fixing the login bug" --for "Usman project" --json   # another name for a planned one
usman did rm 11:15-11:45 --json                    # clear part of what was recorded
usman edit Run --missed --json                     # it didn't happen
usman edit Run --skip --why "Gym closed" --by you --json   # it couldn't happen: left out of the score

usman task --json                                  # open tasks by column, and what was done lately (WORDS, --column, --project, --all)
usman task show 33 --json                          # one task: notes, steps, comments
usman task add "Call the bank" --project Life --due fri --step "Find the number" --json   # lands in maybe; --column, --notes, --star
usman task edit 33 --due 2026-12-14 --star off --clear notes --json
usman task move 33 in-progress --json              # not-now, maybe, today, in-progress, habits, done (task done 33 finishes it)
usman task step 33 "Send it to Dana" --json        # add a step; task check 33 "Send it" ticks it, or opens it again
usman task comment 33 "Dana wants it by week" --json   # context for next time, signed agent
usman task rm 33 --json
usman task import fizzy --board ID --json          # copies cards from Fizzy, read-only; safe to run again

usman habit --json                                 # streaks (habit add NAME, habit rm NAME)
usman score --json                                 # p over time
usman rule --json                                  # window names, and windows without one (busiest first)
usman rule add "Usman project" --app Rex --title usman --json   # case-blind regexes; first match wins
usman rule rm 2 --json
```

## The change log

`usman log [DATE] --json` lists every change to that day's plan and what happened, oldest first; `--all` adds streaks and rules and every day. Use it to answer "what did I move this week, and why", "which levers slip", "how much did today drift from this morning's plan". The first version of each day's plan is in `log/first/plan-DATE.json`; replaying the events from it rebuilds every version. Events hold raw states, so compute conclusions (moved, slipped, late) when you read them.

```sh
usman add "Run solo" 16:00-16:40 --lane habit --by you --why "Restless after class" --json
usman did 11:00-11:30 "Library shift" --by you --why "Only had half an hour" --json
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

Name things as activities ("Reading on X", "Usman project", "Email"), not sites or URLs. Start from `usman rule --json`: its `named` list is the names that have no rule yet, busiest first, each with a sample window. Propose rules to the person and add the ones they agree to; a rule changes how every past and future day is labeled. Relabeling one stretch they just described needs no asking.

## Data

- **Block:** `start`, `end`, `title`, `kind` (`lever`, `habit`, `open`, `buffer`; it picks the color on the dashboard), and optionally `cal` (the calendar's name), `lever`, `card` (a card or task number; links through `cardsUrl`), `actual`, `skipped` (true when it couldn't happen for a reason outside the plan: left out of the score), `missed` (true when the person said it didn't happen), `renamed` (true when its title was changed here and the calendar still has another), `why` (the last reason given for it: why it was planned, skipped or missed), `event` (the calendar event it mirrors, `hey:<id>` or `ics:<calendar>:<uid>@<start>`; set by sync), `moved` (true when its time was changed here and the calendar still has another) and `id` (permanent, `b_...`).
- **Task:** `tasks.json`: `n` (its number, which a block's `card` points to), `title`, `column` (`not-now`, `maybe`, `today`, `in-progress`, `habits`, `done`), and optionally `project`, `notes`, `due`, `star`, `steps` and `comments` (each signed `you` or `agent`). Plan one with `usman add NAME TIME --card N`. Comment what you found or decided on a task you worked on; don't delete a task unless the person asked.
- **Trace:** something recorded on its own, in `traces-YYYY-MM-DD.json`: a song, a workout, heart rate, sleep or a photo, with `start` and `end` in UTC. The connectors write them; don't edit them.
- **Outcome:** `usman day --json` gives each block an `outcome` and `how` it's known, from the strongest proof down: someone said so (`you`), the computer's windows named it for at least half its length (`seen`), or it was confirmed three times running with the person in the same place (`usual`, an assumption). A block that's over with none of these is `ask`: never guess; when the person tells you, record the answer with `did`, `edit --missed` or `edit --skip`. On the dashboard such a block carries no sign, and the person can mark any past block with `d`. Ask only when the answer matters for what they asked; don't go through the open ones unprompted.
- **What happened:** kept apart from the plan in `actual-YYYY-MM-DD.json`, entries of `start`, `end`, `title`, `source` (`you`, `agent`, or `aw` for an ActivityWatch guess) `block` (the id of the block it was, or `none`) and optionally `why`. The link decides, not the title. When the person tells you what they did instead of the plan, record it with `usman did`, not `usman edit`: the plan stays the plan. The newest entry wins a disputed minute. Window titles the person marked private (`config.private.patterns`) show only as their private label: don't try to recover them.
- **Day:** optional `reminder`, optional `signal` (today's limiting factor) and `next` (the one action that removes it), `rows`. `day --json` returns `signal`/`next`/`signalStatus`; `now --json` returns `signal`/`signalStatus`/`nextAction` (`next` there is the next block); `null` when unset. `signalStatus` is `open` until marked done, `done` after, `missed` for an earlier day never marked. When the person says they dealt with the signal, mark it done. A new signal text starts open.
- **Score, without logging:** a day's lever score is its `lever` blocks done out of those that count. Skipped ones don't count, nor do ones not over yet; one still on `ask` counts as not done until it's answered. A habit is Done on a day when a block with its card (or a `habit` block with its name) is done. Skip what couldn't happen for a reason outside the person's control; don't remove it.
- **Streaks:** `streaks.json` holds the habits (name, card), and scores and habit days recorded by older versions, which still win for their day.
- **Setup:** `config.json` (`usman config --json`): time zone, `start`, calendars, `cardsUrl`, private window patterns, `units`, Last.fm, `playing`, `ai`. Change it only with `usman init`, `usman config set`, `usman connect`, `usman calendar add` and `usman calendar rm`: it can hold secret links.
- **p:** starts at 1.0 on the configured `start` day. Each day multiplies it by `1 + 0.01 × (2s − 1)`, with `s = 0.7 × lever score + 0.3 × habit average` (or whichever the day has). A day with nothing planned counts as `s = 0`; a day where everything was skipped leaves p as it was.

The calendar owns the times and titles of blocks that came from it: each sync (`usman sync`, or the dashboard every 5 minutes) rewrites the plan to match and keeps each block's lever, kind, card and actual by its `event` id. A block taken off a day (`usman rm`) stays off, and a new event starts in the lane a block of that name had last. A new time or title you give a calendar block stays here (`moved`, `renamed`) until the calendar has the same one. usman doesn't touch the calendar, so update the event there yourself if the person wants it kept in step. `--clear moved` or `--clear renamed` hands it back to the calendar. The CLI never writes to a calendar or card board.

All data lives in one folder that every copy of usman shares: `$USMAN_DATA`, else `$XDG_DATA_HOME/usman`, else `~/.local/share/usman`. `usman doctor` prints it. `NOW=2026-12-09T13:30` fakes the clock for a command.
