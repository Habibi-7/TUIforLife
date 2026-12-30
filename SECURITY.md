# Security

usman keeps a personal record (plans, what you did, window titles from ActivityWatch) and can hold secret calendar links. It is built so none of that leaves your machine.

## What usman does and doesn't do

- **Your data stays local**, in one folder (`usman where`): `~/.local/share/usman` by default. The folder is `0700` and every file usman writes is `0600`. Two things you turn on or use yourself send something out: asking, and Last.fm (both below).
- **Read-only connections.** usman only reads: calendar feeds (`curl` on the link you gave it), `hey event week` if you connected HEY, the `fizzy` lists when you run `usman task import fizzy`, your listening history if you connected Last.fm, and ActivityWatch's local server. It never writes to any of them.
- **Calendar links are passwords.** A private iCal link gives anyone who has it your whole calendar. usman stores it only in `config.json` (`0600`), never prints it (`usman config`, `usman calendars`, `usman doctor` and errors show only the host), and passes it to `curl` without a shell. Add one with `pbpaste | usman calendar add NAME --ics -` so it stays out of your shell history. If a link leaks, reset it in your calendar's settings (Google: "Reset" next to the secret address).
- **Private windows.** Titles matching `config.private.patterns` (a diary's file names, say) are replaced before any rule, screen or command sees them.
- **Asking sends text to Claude.** Each time you ask (`i`), your request, what you pointed at, that day's plan, the next seven days and your open tasks go to Claude through your own `claude` command; a task's notes and comments go only if the answer needs them. Hidden window titles are never in it. The model gets no tools and no files. Its answer can only be commands from a short list (`src/ask-allow.ts`) that change plans, habits and tasks, and one `u` undoes them. `usman connect ai off` turns it off.
- **The Last.fm key** is kept and hidden like a calendar link.
- **Places are left out.** Routes are saved as a bare shape, and usman's copy of a photo has its location removed.
- **No telemetry, no network** beyond the connections you set up.

## The repository

The repo must never hold anyone's data. CI fails a change that adds an email address, a home-folder path, a secret calendar link, a data file (`plan-*.json` outside `examples/`, `actual-*.json`, `traces-*.json`, `tasks.json`, `config.json`, `cache.json`, `log/`) or anything that looks like a secret (`npm run privacy`, plus gitleaks). The sample data in `examples/` is made up.

## Reporting a problem

Please report security problems privately through GitHub's **Report a vulnerability** (Security tab), not in a public issue. You'll get an answer within a week.
