# Privacy statement

Last updated: 2026-12-14

This statement covers the YourTune source on the `master` branch and the releases built from it.

YourTune is an unofficial, open-source continuation of [pear-desktop](https://github.com/pear-devs/pear-desktop). It is not affiliated with Google or YouTube. The app shows the `music.youtube.com` page, so **Google's own [privacy policy](https://policies.google.com/privacy) governs that page and the Google sign-in.**

## Summary

- No telemetry, analytics or crash reporting.
- No developer server receives your data.
- No account system in the app. You sign in inside the embedded YouTube Music page.
- Everything the app stores stays on your device.
- Plugins that send data to other services are off by default.
- YourTune has no processors of its own: no developer server, and nothing is sold. When you enable a plugin, it sends the data listed in the plugin table to that service, which acts under its own privacy policy.

## Data and where it goes

| Data | Purpose | Stored | Sent to |
| --- | --- | --- | --- |
| Google sign-in (cookies, handled by Chromium) | To use YouTube Music | In the app's user data folder | Google, as in any browser. The app does not store your account name or email. |
| Playback (current track, queue actions) | To play music; last played URL is saved to resume playback | Last played URL only | Google/YouTube, through the YouTube Music page itself |
| Cover art of the current track | To show the current track's artwork | In memory (and the HTTP cache) | Google image servers, from the URL the page provides |
| Update check | To tell you about new versions | Nothing | GitHub (`github.com/robotlog/YourTune` releases) |
| Settings and plugin settings | To remember your choices | `config.json` | Nowhere |

## Update check

On by default, about 2 seconds after start. The app asks GitHub for the latest release metadata. GitHub sees what any HTTP request shows (IP address), and the request may include the app version and platform. Nothing is downloaded automatically; "Download" opens the release page in your browser. Turn it off in Options → Auto Update, or choose "Disable Updates" in the update dialog.

## Stored on your device

Typically in the user data folder:

- Windows: `%APPDATA%\YourTune` (portable build: `user-data` next to the exe)
- macOS: `~/Library/Application Support/YourTune`
- Linux: `~/.config/YourTune`

| What | Where in that folder |
| --- | --- |
| Window size and position, last played URL, options (including proxy settings, and proxy credentials if you enter them), all plugin settings, download folder | `config.json`, plain-text JSON |
| Plugin secrets: Last.fm session key, ListenBrainz token, API server secret and authorized client IDs | `config.json`, plain text |
| Cookies (Google sign-in), local storage, HTTP cache | Chromium profile |
| Do Not Track filter cache | `tb_cache` |
| Skip AI music artist list | `skip-ai-music/artists.json` |
| Notification temp images | `tempIcon.png`, `tempBanner.png` |

Lyrics search results are cached in memory only (at most 50 songs). Downloaded files go to your Downloads folder or the folder you choose. The app does not write log files (portable builds create empty `logs` and `crash-dumps` folders).

### Migration from pear-desktop

On first launch, if an old pear-desktop ("YouTube Music") user data folder exists and YourTune has no config yet, that whole folder is copied once, locally. This includes settings, plugin data and the Chromium profile with its sign-in cookies. The old folder is not modified or deleted.

## Plugins

All plugins are bundled at build time. There are no third-party or runtime-installed plugins. Plugins run with full app privileges and can run code in the YouTube Music page. The plugins below send data only when you enable them (all are off by default). The services' own privacy policies apply.

| Plugin (purpose) | Recipient | Data |
| --- | --- | --- |
| Last.fm scrobbler (scrobble plays) | `ws.audioscrobbler.com` | Track, artist, album, duration, timestamp, session key. You authorize in Last.fm's page. |
| ListenBrainz (scrobble plays) | `api.listenbrainz.org` | Artist, track, release, duration, YouTube URL, your token |
| Discord Rich Presence (show presence) | Your local Discord app | Title, artist, album, cover, track URL, timestamps. Discord shows it on your profile. |
| Synced lyrics (show lyrics) | `lrclib.net`, `genius.com`, `ytmbrowseproxy.zvz.be` (a third-party proxy), `music.youtube.com` | Title, artist, album; a browse id for `ytmbrowseproxy.zvz.be`. No cookies are sent to the third-party lyrics services; the `music.youtube.com` request goes through the YouTube Music page with your normal session. |
| SponsorBlock (skip sponsor segments) | `sponsor.ajay.app` or the URL you configure | Video id |
| Skip AI music (skip AI tracks) | `spot-the-ai.com` | No user data. The list is cached for 24 hours. |
| Downloader (download songs) | YouTube/Google servers | Your YouTube Music sign-in cookies, video ids, search queries |
| Crossfade (crossfade tracks) | YouTube servers, anonymously | Video id |
| Music Together (listen together) | PeerJS signaling and STUN/TURN servers (including `peerjs.com`, Google STUN, `freestun.net`), `ui-avatars.com`, and the other participants | Display name, channel handle, avatar URL from the page, queue and playback state. `ui-avatars.com` serves the default guest avatar and receives the guest name. |
| Do Not Track (block trackers) | `raw.githubusercontent.com` and the filter lists it names | Fetches its source list (`tb.json`) on each start; the filter lists it names are downloaded when there is no cached engine or when you add your own lists, then cached in `tb_cache` (no user data) |
| Lumia Stream, Tuna OBS (stream overlays) | Local apps on `127.0.0.1` | Now-playing info |
| API server (remote control) | Listens on port 26538 | Now-playing info and playback control. See below. |
| Amuse (now-playing for other apps) | Listens on port 9863 | Now-playing info. See below. |
| Auth proxy adapter (use your proxy) | Local SOCKS proxy on `127.0.0.1` | Forwards to the proxy you configured |

**API server.** Uses plain HTTP unless you configure HTTPS (default: off), so the token and data cross the network unencrypted. It binds to all network interfaces by default, so other devices on your network can reach it; set the host to `127.0.0.1` to keep it local. Token auth with an approval prompt is the default, unless you set it to none.

**Amuse.** Listens on all network interfaces with no authentication and allows any origin (CORS `*`), so any device on your network or any web page you open can read now-playing info.

## Retention and deletion

Data stays on your device until you delete it.

- **Uninstalling does not remove the user data folder.** Delete it manually to remove settings and sign-in.
- The "Auto reset app cache" option (off by default) clears the HTTP cache about 20 seconds after start. It does not touch sign-in or settings.
- Sign out of YouTube Music inside the app to remove the Google session.
- To disconnect Last.fm or ListenBrainz, disable the plugin and revoke access on their websites.

## Your controls

- Turn the update check off (see above).
- Keep or disable any plugin at any time.
- Review `config.json` yourself; it is plain text.
- Use the API server's token auth or turn the server off.

## Changes and contact

Changes to this statement are tracked in the repository history. Questions: [GitHub issues](https://github.com/robotlog/YourTune/issues).
