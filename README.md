# usman

![usman in the terminal: the plan for a day, with what really happened beside it](assets/screenshot.png)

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

1. Press `n`, type a name, press `Tab`, set the time, press `Return`. That's a block.
2. When you've done it, press `d`.
3. Did it at another time, or did something else? Press `l` and say what happened.
4. Couldn't do it, because the gym was closed? Press `x`. It won't count against you.
5. Forgot to mark something? Go back to it, on any day, and press `d`.

Made a mistake? `u` undoes it.

## Keys

Press `?` in usman to see them all. A key means the same thing on every page.

| Key | What it does |
| --- | --- |
| `↑` `↓` | Pick a block |
| `←` `→` | Go to another day; `t` goes back to today |
| `/` | Find a block on any day |
| `Space` | A menu of everything you can do to what's selected, on every page. It never changes anything by itself |
| `n` | New block |
| `e` | Change a block |
| `c` | Copy a block to the next day, at the same time |
| `Return` or `o` | Go to its task, `Esc` back. No task: `Return` changes the block |
| `Shift` + arrows | Move it: 15 minutes, or to the day before or after |
| `D` or `Delete` | Remove a block |
| `d` | Done; press again for not done. Works on any past day |
| `l` | Log what really happened |
| `x` | Skip: it couldn't happen |
| `w` | Write why |
| `u` | Undo |
| `,` `.` | Move a block 15 minutes earlier or later |
| `<` `>` | Running early or late: move it and everything after it. Life from a calendar, like a class, stays |
| `-` `=` | Make it 15 minutes shorter or longer |
| `a` | Hide or show what really happened, beside the plan |
| `Tab` | The block's layers |
| `v` | Your tasks: a board with Not now, Maybe, Today, In progress, Habits and Done |
| `V` | Show the day as a list |
| `T` | Tasks beside the plan |
| `z` `Z` | Zoom the hours in or out; `0` goes back to automatic |
| `g` | Another scale for the curve |
| `h` | More or fewer days of levers and habits: 7, 14, 28 (as it starts), 60 or 90. The wheel over them does the same |
| `G` | The curve, big |
| `m` | Set the day's signal (its main problem) and reminder |
| `S` | The signal is done, or open again |
| `s` | Show or hide the keys at the bottom |
| `q` | Quit |

**With the mouse:** drag a block to another time, or drag its last row to change when it ends. Drag over an empty spot to make a new block there. Right-click a block for its menu. `Esc` cancels a drag, and `>` during one takes the rest of the day along.

**To copy a block:** hold `⌥` (Option) while you drag it, or press `c` during the drag. The first one stays. `Shift` works too where the terminal doesn't keep it for selecting text; no terminal passes `⌘` on. A copy belongs to the same task: the task stays one, with its steps and comments, and now has two times. Done, skipped and the calendar event stay with the first block.

- **Habits:** click a day's square if you did it, and again to take it back. Click a habit's name to plan it or find it.
- **Levers and the curve:** point at a day to see it, click to go there.
- **The curve:** the wheel zooms, a drag moves along it. The dotted blue line is where your last two weeks lead, once you have three finished days.
- **The hours:** point at a row to see its exact time on the left; a double-click there starts a block at that time. The wheel over the times zooms them.
- **Sizes:** drag the line beside the panel, or the one under the curve. usman remembers them; double-click a line to reset it.
- **Hints:** press `s` to show the keys at the bottom. They are buttons.

**Tasks (`v`):**

| Key | What it does |
| --- | --- |
| Arrows | Pick a card; `Return` or a second click opens it |
| `Shift` + arrows | Move the card (or `H` `J` `K` `L`, or drag it) |
| `n` | New card. `Call the bank #Life ! fri` sets its project, star and due date. `Tab` goes through your projects, or finishes the one you began |
| `d` | Done, or not done after all |
| `*` | Star it: starred cards stay on top |
| `p` | Plan it without leaving the board: it starts at your next free time. `←` `→` change the day, `↑` `↓` the time, `-` `=` the length, `1` `2` `3` (or `Tab`) make it a lever, a habit or life, `Return` plans it, `Esc` closes |
| `/` `f` | Find cards by any word in them; one project at a time |
| `D` or `Delete` | Delete it (`u` brings it back) |

Two columns are open at a time. The others are folded to a strip with their name and count; go there with `←` `→`, click one or drop a card on it, and the column you used longest ago folds instead.

An open card has its notes, steps and comments. Just type to comment; `Tab` goes to the other parts. To bring your cards from Fizzy once: `usman task import fizzy --board ID`. It only reads Fizzy.

**Week (`W`):** seven days side by side. Drag a block to another day or time, or drag over an empty spot to make one. `⌥` while dragging leaves a copy there, and `c` copies the picked block to the next day. `Shift` with `←` `→` moves the picked block a day, `[` `]` go to another week, `t` comes back to this one, `Return` opens the day.

**Layers (`Tab`):** the block grows into its layers over the plan, which stays behind, dimmed: its kept time, the block and its task's steps, floating over each other. Beside them are cards for what was recorded then: music, a run, heart rate, sleep, photos. Press a card's number to pull it out, and again to put it back. `←` `→` pick a step and `d` ticks it, `↑` `↓` go to the next block, and a drag turns the planes. Other blocks that share more than ten minutes with it are planes under it, each at its own time and in its kind's color; `↑` `↓` or a click brings one to the top. `Tab`, `Esc` or a click beside it goes back. The thin tube beside the day's hours has the selected block's cards close on each other, only their icons showing, and those of what was recorded with nothing planned, each at its own time; it's empty when nothing was recorded. Press `1`-`9` to open one, the selected block's first: its words run up it, and it grows downwards and pushes the ones under it down until you press it again (or `Esc`). Clicking a card does the same, and clicking it once more looks into it. A night's sleep stands at its hours above the first block: `↑` goes to it, `Tab` opens its card.

**What happened:** the column beside the plan, on the same hours. `✓` counted for a planned block, `+` is something else. A solid edge was written down, a dotted one was seen by your computer. `+2` means two shorter things in the same rows; point at it to read them.

**Ask (`i`, or `Control+K` anywhere):** pick what it's about and type what should happen. Click a block, a task, a habit or a day; click again to let it go. Drag down the hours to pick exactly that time, in the past too: "I went for a walk here", "read here", "push these to tomorrow", "what was I doing at 3?". It happens, and the bar stays for what you say next, until `Esc`. `Ctrl+Z` in the bar, or `u` after it, undoes all of an answer. It uses your own `claude` command (Claude Code), or [a key](docs/connectors.md#ai) for Anthropic, OpenAI, Gemini, OpenRouter or any service that works like OpenAI's: your request, what you picked, the plan for that day and the next week, what happened that day, today and yesterday (with the windows your computer saw; private ones only by their label), and your open tasks are sent there each time you ask. It can only change plans, what happened, habits and tasks. Turn it off with `usman connect ai off`.

**Changing a time:** `←` `→` pick the hour or the minutes, and `↑` `↓` change them. Or just type the new number. `n` means now.

## The three kinds

A block's color says its kind. Change it from the block's menu (`Space`). Blocks at the same time stand side by side.

| Kind | What goes there | Counts for the score |
| --- | --- | --- |
| **Levers** | The few things that move your life forward | Yes |
| **Habits** | What you want to do again and again | Yes |
| **Life** | Everything else, like classes, meetings and lunch. White | No |

## The signs

| Sign | Meaning |
| --- | --- |
| `✓` | Done. You said so, or your computer saw it |
| `≈` | Probably done. You marked it done three times in a row before |
| `✗` | Not done |
| `–` | Skipped, so it doesn't count |

## The score

You start at 1.00. Each day moves it by up to 1%:

- Did everything: **+1%**
- Did half: **no change**
- Did nothing: **−1%**

Levers are 70% of a day and habits are 30%. If a day has only one of them, that one is the whole score. A past block you haven't marked counts as not done.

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

- **Garmin, Fitbit (Google Health), Apple Health, music, runs and photos** fill the layers. `usman connect` lists them and how to turn each on; [docs/connectors.md](docs/connectors.md) has the steps. To add a photo, select an event and drop the picture on the window, or press `P` to choose one. It stays with that event when it moves. `R`, or a right-click on its card in the tube, takes it off; `u` brings it back.
- **[ActivityWatch](https://activitywatch.net)** records which apps you use. If it's running, usman can mark some blocks done by itself.
- **Hide private windows** from usman: `usman config set private.patterns '["Diary"]'`
- **HEY calendars:** see `usman help calendar add`.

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
