### Changelog

All notable changes to this project will be documented in this file. Dates are displayed in UTC.

The history from before YourTune is in [pear-desktop's changelog](https://github.com/pear-devs/pear-desktop/blob/master/changelog.md).

#### Unreleased

Features:

- Sleep Timer: "End of this song" stops playback when the current song ends ([#88](https://github.com/robotlog/YourTune/pull/88)).
- Tray: Like and Dislike entries for the current song, by @i-stadnyk ([pear-desktop#4903](https://github.com/pear-devs/pear-desktop/pull/4903)).
- Synced Lyrics: buttons in the lyrics header move the lyrics earlier or later, saved per song ([#87](https://github.com/robotlog/YourTune/pull/87)).
- Synced Lyrics: pick another LRCLib result by hand when the automatic one is wrong, saved per song ([#89](https://github.com/robotlog/YourTune/pull/89)).
- New Prefer Song plugin: albums, EPs and singles play the studio recording instead of the music video's audio when available. Crossfade doesn't blend the end of such a song. It's off by default, by @omarcinkonis ([pear-desktop#4708](https://github.com/pear-devs/pear-desktop/pull/4708), [#90](https://github.com/robotlog/YourTune/pull/90)).

Fixes:

- Synced Lyrics: the lyrics search cache keeps at most 50 songs, never dropping the current song or a search still in flight ([#68](https://github.com/robotlog/YourTune/pull/68)).
- Language menu: Kazakh, Khmer, Northern Kurdish, Quechua, Yakut and Belarusian (Latin) show their names instead of "Unknown", Afrikaans and Albanian no longer show a translator's note, and Lao, Galician and Dutch have their English names ([#84](https://github.com/robotlog/YourTune/pull/84)).
- Synced Lyrics: lines with a timestamp for each word keep their full text. Apostrophes, punctuation and non-Latin letters were cut off ([#86](https://github.com/robotlog/YourTune/pull/86)).

#### v1.5.1

> 30 November 2026

Fixes:

- Performance Improvement: no longer stalls the page timers when the window is minimized, and the plugin is no longer tagged [Beta] ([#61](https://github.com/robotlog/YourTune/pull/61)).
- Synced Lyrics: lyrics are fetched from the main process, so the "Unsafe attempt to load URL" console warnings are gone. It follows allowlisted redirects, so YTMusic lyrics work ([#62](https://github.com/robotlog/YourTune/pull/62)).
- Synced Lyrics: removed the Musixmatch provider, since Musixmatch retired its anonymous desktop API and every lookup failed. A saved Musixmatch preference falls back to automatic ([#63](https://github.com/robotlog/YourTune/pull/63)).
- Greek: fixed the garbled name of the Performance Improvement plugin.

#### v1.5.0

> 20 November 2026

Features:

- New Quick add to playlist plugin: a player bar button that opens the native save to playlist picker for the current song.
- The GNOME Shell mini player is on [extensions.gnome.org](https://extensions.gnome.org/extension/11617/yourtune-mini-player/) ([#23](https://github.com/robotlog/YourTune/issues/23)).
- Sleep Timer: new plugin that pauses playback after 15, 30 or 60 minutes. It's off by default.
- The update dialog has a "Release notes" button that opens the GitHub release page of the new version.

Fixes:

- Apply the startup switches (Linux MediaSessionService, hardware acceleration and transparent visuals, plus the proxy server) before the app is ready, so Chromium no longer ignores them.
- Hide the username and password of the proxy in the logs, including the Auth Proxy Adapter upstream proxy and its connection errors.
- Window: the first page load now finishes while the window is minimized or hidden, so the first song starts and the window isn't left blank. Background throttling comes back once the first track plays.
- Video Toggle: guard against missing video metadata and use the current player videoMode property.
- Synced Lyrics: LRCLib retries are bounded and share one sleep budget, separate from the per-attempt timeout, so it respects the retry limits (ideas from [pear-desktop#4804](https://github.com/pear-devs/pear-desktop/pull/4804) by johnmbz).
- Notifications show on both player layouts: plugins use the new toast API when the player has it and fall back to the old one otherwise ([pear-devs/pear-desktop@da1d943d](https://github.com/pear-devs/pear-desktop/commit/da1d943d)).
- Window: cleanly exit fullscreen before hiding on macOS close ([#4810](https://github.com/pear-devs/pear-desktop/pull/4810)).
- Updated dependencies with known vulnerabilities (Dependabot).
- SponsorBlock clears the old segments when a track loads instead of on a late `emptied` event, so a slow one no longer wipes the next track's segments and stops skipping ([michei69/pear-desktop@34afb88](https://github.com/michei69/pear-desktop/commit/34afb888c2)).
- Updated all dependencies to their latest versions, including Electron 45 (closes the remaining Dependabot alert).
- Skip AI Music: the community list now comes from [Spot The AI](https://github.com/FabDevGit/spotai), since the old list stopped answering.
- Synced Lyrics: Musixmatch stops erroring on every song now that it no longer hands out anonymous tokens; it tries again later.
- Precise Volume: the mini player selector also matches the plain `player-ui-state` one ([michei69/pear-desktop@3f579a70d1](https://github.com/michei69/pear-desktop/commit/3f579a70d1)).
- Picture in Picture: double click works on the new player layout too and falls back to the old handler ([michei69/pear-desktop@3f579a70d1](https://github.com/michei69/pear-desktop/commit/3f579a70d1)).
- Album Color Theme: a slow artwork fetch for a previous track no longer paints over the current one ([michei69/pear-desktop@6446a48ee3](https://github.com/michei69/pear-desktop/commit/6446a48ee3)).
- Build with pnpm 12.

#### v1.4.2

> 9 November 2026

Features:

- API Server: `POST /window/show` and `POST /quit` for the GNOME Shell mini player ([#30](https://github.com/robotlog/YourTune/issues/30)).
- GNOME Shell mini player shows only while YourTune runs, with show window and quit, by @sungyongcho ([#32](https://github.com/robotlog/YourTune/pull/32)).
- While the GNOME Shell mini player is on, YourTune starts without its tray icon, so the panel shows one icon. Turning the extension on while YourTune runs asks to restart, by @sungyongcho ([#30](https://github.com/robotlog/YourTune/issues/30)).
- Start at login on Linux, through an autostart entry, by @sungyongcho ([#36](https://github.com/robotlog/YourTune/issues/36)).

Fixes:

- The reported position starts over with each track during gapless playback on the new player UI, instead of counting on from the previous track, by @sungyongcho ([#33](https://github.com/robotlog/YourTune/issues/33)).

#### v1.4.1

> 3 November 2026

Features:

- GNOME Shell mini player uses the 1.4 endpoints: play now, start a mix from the card or a search result, and live like updates, thanks to @sungyongcho ([#21](https://github.com/robotlog/YourTune/pull/21)).
- Each release has the GNOME Shell extension as `yourtune-gnome-extension-<version>.zip` ([#25](https://github.com/robotlog/YourTune/pull/25)).
- The GNOME Shell extension follows the extensions.gnome.org review guidelines, thanks to @sungyongcho ([#26](https://github.com/robotlog/YourTune/pull/26)).

Fixes:

- The GNOME Shell extension zip passes the `shexli` checks: no compiled schema, and failures log through one helper ([#28](https://github.com/robotlog/YourTune/pull/28)).
- API Server `LIKE_CHANGED` reports the new track's like state on the new player UI instead of the previous track's, reported by @sungyongcho ([#22](https://github.com/robotlog/YourTune/issues/22)).

#### v1.4.0

> 3 November 2026

Features:

- Tray Settings plugin: opens the settings from the tray menu, also with In-App Menu off ([#13](https://github.com/robotlog/YourTune/pull/13), refs [#2](https://github.com/robotlog/YourTune/issues/2)).
- KDE Plasma 6 panel widget in `extras/plasma-widget` ([#14](https://github.com/robotlog/YourTune/pull/14)).
- GNOME Shell mini player in `extras/gnome-extension`, thanks to @sungyongcho ([#3](https://github.com/robotlog/YourTune/pull/3)).
- API Server: `POST /play-song`, `/play-playlist`, `/start-radio` and `/browse`, from [pear-devs/pear-desktop#4744](https://github.com/pear-devs/pear-desktop/pull/4744) by @SurajBhari, and a `LIKE_CHANGED` WebSocket message ([#17](https://github.com/robotlog/YourTune/pull/17), [#6](https://github.com/robotlog/YourTune/issues/6)).

API Server fixes, thanks to @sungyongcho:

- `toggle-mute` works on the new player UI ([#7](https://github.com/robotlog/YourTune/pull/7), [#4](https://github.com/robotlog/YourTune/issues/4)).
- The first WebSocket `PLAYER_INFO` keeps the song, volume, repeat and shuffle after the plugin restarts ([#8](https://github.com/robotlog/YourTune/pull/8), [#5](https://github.com/robotlog/YourTune/issues/5)).
- `toggle-play` starts a track that is loaded but was never started ([#10](https://github.com/robotlog/YourTune/pull/10), [#9](https://github.com/robotlog/YourTune/issues/9)).

#### v1.3.1

> 31 October 2026

Fixes from [michei69/pear-desktop](https://github.com/michei69/pear-desktop), thanks to its contributors:

- Download folders copied from another OS fall back to the system Downloads folder ([#66](https://github.com/michei69/pear-desktop/issues/66)).
- Localized "no lyrics" messages no longer show up as song lyrics ([#53](https://github.com/michei69/pear-desktop/issues/53)).
- The first synced lyric line remains reachable, including after switching tabs ([#52](https://github.com/michei69/pear-desktop/issues/52)).
- Music Together no longer seeks the song when a guest adjusts the volume slider ([#23](https://github.com/michei69/pear-desktop/issues/23)).

#### v1.3.0

> 31 October 2026

Pull requests from pear-desktop, thanks to their authors.

Fixes:

- happy-dom 21, for a code injection fix in its ESM compiler ([pear-desktop#4794](https://github.com/pear-devs/pear-desktop/pull/4794) by renovate)
- Amuse reports ads, a running position and the media type and playlist of the track ([pear-desktop#4795](https://github.com/pear-devs/pear-desktop/pull/4795) by MaxLikesCode)
- Hindi and Bengali lyrics romanize the way they are sung, "tum hi ho" instead of "tuma hi ho", "zindagi" instead of "jaimdagi" (from [pear-desktop#4791](https://github.com/pear-devs/pear-desktop/pull/4791) by PhotoDotPi, rewritten)

In YourTune:

- Discord Rich Presence is back. It runs under pear-desktop's Discord application, so Discord shows "YouTube Music".
- MPRIS and the other now-playing outputs say Paused for a track that loaded but never started, or was paused in its first half second.
- Player waves hide in fullscreen, so they don't cover the video.

#### v1.2.0

> 28 October 2026

Pull requests from pear-desktop, thanks to their authors.

New plugins:

- Skip AI Music, skips songs by AI artists from a community list and from your own artists, songs and keywords ([pear-desktop#4646](https://github.com/pear-devs/pear-desktop/pull/4646) by stranzero)

Fixes:

- Synced lyrics apply the LRC `[offset:]` tag to every line and word, so line lengths stay right ([pear-desktop#4789](https://github.com/pear-devs/pear-desktop/pull/4789) by PhotoDotPi)

In YourTune:

- Turkish translations for Skip AI Music.

#### v1.1.0

> 27 October 2026

Pull requests from pear-desktop, thanks to their authors.

New plugins:

- Mini Player, a small always-on-top window with playback controls and synced lyrics ([pear-desktop#4711](https://github.com/pear-devs/pear-desktop/pull/4711) by pumpkinfadly)
- Blocklist, skips the songs of artists you block ([pear-desktop#4567](https://github.com/pear-devs/pear-desktop/pull/4567) by h0tp-ftw)
- Seek Shortcuts, seeks 5 seconds with the arrow keys ([pear-desktop#4663](https://github.com/pear-devs/pear-desktop/pull/4663) by bonkedbythonk)
- Always Show Volume Slider ([pear-desktop#4716](https://github.com/pear-devs/pear-desktop/pull/4716) by aashish254)
- Dismiss Multidevice Popup, closes the "Listen on this device" popup ([pear-desktop#4718](https://github.com/pear-devs/pear-desktop/pull/4718) by aashish254)
- Toast Auto-Close, closes YouTube Music's toasts after three seconds ([pear-desktop#4642](https://github.com/pear-devs/pear-desktop/pull/4642) by kvn1351)
- Fullscreen Auto-hide, hides the controls and the cursor while idle in fullscreen ([pear-desktop#4664](https://github.com/pear-devs/pear-desktop/pull/4664) by bonkedbythonk)
- Resume Shuffle, brings the queue back shuffled when the last song is resumed ([pear-desktop#4616](https://github.com/pear-devs/pear-desktop/pull/4616) by danielchalmers)

Changes:

- Synced lyrics can be saved as an .lrc file ([pear-desktop#4655](https://github.com/pear-devs/pear-desktop/pull/4655) by fsalamic)
- Playback speed changes no longer crackle, and pitch can follow the speed ([pear-desktop#4759](https://github.com/pear-devs/pear-desktop/pull/4759) by gothmiku)
- Crossfade gets a playable stream again and no longer needs howler ([pear-desktop#4774](https://github.com/pear-devs/pear-desktop/pull/4774) by junxiangzhan)
- Only the active language is loaded at startup ([pear-desktop#4674](https://github.com/pear-devs/pear-desktop/pull/4674) by nixoletas)
- The window shows without waiting for the page to paint ([pear-desktop#4673](https://github.com/pear-devs/pear-desktop/pull/4673) by nixoletas)
- cpu-tamer's frame clock runs on requestAnimationFrame ([pear-desktop#4772](https://github.com/pear-devs/pear-desktop/pull/4772) by junxiangzhan)
- Ambient mode skips a redundant canvas read and write ([pear-desktop#4665](https://github.com/pear-devs/pear-desktop/pull/4665) by bonkedbythonk)
- Shortcuts are on by default, so Linux gets MPRIS out of the box ([pear-desktop#4571](https://github.com/pear-devs/pear-desktop/pull/4571) by Chaganti-Reddy)
- The Windows taskbar thumbnail buttons are on by default ([pear-desktop#4675](https://github.com/pear-devs/pear-desktop/pull/4675) by nixoletas)
- Like and dislike shortcuts ([pear-desktop#4578](https://github.com/pear-devs/pear-desktop/pull/4578) by Chaganti-Reddy)
- Synced lyrics can show romanized lines bigger than the original ([pear-desktop#4580](https://github.com/pear-devs/pear-desktop/pull/4580) by AARP41298)
- Scrobbler has a Log in to Last.fm entry, and the Last.fm token never goes over plain http ([pear-desktop#4717](https://github.com/pear-devs/pear-desktop/pull/4717) by aashish254)

Fixes:

- Podcast and RSS episodes are no longer silent ([pear-desktop#4592](https://github.com/pear-devs/pear-desktop/pull/4592) by JonUleis)
- "Override media keys" works on Windows and macOS ([pear-desktop#4572](https://github.com/pear-devs/pear-desktop/pull/4572) by h0tp-ftw)
- SponsorBlock also skips segments of the first song ([pear-desktop#4637](https://github.com/pear-devs/pear-desktop/pull/4637) by zoro-of-coding)
- Repeat mode stays on when the track changes ([pear-desktop#4357](https://github.com/pear-devs/pear-desktop/pull/4357) by bharatvansh)
- Precise Volume works with the new player UI ([pear-desktop#4746](https://github.com/pear-devs/pear-desktop/pull/4746) by WoWfff)
- Volume set through the API reads back the same ([pear-desktop#4672](https://github.com/pear-devs/pear-desktop/pull/4672) by nixoletas)
- MPRIS reports the position to the sub-second ([pear-desktop#4768](https://github.com/pear-devs/pear-desktop/pull/4768) by bbedward)
- Skip Disliked Songs no longer skips two songs ([pear-desktop#4618](https://github.com/pear-devs/pear-desktop/pull/4618) by jirafey)
- Album Color Theme also colors the home page ([pear-desktop#4579](https://github.com/pear-devs/pear-desktop/pull/4579) by Chaganti-Reddy)
- The about panel shows the real app info ([pear-desktop#4573](https://github.com/pear-devs/pear-desktop/pull/4573) by Chaganti-Reddy)
- Song info uses the title shown in the queue ([pear-desktop#4780](https://github.com/pear-devs/pear-desktop/pull/4780) by junxiangzhan)
- In-app menu keeps submenus on screen in narrow windows ([pear-desktop#4779](https://github.com/pear-devs/pear-desktop/pull/4779) by junxiangzhan)
- In-app menu keeps the sidebar below the title bar ([pear-desktop#4778](https://github.com/pear-devs/pear-desktop/pull/4778) by junxiangzhan)
- Custom Output Device lists current devices ([pear-desktop#4566](https://github.com/pear-devs/pear-desktop/pull/4566) by Benjas333)
- Korean romanization works again ([pear-desktop#4528](https://github.com/pear-devs/pear-desktop/pull/4528) by AARP41298)
- Amuse sends the full query so songs are recognized ([pear-desktop#4721](https://github.com/pear-devs/pear-desktop/pull/4721) by aashish254)
- Do Not Track lets non-objects through ([pear-desktop#4781](https://github.com/pear-devs/pear-desktop/pull/4781) by junxiangzhan)
- A failed download no longer focuses the window ([pear-desktop#4752](https://github.com/pear-devs/pear-desktop/pull/4752) by Pranjalstart679)
- One plugin's error no longer stops the others from starting ([pear-desktop#4661](https://github.com/pear-devs/pear-desktop/pull/4661) by bonkedbythonk)
- Navigation clears its buttons when disabled ([pear-desktop#4650](https://github.com/pear-devs/pear-desktop/pull/4650) by Angry3vilbot)
- The Windows portable build keeps its data next to the executable ([pear-desktop#4559](https://github.com/pear-devs/pear-desktop/pull/4559) by mouaad-here)

In YourTune:

- The player no longer stays on an old song while the queue moves on, when YouTube Music sends a song without the timing of its video version.
- Turkish translations for the new plugins.
- Security updates for dependencies.
- Windows gets a full installer (`YourTune-Setup-1.1.0.exe`) instead of the web installer, and releases come with `SHA256SUMS.txt`.

#### v1.0.0

> 26 October 2026

First release of YourTune, continuing pear-desktop 3.12.0.

- Renamed to YourTune, with its own app id, data folder and `yourtune://` url scheme. Settings from pear-desktop are copied over on the first start.
- New app icon and tray icons.
- New plugin: Player Waves, colored waves above the player bar that follow the cover's colors and the music.
- New plugin: Floating Player Bar, lifts the player bar off the window edges.
- Synced lyrics: the zero MusixMatch token is no longer used, LRCLib requests are retried on 503.
- Playback controls work with the new player UI, and like-state requests in the API server time out (from pear-desktop #4750 by Adriel Lopez).
- The Discord plugin is removed for now.
