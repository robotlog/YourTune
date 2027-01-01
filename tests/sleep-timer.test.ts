import { EventEmitter } from 'node:events';

import { expect, test } from '@playwright/test';
import { Window } from 'happy-dom';

import {
  allowExplicitPlayback,
  canCrossfadeAutomatically,
  createSongEndRenderer,
  nextTrackFromIpc,
  requestSongEndState,
  togglePlaybackFromIpc,
} from '../src/plugins/sleep-timer/renderer';
import {
  connectSongEndBackend,
  createSleepTimer,
  createSleepTimerBackend,
  createSongEndState,
  createSongEndTracker,
  pauseIfPlaying,
  selectSleepPreset,
  type TimerClock,
} from '../src/plugins/sleep-timer/timer';

const song = (videoId: string, currentTime: number, duration = 100) => ({
  videoId, currentTime, duration,
});
const sample = (videoId: string, time: number, duration = 100) => ({
  type: 'sample' as const,
  song: song(videoId, time, duration),
});

test('song end: stops once within half a second of the end', () => {
  const tick = createSongEndTracker(song('a', 99));
  expect(tick(sample('a', 99))).toBe(false);
  expect(tick(sample('a', 99.5))).toBe(true);
  expect(tick(sample('a', 100))).toBe(false);
});

test('song end: a late transition stops, but not before the new clock starts', () => {
  const tick = createSongEndTracker(song('a', 98));
  expect(tick(sample('b', 98))).toBe(false);
  expect(tick(sample('b', 97.9))).toBe(true);
});

test('song end: repeat-one stops without a final tick; backwards seeks do not', () => {
  const repeat = createSongEndTracker(song('a', 98));
  expect(repeat(sample('a', 20))).toBe(true);
  const seek = createSongEndTracker(song('a', 98));
  expect(seek({ ...sample('a', 0.3), seeking: true })).toBe(false);
  expect(seek(sample('a', 98))).toBe(false);
  expect(seek(sample('a', 50))).toBe(false);
  expect(seek({ ...sample('a', 99.9), seeking: true })).toBe(true);
});

test('song end: a late transition accepts a changed duration even without a rewind', () => {
  const tick = createSongEndTracker(song('a', 98));
  expect(tick(sample('b', 98, 110))).toBe(true);
});

test('song end: a manual skip with a changed duration tracks the new song', () => {
  const tick = createSongEndTracker(song('a', 70));
  expect(tick(sample('b', 75, 80))).toBe(false);
  expect(tick(sample('b', 79.5, 80))).toBe(true);
});

test('song end: a skip cannot leave the clock stuck with the old song', () => {
  let now = 0;
  const tick = createSongEndTracker(song('a', 0), () => now);
  expect(tick(sample('b', 0.2))).toBe(false);
  now = 1999;
  expect(tick(sample('b', 2))).toBe(false);
  now = 2000;
  expect(tick(sample('b', 2.1))).toBe(false);
  expect(tick(sample('b', 99.5))).toBe(true);
});

test('song end: invalid samples leave the last content sample intact', () => {
  const tick = createSongEndTracker(song('a', 98));
  expect(tick(sample('', 99.5))).toBe(false);
  expect(tick(sample('a', 99.5, NaN))).toBe(false);
  expect(tick(sample('a', 99.5, 0))).toBe(false);
  expect(tick(sample('b', 0))).toBe(true);
});

test('song end: content ended stops without a time check and fires once', () => {
  const tick = createSongEndTracker(song('a', 10));
  expect(tick({ type: 'ended' })).toBe(true);
  expect(tick({ type: 'ended' })).toBe(false);
});

const songFixture = () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  document.body.innerHTML = '<div id="movie_player"><video></video></div>';
  let videoId = 'song';
  let time = 30;
  let duration = 100;
  let ad = 0;
  let pauses = 0;
  let playing = true;
  let now = 0;
  const finished: number[] = [];
  const video = () => document.querySelector('video')!;
  const mockPlayback = () => {
    Object.defineProperty(video(), 'paused', { get: () => !playing });
    video().pause = () => { pauses += 1; playing = false; };
  };
  mockPlayback();
  const renderer = createSongEndRenderer(document, (id) => finished.push(id), () => now);
  renderer.setPlayer({
    getAdState: () => ad,
    getVideoData: () => ({ video_id: videoId }) as ReturnType<
      Parameters<typeof renderer.setPlayer>[0]['getVideoData']
    >,
    getCurrentTime: () => time,
    getDuration: () => duration,
  });
  return {
    document, renderer, finished, video,
    pauses: () => pauses,
    song: (id: string, length = 100) => { videoId = id; duration = length; },
    time: (value: number) => { time = value; },
    ad: (value: number) => { ad = value; },
    play: (value = true) => { playing = value; },
    jump: (ms: number) => { now += ms; },
    replaceVideo: () => {
      video().replaceWith(document.createElement('video'));
      mockPlayback();
    },
    event: (type: string, trusted = false) => {
      const event = new window.Event(type);
      Object.defineProperty(event, 'isTrusted', { value: trusted });
      video().dispatchEvent(event as unknown as Event);
    },
  };
};

test('sleep timer wiring: minute selection disarms song events and restores crossfade', async () => {
  const f = songFixture();
  const state = createSongEndState();
  let deadline: number | null = 123;
  const setDeadline = (value: number | null) => { deadline = value; };
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  await selectSleepPreset(state, 'song', setDeadline, f.renderer.setState);
  expect(deadline).toBeNull();
  expect(canCrossfadeAutomatically(f.video())).toBe(false);
  await selectSleepPreset(state, 456, setDeadline, f.renderer.setState);
  expect(deadline).toBe(456);
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  f.time(99.9);
  f.event('timeupdate');
  f.event('ended');
  expect(f.pauses()).toBe(0);
  expect(f.finished).toEqual([]);
  f.renderer.stop();
});

test('sleep timer wiring: paused seek updates the baseline, then timeupdate stops once', () => {
  const f = songFixture();
  f.time(99);
  f.renderer.setState(1);
  f.play(false);
  f.time(99.9);
  f.event('seeked');
  expect(f.finished).toEqual([]);
  f.time(20);
  f.event('seeked');
  f.play();
  f.event('timeupdate');
  expect(f.pauses()).toBe(0);
  f.time(99.5);
  f.event('timeupdate');
  f.event('timeupdate');
  expect(f.finished).toEqual([1]);
  expect(f.pauses()).toBe(1);
  f.renderer.stop();
});

test('crossfade gate: an armed or paused source cannot hand off inside the fade window', () => {
  const f = songFixture();
  f.time(95);
  f.renderer.setState(1);
  expect(canCrossfadeAutomatically(f.video())).toBe(false);
  f.renderer.setState(0);
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  f.play(false);
  expect(canCrossfadeAutomatically(f.video())).toBe(false);
  f.play();
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  f.renderer.stop();
});

test('sleep timer IPC: register before requesting and reply disarmed after full navigation', () => {
  const state = createSongEndState();
  const requests = new EventEmitter();
  const replies = new EventEmitter();
  const navigation = new EventEmitter();
  const on = (bus: EventEmitter) => (channel: string, listener: CallableFunction) =>
    bus.on(channel, listener as (...args: unknown[]) => void);
  let refreshes = 0;
  const disconnect = connectSongEndBackend(state, {
    send: (channel, ...args) => { replies.emit(channel, ...args); },
    on: on(requests),
    removeListener: (channel, listener) =>
      requests.removeListener(channel, listener as (...args: unknown[]) => void),
  }, navigation, () => { refreshes += 1; });
  const rendererIpc = {
    send: (channel: string) => { requests.emit(channel); },
    on: on(replies),
  };
  const token = state.set(true);
  const received: number[] = [];
  requestSongEndState(rendererIpc, (id) => received.push(id));
  expect(received).toEqual([token]);
  replies.removeAllListeners();
  navigation.emit('did-navigate');
  requestSongEndState(rendererIpc, (id) => received.push(id));
  expect(received).toEqual([token, 0]);
  expect(refreshes).toBe(1);
  disconnect();
});

test('sleep timer wiring: ads and metadata do not stop; a replacement video and immediate next play do', () => {
  const f = songFixture();
  f.renderer.setState(1);
  f.time(99.9);
  f.ad(1);
  f.event('timeupdate');
  f.event('ended');
  f.ad(0);
  f.event('loadedmetadata');
  const player = f.document.querySelector('#movie_player')!;
  player.classList.add('ad-showing');
  f.event('ended');
  player.classList.remove('ad-showing');
  expect(f.pauses()).toBe(0);
  f.replaceVideo();
  f.time(10);
  f.event('ended');
  expect(f.pauses()).toBe(1);
  expect(f.finished).toEqual([1]);
  f.play();
  f.event('playing');
  expect(f.pauses()).toBe(2);
  expect(canCrossfadeAutomatically({ paused: false })).toBe(false);
  f.play();
  f.event('playing');
  expect(f.pauses()).toBe(3);
  f.renderer.stop();
  f.play();
  f.event('playing');
  expect(f.pauses()).toBe(3);
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
});

for (const [stopEvent, emptiedAt, playAt, playingAt] of [
  ['timeupdate', 171, 474, 978],
  ['ended', 146, 356, 611],
] as const) {
  test(`sleep timer wiring: ${stopEvent} stops the measured autoplay sequence`, () => {
    const f = songFixture();
    f.time(99);
    f.renderer.setState(1);
    f.time(stopEvent === 'ended' ? 100 : 99.5);
    f.event(stopEvent);
    expect(f.finished).toEqual([1]);
    expect(f.video().paused).toBe(true);

    f.jump(emptiedAt);
    f.song('next');
    f.time(0);
    f.event('emptied');
    f.jump(playAt - emptiedAt);
    f.play();
    f.event('play');
    const crossfadeBeforePlaying = canCrossfadeAutomatically(f.video());
    f.jump(playingAt - playAt);
    f.event('playing');
    expect(f.video().paused).toBe(true);
    expect(f.pauses()).toBe(2);
    expect(crossfadeBeforePlaying).toBe(false);
    f.renderer.stop();
  });
}

test('sleep timer wiring: pauses both an intervening ad and the next song', () => {
  const f = songFixture();
  f.renderer.setState(1);
  f.event('ended');
  f.jump(611);
  f.ad(1);
  f.play();
  f.event('playing');
  expect(f.video().paused).toBe(true);
  expect(f.pauses()).toBe(2);
  expect(f.finished).toEqual([1]);
  f.ad(0);
  f.song('next');
  f.time(0);
  f.event('emptied');
  f.jump(9_999 - 611);
  f.play();
  f.event('playing');
  expect(f.video().paused).toBe(true);
  expect(f.pauses()).toBe(3);
  f.renderer.stop();
});

test('sleep timer wiring: a page retry stays paused without explicit playback', () => {
  const f = songFixture();
  f.renderer.setState(1);
  f.event('ended');
  for (const count of [2, 3]) {
    f.jump(611);
    f.play();
    f.event('play');
    f.event('playing');
    expect(f.video().paused).toBe(true);
    expect(f.pauses()).toBe(count);
  }
  f.renderer.stop();
});

for (const transition of ['changed', 'wrapped']) {
  test(`sleep timer wiring: ${transition} pauses already-started playback and later autoplay`, () => {
    const f = songFixture();
    f.time(98);
    f.renderer.setState(1);
    if (transition === 'changed') f.song('next', 110);
    else f.time(0.2);
    f.event('timeupdate');
    expect(f.finished).toEqual([1]);
    expect(f.video().paused).toBe(true);
    f.jump(978);
    f.play();
    f.event('playing');
    expect(f.video().paused).toBe(true);
    expect(f.pauses()).toBe(2);
    f.renderer.stop();
  });
}

test('sleep timer wiring: a later play is not paused even if cleanup is throttled', () => {
  const f = songFixture();
  f.renderer.setState(1);
  f.event('ended');
  expect(f.pauses()).toBe(1);
  f.jump(10_000);
  f.play();
  f.event('playing');
  expect(f.pauses()).toBe(1);
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  f.renderer.stop();
});

test('sleep timer wiring: explicit IPC playback clears the guard without cancelling an active preset', () => {
  const f = songFixture();
  f.renderer.setState(1);
  allowExplicitPlayback();
  expect(canCrossfadeAutomatically(f.video())).toBe(false);
  f.event('ended');
  expect(f.finished).toEqual([1]);
  f.play();
  f.event('playing');
  expect(f.pauses()).toBe(2);

  allowExplicitPlayback();
  f.play();
  f.event('playing');
  expect(f.video().paused).toBe(false);
  expect(f.pauses()).toBe(2);
  expect(canCrossfadeAutomatically(f.video())).toBe(true);
  f.renderer.stop();
});

for (const source of ['automatic', undefined] as const) {
  test(`sleep timer wiring: ${source ?? 'user'} Next during the guard`, () => {
    const f = songFixture();
    const next = () => {
      f.song('next');
      f.play();
    };
    Object.assign(f.document.querySelector('#movie_player')!, { nextVideo: next });
    f.renderer.setState(1);
    f.event('ended');
    nextTrackFromIpc(source, f.document);
    expect(f.video().paused).toBe(false);
    f.event('playing');
    expect(f.video().paused).toBe(source === 'automatic');
    f.renderer.stop();
  });
}

for (const [state, starts] of [[1, false], [3, false], [2, true]] as const) {
  test(`sleep timer wiring: IPC toggle from player state ${state}`, () => {
    const f = songFixture();
    const calls: string[] = [];
    Object.assign(f.document.querySelector('#movie_player')!, {
      getPlayerState: () => state,
      playVideo: () => { calls.push('play'); f.play(); },
      pauseVideo: () => { calls.push('pause'); f.play(false); },
    });
    f.renderer.setState(1);
    f.event('ended');
    f.play(!starts);
    togglePlaybackFromIpc(f.document);
    expect(calls).toEqual([starts ? 'play' : 'pause']);
    if (!starts) f.play(); // An automatic restart after the explicit pause.
    f.event('playing');
    expect(f.video().paused).toBe(!starts);
    f.renderer.stop();
  });
}

test('sleep timer wiring: only trusted input cancels the next-play guard', () => {
  for (const input of ['pointerdown', 'keydown']) {
    const f = songFixture();
    f.renderer.setState(1);
    f.event('ended');
    f.event(input);
    f.play();
    f.event('playing');
    expect(f.pauses()).toBe(2);
    f.renderer.setState(2);
    f.event('ended');
    f.event(input, true);
    f.play();
    f.event('playing');
    expect(f.pauses()).toBe(2);
    expect(canCrossfadeAutomatically(f.video())).toBe(true);
    f.renderer.stop();
  }
});

test('song end state: cancel, replacement, stop and restart clear it', () => {
  const state = createSongEndState();
  const first = state.set(true);
  expect(state.current()).toBe(first);
  state.set(false); // minute preset replaces song preset
  expect(state.current()).toBe(0);
  const second = state.set(true); // song preset replaces minute preset
  expect(state.finish(first)).toBe(false);
  expect(state.finish(second)).toBe(true);
  expect(state.finish(second)).toBe(false);
  state.set(true);
  state.set(false); // cancel
  expect(state.current()).toBe(0);
  state.set(true);
  state.set(false); // plugin stop
  expect(state.current()).toBe(0);
  state.set(true);
  expect(createSongEndState().current()).toBe(0); // app restart
});

// Fake clock: advance() moves wall time and fires due timeouts in order.
const fakeClock = () => {
  let now = 1_000_000;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const clock: TimerClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      pending.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimeout: (h) => void pending.delete(h as number),
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...pending.entries()]
        .filter(([, v]) => v.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      pending.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].fn();
    }
    now = target;
  };
  const jump = (ms: number) => (now += ms); // clock moves, no timer fires
  return { clock, advance, jump, pending, time: () => now };
};

test('sleep-timer: fires once at the wall-clock deadline', () => {
  const f = fakeClock();
  let fired = 0;
  const timer = createSleepTimer(() => (fired += 1), f.clock);
  timer.set(f.time() + 15 * 60_000);
  f.advance(15 * 60_000 - 1);
  expect(fired).toBe(0);
  f.advance(1);
  expect(fired).toBe(1);
  f.advance(60 * 60_000);
  expect(fired).toBe(1);
  expect(f.pending.size).toBe(0);
});

test('sleep-timer: cancel and replacement never fire the old callback', () => {
  const f = fakeClock();
  let fired = 0;
  const timer = createSleepTimer(() => (fired += 1), f.clock);
  timer.set(f.time() + 60_000);
  timer.cancel();
  f.advance(120_000);
  expect(fired).toBe(0);

  timer.set(f.time() + 60_000);
  timer.set(f.time() + 120_000);
  f.advance(60_000);
  expect(fired).toBe(0);
  f.advance(60_000);
  expect(fired).toBe(1);
});

test('sleep-timer: restart with persisted deadline keeps the original end', () => {
  const f = fakeClock();
  const deadline = f.time() + 30 * 60_000;
  f.jump(10 * 60_000); // app was closed for 10 minutes
  let fired = 0;
  const timer = createSleepTimer(() => (fired += 1), f.clock);
  timer.set(deadline);
  f.advance(20 * 60_000 - 1);
  expect(fired).toBe(0);
  f.advance(1);
  expect(fired).toBe(1);
});

test('sleep-timer: system suspend past the deadline fires on wake', () => {
  const f = fakeClock();
  let fired = 0;
  const timer = createSleepTimer(() => (fired += 1), f.clock);
  timer.set(f.time() + 15 * 60_000);
  f.jump(2 * 60 * 60_000); // timers frozen while suspended
  f.advance(30_000);
  expect(fired).toBe(1);
});

test('sleep-timer: null or past deadline schedules nothing', () => {
  const f = fakeClock();
  let fired = 0;
  const timer = createSleepTimer(() => (fired += 1), f.clock);
  timer.set(null);
  timer.set(f.time() - 1);
  expect(f.pending.size).toBe(0);
  expect(fired).toBe(0);
});

test('sleep-timer: expiry pauses a playing player and leaves a paused one', () => {
  let pauses = 0;
  const video = {
    paused: false,
    pause() {
      video.paused = true;
      pauses += 1;
    },
  };
  pauseIfPlaying(video);
  expect(video.paused).toBe(true);
  pauseIfPlaying(video);
  expect(pauses).toBe(1);

  const alreadyPaused = { paused: true, pause: () => (pauses += 10) };
  pauseIfPlaying(alreadyPaused);
  pauseIfPlaying(null);
  expect(pauses).toBe(1);
});

// Config store whose reads resolve only when release() is called.
const delayedStore = (deadline: number | null) => {
  const state = { deadline };
  const reads: (() => void)[] = [];
  return {
    state,
    getConfig: () =>
      new Promise<{ deadline: number | null }>((resolve) => {
        const snapshot = { ...state };
        reads.push(() => resolve(snapshot));
      }),
    setConfig: (c: { deadline: number | null }) => {
      state.deadline = c.deadline;
    },
    release: async () => {
      reads.splice(0).forEach((r) => r());
      await new Promise((r) => setImmediate(r));
    },
  };
};

test('sleep-timer backend: stop during start never arms the read deadline', async () => {
  const f = fakeClock();
  const store = delayedStore(f.time() + 60_000);
  let pauses = 0;
  const backend = createSleepTimerBackend(f.clock);
  const started = backend.start({ ...store, pause: () => (pauses += 1) });
  await backend.stop(store);
  await store.release();
  await started;
  expect(store.state.deadline).toBeNull();
  f.advance(120_000);
  expect(pauses).toBe(0);
  expect(f.pending.size).toBe(0);
});

test('sleep-timer backend: config change during start wins over the stale read', async () => {
  const f = fakeClock();
  const store = delayedStore(f.time() + 60_000);
  let pauses = 0;
  const backend = createSleepTimerBackend(f.clock);
  const started = backend.start({ ...store, pause: () => (pauses += 1) });
  backend.onConfigChange(f.time() + 5 * 60_000);
  await store.release();
  await started;
  f.advance(60_000);
  expect(pauses).toBe(0);
  f.advance(4 * 60_000);
  expect(pauses).toBe(1);

  const store2 = delayedStore(f.time() + 60_000);
  const again = backend.start({ ...store2, pause: () => (pauses += 10) });
  backend.onConfigChange(null);
  await store2.release();
  await again;
  f.advance(120_000);
  expect(pauses).toBe(1);
  expect(f.pending.size).toBe(0);
});

test('sleep-timer backend: newer start replaces a slower one', async () => {
  const f = fakeClock();
  const old = delayedStore(f.time() + 60_000);
  const fresh = delayedStore(f.time() + 3 * 60_000);
  let pauses = 0;
  const backend = createSleepTimerBackend(f.clock);
  const first = backend.start({ ...old, pause: () => (pauses += 100) });
  const second = backend.start({ ...fresh, pause: () => (pauses += 1) });
  await fresh.release();
  await old.release();
  await Promise.all([first, second]);
  f.advance(3 * 60_000);
  expect(pauses).toBe(1);
  expect(f.pending.size).toBe(0);
});

test('sleep-timer backend: disable clears, re-enable does not resurrect', async () => {
  const f = fakeClock();
  const store = delayedStore(f.time() + 30 * 60_000);
  let pauses = 0;
  const backend = createSleepTimerBackend(f.clock);
  const ctx = { ...store, pause: () => (pauses += 1) };
  const started = backend.start(ctx);
  await store.release();
  await started;
  f.advance(5 * 60_000);
  await backend.stop(store);
  expect(store.state.deadline).toBeNull();

  const restarted = backend.start(ctx);
  await store.release();
  await restarted;
  f.advance(60 * 60_000);
  expect(pauses).toBe(0);
  expect(f.pending.size).toBe(0);
});

test('sleep-timer backend: expiry pauses and clears only the matching deadline', async () => {
  const f = fakeClock();
  const deadline = f.time() + 60_000;
  const store = delayedStore(deadline);
  let pauses = 0;
  const backend = createSleepTimerBackend(f.clock);
  const started = backend.start({ ...store, pause: () => (pauses += 1) });
  await store.release();
  await started;
  f.advance(60_000);
  expect(pauses).toBe(1);
  await store.release();
  expect(store.state.deadline).toBeNull();

  // A deadline chosen while the expiry read is in flight must survive.
  const next = f.time() + 60_000;
  store.setConfig({ deadline: next });
  backend.onConfigChange(next);
  f.advance(60_000);
  expect(pauses).toBe(2);
  const newer = f.time() + 10 * 60_000;
  store.setConfig({ deadline: newer });
  backend.onConfigChange(newer);
  await store.release(); // stale snapshot still says `next`
  expect(store.state.deadline).toBe(newer);
  f.advance(10 * 60_000);
  expect(pauses).toBe(3);
});

test('sleep-timer backend: persisted deadline survives an enabled restart', async () => {
  const f = fakeClock();
  const store = delayedStore(f.time() + 20 * 60_000);
  let pauses = 0;
  f.jump(5 * 60_000); // app closed, still enabled
  const started = createSleepTimerBackend(f.clock).start({
    ...store,
    pause: () => (pauses += 1),
  });
  await store.release();
  await started;
  f.advance(15 * 60_000 - 1);
  expect(pauses).toBe(0);
  f.advance(1);
  expect(pauses).toBe(1);
});

test('sleep-timer backend: a throwing pause still clears the deadline', async () => {
  const f = fakeClock();
  const store = delayedStore(f.time() + 60_000);
  const backend = createSleepTimerBackend(f.clock);
  const started = backend.start({
    ...store,
    pause: () => {
      throw new Error('Object has been destroyed');
    },
  });
  await store.release();
  await started;
  expect(() => f.advance(60_000)).not.toThrow();
  await store.release();
  expect(store.state.deadline).toBeNull();
});
