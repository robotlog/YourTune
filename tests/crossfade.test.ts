import { registerHooks } from 'node:module';
import { mock } from 'node:test';

import { expect, test } from '@playwright/test';
import { Window } from 'happy-dom';

import type { MusicPlayer } from '../src/types/music-player';

const renderer = async () => {
  const stubs = new Map([
    ['@/i18n', 'export const t = (key) => key;'],
    ['@/utils', 'export const createPlugin = (plugin) => plugin; export const LoggerPrefix = "";'],
    ['@/providers/prompt-options', 'export default () => ({});'],
    ['@/plugins/utils/main', 'export const getNetFetchAsFetch = undefined;'],
    ['@/plugins/utils/main/youtubei', 'export const mintPoToken = undefined, setupYoutubeiEvaluator = undefined;'],
    ['custom-electron-prompt', 'export default undefined;'],
    ['youtubei.js', 'export const Innertube = undefined;'],
  ]);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const stub = context.parentURL?.endsWith('/crossfade/index.ts') && stubs.get(specifier);
      return stub
        ? { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  try {
    const plugin = (await import('../src/plugins/crossfade')).default;
    if (typeof plugin.renderer !== 'object' || !plugin.renderer.onPlayerApiReady || !plugin.config) {
      throw new Error('Expected the Crossfade renderer and default config');
    }
    return { onPlayerApiReady: plugin.renderer.onPlayerApiReady, config: plugin.config };
  } finally {
    hooks.deregister();
  }
};

for (const { phase, manual = false, matches = false } of [
  { phase: 'same recording', matches: true },
  { phase: 'different recording' },
  { phase: 'change during overlap' },
  { phase: 'same recording', manual: true, matches: true },
  { phase: 'different recording', manual: true },
]) {
  test(`${manual ? 'manual' : 'automatic'} crossfade: ${phase}`, async () => {
    const { onPlayerApiReady, config } = await renderer();
    const window = new Window({ url: 'https://music.youtube.com/watch?v=previous' });
    const { document } = window;
    const navigation = new EventTarget();
    const video = document.createElement('video');
    Object.defineProperty(video, 'paused', { value: false });
    document.body.append(video);
    const audio: HTMLAudioElement[] = [];
    const calls: string[] = [];
    let playing = 'previous';
    let time = 10;
    let skips = 0;
    const api = {
      getVideoData: () => ({ video_id: playing }),
      getCurrentTime: () => time,
      nextVideo: () => skips++,
    } as unknown as MusicPlayer;
    const HAVE_FUTURE_DATA = 3;
    const mocks = {
      document,
      location: window.location,
      window: { navigation },
      HTMLMediaElement: Object.assign(window.HTMLMediaElement, { HAVE_FUTURE_DATA }),
      Audio: function () {
        const element = document.createElement('audio');
        Object.defineProperties(element, {
          duration: { value: 100 },
          readyState: { value: HAVE_FUTURE_DATA },
        });
        element.play = () => Promise.resolve();
        audio.push(element as unknown as HTMLAudioElement);
        return element;
      },
    };
    const globals = Object.keys(mocks).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    Object.assign(globalThis, mocks);
    const context = {
      config,
      ipc: {
        invoke: (_channel: string, id: string) => {
          calls.push(id);
          return Promise.resolve('https://example.test/fake-audio/' + id);
        },
      },
    };
    const navigate = (id: string) => navigation.dispatchEvent(Object.assign(new Event('navigate'), {
      destination: { url: 'https://music.youtube.com/watch?v=' + id },
    }));
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    try {
      Reflect.apply(onPlayerApiReady, context, [api]);
      // The URL can advance while getVideoData() still describes the previous track.
      navigate('next-track');
      await Promise.resolve();
      expect(calls).toEqual(['previous', 'next-track']);
      expect(audio).toHaveLength(1);

      time = manual ? 10 : 91;
      playing = phase === 'different recording' ? 'studio-track' : 'next-track';
      video.dispatchEvent(new window.Event('timeupdate'));
      if (manual) {
        playing = 'incoming-track';
        navigate(playing);
        expect(audio[0].volume).toBe(matches ? 1 : 0);
        expect(audio[0].hasAttribute('src')).toBe(matches);
        expect(skips).toBe(0);
        await Promise.resolve();
        expect(calls).toEqual(['previous', 'next-track', 'incoming-track']);
        return;
      }
      mock.timers.tick(50);
      if (phase === 'change during overlap') {
        expect(audio[0].volume).toBeGreaterThan(0);
        playing = 'studio-track';
      }
      mock.timers.tick(50);

      if (matches) {
        expect(skips).toBe(1);
        expect(audio[0].volume).toBe(1);
      } else {
        expect(skips).toBe(0);
        expect(audio[0].volume).toBe(0);
      }
    } finally {
      mock.timers.reset();
      for (const [key, property] of globals) {
        if (property) Object.defineProperty(globalThis, key, property);
        else Reflect.deleteProperty(globalThis, key);
      }
      await window.happyDOM.close();
    }
  });
}
