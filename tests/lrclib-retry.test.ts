import { register } from 'node:module';

import { expect, test } from '@playwright/test';

import { fetchLRCLib } from '../src/plugins/synced-lyrics/lrclib-fetch';
import { LRC } from '../src/plugins/synced-lyrics/parsers/lrc';
import { ProviderNames } from '../src/plugins/synced-lyrics/providers';
import { offsetKey } from '../src/plugins/synced-lyrics/renderer/offset';

import type { LRCLib as LRCLibClass } from '../src/plugins/synced-lyrics/providers/LRCLib';
import type { SearchSongInfo } from '../src/plugins/synced-lyrics/types';
import type { SongInfo } from '../src/providers/song-info';

// Keep the real LRCLib provider and store while stubbing the browser-only dependencies.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier.includes('song-info-front')) {
    return {
      url: 'data:text/javascript,export const getSongInfo = () => globalThis.__lyricsSong;',
      shortCircuit: true,
    };
  }
  if (specifier.endsWith('/providers/renderer') || specifier.endsWith('/providers/renderer.ts')) {
    return {
      url: 'data:text/javascript,export const providers = globalThis.__lyricsProviders;',
      shortCircuit: true,
    };
  }
  if (specifier.includes('/renderer/renderer')) {
    return {
      url: 'data:text/javascript,export const config = () => ({ showLyricsEvenIfInexact: globalThis.__lrclibInexact === true });',
      shortCircuit: true,
    };
  }
  if (specifier.endsWith('/renderer') || specifier.endsWith('/renderer/index.ts')) {
    return {
      url: 'data:text/javascript,export const lrclibFetch = (...args) => globalThis.__lrclibFetch(...args); export const providerFetch = (...args) => globalThis.__lyricsProviderFetch(...args);',
      shortCircuit: true,
    };
  }
  return next(specifier, context);
}`),
);
const { LRCLib, lrclibChoiceKey } =
  (await import('../src/plugins/synced-lyrics/providers/LRCLib')) as {
    LRCLib: typeof LRCLibClass;
    lrclibChoiceKey: (id: string) => string;
  };
const provider = new LRCLib();
const globals = globalThis as typeof globalThis & {
  __lyricsSong: SongInfo;
  __lyricsProviders: { LRCLib: LRCLibClass; YTMusic: object; LyricsGenius: object };
};
globals.__lyricsProviders = {
  LRCLib: provider,
  YTMusic: { search: async () => null },
  LyricsGenius: { search: async () => null },
};
const { chooseLRCLibVersion, fetchLyrics, lyricsStore, retrySearch } =
  await import('../src/plugins/synced-lyrics/renderer/store');
(
  globalThis as {
    __lrclibFetch?: (urls: string[]) => ReturnType<typeof fetchLRCLib>;
  }
).__lrclibFetch = (urls) =>
  fetchLRCLib((url, init) => globalThis.fetch(url, init), urls);

type Call = {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal | null;
};
type Reply = Response | Error;

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const status = (code: number, headers: HeadersInit = {}) =>
  new Response('<html>gateway</html>', { status: code, headers });

const item = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: 'Song',
  trackName: 'Song',
  artistName: 'Artist',
  albumName: 'Album',
  duration: 200,
  instrumental: false,
  plainLyrics: 'plain',
  syncedLyrics: '[00:01.00]line',
  ...over,
});

const song: SearchSongInfo = {
  videoId: 'song',
  title: 'Song',
  artist: 'Artist',
  songDuration: 200,
} as SearchSongInfo;

const realFetch = globalThis.fetch;
const realTimeout = globalThis.setTimeout;
const realRandom = Math.random;
const realAbortTimeout = AbortSignal.timeout.bind(AbortSignal);

let calls: Call[];
let delays: number[];
const storage = new Map<string, string>();
const localStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

test.beforeEach(() => {
  storage.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
});

// Replays `replies` in order, records requests and every requested sleep (without sleeping).
const install = (replies: Reply[]) => {
  calls = [];
  delays = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    calls.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      signal: init?.signal,
    });
    const next = replies.shift();
    if (!next) return Promise.reject(new Error('unexpected extra request'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  }) as typeof fetch;
  Math.random = () => 0;
};

// setTimeout is stubbed only while LRCLib runs: the Playwright runner needs the real one.
const search = async (info: SearchSongInfo = song) => {
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    fn();
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    return await new LRCLib().search(info);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
};

test.afterEach(() => {
  if (localStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', localStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
  AbortSignal.timeout = realAbortTimeout;
  (globalThis as { __lrclibInexact?: boolean }).__lrclibInexact = false;
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realTimeout;
  Math.random = realRandom;
});

test('successful lookup is a single request and keeps the song selection', async () => {
  install([json([item()])]);
  const result = await search();

  expect(calls).toHaveLength(1);
  expect(calls[0].url).toContain('artist_name=Artist');
  expect(calls[0].url).toContain('track_name=Song');
  expect(calls[0].headers['lrclib-client']).toContain('YourTune');
  expect(delays).toEqual([]);
  expect(result?.title).toBe('Song');
  expect(result?.lyrics).toBe('plain');
  expect(result?.lines?.map((l) => l.text)).toContain('line');
});

for (const code of [429, 500, 502, 503, 504]) {
  test(`${code} is retried and then succeeds`, async () => {
    install([status(code), status(code), json([item()])]);
    const result = await search();

    expect(result?.title).toBe('Song');
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([1000, 2000]);
  });
}

test('network errors are retried', async () => {
  install([new TypeError('fetch failed'), json([item()])]);
  expect((await search())?.title).toBe('Song');
  expect(calls).toHaveLength(2);
});

test('attempts are capped at four and the status is reported', async () => {
  install([status(503), status(503), status(503), status(503), status(503)]);

  await expect(search()).rejects.toThrow('bad HTTPStatus(503)');
  expect(calls).toHaveLength(4);
  expect(delays).toEqual([1000, 2000, 4000]);
});

test('a persistent network error is rethrown after four attempts', async () => {
  const err = new TypeError('fetch failed');
  install([err, err, err, err, err]);

  await expect(search()).rejects.toBe(err);
  expect(calls).toHaveLength(4);
});

for (const code of [400, 401, 403, 404]) {
  test(`${code} is permanent: one request, no wait`, async () => {
    install([status(code), json([item()])]);

    await expect(search()).rejects.toThrow(`bad HTTPStatus(${code})`);
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });
}

test('Retry-After seconds are honoured, jitter adds at most 30%', async () => {
  install([status(429, { 'Retry-After': '3' }), json([item()])]);
  Math.random = () => 0.5;
  await search();

  expect(delays).toEqual([3450]);
});

test('Retry-After as an HTTP date is honoured', async () => {
  const at = new Date(Date.now() + 4000).toUTCString();
  install([status(503, { 'Retry-After': at }), json([item()])]);
  await search();

  expect(delays).toHaveLength(1);
  expect(delays[0]).toBeGreaterThan(2000);
  expect(delays[0]).toBeLessThanOrEqual(4000);
});

test('a Retry-After above ten seconds gives up without waiting', async () => {
  install([status(429, { 'Retry-After': '60' }), json([item()])]);

  await expect(search()).rejects.toThrow('bad HTTPStatus(429)');
  expect(calls).toHaveLength(1);
  expect(delays).toEqual([]);
});

test('total wait stays within the budget', async () => {
  install([
    status(429, { 'Retry-After': '9' }),
    status(429, { 'Retry-After': '9' }),
    json([item()]),
  ]);

  await expect(search()).rejects.toThrow('bad HTTPStatus(429)');
  expect(calls).toHaveLength(2);
  expect(delays).toEqual([9000]);
});

test('a malformed Retry-After falls back to backoff', async () => {
  install([status(503, { 'Retry-After': 'soon' }), json([item()])]);
  await search();

  expect(delays).toEqual([1000]);
});

test('an HTML 200 body is a clear error, not a retry', async () => {
  install([new Response('<html>', { status: 200 }), json([item()])]);

  await expect(search()).rejects.toThrow('Invalid JSON');
  expect(calls).toHaveLength(1);
});

test('empty result without inexact mode returns null with one request', async () => {
  install([json([])]);
  expect(await search()).toBeNull();
  expect(calls).toHaveLength(1);
});

test('song selection: wrong artist is rejected', async () => {
  install([json([item({ artistName: 'Someone Else' })])]);
  expect(await search()).toBeNull();
});

test('song selection: the closest duration wins', async () => {
  install([
    json([
      item({ id: 1, trackName: 'Far', duration: 210 }),
      item({ id: 2, trackName: 'Near', duration: 201 }),
    ]),
  ]);
  expect((await search())?.title).toBe('Near');
});

test('song selection: a version more than 15s away is rejected', async () => {
  install([json([item({ duration: 230 })])]);
  expect(await search()).toBeNull();
});

test('song selection: an instrumental closest match is not swapped for another version', async () => {
  install([
    json([
      item({
        id: 1,
        instrumental: true,
        plainLyrics: null,
        syncedLyrics: null,
      }),
      item({ id: 2, trackName: 'Other', duration: 210 }),
    ]),
  ]);
  expect(await search()).toBeNull();
});

test('null plainLyrics gives undefined lyrics, synced lines kept', async () => {
  install([json([item({ plainLyrics: null })])]);
  const result = await search();

  expect(result?.lyrics).toBeUndefined();
  expect(result?.lines?.map((l) => l.text)).toContain('line');
});

test('automatic keeps timestamp-only lyrics and ranks before strict entry validation', async () => {
  install([json([
    item({ id: 1, albumName: 123, plainLyrics: null, syncedLyrics: '[00:01.00]' }),
    item({ id: 2, duration: 201 }),
  ])]);
  const result = await search();
  expect(result?.lrclibId).toBe(1);
  expect(result?.lyrics).toBeUndefined();
  expect(result?.lines?.at(-1)).toMatchObject({ text: '', timeInMs: 1000, status: 'upcoming' });
});

// A response whose body records whether it was cancelled instead of being left open
const streamed = (code: number, headers: HeadersInit = {}) => {
  const state = { cancelled: false };
  const body = new ReadableStream({
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, response: new Response(body, { status: code, headers }) };
};

test('every attempt gets a bounded abort signal', async () => {
  const timeouts: number[] = [];
  AbortSignal.timeout = (ms: number) => {
    timeouts.push(ms);
    return realAbortTimeout(ms);
  };
  install([status(503), json([item()])]);
  await search();

  expect(timeouts).toEqual([10_000, 10_000]);
  expect(calls.every((c) => c.signal instanceof AbortSignal)).toBe(true);
  expect(calls[0].signal).not.toBe(calls[1].signal);
});

test('an attempt that times out is retried', async () => {
  let first = true;
  AbortSignal.timeout = (ms: number) => {
    if (!first) return realAbortTimeout(ms);
    first = false;
    return AbortSignal.abort(new DOMException('timeout', 'TimeoutError'));
  };
  const replies: Reply[] = [json([item()])];
  install(replies);
  const inner = globalThis.fetch;
  globalThis.fetch = ((url: string, init?: RequestInit) =>
    init?.signal?.aborted
      ? Promise.reject(new DOMException('timeout', 'TimeoutError'))
      : inner(url, init)) as typeof fetch;

  expect((await search())?.title).toBe('Song');
  expect(delays).toEqual([1000]);
});

test('a body read that fails is retried', async () => {
  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new TypeError('terminated'));
      },
    }),
  );
  install([broken, json([item()])]);

  expect((await search())?.title).toBe('Song');
  expect(calls).toHaveLength(2);
});

test('the body of a permanent error is cancelled before throwing', async () => {
  const { state, response } = streamed(404);
  install([response]);

  await expect(search()).rejects.toThrow('bad HTTPStatus(404)');
  expect(state.cancelled).toBe(true);
});

test('a search retries if cancelling an HTTP error body is interrupted', async () => {
  const body = new ReadableStream({
    cancel() {
      throw new TypeError('terminated');
    },
  });
  install([new Response(body, { status: 404 }), json([item()])]);

  expect((await search())?.lrclibId).toBe(1);
  expect(calls).toHaveLength(2);
  expect(delays).toEqual([1000]);
});

test('the body of a retried and of the final failing response is cancelled', async () => {
  const parts = [503, 503, 503, 503].map((c) => streamed(c));
  install(parts.map((p) => p.response));

  await expect(search()).rejects.toThrow('bad HTTPStatus(503)');
  expect(parts.every((p) => p.state.cancelled)).toBe(true);
});

const hints: [string, () => string][] = [
  ['zero', () => '0'],
  ['negative', () => '-5'],
  ['past date', () => new Date(Date.now() - 60_000).toUTCString()],
];
for (const [name, hint] of hints) {
  test(`${name} Retry-After is not an earlier retry than the backoff`, async () => {
    install([status(429, { 'Retry-After': hint() }), json([item()])]);
    await search();

    expect(delays).toEqual([1000]);
  });
}

test('a hint below the backoff does not shorten it', async () => {
  install([
    status(503),
    status(503),
    status(503, { 'Retry-After': '1' }),
    json([item()]),
  ]);
  await search();

  expect(delays).toEqual([1000, 2000, 4000]);
});

test('Retry-After just above ten seconds is declined, not retried early', async () => {
  install([status(429, { 'Retry-After': '10.5' }), json([item()])]);

  await expect(search()).rejects.toThrow('bad HTTPStatus(429)');
  expect(calls).toHaveLength(1);
  expect(delays).toEqual([]);
});

test('max jitter never pushes a delay past ten seconds or below the hint', async () => {
  for (const hint of ['9', '10']) {
    install([status(503, { 'Retry-After': hint }), json([item()])]);
    Math.random = () => 0.999999;
    await search();

    expect(delays).toEqual([10_000]);
  }

  install([status(503), status(503), status(503), json([item()])]);
  Math.random = () => 0.999999;
  await search();
  expect(delays).toEqual([1300, 2600, 5200]);
  expect(Math.max(...delays)).toBeLessThanOrEqual(10_000);
});

test('the sleeping budget is shared by the fallback queries of one lookup', async () => {
  (globalThis as { __lrclibInexact?: boolean }).__lrclibInexact = true;
  install([
    status(503, { 'Retry-After': '6' }),
    json([]), // exact query: empty, so the alternative title is tried
    status(503, { 'Retry-After': '6' }),
    json([]), // alternative title: empty, so the original title is tried
    status(503, { 'Retry-After': '6' }), // 6s + 6s + 6s would exceed 15s
    json([item()]),
  ]);

  await expect(
    search({ ...song, alternativeTitle: 'Alt' } as SearchSongInfo),
  ).rejects.toThrow('bad HTTPStatus(503)');
  expect(calls).toHaveLength(5);
  expect(delays).toEqual([6000, 6000]);
  expect(calls[1].url).toContain('artist_name=Artist');
  expect(calls[2].url).toContain('q=Alt');
  expect(calls[4].url).toContain('q=Song');
});

test('a new lookup starts with a fresh budget', async () => {
  install([status(503, { 'Retry-After': '9' }), json([item()])]);
  await search();
  install([status(503, { 'Retry-After': '9' }), json([item()])]);
  await search();

  expect(delays).toEqual([9000]);
});

test('versions ignore artist and duration filters, drop empty entries, and rank synced by closest length first', async () => {
  install([json([
    item({ id: 2, duration: 200, syncedLyrics: null }),
    item({ id: 3, artistName: 'Someone Else', duration: 320 }),
    item({ id: 4, duration: 204 }),
    item({ id: 5, instrumental: true }),
    item({ id: 6, plainLyrics: ' ', syncedLyrics: '\n[00:01.00]' }),
    item({ id: 7, duration: 201, syncedLyrics: null }),
    null,
  ])]);

  const versions = await provider.searchVersions(song);
  expect(calls[0].url).toContain('artist_name=Artist');
  expect(versions.map((version) => version.lyrics.lrclibId)).toEqual([4, 3, 2, 7]);
  expect(versions[1]).toMatchObject({ artist: 'Someone Else', album: 'Album', duration: 320 });
  expect(versions[1].lyrics.lines?.at(-1)).toMatchObject({ text: 'line', status: 'upcoming' });
  expect(versions[2].lyrics).toMatchObject({ lyrics: 'plain', lines: undefined });
});

test('submitted text uses only q and the list stops parsing after 20 usable entries', async () => {
  install([json(Array.from({ length: 23 }, (_, i) => item({ id: i + 1 })))]);
  const parse = LRC.parse;
  let parsed = 0;
  LRC.parse = (raw) => {
    parsed++;
    return parse(raw);
  };
  try {
    const versions = await provider.searchVersions(song, '名前 & artist');
    expect([...new URL(calls[0].url).searchParams]).toEqual([['q', '名前 & artist']]);
    expect(versions).toHaveLength(20);
    expect(parsed).toBe(20);
  } finally {
    LRC.parse = parse;
  }
});

test('the list continues past 20 timestamp-only entries to find usable lyrics', async () => {
  const silent = Array.from({ length: 20 }, (_, i) =>
    item({ id: i + 1, plainLyrics: null, syncedLyrics: '[00:01.00]' }),
  );
  install([json([...silent, item({ id: 21, syncedLyrics: null })])]);

  const versions = await provider.searchVersions(song);
  expect(versions.map(({ lyrics }) => lyrics.lrclibId)).toEqual([21]);
});

test('a remembered ID loads a single object and shares the lyrics mapping', async () => {
  storage.set(lrclibChoiceKey(song.videoId), '42');
  const match = item({ id: 42, trackName: 'Another version' });
  install([json(match), json([match])]);

  const remembered = await search();
  const [listed] = await provider.searchVersions(song);
  expect(new URL(calls[0].url).pathname).toBe('/api/get/42');
  expect(remembered).toEqual(listed.lyrics);
  expect(remembered?.title).toBe('Another version');
});

test('invalid saved IDs are ignored', async () => {
  for (const invalid of ['null', '-1', '0', '0x2a', '1e2', '4.2', '9007199254740992']) {
    storage.set(lrclibChoiceKey(song.videoId), invalid);
    install([json([item()])]);
    expect((await search())?.lrclibId).toBe(1);
    expect(new URL(calls[0].url).pathname).toBe('/api/search');
  }
});

for (const missing of ['404', 'lyricless'] as const) {
  test(`a ${missing} saved result falls back to the unchanged automatic search`, async () => {
    storage.set(lrclibChoiceKey(song.videoId), '42');
    install([
      missing === '404' ? status(404) : json(item({ id: 42, plainLyrics: null, syncedLyrics: '[00:01.00]' })),
      json([item()]),
    ]);
    expect((await search())?.lrclibId).toBe(1);
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual(['/api/get/42', '/api/search']);
    expect(delays).toEqual([]);
  });
}

test('a saved ID network failure reports the error and keeps the saved choice', async () => {
  const key = lrclibChoiceKey(song.videoId);
  storage.set(key, '42');
  const error = new TypeError('fetch failed');
  install([error, error, error, error]);

  await expect(search()).rejects.toBe(error);
  expect(calls).toHaveLength(4);
  expect(calls.every(({ url }) => new URL(url).pathname === '/api/get/42')).toBe(true);
  expect(storage.get(key)).toBe('42');
});

test('only a standalone LRCLib get-by-id URL may load a single object', async () => {
  const get = 'https://lrclib.net/api/get/42';
  install([json(item({ id: 42 }))]);
  const request = (urls: string[]) => fetchLRCLib((url, init) => fetch(url, init), urls);
  expect(await request([get])).toMatchObject({ ok: true, status: 200 });
  for (const urls of [
    ['https://example.com/api/get/42'],
    ['https://genius.com/api/get/42'],
    ['https://lrclib.net/api/get/not-an-id'],
    [`${get}?q=song`],
    ['https://lrclib.net/api/search', get],
  ]) {
    await expect(request(urls)).rejects.toThrow('Disallowed');
  }
  expect(calls).toHaveLength(1);
});

test('selecting versions updates the song cache and only resets timing when the entry changes', async () => {
  const info = { ...song, videoId: 'manual' } as SongInfo;
  const other = { ...song, videoId: 'other' } as SongInfo;
  const key = lrclibChoiceKey(info.videoId);
  const offset = offsetKey(info.videoId, 'LRCLib');
  const otherOffset = offsetKey(info.videoId, 'YTMusic');
  install([json([item()]), json([item(), item({ id: 2 })]), json([]), json([item()])]);
  globals.__lyricsSong = info;
  await fetchLyrics(info);
  const [first, second] = await provider.searchVersions(info);
  storage.set(offset, '300');
  storage.set(otherOffset, '400');

  await chooseLRCLibVersion(info, first);
  expect(storage.get(key)).toBe('1');
  expect(storage.get(offset)).toBe('300');
  await chooseLRCLibVersion(info, second);
  expect(storage.get(key)).toBe('2');
  expect(storage.has(offset)).toBe(false);
  expect(storage.get(otherOffset)).toBe('400');
  expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(2);

  storage.set(offset, '200');
  await chooseLRCLibVersion(info, second);
  expect(storage.get(offset)).toBe('200');
  globals.__lyricsSong = other;
  await fetchLyrics(other);
  globals.__lyricsSong = info;
  await fetchLyrics(info);
  expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(2);
  expect(calls).toHaveLength(3);

  const automatic = chooseLRCLibVersion(info, null);
  expect(storage.has(key)).toBe(false);
  expect(storage.get(offset)).toBe('200');
  await automatic;
  expect(storage.has(offset)).toBe(false);
  expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(1);
  storage.set(offset, '100');
  await chooseLRCLibVersion(info, null);
  expect(storage.get(offset)).toBe('100');
  expect(calls).toHaveLength(4);
});

for (const outcome of ['same entry', 'failure'] as const) {
  test(`Automatic preserves timing on ${outcome}`, async () => {
    const info = { ...song, videoId: `automatic-${outcome}` } as SongInfo;
    const key = lrclibChoiceKey(info.videoId);
    const offset = offsetKey(info.videoId, 'LRCLib');
    install([
      json([item()]),
      json([item()]),
      outcome === 'same entry' ? json([item()]) : status(400),
      json([item({ id: 2 })]),
    ]);
    globals.__lyricsSong = info;
    await fetchLyrics(info);
    const [version] = await provider.searchVersions(info);
    await chooseLRCLibVersion(info, version);
    storage.set(offset, '500');

    const request = chooseLRCLibVersion(info, null);
    expect(storage.has(key)).toBe(false);
    await request;
    expect(storage.get(offset)).toBe('500');
    expect(lyricsStore.lyrics.LRCLib.state).toBe(outcome === 'same entry' ? 'done' : 'error');
    if (outcome === 'failure') {
      await retrySearch(ProviderNames.LRCLib, info);
      expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(2);
      expect(storage.has(offset)).toBe(false);
    }
  });
}

test('Automatic resets timing against the saved ID while that entry is still loading', async () => {
  const info = { ...song, videoId: 'automatic-during-load' } as SongInfo;
  const key = lrclibChoiceKey(info.videoId);
  const offset = offsetKey(info.videoId, 'LRCLib');
  storage.set(key, '42');
  storage.set(offset, '500');
  globals.__lyricsSong = info;
  install([json([item()])]);
  const fetchSearch = globalThis.fetch;
  const saved = Promise.withResolvers<Response>();
  globalThis.fetch = (input, init) => String(input).endsWith('/api/get/42')
    ? saved.promise
    : fetchSearch(input, init);

  const loading = fetchLyrics(info);
  expect(lyricsStore.lyrics.LRCLib.state).toBe('fetching');
  await chooseLRCLibVersion(info, null);
  expect(storage.has(key)).toBe(false);
  expect(storage.has(offset)).toBe(false);
  saved.resolve(json(item({ id: 42 })));
  await loading;
  expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(1);
});

test('late lookups cannot replace a manual result or land on a different song', async () => {
  const info = { ...song, videoId: 'slow' } as SongInfo;
  const other = { ...song, videoId: 'next' } as SongInfo;
  const realSearch = provider.search;
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof realSearch>>>();
  install([json([item({ id: 2 })]), json([item({ id: 3 })])]);
  const [picked] = await provider.searchVersions(info);
  provider.search = (song) => song.videoId === info.videoId
    ? slow.promise
    : realSearch.call(provider, song);
  try {
    globals.__lyricsSong = info;
    const request = fetchLyrics(info);
    await chooseLRCLibVersion(info, picked);
    globals.__lyricsSong = other;
    await fetchLyrics(other);
    await chooseLRCLibVersion(info, null);
    slow.resolve({ title: 'Stale', artists: ['Artist'], lrclibId: 1 });
    await request;

    expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(3);
    globals.__lyricsSong = info;
    await fetchLyrics(info);
    expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(2);
  } finally {
    provider.search = realSearch;
  }
});

test('a retry for an evicted song cannot overwrite the manual pick after revisiting it', async () => {
  const info = { ...song, videoId: 'evicted' } as SongInfo;
  const realSearch = provider.search;
  const retry = Promise.withResolvers<Awaited<ReturnType<typeof realSearch>>>();
  const original = { title: 'Original', artists: ['Artist'], lrclibId: 1 };
  let visits = 0;
  provider.search = async (song) => {
    if (song.videoId !== info.videoId) return null;
    if (++visits === 2) return retry.promise;
    return original;
  };
  try {
    globals.__lyricsSong = info;
    await fetchLyrics(info);
    const request = retrySearch(ProviderNames.LRCLib, info);
    for (let index = 0; index < 50; index++) {
      const next = { ...song, videoId: `fill-${index}` } as SongInfo;
      globals.__lyricsSong = next;
      await fetchLyrics(next);
    }

    globals.__lyricsSong = info;
    await fetchLyrics(info);
    expect(visits).toBe(3);
    install([json([item({ id: 2 })])]);
    const [picked] = await provider.searchVersions(info);
    await chooseLRCLibVersion(info, picked);
    retry.resolve({ ...original, lrclibId: 3 });
    await request;

    expect(lyricsStore.lyrics.LRCLib.data?.lrclibId).toBe(2);
    expect(storage.get(lrclibChoiceKey(info.videoId))).toBe('2');
  } finally {
    provider.search = realSearch;
  }
});
