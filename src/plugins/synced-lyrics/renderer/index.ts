import { createEffect, createSignal, onCleanup, runWithOwner } from 'solid-js';

import { createRenderer } from '@/utils';
import { waitForElement } from '@/utils/wait-for-element';

import { disposeReactiveRoot, reactiveOwner } from './reactive-root';
import { config, setConfig, setCurrentTime } from './renderer';
import { currentLyrics, currentOffset, fetchLyrics } from './store';
import { romanize, selectors, tabStates } from './utils';

import type { LyricsRequest, LyricsResponse } from '../lyrics-fetch';
import type { SyncedLyricsPluginConfig } from '../types';
import type { SongInfo } from '@/providers/song-info';
import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

export let _ytAPI: MusicPlayer | null = null;
export let providerFetch: (
  url: string,
  init?: LyricsRequest,
) => Promise<LyricsResponse>;
export let lrclibFetch: (urls: string[]) => Promise<LyricsResponse>;

export const renderer = createRenderer<
  {
    observerCallback: MutationCallback;
    observer?: MutationObserver;
    videoDataChange: () => Promise<void>;
    updateTimestampInterval?: NodeJS.Timeout | string | number;
  },
  SyncedLyricsPluginConfig
>({
  onConfigChange(newConfig) {
    setConfig(newConfig);
  },

  observerCallback(mutations: MutationRecord[]) {
    for (const mutation of mutations) {
      const header = mutation.target as HTMLElement;

      switch (mutation.attributeName) {
        case 'disabled':
          header.removeAttribute('disabled');
          break;
        case 'aria-selected':
          tabStates[header.ariaSelected ?? 'false']();
          break;
      }
    }
  },

  async onPlayerApiReady(api: MusicPlayer) {
    _ytAPI = api;

    api.addEventListener('videodatachange', this.videoDataChange);

    await this.videoDataChange();
  },
  async videoDataChange() {
    if (!this.updateTimestampInterval) {
      this.updateTimestampInterval = setInterval(
        () => setCurrentTime((_ytAPI?.getCurrentTime() ?? 0) * 1000),
        100,
      );
    }

    // prettier-ignore
    this.observer ??= new MutationObserver(this.observerCallback);
    this.observer.disconnect();

    // Force the lyrics tab to be enabled at all times.
    const header = await waitForElement<HTMLElement>(selectors.head);
    {
      header.removeAttribute('disabled');
      tabStates[header.ariaSelected ?? 'false']();
    }

    this.observer.observe(header, { attributes: true });
    header.removeAttribute('disabled');
  },

  async start(ctx: RendererContext<SyncedLyricsPluginConfig>) {
    lrclibFetch = ctx.ipc.invoke.bind(ctx.ipc, 'synced-lyrics:lrclib-fetch');
    providerFetch = ctx.ipc.invoke.bind(
      ctx.ipc,
      'synced-lyrics:provider-fetch',
    );

    setConfig(await ctx.getConfig());

    ctx.ipc.on('peard:update-song-info', (info: SongInfo) => {
      fetchLyrics(info).catch((error: unknown) => console.error(error));
    });

    // Broadcast enriched lyrics (text + romaji) for the mini-player window.
    // Guarded by a token so stale async runs are dropped.
    let broadcastToken = 0;
    runWithOwner(reactiveOwner, () => {
      const [miniLines, setMiniLines] = createSignal<
        { timeInMs: number; text: string; romaji?: string }[] | null
      >(null);
      createEffect(() => {
        const lines = miniLines();
        const offset = currentOffset();
        if (lines) {
          ctx.ipc.send('synced-lyrics:mini-lyrics', {
            state: 'lines',
            offset,
            lines: lines.map((line) => ({ ...line, timeInMs: line.timeInMs + offset })),
          });
        }
      });
      createEffect(() => {
        const lyrics = currentLyrics();
        const conf = config();
        const lines = lyrics?.data?.lines;

        const token = ++broadcastToken;
        onCleanup(() => {
          broadcastToken++;
        });
        const send = (payload: unknown) => {
          if (token === broadcastToken) {
            ctx.ipc.send('synced-lyrics:mini-lyrics', payload);
          }
        };

        setMiniLines(null);
        if (!lines?.length) {
          if (lyrics?.state === 'fetching') {
            send({ state: 'loading' });
          } else if (lyrics) {
            send({ state: 'none' });
          }
          return;
        }

        const enrich = async () => {
          const out = [];
          for (const line of lines) {
            let romaji: string | undefined;

            if (conf?.romanization) {
              try {
                const result = await romanize(line.text);
                if (result && result !== line.text) romaji = result;
              } catch {
                romaji = undefined;
              }
            }

            out.push({ timeInMs: line.timeInMs, text: line.text, romaji });
          }
          if (token === broadcastToken) setMiniLines(out);
        };
        enrich();
      });
    });
  },

  stop(ctx: RendererContext<SyncedLyricsPluginConfig>) {
    disposeReactiveRoot();
    ctx.ipc.send('synced-lyrics:mini-lyrics', { state: 'none' });
  },
});
