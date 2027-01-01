import type { BackendContext } from '@/types/contexts';

export type TimerClock = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const realClock: TimerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

// setTimeout caps at ~24.8 days and drifts while the machine sleeps,
// so wake up in short slices and compare against the wall-clock deadline.
const MAX_SLICE_MS = 30_000;

type SongSample = {
  videoId: string;
  currentTime: number;
  duration: number;
};

type SongEvent =
  | { type: 'ended' }
  | { type: 'sample'; song: SongSample; seeking?: boolean; paused?: boolean };

const validSample = (song: SongSample) =>
  !!song.videoId &&
  Number.isFinite(song.currentTime) &&
  Number.isFinite(song.duration) &&
  song.duration > 0;

export const createSongEndTracker = (seed?: SongSample, now = Date.now) => {
  let previous = seed && validSample(seed) ? seed : undefined;
  let pending: { videoId: string; since: number } | undefined;
  let fired = false;
  return (event: SongEvent) => {
    if (fired) return false;
    if (event.type === 'ended') {
      fired = true;
      return true;
    }
    const { song, seeking, paused } = event;
    if (!validSample(song)) return false;
    if (paused) {
      previous = song;
      pending = undefined;
      return false;
    }
    const changed = !!previous && previous.videoId !== song.videoId;
    // The API can expose the new ID before it switches the playback clock.
    if (changed && previous) {
      const time = now();
      if (pending?.videoId !== song.videoId) {
        pending = { videoId: song.videoId, since: time };
      }
      if (
        song.duration === previous.duration &&
        song.currentTime >= previous.currentTime &&
        time - pending.since < 2_000
      ) {
        return false;
      }
    }
    pending = undefined;
    const wrapped =
      !!previous &&
      !changed &&
      !seeking &&
      (previous.currentTime - song.currentTime) > (song.duration / 2);
    fired =
      (!changed && song.duration - song.currentTime <= 0.5) ||
      (!!previous &&
        previous.duration - previous.currentTime <= 2 &&
        (changed || wrapped));
    previous = song;
    return fired;
  };
};

export const selectSleepPreset = async (
  state: ReturnType<typeof createSongEndState>,
  preset: number | 'song' | null,
  setDeadline: (deadline: number | null) => Promise<void> | void,
  publish: (id: number) => void,
) => {
  const id = state.set(preset === 'song');
  if (!id) publish(id);
  await setDeadline(typeof preset === 'number' ? preset : null);
  if (id && id === state.current()) publish(id);
};

export const createSongEndState = () => {
  let generation = 0;
  let armed = false;
  return {
    current: () => (armed ? generation : 0),
    set(value: boolean) {
      generation += 1;
      armed = value;
      return armed ? generation : 0;
    },
    finish(id: number) {
      if (!armed || id !== generation) return false;
      armed = false;
      return true;
    },
  };
};

export const SONG_STATE_EVENT = 'peard:sleep-timer-song-state';
export const SONG_STATE_REQUEST = 'peard:sleep-timer-song-request';
export const SONG_FINISHED_EVENT = 'peard:sleep-timer-song-finished';

export const connectSongEndBackend = (
  state: ReturnType<typeof createSongEndState>,
  ipc: Pick<
    BackendContext<{ enabled: boolean }>['ipc'],
    'send' | 'on' | 'removeListener'
  >,
  navigation: {
    on(event: 'did-navigate', listener: () => void): unknown;
    removeListener(event: 'did-navigate', listener: () => void): unknown;
  },
  refresh: () => void,
) => {
  const reply = () => ipc.send(SONG_STATE_EVENT, state.current());
  const finished = (id: number) => {
    if (state.finish(id)) refresh();
  };
  const navigated = () => {
    if (!state.current()) return;
    state.set(false);
    reply();
    refresh();
  };
  ipc.on(SONG_STATE_REQUEST, reply);
  ipc.on(SONG_FINISHED_EVENT, finished);
  navigation.on('did-navigate', navigated);
  return () => {
    ipc.removeListener(SONG_STATE_REQUEST, reply);
    ipc.removeListener(SONG_FINISHED_EVENT, finished);
    navigation.removeListener('did-navigate', navigated);
  };
};

export const createSleepTimer = (
  onExpire: (deadline: number) => void,
  clock = realClock,
) => {
  let handle: unknown;
  let generation = 0;

  const cancel = () => {
    generation += 1;
    if (handle !== undefined) clock.clearTimeout(handle);
    handle = undefined;
  };

  const schedule = (deadline: number, id: number) => {
    const left = deadline - clock.now();
    handle = clock.setTimeout(
      () => {
        if (id !== generation) return;
        if (clock.now() >= deadline) {
          handle = undefined;
          onExpire(deadline);
        } else {
          schedule(deadline, id);
        }
      },
      Math.max(0, Math.min(left, MAX_SLICE_MS)),
    );
  };

  return {
    /** Replaces any running timer. A null or past deadline just cancels. */
    set(deadline: number | null) {
      cancel();
      if (deadline === null || deadline <= clock.now()) return;
      schedule(deadline, generation);
    },
    cancel,
  };
};

type DeadlineStore = {
  getConfig: () =>
    | Promise<{ deadline: number | null }>
    | { deadline: number | null };
  setConfig: (config: { deadline: number | null }) => Promise<void> | void;
};

const logError = (err: unknown) => console.error(err);

export const createSleepTimerBackend = (clock = realClock) => {
  let timer: ReturnType<typeof createSleepTimer> | undefined;
  // Bumped by every lifecycle event, so a start whose config read is
  // overtaken by stop, a newer start or a config change never arms.
  let version = 0;

  return {
    async start({
      getConfig,
      setConfig,
      pause,
    }: DeadlineStore & {
      pause: () => void;
    }) {
      timer?.cancel();
      const own = (version += 1);
      const current = createSleepTimer((deadline) => {
        try {
          pause();
        } catch (err) {
          // The window can be gone while the app lives on (macOS).
          logError(err);
        }
        // Clear only the deadline that fired; a newer one stays.
        const firedAt = version;
        Promise.resolve(getConfig())
          .then((config) =>
            firedAt === version && config.deadline === deadline
              ? setConfig({ deadline: null })
              : undefined,
          )
          .catch(logError);
      }, clock);
      timer = current;
      const { deadline } = await getConfig();
      if (own === version) current.set(deadline);
    },
    async stop({ setConfig }: Pick<DeadlineStore, 'setConfig'>) {
      version += 1;
      timer?.cancel();
      timer = undefined;
      // stop only runs on disable: re-enabling must not resume this deadline.
      await Promise.resolve(setConfig({ deadline: null })).catch(logError);
    },
    onConfigChange(deadline: number | null) {
      version += 1;
      timer?.set(deadline);
    },
  };
};

/** Pause only, never toggle: a player that is already paused stays paused. */
export const pauseIfPlaying = (
  video: { paused: boolean; pause(): void } | null,
) => {
  if (video && !video.paused) video.pause();
};
