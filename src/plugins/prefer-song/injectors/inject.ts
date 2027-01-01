import type { MusicPlayer } from '@/types/music-player';

interface WatchNavigation {
  watchEndpoint?: {
    watchEndpointMusicSupportedConfigs?: {
      watchEndpointMusicConfig?: { musicVideoType?: string };
    };
  };
}

interface ReleaseRow {
  playlistItemData?: { videoId?: string; playlistSetVideoId?: string };
  navigationEndpoint?: WatchNavigation;
  overlay?: {
    musicItemThumbnailOverlayRenderer?: {
      content?: {
        musicPlayButtonRenderer?: { playNavigationEndpoint?: WatchNavigation };
      };
    };
  };
}

// Injected as source in the page; keep all runtime dependencies inside.
export function installPreferSong(enabled = true) {
  const page = window as Window & {
    yourTunePreferSong?: { controller: AbortController; swappedIds: Set<string> };
  };
  const artworkProperty = '--prefer-song-artwork';
  const installed = page.yourTunePreferSong;
  if (!enabled) {
    installed?.controller.abort();
    const player = document.querySelector<HTMLElement>('ytmusic-player');
    player?.removeAttribute('prefer-song');
    player?.style.removeProperty(artworkProperty);
    return;
  }
  if (installed && !installed.controller.signal.aborted) return;
  const controller = new AbortController();
  const swappedIds = new Set<string>();
  page.yourTunePreferSong = { controller, swappedIds };
  // The song-info provider forwards the player event, even on gapless changes.
  document.addEventListener('videodatachange', () => {
    const player = document.querySelector<HTMLElement>('ytmusic-player');
    if (!player) return;
    const api = document.querySelector<
      Element & Pick<MusicPlayer, 'getVideoData' | 'getPlayerResponse'>
    >('#movie_player');
    const id = api?.getVideoData()?.video_id;
    const swapped = !!id && swappedIds.has(id);
    player.toggleAttribute('prefer-song', swapped);
    const details = swapped ? api?.getPlayerResponse()?.videoDetails : undefined;
    const url = details && details.videoId === id
      ? details.thumbnail?.thumbnails?.at(-1)?.url
      : undefined;
    const artwork = typeof url === 'string' ? URL.parse(url) : null;
    if (artwork?.protocol === 'https:') {
      player.style.setProperty(artworkProperty, `url(${JSON.stringify(artwork.href)})`);
    } else {
      player.style.removeProperty(artworkProperty);
    }
  }, { signal: controller.signal });
  if (installed) return;

  const originalFetch = window.fetch.bind(window);
  const studioType = 'MUSIC_VIDEO_TYPE_ATV';
  const playlists = new Map<string, Promise<Map<string, string> | undefined>>();

  const browseRelease = async (playlistId: string) => {
    const { ytcfg } = window as unknown as {
      ytcfg: { get(key: string): unknown };
    };
    const key = ytcfg.get('INNERTUBE_API_KEY');
    const response = await originalFetch(
      `/youtubei/v1/browse?key=${typeof key === 'string' ? encodeURIComponent(key) : ''}&prettyPrint=false`,
      {
        method: 'POST',
        signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({
          context: ytcfg.get('INNERTUBE_CONTEXT'),
          browseId: 'VL' + playlistId,
        }),
      },
    );
    if (!response.ok) throw new Error(`Prefer Song browse: ${response.status}`);

    const songs = new Map<string, string>();
    const collect = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const record = node as Record<string, unknown>;
      const row = record.musicResponsiveListItemRenderer as ReleaseRow | undefined;
      const { videoId, playlistSetVideoId } = row?.playlistItemData ?? {};
      const play = row?.overlay?.musicItemThumbnailOverlayRenderer?.content
        ?.musicPlayButtonRenderer?.playNavigationEndpoint ?? row?.navigationEndpoint;
      const musicType = play?.watchEndpoint?.watchEndpointMusicSupportedConfigs
        ?.watchEndpointMusicConfig?.musicVideoType;
      if (
        typeof videoId === 'string' && videoId &&
        typeof playlistSetVideoId === 'string' && playlistSetVideoId &&
        musicType === studioType
      ) {
        songs.set(playlistSetVideoId, videoId);
      }
      for (const child of Object.values(record)) collect(child);
    };
    // shortcut: tracks after the first browse page play the original; add continuation lookups if needed.
    collect(await response.json());
    return songs;
  };

  const songsFor = (playlistId: string) => {
    const cached = playlists.get(playlistId);
    if (cached) return cached;
    const pending = browseRelease(playlistId)
      .catch(() => undefined)
      .then((songs) => {
        if (!songs?.size && playlists.get(playlistId) === pending) {
          playlists.delete(playlistId);
        }
        return songs;
      });
    playlists.set(playlistId, pending);
    const oldest = playlists.keys().next().value;
    if (playlists.size > 20 && oldest !== undefined) playlists.delete(oldest);
    return pending;
  };

  const substitute = async (input: Request, signal: AbortSignal) => {
    const decoded = input.clone().body?.pipeThrough(
      new DecompressionStream('gzip'),
      { signal },
    );
    const body = await new Response(decoded).json() as Record<string, unknown>;
    signal.throwIfAborted();
    const { playlistId, params, videoId } = body;
    if (
      typeof playlistId !== 'string' || !playlistId.startsWith('OLAK5uy_') ||
      typeof params !== 'string' || typeof videoId !== 'string'
    ) return undefined;
    const setId = /[0-9A-F]{16}/.exec(atob(decodeURIComponent(params)))?.[0];
    if (!setId) return undefined;

    const song = (await songsFor(playlistId))?.get(setId);
    signal.throwIfAborted();
    if (!song || song === videoId) return undefined;
    const encoded = new Blob([JSON.stringify({ ...body, videoId: song })])
      .stream().pipeThrough(new CompressionStream('gzip'), { signal });
    const payload = await new Response(encoded).arrayBuffer();
    signal.throwIfAborted();
    const response = await originalFetch(new Request(input, { body: payload, signal }));
    if (!response.ok) return undefined;
    const data = await response.clone().json() as {
      playabilityStatus?: { status?: string };
      videoDetails?: { videoId?: string; musicVideoType?: string };
    };
    return (
      data?.playabilityStatus?.status === 'OK' &&
      data.videoDetails?.videoId === song &&
      data.videoDetails.musicVideoType === studioType
    ) ? { response, song } : undefined;
  };

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { controller, swappedIds } = page.yourTunePreferSong!;
    const active = controller.signal;
    if (active.aborted || !(input instanceof Request) || init !== undefined) {
      return originalFetch(input, init);
    }
    const url = new URL(input.url);
    if (url.origin !== window.location.origin || url.pathname !== '/youtubei/v1/player') {
      return originalFetch(input);
    }

    input.signal.throwIfAborted();
    const deadline = new AbortController();
    const signal = AbortSignal.any([input.signal, deadline.signal, active]);
    let stop!: () => void;
    const stopped = new Promise<undefined>((resolve) => {
      stop = () => resolve(undefined);
    });
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => deadline.abort(), 1500);
    try {
      const replacement = await Promise.race([
        stopped,
        substitute(input, signal).catch(() => undefined),
      ]);
      input.signal.throwIfAborted();
      if (replacement && !signal.aborted) {
        swappedIds.add(replacement.song);
        const oldest = swappedIds.values().next().value;
        // shortcut: keep 100 swapped ids; older cached plays need a new player request to show artwork.
        if (swappedIds.size > 100 && oldest !== undefined) swappedIds.delete(oldest);
        return replacement.response;
      }
      deadline.abort();
      return originalFetch(input);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  };
}
