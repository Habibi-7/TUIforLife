# Connectors

Connectors fill the layers behind a day: music, workouts, health, sleep and photos. All are optional. They only read their source, and what they bring stays on this computer.

`usman connect` lists them: on or off, when each last brought something in, and how to turn it on.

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

Download the activity as GPX or TCX. On Strava's website: open the activity, **···**, **Export GPX**. In Garmin Connect: open the activity, the gear, **Export to TCX**.

```sh
usman import workout ~/Downloads/evening-run.gpx
```

Miles instead of kilometers: `usman config set units mi`, then import again.

If a workout is already in Apple Health, import it from one place only, or it shows twice.

## Last.fm: what you listened to

Spotify and Apple Music plays can both be recorded by Last.fm, so usman reads them there.

1. Make a free account at last.fm. For Spotify, connect it under **Settings → Applications**. For Apple Music, use the Last.fm app for Mac or iPhone.
2. Get a key at `https://www.last.fm/api/account/create`. Any application name works; leave the callback empty. Copy the **API key**, not the shared secret.
3. With the key copied:

```sh
pbpaste | usman connect lastfm YOUR_NAME --key -
usman sync-layers
```

`usman sync-layers yesterday` or a date brings in another day. Turn it off and delete the key: `usman connect lastfm off`.

Last.fm doesn't say how long a song ran. usman ends it when the next one starts, or after three and a half minutes.

## Now playing: Music and Spotify on this Mac

```sh
usman connect playing on
```

While the dashboard is open it asks the Music and Spotify apps what's playing. It never opens them. macOS asks once whether your terminal may control each app. Songs under 30 seconds are left out.

## Photos

```sh
usman photo add ~/Pictures/loop.heic
usman photo add old.png --at "2026-12-09 12:24" --title "Museum"
```

A photo goes on the day and time it was taken. `usman photo` lists them, and `usman photo rm NAME` takes one out and deletes usman's copy. Your own file is never changed.

On Linux, photos need ImageMagick or ffmpeg.

## AI

On by default when the `claude` program is installed. `usman connect ai off` turns it off. `usman config set ai.bin PATH` uses another program, and `usman config set ai.model NAME` another model.

## What is saved where

Everything is in the data folder (`usman doctor` prints it), readable only by you.

| File | Holds |
|---|---|
| `traces-YYYY-MM-DD.json` | What the connectors recorded that day |
| `photos/` | usman's copy of each photo and a small preview |
| `connectors.json` | When each connector last ran |
| `config.json` | Your settings, and the Last.fm key |

- **Places are not saved.** A route is kept as a bare shape, without coordinates. The place is taken out of usman's copy of a photo.
- **The Last.fm key is a secret.** usman never prints it or puts it in an error.
- **What leaves this computer:** the request to Last.fm, with your user name, your key and the day. Imports, photos and now playing send nothing.
