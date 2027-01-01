import { batch, createMemo, createSignal, runWithOwner } from 'solid-js';
import { createStore } from 'solid-js/store';

import { getSongInfo } from '@/providers/song-info-front';

import { offsetKey, readOffset, saveOffset } from './offset';
import { pruneCache, touchCache } from './prune-cache';
import { reactiveOwner } from './reactive-root';

import {
  type ProviderName,
  ProviderNames,
  providerNames,
  type ProviderState,
} from '../providers';
import { lrclibChoiceKey, readLRCLibChoice, type LRCLibVersion } from '../providers/LRCLib';
import { providers } from '../providers/renderer';

import type { LyricResult } from '../types';
import type { SongInfo } from '@/providers/song-info';

type LyricsStore = {
  provider: ProviderName;
  current: ProviderState;
  lyrics: Record<ProviderName, ProviderState>;
};

const initialData = () =>
  providerNames.reduce(
    (acc, name) => {
      acc[name] = { state: 'fetching', data: null, error: null };
      return acc;
    },
    {} as LyricsStore['lyrics'],
  );

export const [lyricsStore, setLyricsStore] = createStore<LyricsStore>({
  provider: providerNames[0],
  lyrics: initialData(),
  get current(): ProviderState {
    return this.lyrics[this.provider];
  },
});

export const currentLyrics = runWithOwner(reactiveOwner, () =>
  createMemo(() => {
    const provider = lyricsStore.provider;
    return lyricsStore.lyrics[provider];
  }),
)!;

const [lyricsVideoId, setLyricsVideoId] = createSignal('');
export { lyricsVideoId };
const [offsetRevision, setOffsetRevision] = createSignal(0);
export const currentOffset = runWithOwner(reactiveOwner, () =>
  createMemo(() => {
    offsetRevision();
    const id = lyricsVideoId();
    return id ? readOffset(localStorage.getItem(offsetKey(id, lyricsStore.provider))) : 0;
  }),
)!;
export const setCurrentOffset = (offset: number) => {
  const id = lyricsVideoId();
  if (!id) return;
  saveOffset(localStorage, offsetKey(id, lyricsStore.provider), offset);
  setOffsetRevision((revision) => revision + 1);
};

type VideoId = string;

type SearchCacheData = Record<ProviderName, ProviderState>;
interface SearchCache {
  state: 'loading' | 'done';
  data: SearchCacheData;
  automaticFromId?: number;
}

// TODO: Maybe use localStorage for the cache.
const MAX_CACHED_SONGS = 50;
const searchCache = new Map<VideoId, SearchCache>();

const resetLRCLibOffset = (id: VideoId) => {
  saveOffset(localStorage, offsetKey(id, ProviderNames.LRCLib), 0);
  setOffsetRevision((revision) => revision + 1);
};

const publishCache = (id: VideoId, cache: SearchCache) => {
  if (getSongInfo().videoId !== id) return;
  batch(() => {
    setLyricsVideoId(id);
    setLyricsStore('lyrics', { ...cache.data });
  });
};

const searchProvider = async (
  id: VideoId,
  cache: SearchCache,
  provider: ProviderName,
  search: () => Promise<LyricResult | null>,
) => {
  const pending: ProviderState = { state: 'fetching', data: null, error: null };
  cache.data[provider] = pending;
  publishCache(id, cache);

  let result: ProviderState;
  try {
    result = { state: 'done', data: await search(), error: null };
  } catch (error) {
    result = { state: 'error', data: null, error: error as Error };
  }
  // A retry or a manual choice can replace this request while it's in flight.
  if (searchCache.get(id) !== cache || cache.data[provider] !== pending) return;
  if (result.error) console.error(result.error);
  batch(() => {
    const nextId = result.data?.lrclibId;
    if (provider === ProviderNames.LRCLib && nextId !== undefined && cache.automaticFromId !== undefined) {
      if (nextId !== cache.automaticFromId) resetLRCLibOffset(id);
      delete cache.automaticFromId;
    }
    cache.data[provider] = result;
    publishCache(id, cache);
  });
};

export const fetchLyrics = async (info: SongInfo) => {
  const id = info.videoId;
  const cached = searchCache.get(id);
  if (cached) {
    touchCache(searchCache, id);
    publishCache(id, cached);
    return;
  }

  const cache: SearchCache = { state: 'loading', data: initialData() };
  searchCache.set(id, cache);
  pruneCache(searchCache, MAX_CACHED_SONGS, getSongInfo().videoId);
  await Promise.all(providerNames.map((provider) =>
    searchProvider(id, cache, provider, () => providers[provider].search(info)),
  ));
  cache.state = 'done';
  pruneCache(searchCache, MAX_CACHED_SONGS, getSongInfo().videoId);
};

export const retrySearch = (provider: ProviderName, info: SongInfo) => {
  const cache = searchCache.get(info.videoId);
  if (!cache || getSongInfo().videoId !== info.videoId) return;
  return searchProvider(info.videoId, cache, provider, () => providers[provider].search(info))
    .catch((error: unknown) => console.error(error));
};

export const chooseLRCLibVersion = async (info: SongInfo, version: LRCLibVersion | null) => {
  const id = info.videoId;
  const cache = searchCache.get(id);
  if (!cache || getSongInfo().videoId !== id) return;

  const provider = ProviderNames.LRCLib;
  const current = cache.data[provider].data;
  const savedId = readLRCLibChoice(localStorage, id);
  const key = lrclibChoiceKey(id);
  if (!version) {
    if (savedId === undefined) return;
    localStorage.removeItem(key);
    cache.automaticFromId = current?.lrclibId ?? savedId;
    await searchProvider(id, cache, provider, () => providers[provider].searchAutomatic(info));
    return;
  }

  const nextId = version.lyrics.lrclibId;
  if (nextId !== savedId) localStorage.setItem(key, String(nextId));
  if (current?.lrclibId === nextId) return;
  batch(() => {
    if (nextId !== (current?.lrclibId ?? savedId ?? cache.automaticFromId)) resetLRCLibOffset(id);
    delete cache.automaticFromId;
    cache.data[provider] = { state: 'done', data: version.lyrics, error: null };
    publishCache(id, cache);
  });
};
