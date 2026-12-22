# usman

![usman in the terminal: a day in lanes, with what really happened on top of the plan](assets/screenshot.png)

Your day on one screen, in the terminal. You plan it, say what really happened, and watch small days add up.

- **Plan:** put blocks on today, like "Run, 17:00-18:00".
- **What happened:** mark a block done, skip it, or log what you did instead.
- **Score:** a full day moves you up 1%, a missed day moves you down 1%.

Everything stays on your computer.

## Install

You need macOS or Linux, and [Node.js](https://nodejs.org) 24 or newer.

```sh
git clone https://github.com/Habibi-7/TUIforLife ~/.local/share/usman-app && ~/.local/share/usman-app/install.sh
usman init
usman
```

The first line installs it, the second sets it up, and the third opens it. To update, run `~/.local/share/usman-app/install.sh` again.

## Your first day

1. Press `n`, type a name, press `Tab`, set the time, press `Enter`. That's a block.
2. When you've done it, press `d`.
3. Did it at another time, or did something else? Press `l` and say what happened.
4. Couldn't do it, because the gym was closed? Press `x`. It won't count against you.
5. Press `c` to answer for anything you forgot.

Made a mistake? `u` undoes it.

## Keys

Press `?` in usman to see them all.

| Key | What it does |
| --- | --- |
| `↑` `↓` | Pick a block |
| `←` `→` | Go to another day; `t` goes back to today |
| `n` | New block |
| `e` or `Enter` | Change a block |
| `D` | Remove a block |
| `d` | Done (press again to take it back) |
| `l` | Log what really happened |
| `x` | Skip: it couldn't happen |
| `c` | Answer for blocks you haven't marked |
| `w` | Write why |
| `u` | Undo |
| `,` `.` | Move a block 15 minutes earlier or later |
| `-` `=` | Make it 15 minutes shorter or longer |
| `1` `2` `3` `4` | Put it in Fixed, Levers, Habits or Life |
| `a` | Show what really happened on top of the plan |
| `v` | Show the day as a list |
| `m` | Set the day's signal (its main problem), reminder and mode |
| `q` | Quit |

**Changing a time:** `←` `→` pick the hour or the minutes, and `↑` `↓` change them. Or just type the new number. `n` means now.

## The four lanes

| Lane | What goes there | Counts for the score |
| --- | --- | --- |
| **Fixed** | Things with a set time, like classes and meetings | No |
| **Levers** | The few things that move your life forward | Yes |
| **Habits** | What you want to do again and again | Yes |
| **Life** | Everything else | No |

## The signs

| Sign | Meaning |
| --- | --- |
| `✓` | Done. You said so, or your computer saw it |
| `≈` | Probably done. You've confirmed it three times in a row before |
| `✗` | Not done |
| `–` | Skipped, so it doesn't count |
| `?` | Nobody knows yet. Press `c` to answer |

## The score

You start at 1.00. Each day moves it by up to 1%:

- Did everything: **+1%**
- Did half: **no change**
- Did nothing: **−1%**

Levers are 70% of a day and habits are 30%. If a day has only one of them, that one is the whole score. A `?` counts as not done until you answer it.

A day with no levers or habits counts as a day you did nothing, so plan at least one.

One day barely shows. A year of full days makes 1.00 into 37.8. That's the point.

## Connect your calendar (optional)

Your events show up as blocks. usman only reads your calendar and never changes it.

For Google Calendar:

1. Open the calendar's settings, go to **Integrate calendar**, and copy the **Secret address in iCal format**.
2. Run this on a Mac. It takes the link from your clipboard:

```sh
pbpaste | usman calendar add School --ics -
```

Outlook, iCloud and most other calendars have a link like this too. **Treat it like a password:** anyone who has it can read your calendar.

If you move or rename an event in usman, that change stays in usman.

## Other things you can connect (optional)

- **[ActivityWatch](https://activitywatch.net)** records which apps you use. If it's running, usman can mark some blocks done by itself.
- **Hide private windows** from usman: `usman config set private.patterns '["Diary"]'`
- **HEY calendars and Fizzy cards:** see `usman help calendar add` and `usman help config set`.

To check that everything works, run `usman doctor`.

## Use it without opening the screen

```sh
usman day                      # today's plan, and what happened
usman add "Run" 17:00-18:00    # add a block
usman edit Run 18:00-19:00     # move it
usman did Run                  # mark it done
usman did Run 17:20-18:00      # done, at another time
usman edit Run --skip          # it couldn't happen
usman rm Run                   # remove it
usman score                    # your score, day by day
usman habit add Run            # track a habit's streak
usman help                     # everything else
```

## Let an AI agent use it

The installer sets this up for Claude Code. For other agents:

```sh
npx skills@latest add Habibi-7/TUIforLife --skill=usman
```

Then you can say things like "plan my day" or "I ran from 5 to 6". What agents read is in [the skill](skills/usman/SKILL.md).

## Your data

Your plans are plain files in `~/.local/share/usman`. Only your user account can open them, and usman never uploads them. To back up, copy that folder. More in [SECURITY.md](SECURITY.md).

## Change the code

Start with [AGENTS.md](AGENTS.md). It has the checks to run and a map of the files.

MIT licensed. See [LICENSE](LICENSE).
