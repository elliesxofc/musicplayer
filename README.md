# ☾ moonlit

a little private music player, just for me.

a pink see-through vinyl that spins while your songs play, with a glowing
visualizer ring that dances to the music, floating hearts, and a background
that takes on the colours of the album cover.

## privacy

- songs never leave your device. there are no accounts, no servers and no tracking.
- your library is saved in this browser's own storage (IndexedDB), so it's still
  there next time you open the page. clearing site data removes it.

## live

**https://elliesxofc.github.io/musicplayer/**

## install it as an app

- **iPhone / iPad:** open the link in Safari → Share → **Add to Home Screen**
- **Android:** open the link in Chrome → ⋮ menu → **Install app** (or use the install button in the sliders panel)
- **computer:** Chrome / Edge show an install icon in the address bar

the app opens full screen with its own icon and works offline. each install has
its own library, so add your songs inside the app itself.

## using it

open `index.html` through any static host (GitHub Pages works great), then
drag audio files onto the page or tap **add songs**.

- reads song titles, artists, albums and cover art from mp3 tags. other files
  use their filename (`Artist - Title.mp3`).
- loved songs, search, shuffle, repeat (all / one)
- crossfade between songs like Spotify (0–12 s, 6 s by default, in customize → playback)
- picks up where you left off
- seven themes: midnight rose, strawberry milk, cherry noir, bubblegum, sakura dusk, rosé gold, pure black. moonlit's icon can match the theme (browser tab, installed phone app, and the desktop app's window, taskbar and tray icon)
- **playlists**: save any list (all songs, loved, or a playlist) as an `.m3u8` playlist file, and import `.m3u8` / `.m3u` files from moonlit or other players (VLC, foobar2000, Winamp…). imported playlists find their songs in your library; in the desktop app, songs the playlist points to on the PC are added too
- customize panel (sliders icon): theme, your name for the greeting, optional watermark
- **library**: add songs one by one or a whole folder (with the folders inside it; songs already in the library are skipped). in the big layout the library can be closed (✕, or the list button) so the record sits in the middle
- **closing**: moonlit asks (desktop app: the close button and the tray's quit; phones: the Back button, which first closes whatever panel is open) "Do you want to close the program, <your name>?" (your name from *you* in the settings), with Yes / No and "don't ask me again"; switchable under *desktop app*
- **tray** (desktop app): optionally keep moonlit by the clock (hidden icons, under ^) instead of the taskbar; closing or minimising hides it there and the music keeps playing. right-click the icon for play/pause, next, previous and quit
- **notifications** (desktop app): a silent Windows notification with the cover when a new song starts (by default only while moonlit isn't in front)
- **stream control** (desktop app): go live, record, switch scenes, show/hide sources and mix audio in OBS from moonlit, through OBS's WebSocket server. see [`OBS-SETUP.txt`](OBS-SETUP.txt)
- **OBS overlay** (desktop app): a live now-playing card with cover, a ticking time and music bars that move with the song (switchable), an option to match moonlit's theme, an option to hide the card behind it (just the text, cover and bars, to fit your own layout), and an “up next” strip with the next song in the last seconds of each one, as an OBS Browser source at `http://localhost:4848/overlay`. see [`OBS-SETUP.txt`](OBS-SETUP.txt)
- **Spotify** (desktop app): shows what the Spotify app on the same PC is playing, with play / pause / skip, through Windows' media controls (works with Spotify Free, no setup), or through a connected Spotify account (Premium); while Spotify plays, the overlay, `nowplaying.txt` and `!nowplaying` show the Spotify song
- **!nowplaying** (desktop app): viewers type `!nowplaying` in your YouTube live chat and your bot answers with the current song; give it your channel and it finds each live stream by itself. add more channels or streams (a second channel, a collab, up to 5 in all) and it answers in each of those chats too, every answer in the chat that asked
- **!uptime and !aboutme** (desktop app): `!uptime` answers how long the stream has been live (read from OBS through stream control); `!aboutme` says where the music comes from (moonlit, its version, whose PC, how long it's been open), with a message you can change. both can be switched off
- **song requests** (desktop app): `!sr`, `!playlist`, `!playlists`, `!queue`, `!skip` (mods) and `!wrongsong` in YouTube chat, like the song request app. Requests come from your library or YouTube (copyright-free channels only for viewers, downloaded once) and play next. add a channel by pasting its link (or one of its videos' links, or its @handle): moonlit turns it into the channel ID. **stream owner full access** (on by default): the channel you stream on, plus up to two of your own channels you add, can request any YouTube song of any length and skip the limits (blocked words still apply). the bot login can be imported from the song request app's `.env` file (only `YOUTUBE_BOT_CREDENTIALS` is read)
- **playlist requests** (desktop app): `!playlist <name>` queues one of your moonlit playlists, `!playlist <YouTube playlist link>` downloads and queues a YouTube playlist's songs (same rules as `!sr`), `!playlists` lists yours, and `!sr` takes a playlist's exact name or link too. only mods and you by default; at most 20 songs per request (both settable). `!wrongsong` takes a whole playlist back. on Discord: `/playlist` (with your playlists suggested) and `/playlists`
- **Discord** (desktop app): the same commands in your Discord server as slash commands (`/nowplaying`, `/sr`, `/queue`, `/skip`, `/wrongsong`, `/uptime`, `/aboutme`), with search results while typing `/sr` (your library first, then YouTube results that person is allowed to request), usable in your server, in DMs with the bot, and anywhere on Discord once you add moonlit to your account (you count as the stream owner everywhere), answered by your own bot (make it once in Discord's developer portal and paste its token; no special permissions or intents). answers never ping anyone. the server's owner and roles that can manage messages count as mods. optionally only in one channel. the token is saved encrypted, only on this PC
- **answer through the FYSC bot** (2.7.0, desktop app): when moonlit's Discord bot is the same bot as another program's (the FYSC bot), tick it in settings → *Discord*. moonlit then doesn't connect to Discord itself: the FYSC bot lists moonlit's commands with its own and passes their events to moonlit (`POST http://127.0.0.1:4848/discord/event` with the header `X-Moonlit-Bridge: 1`, body `{ t, d }` = Discord's gateway event: READY, GUILD_CREATE / UPDATE / DELETE, INTERACTION_CREATE). moonlit answers the same way as before. Browsers can't use that address
- **player 2** (desktop app): a second, separate player in its own window (settings → *desktop app* → **open player 2**, or the tray menu). It has its own songs, playlists, queue, volume, theme and sound output, so the two never mix, and its own OBS overlay at `http://localhost:4858/overlay` and its own `nowplaying.txt`. Both play at the same time (e.g. one per stream). Chat song requests, Discord, Spotify, downloads and stream control stay on the main player. It opens again with moonlit if it was open when moonlit closed
- **sound output picker**: send the music to a virtual cable (VB-CABLE) so OBS streams it without it playing on your speakers. setup in [`OBS-SETUP.txt`](OBS-SETUP.txt)
- **effects** (sliders panel): *full* · *lite* (no blur/glow/visualizer, record still spins) · *super lite* (no animations, record put away) for older or always-on PCs
- **visualizer** (sliders panel), with options like OBS's Spectralizer: mode (*bars* · *dots* · *wave* · *rays* · *monstercat*), filter (*monstercat* + strength), detail (number of bars), speed (up to 8×), gravity, inertia, round corners, automatic scaling, logarithmic frequency scale, stereo, colors and glow, plus spin and size for the ring around the record. the OBS overlay's music bars follow the same settings, and the desktop app adds an **OBS visualizer source** (`http://localhost:4848/overlay?layout=bars`: just the bars, see-through, with bar width / height / spacing in pixels)
- skips songs that won't play, so a 24/7 stream never goes silent
- **OBS now playing**: keeps a `nowplaying.txt` updated with the current song for an OBS text source. see [`OBS-SETUP.txt`](OBS-SETUP.txt)
- works with media keys and the lock screen

## Stagelight: OBS remote control

a separate little program (in [`stagelight/`](stagelight/README.md)) that runs on the stream PC and
lets a phone, tablet or another PC control OBS in a browser, with a username and password for everyone
(full access, stream control or watch only): go live, record,
scenes, sources and audio, with the stream's health, plus a live preview where you can move and
resize sources and add text, websites and colour boxes, and an optional remote display of the
whole PC (like AnyDesk or Parsec) with mouse and keyboard, off unless switched on. works on the same Wi-Fi, or from anywhere
through Tailscale. download it from the **Actions** tab → **stagelight app**.

## desktop app (Windows)

the same player as a real program, written in **Rust** ([Tauri](https://tauri.app)). it
shows the player in Windows' own browser engine (WebView2, already part of Windows 10/11)
instead of carrying a whole browser inside, so the installer is a fraction of the old size,
it opens faster and uses less memory. made for an always-on stream PC: it writes the OBS
song file without asking for permission every time, and can start with the PC and resume
playing by itself (sliders panel → **desktop app**).

**easiest: download it.** open the repo's **Actions** tab → **desktop app** →
the latest run → download **moonlit-windows** (unzip it):

- `moonlit-setup-….exe` installs it like a normal program

Windows may say "Windows protected your PC" because the app isn't signed:
click **More info → Run anyway**.

**coming from moonlit 1.x (the Electron version):** just install 2.0. the installer replaces
the old app, and the first time moonlit 2 opens it brings your whole library over (songs,
covers, loved songs, playlists, settings, the chat bot and Spotify connection). the old
moonlit opens for a moment while that happens, then closes by itself. the previous
Electron version can still be built from the Actions tab (**moonlit-windows-electron**).

**or build it from the source code** (needs [Rust](https://rustup.rs) and [Node.js](https://nodejs.org)):

```
cd tauri
cargo run                                    # opens moonlit
npx @tauri-apps/cli@2 build --bundles nsis   # builds the Windows installer (run this on Windows)
```

**make it your default music player (Windows):** install with `moonlit-setup`, then right-click any song → **Open with** →
**Choose another app** → **moonlit** → **Always**. or: Settings → Apps → Default apps →
moonlit, and pick it for .mp3, .m4a, .flac, .wav, .ogg, .opus, .aac. double-clicking a
song then plays it in moonlit (and adds it to your library the first time).

**download songs (desktop app):** the ⬇ button at the top. paste (or drag in) a link:

- YouTube / YouTube Music songs and playlists, SoundCloud and other sites yt-dlp supports
- Spotify songs, albums and playlists (first 100 songs from a link; for bigger playlists, export a `.csv` at [exportify.net](https://exportify.net) and use **import a playlist file**: every song comes in, and songs already downloaded are skipped). Spotify's own audio is copy-protected
  and never touched: moonlit reads the song names, finds each one on YouTube and tags the
  file with the Spotify title, artist, album and cover
- m4a (fastest, no re-encoding) or mp3; 3 downloads at once, each in 4 parallel chunks
- saved to Music/moonlit (changeable) and added to your library automatically
- uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) (kept up to date), ffmpeg and
  [Deno](https://deno.com) (the JavaScript engine YouTube needs), all downloaded the first
  time you download a song, so they don't make the installer bigger

only download what you're allowed to, and keep in mind streaming copyrighted songs can get a
stream muted or taken down.

the desktop app keeps its own library, separate from the website and the phone app,
so add your songs inside it.

### keyboard

| key | does |
| --- | --- |
| space / k | play · pause |
| ← → | seek 5s |
| ↑ ↓ | volume |
| n / p | next · previous |
| l | love |
| s / r / m | shuffle · repeat · mute |
