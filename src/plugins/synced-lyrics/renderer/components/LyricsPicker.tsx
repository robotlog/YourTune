import { IconCheckCircle } from '@mdui/icons/check-circle.js';
import { IconChevronLeft } from '@mdui/icons/chevron-left.js';
import { IconChevronRight } from '@mdui/icons/chevron-right.js';
import { IconDownload } from '@mdui/icons/download.js';
import { IconError } from '@mdui/icons/error.js';
import { IconStarBorder } from '@mdui/icons/star-border.js';
import { IconStar } from '@mdui/icons/star.js';
import { IconWarning } from '@mdui/icons/warning.js';
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  For,
  Index,
  Match,
  onCleanup,
  onMount,
  runWithOwner,
  type Setter,
  Show,
  Switch,
} from 'solid-js';
import * as z from 'zod';

import { t } from '@/i18n';
import { showToast } from '@/plugins/utils/renderer';
import { getSongInfo } from '@/providers/song-info-front';
import { LitElementWrapper } from '@/solit';

import {
  type ProviderName,
  ProviderNames,
  providerNames,
  ProviderNameSchema,
  type ProviderState,
} from '../../providers';
import { readLRCLibChoice, type LRCLibVersion } from '../../providers/LRCLib';
import { providers } from '../../providers/renderer';
import { _ytAPI } from '../index';
import { stepOffset } from '../offset';
import { reactiveOwner } from '../reactive-root';
import { config } from '../renderer';
import {
  chooseLRCLibVersion,
  currentLyrics,
  currentOffset,
  lyricsStore,
  lyricsVideoId,
  setCurrentOffset,
  setLyricsStore,
} from '../store';

import type { SongInfo } from '@/providers/song-info';
import type { PlayerAPIEvents } from '@/types/player-api-events';
import type { AppElement } from '@/types/queue';

const LocalStorageSchema = z.object({
  provider: ProviderNameSchema,
});

export const providerIdx = runWithOwner(reactiveOwner, () =>
  createMemo(() => providerNames.indexOf(lyricsStore.provider)),
)!;

const shouldSwitchProvider = (providerData: ProviderState) => {
  if (providerData.state === 'error') return true;
  if (providerData.state === 'fetching') return true;
  return (
    providerData.state === 'done' &&
    !providerData.data?.lines &&
    !providerData.data?.lyrics
  );
};

const providerBias = (p: ProviderName) =>
  (lyricsStore.lyrics[p].state === 'done' ? 1 : -1) +
  (lyricsStore.lyrics[p].data?.lines?.length ? 2 : -1) +
  (lyricsStore.lyrics[p].data?.lines?.length && p === ProviderNames.YTMusic
    ? 1
    : 0) +
  (lyricsStore.lyrics[p].data?.lyrics ? 1 : -1);

const pickBestProvider = () => {
  const preferred = config()?.preferredProvider;
  if (preferred) {
    const data = lyricsStore.lyrics[preferred]?.data;
    if (Array.isArray(data?.lines) || data?.lyrics) {
      return { provider: preferred, force: true };
    }
  }

  const providers = Array.from(providerNames);
  providers.sort((a, b) => providerBias(b) - providerBias(a));

  return { provider: providers[0], force: false };
};

const [hasManuallySwitchedProvider, setHasManuallySwitchedProvider] =
  createSignal(false);

const LRCLibVersions = (props: {
  song: SongInfo;
  choose: (version: LRCLibVersion | null) => void;
  close: () => void;
}) => {
  const [query, setQuery] = createSignal<{ text?: string }>({});
  const [results] = createResource(query, async ({ text }) => {
    try {
      return await providers.LRCLib.searchVersions(props.song, text);
    } catch {
      return null;
    }
  });
  const savedId = readLRCLibChoice(localStorage, props.song.videoId);
  const activeId = () => {
    const state = lyricsStore.lyrics.LRCLib;
    if (state.state !== 'done' || state.data?.lrclibId === savedId) return savedId;
    return undefined;
  };
  const formatDuration = (duration: number) => {
    const seconds = Math.round(duration);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  let input!: HTMLInputElement;

  return (
    <>
      <form onSubmit={(event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (text) setQuery({ text });
      }}>
        <input
          aria-label={t('plugins.synced-lyrics.lrclib.query')}
          maxlength={200}
          ref={(element) => {
            input = element;
          }}
          required
          type="search"
          value={`${props.song.title} ${props.song.artist}`.trim().slice(0, 200)}
        />
        <button type="submit">{t('plugins.synced-lyrics.lrclib.search')}</button>
      </form>
      <div class="lyrics-picker-versions-list">
        <button aria-pressed={activeId() === undefined} onClick={() => activeId() === undefined ? props.close() : props.choose(null)} type="button">
          {activeId() === undefined ? '✓ ' : ''}{t('plugins.synced-lyrics.lrclib.automatic')}
        </button>
        <Switch>
          <Match when={results.loading}>
            <div role="status">{t('plugins.synced-lyrics.lrclib.loading')}</div>
          </Match>
          <Match when={results() === null}>
            <div role="status">{t('plugins.synced-lyrics.errors.fetch')}</div>
          </Match>
          <Match when={results()?.length === 0}>
            <div role="status">{t('plugins.synced-lyrics.errors.not-found')}</div>
          </Match>
          <Match when={results()}>
            <For each={results()}>
              {(version) => (
                <button
                  aria-pressed={version.lyrics.lrclibId === activeId()}
                  onClick={() => props.choose(version)}
                  type="button"
                >
                  <strong>{version.lyrics.lrclibId === activeId() ? '✓ ' : ''}{version.lyrics.title}</strong>
                  <span>{version.artist}</span>
                  <span>{version.album || '—'}</span>
                  <span>
                    {formatDuration(version.duration)} · {version.lyrics.lines
                      ? t('plugins.synced-lyrics.lrclib.synced')
                      : t('plugins.synced-lyrics.lrclib.plain')}
                  </span>
                </button>
              )}
            </For>
          </Match>
        </Switch>
      </div>
    </>
  );
};

export const LyricsPicker = (props: {
  setStickRef: Setter<HTMLElement | null>;
}) => {
  const [videoId, setVideoId] = createSignal<string | null>(null);
  const [starredProvider, setStarredProvider] =
    createSignal<ProviderName | null>(null);
  const [versionsSong, setVersionsSong] = createSignal<SongInfo>();
  const versionsId = createUniqueId();
  let previousButton!: HTMLElement;
  let versionsPanel!: HTMLDivElement;
  let versionsButton: HTMLButtonElement | undefined;

  const canOpenVersions = () => lyricsStore.provider === ProviderNames.LRCLib
    && !!lyricsVideoId() && (!videoId() || lyricsVideoId() === videoId());
  const closeVersions = () => {
    setVersionsSong(undefined);
    if (canOpenVersions()) versionsButton?.focus();
    else previousButton.focus();
  };
  const toggleVersions = () => {
    if (versionsSong()) {
      closeVersions();
      return;
    }
    const song = getSongInfo();
    if (!canOpenVersions() || song.videoId !== lyricsVideoId()) return;
    setVersionsSong(song);
  };
  createEffect(() => {
    const song = versionsSong();
    if (song && (!canOpenVersions() || song.videoId !== lyricsVideoId())) {
      const focused = document.activeElement;
      if (versionsPanel.contains(focused) || focused === versionsButton) {
        previousButton.focus();
      }
      setVersionsSong(undefined);
    }
  });
  const stopPropagation = (event: KeyboardEvent) => event.stopPropagation();
  const stopVersionShortcuts = (event: KeyboardEvent) => {
    stopPropagation(event);
    if (event.key === 'Escape' && !event.isComposing && versionsSong()) {
      event.preventDefault();
      closeVersions();
    }
  };

  createEffect(() => {
    const id = videoId();
    if (id === null) {
      setStarredProvider(null);
      return;
    }

    const key = `ytmd-sl-starred-${id}`;
    const value = localStorage.getItem(key);
    if (!value) {
      setStarredProvider(null);
      return;
    }

    const parseResult = LocalStorageSchema.safeParse(JSON.parse(value));
    if (parseResult.success) {
      setLyricsStore('provider', parseResult.data.provider);
      setStarredProvider(parseResult.data.provider);
    } else {
      setStarredProvider(null);
    }
  });

  const toggleStar = () => {
    const id = videoId();
    if (id === null) return;

    const key = `ytmd-sl-starred-${id}`;

    setStarredProvider((starredProvider) => {
      if (lyricsStore.provider === starredProvider) {
        localStorage.removeItem(key);
        return null;
      }

      const provider = lyricsStore.provider;
      localStorage.setItem(key, JSON.stringify({ provider }));

      return provider;
    });
  };

  const videoDataChangeHandler = (
    name: string,
    { videoId }: PlayerAPIEvents['videodatachange']['value'],
  ) => {
    setVideoId(videoId);

    if (name !== 'dataloaded') return;
    setHasManuallySwitchedProvider(false);
  };

  // prettier-ignore
  {
    onMount(() => _ytAPI?.addEventListener('videodatachange', videoDataChangeHandler));
    onCleanup(() => _ytAPI?.removeEventListener('videodatachange', videoDataChangeHandler));
  }

  createEffect(() => {
    if (!versionsSong() && !hasManuallySwitchedProvider()) {
      const starred = starredProvider();
      if (starred !== null) {
        setLyricsStore('provider', starred);
        return;
      }

      const allProvidersFailed = providerNames.every((p) =>
        shouldSwitchProvider(lyricsStore.lyrics[p]),
      );
      if (allProvidersFailed) return;

      const { provider, force } = pickBestProvider();
      if (
        force ||
        providerBias(lyricsStore.provider) < providerBias(provider)
      ) {
        setLyricsStore('provider', provider);
      }
    }
  });

  const next = () => {
    setHasManuallySwitchedProvider(true);
    setLyricsStore('provider', (prevProvider) => {
      const idx = providerNames.indexOf(prevProvider);
      return providerNames[(idx + 1) % providerNames.length];
    });
  };

  const previous = () => {
    setHasManuallySwitchedProvider(true);
    setLyricsStore('provider', (prevProvider) => {
      const idx = providerNames.indexOf(prevProvider);
      return providerNames[
        (idx + providerNames.length - 1) % providerNames.length
      ];
    });
  };

  const toast = (message: string) =>
    showToast(document.querySelector<AppElement>('ytmusic-app'), message);

  const handleSave = async () => {
    const lyrics = currentLyrics();
    if (lyrics.state !== 'done' || !lyrics.data) return;

    const songInfo = getSongInfo();
    try {
      const plainLyrics = JSON.parse(JSON.stringify(lyrics.data)) as typeof lyrics.data;
      const result: unknown = await window.ipcRenderer.invoke('synced-lyrics:save', {
        lyrics: plainLyrics,
        videoId: String(songInfo.videoId ?? ''),
        title: String(songInfo.title ?? ''),
        artist: String(songInfo.artist ?? ''),
      });

      const filePath = typeof result === 'string' ? result : '';
      if (filePath) {
        toast(`Saved lyrics to ${filePath}`);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to save lyrics:', error);
      toast(
        message.toLowerCase().includes('cancel')
          ? 'Lyrics save cancelled.'
          : `Failed to save lyrics: ${message}`,
      );
    }
  };

  return (
    <div class="lyrics-picker" ref={props.setStickRef}>
      <div class="lyrics-picker-left">
        <mdui-button-icon ref={(element: HTMLElement) => {
          previousButton = element;
        }}>
          <LitElementWrapper
            elementClass={IconChevronLeft}
            props={{
              onClick: previous,
              role: 'button',
              style: { padding: '5px' },
            }}
          />
        </mdui-button-icon>
      </div>

      <div class="lyrics-picker-content">
        <div class="lyrics-picker-content-label">
          <Index each={providerNames}>
            {(provider) => (
              <div
                class="lyrics-picker-item"
                style={{
                  transform: `translateX(${(providerIdx() * -100) - 5}%)`,
                }}
                tabindex="-1"
              >
                <Switch>
                  <Match
                    when={
                      // prettier-ignore
                      currentLyrics().state === 'fetching'
                    }
                  >
                    <tp-yt-paper-spinner-lite
                      active
                      class="loading-indicator style-scope"
                      style={{ padding: '5px', transform: 'scale(0.5)' }}
                      tabindex="-1"
                    />
                  </Match>
                  <Match when={currentLyrics().state === 'error'}>
                    <LitElementWrapper
                      elementClass={IconError}
                      props={{ style: { padding: '5px', scale: '0.8' } }}
                    />
                  </Match>
                  <Match
                    when={
                      currentLyrics().state === 'done' &&
                      (currentLyrics().data?.lines ||
                        currentLyrics().data?.lyrics)
                    }
                  >
                    <LitElementWrapper
                      elementClass={IconCheckCircle}
                      props={{ style: { padding: '5px', scale: '0.8' } }}
                    />
                  </Match>
                  <Match
                    when={
                      currentLyrics().state === 'done' &&
                      !currentLyrics().data?.lines &&
                      !currentLyrics().data?.lyrics
                    }
                  >
                    <LitElementWrapper
                      elementClass={IconWarning}
                      props={{ style: { padding: '5px', scale: '0.8' } }}
                    />
                  </Match>
                </Switch>
                <yt-formatted-string
                  class="description ytmusic-description-shelf-renderer"
                  text={{ runs: [{ text: provider() }] }}
                />
                <mdui-button-icon onClick={toggleStar} tabindex={-1}>
                  <Show
                    fallback={
                      <LitElementWrapper elementClass={IconStarBorder} />
                    }
                    when={starredProvider() === provider()}
                  >
                    <LitElementWrapper elementClass={IconStar} />
                  </Show>
                </mdui-button-icon>
              </div>
            )}
          </Index>
        </div>

        <ul class="lyrics-picker-content-dots">
          <For each={providerNames}>
            {(_, idx) => (
              <li
                class="lyrics-picker-dot"
                onClick={() => setLyricsStore('provider', providerNames[idx()])}
                style={{
                  background: idx() === providerIdx() ? 'white' : 'black',
                }}
              />
            )}
          </For>
        </ul>
      </div>

      <div class="lyrics-picker-right">
        <mdui-button-icon>
          <LitElementWrapper
            elementClass={IconChevronRight}
            props={{
              onClick: next,
              role: 'button',
              style: { padding: '5px' },
            }}
          />
        </mdui-button-icon>
      </div>

      <div class="lyrics-picker-save">
        <Show
          when={
            config()?.enableDownload !== false &&
            currentLyrics().state === 'done' &&
            (currentLyrics().data?.lines || currentLyrics().data?.lyrics)
          }
        >
          <mdui-button-icon onClick={handleSave}>
            <LitElementWrapper
              elementClass={IconDownload}
              props={{
                role: 'button',
                style: { padding: '5px' },
                title: 'Save lyrics as .lrc file',
              }}
            />
          </mdui-button-icon>
        </Show>
      </div>
      <Show when={lyricsStore.provider === ProviderNames.LRCLib ||
        (currentLyrics().state === 'done' && currentLyrics().data?.lines?.length)}>
        <div
          class="lyrics-picker-offset"
          on:keydown={(event) => {
            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) {
              event.stopPropagation();
            }
          }}
        >
          <Show when={currentLyrics().state === 'done' && currentLyrics().data?.lines?.length}>
            <button aria-label={t('plugins.synced-lyrics.offset.earlier')} onClick={() => setCurrentOffset(stepOffset(currentOffset(), -1))} title={t('plugins.synced-lyrics.offset.earlier')} type="button">−</button>
            <button aria-label={t('plugins.synced-lyrics.offset.reset')} onClick={() => setCurrentOffset(0)} title={t('plugins.synced-lyrics.offset.reset')} type="button">
              {currentOffset() > 0 ? '+' : ''}{currentOffset() === 0 ? '0' : (currentOffset() / 1000).toFixed(1)} s
            </button>
            <button aria-label={t('plugins.synced-lyrics.offset.later')} onClick={() => setCurrentOffset(stepOffset(currentOffset(), 1))} title={t('plugins.synced-lyrics.offset.later')} type="button">+</button>
          </Show>
          <Show when={lyricsStore.provider === ProviderNames.LRCLib}>
            <button
              aria-controls={versionsId}
              aria-expanded={!!versionsSong()}
              aria-label={t('plugins.synced-lyrics.lrclib.choose')}
              disabled={!canOpenVersions()}
              on:keydown={stopVersionShortcuts}
              on:keypress={stopPropagation}
              on:keyup={stopPropagation}
              onClick={toggleVersions}
              ref={(element) => {
                versionsButton = element;
              }}
              type="button"
            >
              {t('plugins.synced-lyrics.lrclib.versions')}
            </button>
          </Show>
        </div>
      </Show>
      <div
        class="lyrics-picker-versions"
        hidden={!versionsSong()}
        id={versionsId}
        on:keydown={stopVersionShortcuts}
        on:keypress={stopPropagation}
        on:keyup={stopPropagation}
        ref={(element) => {
          versionsPanel = element;
        }}
      >
        <Show keyed when={versionsSong()}>
          {(song) => (
            <LRCLibVersions
              choose={(version) => {
                const nextId = version?.lyrics.lrclibId;
                const savedId = readLRCLibChoice(localStorage, song.videoId);
                const changesChoice = nextId !== savedId || (version && lyricsStore.lyrics.LRCLib.data?.lrclibId !== nextId);
                if (changesChoice && canOpenVersions() && getSongInfo().videoId === song.videoId) {
                  setHasManuallySwitchedProvider(true);
                  chooseLRCLibVersion(song, version).catch((error: unknown) => console.error(error));
                }
                closeVersions();
              }}
              close={closeVersions}
              song={song}
            />
          )}
        </Show>
      </div>
    </div>
  );
};
