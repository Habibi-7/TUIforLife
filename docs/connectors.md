# Connectors

Connectors fill the layers behind a day: music, workouts, health, sleep and photos. All are optional. They only read their source, and what they bring stays on this computer.

`usman connect` lists them: on or off, when each last brought something in, and how to turn it on.

## Garmin: heart rate, steps, sleep, workouts

Garmin gives everyone a key to their own data, free.

1. Sign in to Garmin Connect in a browser and open `https://connect.garmin.com/app/settings/personalApiToken`.
2. **Create Key**, read and accept Garmin's terms, and choose how long it lasts (up to a year). Garmin shows the key once: copy it.
3. With the key copied:

```sh
pbpaste | usman connect garmin --key -
usman sync-layers --days 28
```

From then on the open dashboard brings in today and yesterday by itself, when it opens and every 15 minutes; `r` does it now. When the key runs out, make a new one and connect again.

- **Sleep:** Garmin gives how long each stage was, not when, so the night's card has totals and no stage chart.
- **Routes:** not in what Garmin answers. Import the activity's TCX file for its shape; that card is then shown instead.

Turn it off and delete the key: `usman connect garmin off`. Delete it on Garmin's page too.

## Google Health: Fitbit and Pixel watches

Fitbit's data now comes from Google Health. Google only hands it to an app, so you make a small one of your own. It's free.

1. On your phone, open the **Google Health** app and sign in with the Google account your Fitbit uses. It must be a personal account, not a work or school one.
2. At `https://console.cloud.google.com`, signed in to the same account, make a project. Under **APIs & Services → Library**, turn on **Google Health API**.
3. Under **Google Auth Platform → Audience**, choose **Personal** if it's offered: only you can use the app, and the sign-in lasts. With **External** in testing, add yourself as a test user; Google then ends the sign-in every seven days.
4. Under **Clients**, make one of the type **Desktop app** and download its JSON file.
5. Give usman the file. The browser opens; allow all three:

```sh
usman connect google ~/Downloads/client_secret.json
usman sync-layers --days 28
```

Delete the file afterwards. If the sign-in ends: `usman connect google login`. Turn it off: `usman connect google off`.

## Two watches at once

When two sources recorded the same run, night or day, one is shown: the one with a route, then Garmin, then Google Health, then Apple Health. A source that saw more than twice as long wins over the others. Nothing is deleted; both stay in the day's file.

## Apple Health: heart rate, steps, sleep, workouts

1. On the iPhone, open **Health**, tap your picture at the top right, then **Export All Health Data**. It can take several minutes.
2. Send `export.zip` to the Mac with AirDrop. It lands in Downloads.
3. Import it:

```sh
usman import health ~/Downloads/export.zip
```

This reads the last 60 days. Go further back with `--since 2026-01-01`. Export and import again whenever you like: the same days are replaced, not doubled. Delete the zip afterwards; it holds your whole health history.

- **Steps:** the phone and the watch both count the same walk. For each hour usman takes the one that counted the most, so its number can differ a little from the Health app's.
- **Sleep:** one source a night, the one that knows the stages. Sleep recorded without stages shows as Light.
- **Workouts:** when two apps saved the same one, the fuller one is kept.

## Workout files: Strava, Garmin and others

Strava has no connection of its own here. Its rules for apps say its data may be kept seven days at most and not put together with other data, which is what a day in usman is. Runs your watch sends to Strava come straight from the watch instead; for one that's only on Strava, use its file.

Download the activity as GPX or TCX. On Strava's website: open the activity, **···**, **Export GPX**. In Garmin Connect: open the activity, the gear, **Export to TCX**.

```sh
usman import workout ~/Downloads/evening-run.gpx
```

Miles instead of kilometers: `usman config set units mi`, then import again.

If a workout is already in Apple Health, import it from one place only, or it shows twice.

## Last.fm: what you listened to

Spotify and Apple Music plays can both be recorded by Last.fm, so usman reads them there.

1. Make a free account at last.fm. For Spotify, connect it under **Settings → Applications**. For Apple Music, use the Last.fm app for Mac or iPhone. For YouTube, Now playing below is simpler; the Web Scrobbler browser extension sends it to Last.fm, also when usman is closed.
2. Get a key at `https://www.last.fm/api/account/create`. Any application name works; leave the callback empty. Copy the **API key**, not the shared secret.
3. With the key copied:

```sh
pbpaste | usman connect lastfm YOUR_NAME --key -
usman sync-layers
```

While the dashboard is open it does this by itself every 15 minutes, and when you press `r`. `usman sync-layers yesterday` or a date brings in another day. Turn it off and delete the key: `usman connect lastfm off`.

Last.fm doesn't say how long a song ran. usman ends it when the next one starts, or after three and a half minutes.

## Now playing: YouTube, Spotify and Music on this Mac

```sh
usman connect playing on
```

No account needed. While the dashboard is open it asks macOS every 20 seconds what's playing, the same thing Control Center shows. It never opens an app. A song is saved when it ends; one played for under 30 seconds is left out.

- **YouTube Music** gives the song, artist and album.
- **YouTube** only gives a title and a channel, so usman guesses. It keeps a video titled like "Artist - Song", with words like "official audio", "remix" or "mix", or from a music channel. Other videos aren't saved. The guess can be wrong both ways.
- **Private patterns** (`private.patterns`) are left out here too.

If macOS doesn't say, usman asks the Music and Spotify apps themselves, and macOS may ask you once whether your terminal may control them.

## Photos

On the dashboard, select an event and drop a picture on the window, or press `P` to choose one (macOS). It goes on that event, whenever it was taken, and stays with it when the event moves. `R` takes it off and `u` brings it back; usman's copy is deleted when the dashboard next starts, a day or more after it was added.

From the command line:

```sh
usman photo add ~/Pictures/loop.heic
usman photo add old.png --at "2026-12-09 12:24" --title "Museum"
```

Added this way, a photo goes on the day and time it was taken. `usman photo` lists them, and `usman photo rm NAME` takes one out and deletes usman's copy. Your own file is never changed.

On Linux, photos need ImageMagick or ffmpeg.

## AI

Asking (`i` in the dashboard) works in one of two ways.

**With Claude Code**, on by default when the `claude` program is installed and signed in. `usman config set ai.bin PATH` uses another program, and `usman config set ai.model NAME` another model.

**With a key**, from the service you like:

```sh
usman connect ai openai --key -
```

Paste the key, press `Enter`, then `Control+D`. usman asks one tiny question to try it, and keeps the key only if that works. Then open the dashboard again.

| Service | Make a key | Model unless you name one |
|---|---|---|
| `anthropic` | [platform.claude.com](https://platform.claude.com/settings/keys) | `claude-haiku-5-5` |
| `openai` | [platform.openai.com](https://platform.openai.com/api-keys) | `gpt-6-luna` |
| `gemini` | [aistudio.google.com](https://aistudio.google.com/apikey) | `gemini-helium` |
| `openrouter` | [openrouter.ai](https://openrouter.ai/keys) | none: add `--model NAME` |

Any other service that answers like OpenAI's chat completions works by its address, and so does a model on your own computer, which needs no key:

```sh
usman connect ai https://llm.example.com/v1 --model NAME --key -
usman connect ai http://localhost:11434/v1 --model NAME
```

`usman connect ai openai --model NAME` changes the model and keeps the key. The service charges your key for each question.

`usman connect ai claude` deletes the key and goes back to Claude Code. `usman connect ai off` turns asking off.

## What is saved where

Everything is in the data folder (`usman doctor` prints it), readable only by you.

| File | Holds |
|---|---|
| `traces-YYYY-MM-DD.json` | What the connectors recorded that day |
| `photos/` | usman's copy of each photo and a small preview |
| `connectors.json` | When each connector last ran |
| `connections.json` | The Garmin key, the Google sign-in and the AI key |
| `config.json` | Your settings, and the Last.fm key |

- **Places are not saved.** A route is kept as a bare shape, without coordinates. The place is taken out of usman's copy of a photo.
- **The keys are secrets:** Last.fm's, Garmin's, the AI service's and the Google sign-in. usman never prints one or puts one in an error.
- **What leaves this computer:** requests to Last.fm (your user name, key and the day), Garmin and Google (your key or sign-in, and the days). Asking sends your question with the days around it to Claude, or to the service you gave a key for. Imports, photos and now playing send nothing.
