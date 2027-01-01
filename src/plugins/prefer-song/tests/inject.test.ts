import { mock } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';

import { expect, test } from '@playwright/test';
import { Window } from 'happy-dom';

import { installPreferSong } from '../injectors/inject';

const origin = 'https://music.youtube.com';
const playerPath = '/youtubei/v1/player';
const release = 'OLAK5uy_album';
const setId = '000000000000000A';
const otherSetId = '000000000000000B';
const studioId = 'studio-id-A';
const originalId = 'music-video';
const atv = 'MUSIC_VIDEO_TYPE_ATV';
const omv = 'MUSIC_VIDEO_TYPE_OMV';
const params = (id: string) => encodeURIComponent(btoa('\xf0\x05\x01' + id));
const playerBody = {
  playlistId: release,
  videoId: originalId,
  params: params(setId),
  context: { client: { clientName: 'WEB_REMIX' } },
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const player = (
  body: Record<string, unknown> = playerBody,
  { url = origin + playerPath, signal }: { url?: string; signal?: AbortSignal } = {},
) => new Request(url, {
  method: 'POST',
  signal,
  headers: { 'content-encoding': 'gzip', 'x-youtube-client-name': '67' },
  body: new Uint8Array(gzipSync(JSON.stringify(body))),
});

const row = (videoId = studioId, id = setId, musicVideoType = atv) => ({
  musicResponsiveListItemRenderer: {
    playlistItemData: { videoId, playlistSetVideoId: id },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Track' }] } } },
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [] } } },
    ],
    overlay: {
      musicItemThumbnailOverlayRenderer: {
        content: {
          musicPlayButtonRenderer: {
            playNavigationEndpoint: {
              watchEndpoint: {
                videoId,
                watchEndpointMusicSupportedConfigs: {
                  watchEndpointMusicConfig: { musicVideoType },
                },
              },
            },
          },
        },
      },
    },
  },
});

const browse = (rows = [row()]) => Response.json({
  contents: {
    singleColumnBrowseResultsRenderer: {
      tabs: [{
        tabRenderer: {
          content: {
            sectionListRenderer: {
              contents: [{
                musicPlaylistShelfRenderer: {
                  contents: rows,
                  continuations: [{ nextContinuationData: { continuation: 'next-page' } }],
                },
              }],
            },
          },
        },
      }],
    },
  },
});

const playerResult = (videoId = studioId, musicVideoType = atv, status = 'OK') => ({
  playabilityStatus: { status },
  videoDetails: { videoId, musicVideoType },
});

const setup = ({
  document = Object.assign(new EventTarget(), { querySelector: () => null }),
  lookup = () => browse(),
  substitute = (_request, videoId) => Response.json(playerResult(videoId)),
}: {
  document?: Window['document'] | (EventTarget & { querySelector: () => null });
  lookup?: (init?: RequestInit) => Response | Promise<Response>;
  substitute?: (request: Request, videoId: string) => Response | Promise<Response>;
} = {}) => {
  const original = Response.json(playerResult(originalId, omv));
  const next = Response.json({ contents: [{ playlistPanelVideoRenderer: { videoId: originalId } }] });
  const lookups: unknown[] = [];
  const requests: { input: RequestInfo | URL; init?: RequestInit }[] = [];
  const plays: { body: Record<string, unknown>; input: Request }[] = [];
  const upstream = async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ input, init });
    if (!(input instanceof Request)) {
      if (!String(input).startsWith('/youtubei/v1/browse?')) return original;
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON browse body');
      const body: unknown = JSON.parse(init.body);
      lookups.push(body);
      return lookup(init);
    }
    input.signal.throwIfAborted();
    const url = new URL(input.url);
    if (url.pathname === '/youtubei/v1/next') return next;
    if (url.origin !== origin || url.pathname !== playerPath || init) return original;
    const body = JSON.parse(gunzipSync(await input.arrayBuffer()).toString()) as Record<string, unknown>;
    plays.push({ body, input });
    return typeof body.videoId === 'string' && body.videoId !== originalId
      ? substitute(input, body.videoId)
      : original;
  };
  Reflect.deleteProperty(globalThis, 'yourTunePreferSong');
  Object.assign(globalThis, {
    document,
    window: globalThis,
    location: { origin },
    ytcfg: {
      get: (key: string) => key === 'INNERTUBE_CONTEXT' ? playerBody.context : 'api-key',
    },
    fetch: upstream,
  });
  installPreferSong();
  return { lookups, requests, plays, original, next };
};

const cover = 'https://example.test/cover.jpg';
const artworkProperty = '--prefer-song-artwork';

const setupPlayback = (rows = [row()]) => {
  const window = new Window();
  const { document } = window;
  const player = document.createElement('ytmusic-player');
  player.setAttribute('video-mode', '');
  document.body.append(player);
  const { plays } = setup({ document, lookup: () => browse(rows) });
  let playingId = originalId;
  let responseId = originalId;
  let artwork: string | null = null;
  const api = Object.assign(document.createElement('div'), {
    id: 'movie_player',
    getVideoData: () => ({ video_id: playingId }),
    getPlayerResponse: () => ({
      videoDetails: {
        videoId: responseId,
        thumbnail: artwork === null ? undefined : {
          thumbnails: [{ url: 'https://example.test/small.jpg' }, { url: artwork }],
        },
      },
    }),
  });
  document.body.append(api);
  const play = (id: string, url: string | null = cover, videoId = id) => {
    playingId = id;
    responseId = videoId;
    artwork = url;
    document.dispatchEvent(new window.Event('videodatachange'));
  };
  return { window, player, api, play, plays };
};

test('shows artwork for consecutive swapped tracks, then clears it on a normal track', async () => {
  const secondId = 'studio-id-B';
  const secondCover = 'https://example.test/cover(2).jpg';
  const { window, player: element, play, plays } = setupPlayback([
    row(), row(secondId, otherSetId),
  ]);
  try {
    play(originalId);
    await fetch(player());
    expect(plays.map(({ body }) => body.videoId)).toEqual([studioId]);
    expect(element.hasAttribute('prefer-song')).toBe(false);
    expect(element.style.getPropertyValue(artworkProperty)).toBe('');
    play(studioId);
    expect(element.hasAttribute('prefer-song')).toBe(true);
    expect(element.hasAttribute('video-mode')).toBe(true);
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${cover}")`);

    await fetch(player({ ...playerBody, params: params(otherSetId) }));
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${cover}")`);
    play(secondId, secondCover);
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${secondCover}")`);

    await fetch(player({ ...playerBody, playlistId: 'outside-release' }));
    play(originalId);
    expect(element.hasAttribute('prefer-song')).toBe(false);
    expect(element.hasAttribute('video-mode')).toBe(true);
    expect(element.style.getPropertyValue(artworkProperty)).toBe('');
  } finally {
    await window.happyDOM.close();
  }
});

test('ignores stale artwork until the player response matches the playing id', async () => {
  const secondId = 'studio-id-B';
  const secondCover = 'https://example.test/cover-b.jpg';
  const { window, player: element, play } = setupPlayback([
    row(), row(secondId, otherSetId),
  ]);
  try {
    await fetch(player());
    play(studioId);
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${cover}")`);

    await fetch(player({ ...playerBody, params: params(otherSetId) }));
    play(secondId, cover, studioId);
    expect(element.hasAttribute('prefer-song')).toBe(true);
    expect(element.style.getPropertyValue(artworkProperty)).toBe('');

    play(secondId, secondCover);
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${secondCover}")`);
  } finally {
    await window.happyDOM.close();
  }
});

for (const { name, url } of [
  { name: 'missing', url: null },
  { name: 'not HTTPS', url: 'http://example.test/cover.jpg' },
]) {
  test(`clears the artwork override when the thumbnail is ${name}`, async () => {
    const { window, player: element, play } = setupPlayback();
    try {
      await fetch(player());
      play(studioId);
      expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${cover}")`);
      play(studioId, url);
      expect(element.hasAttribute('prefer-song')).toBe(true);
      expect(element.style.getPropertyValue(artworkProperty)).toBe('');
    } finally {
      await window.happyDOM.close();
    }
  });
}

test('does not mark a directly requested studio id that has never been swapped', async () => {
  const { window, player: element, play } = setupPlayback();
  try {
    await fetch(player({ ...playerBody, videoId: studioId }));
    play(studioId);
    expect(element.hasAttribute('prefer-song')).toBe(false);
  } finally {
    await window.happyDOM.close();
  }
});

test('a request for the playing studio id does not clear artwork on videodatachange', async () => {
  const { window, player: element, play } = setupPlayback();
  try {
    await fetch(player());
    play(studioId);
    expect(element.hasAttribute('prefer-song')).toBe(true);

    await fetch(player({ ...playerBody, playlistId: 'outside-release', videoId: studioId }));
    play(studioId);
    expect(element.hasAttribute('prefer-song')).toBe(true);
  } finally {
    await window.happyDOM.close();
  }
});

test('stopping clears artwork mode and removes the playback listener', async () => {
  const { window, player: element, api, play } = setupPlayback();
  const readVideoData = mock.method(api, 'getVideoData');
  try {
    await fetch(player());
    play(studioId);
    expect(element.hasAttribute('prefer-song')).toBe(true);
    expect(readVideoData.mock.callCount()).toBe(1);
    expect(element.style.getPropertyValue(artworkProperty)).toBe(`url("${cover}")`);

    installPreferSong(false);
    expect(element.hasAttribute('prefer-song')).toBe(false);
    expect(element.hasAttribute('video-mode')).toBe(true);
    expect(element.style.getPropertyValue(artworkProperty)).toBe('');
    play(studioId);
    expect(readVideoData.mock.callCount()).toBe(1);
    expect(element.hasAttribute('prefer-song')).toBe(false);
    expect(element.style.getPropertyValue(artworkProperty)).toBe('');
  } finally {
    await window.happyDOM.close();
  }
});

test('substitutes only the id in a gzipped release player request', async () => {
  const studio = Response.json(playerResult());
  const { lookups, plays, requests } = setup({ substitute: () => studio });
  const request = player(playerBody, { url: origin + playerPath + '?key=page-key' });

  const response = await fetch(request);
  expect(response).toBe(studio);
  expect(await response.json()).toEqual(playerResult());
  expect(lookups).toEqual([{ browseId: 'VL' + release, context: playerBody.context }]);
  expect(requests[0].init?.method).toBe('POST');
  expect(plays.map(({ body }) => body)).toEqual([{ ...playerBody, videoId: studioId }]);
  expect(plays[0].input.url).toBe(request.url);
  expect([...plays[0].input.headers]).toEqual([...request.headers]);
  expect(request.bodyUsed).toBe(false);
});

test('removes the play abort listener without aborting a successful substitute', async () => {
  const { plays } = setup();
  const request = player();
  const combine = AbortSignal.any.bind(AbortSignal);
  const observe = (signals: Parameters<typeof combine>[0]) => {
    const signal = combine(signals);
    return {
      signal,
      added: mock.method(signal, 'addEventListener'),
      removed: mock.method(signal, 'removeEventListener'),
    };
  };
  const observed: ReturnType<typeof observe>[] = [];
  const any = mock.method(AbortSignal, 'any', (signals: Parameters<typeof combine>[0]) => {
    const combined = observe(signals);
    observed.push(combined);
    return combined.signal;
  });
  try {
    const response = await fetch(request);
    const { signal, added, removed } = observed[0];
    const [type, listener] = added.mock.calls[0]?.arguments ?? [];
    expect(type).toBe('abort');
    expect(removed.mock.calls.some(({ arguments: args }) =>
      args[0] === type && args[1] === listener,
    )).toBe(true);
    expect(signal.aborted).toBe(false);
    expect(plays[0].input.signal.aborted).toBe(false);
    expect(await response.json()).toEqual(playerResult());
  } finally {
    any.mock.restore();
  }
});

test('sends an already-studio request as-is', async () => {
  const { plays, lookups } = setup();
  const request = player({ ...playerBody, videoId: studioId });
  await fetch(request);
  expect(lookups).toHaveLength(1);
  expect(plays).toHaveLength(1);
  expect(plays[0].input).toBe(request);
});

test('start, stop, and restart reuse one wrapper and only substitute while enabled', async () => {
  const { plays, lookups, original } = setup();
  const wrapper = fetch;
  installPreferSong();
  expect(fetch).toBe(wrapper);

  installPreferSong(false);
  const request = player();
  const clone = mock.method(request, 'clone');
  expect(await fetch(request)).toBe(original);
  expect(clone.mock.callCount()).toBe(0);
  expect(lookups).toHaveLength(0);

  installPreferSong();
  expect(fetch).toBe(wrapper);
  expect(await (await fetch(player())).json()).toEqual(playerResult());
  expect(plays.map(({ body }) => body.videoId)).toEqual([originalId, studioId]);
});

test('stopping aborts an in-flight replacement even if immediately re-enabled', async () => {
  const started = deferred<Request>();
  const replacement = deferred<Response>();
  const { original, plays } = setup({
    substitute: (request) => {
      started.resolve(request);
      return replacement.promise;
    },
  });
  const request = player();
  const pending = fetch(request);
  const inFlight = await started.promise;
  installPreferSong(false);
  installPreferSong();
  expect(inFlight.signal.aborted).toBe(true);
  replacement.resolve(Response.json(playerResult()));
  expect(await pending).toBe(original);
  expect(plays[1].input).toBe(request);
});

for (const { name, body, rows, lookupCount } of [
  { name: 'not a release', body: { ...playerBody, playlistId: 'RDAMPL_mix' }, lookupCount: 0 },
  { name: 'no set id', body: { ...playerBody, params: params('not-a-set-id') }, lookupCount: 0 },
  { name: 'invalid params', body: { ...playerBody, params: '%' }, lookupCount: 0 },
  { name: 'set id not on the first page', body: { ...playerBody, params: params(otherSetId) }, lookupCount: 1 },
  { name: 'non-ATV row', rows: [row(studioId, setId, omv)], lookupCount: 1 },
]) {
  test(`keeps the original when ${name}`, async () => {
    const { lookups, original, plays } = setup({ lookup: () => browse(rows) });
    const request = player(body);
    expect(await fetch(request)).toBe(original);
    expect(lookups).toHaveLength(lookupCount);
    expect(plays).toEqual([{ input: request, body: body ?? playerBody }]);
  });
}

for (const failure of ['network error', 'HTTP error']) {
  test(`retries browse on the next play after ${failure}`, async () => {
    const { lookups, plays, original } = setup({
      lookup: () => {
        if (lookups.length === 2) return browse();
        if (failure === 'HTTP error') return new Response(null, { status: 503 });
        throw new Error('offline');
      },
    });
    expect(await fetch(player())).toBe(original);
    expect(await (await fetch(player())).json()).toEqual(playerResult());
    expect(lookups).toHaveLength(2);
    expect(plays.map(({ body }) => body.videoId)).toEqual([originalId, studioId]);
  });
}

test('does not cache a browse with no studio rows', async () => {
  const { lookups, original } = setup({
    lookup: () => browse(lookups.length === 1 ? [row(studioId, setId, omv)] : undefined),
  });
  expect(await fetch(player())).toBe(original);
  expect(await (await fetch(player())).json()).toEqual(playerResult());
  expect(lookups).toHaveLength(2);
});

for (const phase of ['headers', 'body']) {
  test(`shared browse times out at five seconds and retries when ${phase} stall`, async () => {
    const started = deferred<AbortSignal>();
    const expired = deferred<void>();
    const { lookups, original } = setup({
      lookup: (init) => {
        if (lookups.length > 1) return browse();
        const signal = init?.signal;
        if (!signal) throw new Error('Expected a shared lookup signal');
        signal.addEventListener('abort', () => expired.resolve(), { once: true });
        started.resolve(signal);
        if (phase === 'headers') {
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Browse aborted')), { once: true });
          });
        }
        return new Response(new ReadableStream({
          start(controller) {
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          },
        }));
      },
    });
    mock.timers.enable({ apis: ['setTimeout'] });
    const timeout = mock.method(AbortSignal, 'timeout', (ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const pending = fetch(player());
      const signal = await started.promise;
      expect(timeout.mock.calls[0]?.arguments).toEqual([5000]);
      mock.timers.tick(1500);
      expect(await pending).toBe(original);
      mock.timers.tick(3499);
      expect(signal.aborted).toBe(false);
      mock.timers.tick(1);
      await expired.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await (await fetch(player())).json()).toEqual(playerResult());
      expect(lookups).toHaveLength(2);
    } finally {
      timeout.mock.restore();
      mock.timers.reset();
    }
  });
}

for (const { name, response } of [
  { name: 'unplayable', response: () => Response.json(playerResult(studioId, atv, 'UNPLAYABLE')) },
  { name: 'the wrong id', response: () => Response.json(playerResult('wrong-id')) },
  { name: 'non-ATV', response: () => Response.json(playerResult(studioId, omv)) },
  { name: 'an HTTP error', response: () => Response.json(playerResult(), { status: 403 }) },
]) {
  test(`sends the intact original when the substitute returns ${name}`, async () => {
    const { original, plays } = setup({ substitute: response });
    const request = player();
    expect(await fetch(request)).toBe(original);
    expect(plays.map(({ body }) => body)).toEqual([{ ...playerBody, videoId: studioId }, playerBody]);
    expect(plays[1].input).toBe(request);
  });
}

for (const hangs of ['headers', 'body']) {
  test(`falls back and aborts the substitute if ${hangs} never finish`, async () => {
    const started = deferred<Request>();
    const { original, plays } = setup({
      substitute: (request) => {
        started.resolve(request);
        if (hangs === 'headers') return new Promise<Response>(() => {});
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(playerResult())));
            request.signal.addEventListener('abort', () => controller.error(request.signal.reason), { once: true });
          },
        });
        return new Response(stream);
      },
    });

    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const request = player();
      const pending = fetch(request);
      const replacement = await started.promise;
      mock.timers.tick(1499);
      expect(plays).toHaveLength(1);
      expect(replacement.signal.aborted).toBe(false);
      mock.timers.tick(1);
      expect(await pending).toBe(original);
      expect(replacement.signal.aborted).toBe(true);
      expect(request.signal.aborted).toBe(false);
      expect(plays[1].input).toBe(request);
    } finally {
      mock.timers.reset();
    }
  });
}

test('the same deadline covers browse and substitute', async () => {
  const started = deferred<void>();
  const rows = deferred<Response>();
  const replacing = deferred<Request>();
  const { original } = setup({
    lookup: () => {
      started.resolve();
      return rows.promise;
    },
    substitute: (request) => {
      replacing.resolve(request);
      return new Promise<Response>(() => {});
    },
  });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = fetch(player());
    await started.promise;
    mock.timers.tick(1000);
    rows.resolve(browse());
    const request = await replacing.promise;
    mock.timers.tick(500);
    expect(await pending).toBe(original);
    expect(request.signal.aborted).toBe(true);
  } finally {
    mock.timers.reset();
  }
});

test('the deadline starts before reading the original request body', async () => {
  const bytes = deferred<Uint8Array>();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(await bytes.promise);
      controller.close();
    },
  });
  const init = { method: 'POST', body, duplex: 'half' };
  const request = new Request(origin + playerPath, init);
  const { requests, lookups, original, plays } = setup();
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = fetch(request);
    mock.timers.tick(1500);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(requests).toEqual([{ input: request }]);
    bytes.resolve(new Uint8Array(gzipSync(JSON.stringify(playerBody))));
    expect(await pending).toBe(original);
    expect(lookups).toHaveLength(0);
    expect(plays[0].body).toEqual(playerBody);
  } finally {
    mock.timers.reset();
  }
});

for (const stop of ['caller abort', 'deadline']) {
  test(`a ${stop} does not cancel the shared browse or start a late substitute`, async () => {
    const started = deferred<AbortSignal | null | undefined>();
    const rows = deferred<Response>();
    const { lookups, plays, original } = setup({
      lookup: (init) => {
        started.resolve(init?.signal);
        return rows.promise;
      },
    });
    const caller = new AbortController();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const pending = fetch(player(playerBody, { signal: caller.signal }));
      const signal = await started.promise;
      if (stop === 'caller abort') {
        const reason = new DOMException('Caller canceled the play', 'AbortError');
        caller.abort(reason);
        await expect(pending).rejects.toBe(reason);
        expect(plays).toHaveLength(0);
      } else {
        mock.timers.tick(1500);
        expect(await pending).toBe(original);
        expect(plays.map(({ body }) => body.videoId)).toEqual([originalId]);
      }
      expect(signal?.aborted ?? false).toBe(false);
    } finally {
      mock.timers.reset();
    }
    const earlierPlays = plays.length;
    rows.resolve(browse());
    expect(await (await fetch(player())).json()).toEqual(playerResult());
    expect(lookups).toHaveLength(1);
    expect(plays.slice(earlierPlays).map(({ body }) => body.videoId)).toEqual([studioId]);
  });
}

test('caller abort during substitute aborts that request and does not fetch the original', async () => {
  const started = deferred<Request>();
  const { plays } = setup({
    substitute: (request) => {
      started.resolve(request);
      return new Promise<Response>(() => {});
    },
  });
  const controller = new AbortController();
  const pending = fetch(player(playerBody, { signal: controller.signal }));
  const replacement = await started.promise;
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  expect(replacement.signal.aborted).toBe(true);
  expect(plays.map(({ body }) => body.videoId)).toEqual([studioId]);
});

test('forwards /next, cross-origin player, player with init and string input without inspection', async () => {
  const { lookups, next, original, requests } = setup();
  const queue = player(playerBody, { url: origin + '/youtubei/v1/next' });
  const crossOrigin = player(playerBody, { url: 'https://www.youtube.com' + playerPath });
  const withInit = player();
  const init = {};
  const cloned = [queue, crossOrigin, withInit].map((request) => mock.method(request, 'clone'));
  expect(await fetch(queue)).toBe(next);
  expect(await fetch(crossOrigin)).toBe(original);
  expect(await fetch(withInit, init)).toBe(original);
  expect(await fetch(origin + playerPath)).toBe(original);
  expect(cloned.map((clone) => clone.mock.callCount())).toEqual([0, 0, 0]);
  expect(requests).toEqual([
    { input: queue },
    { input: crossOrigin },
    { input: withInit, init },
    { input: origin + playerPath },
  ]);
  expect(lookups).toHaveLength(0);
});

test('shares one pending browse per release and uses the matching set id', async () => {
  const otherStudio = 'studio-id-B';
  const listing = deferred<Response>();
  const { lookups, plays } = setup({
    lookup: () => lookups.length === 1 ? listing.promise : browse([row(otherStudio)]),
  });
  const first = fetch(player());
  const second = fetch(player({ ...playerBody, params: params(otherSetId) }));
  listing.resolve(browse([row(), row(otherStudio, otherSetId)]));
  const [firstResponse, secondResponse] = await Promise.all([first, second]);
  expect(await firstResponse.json()).toEqual(playerResult());
  expect(await secondResponse.json()).toEqual(playerResult(otherStudio));
  expect(lookups).toHaveLength(1);
  expect(plays.map(({ body }) => body.videoId).sort()).toEqual([studioId, otherStudio]);

  expect(await (await fetch(player({ ...playerBody, playlistId: 'OLAK5uy_other' }))).json())
    .toEqual(playerResult(otherStudio));
  expect(lookups).toHaveLength(2);
});

test('evicts the oldest release after keeping twenty playlists', async () => {
  const { lookups } = setup();
  for (let i = 0; i < 21; i++) {
    await fetch(player({ ...playerBody, playlistId: `OLAK5uy_${i}` }));
  }
  await fetch(player({ ...playerBody, playlistId: 'OLAK5uy_1' }));
  expect(lookups).toHaveLength(21);
  await fetch(player({ ...playerBody, playlistId: 'OLAK5uy_0' }));
  expect(lookups).toHaveLength(22);
});
