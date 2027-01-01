import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { createSongEndRenderer, requestSongEndState } from './renderer';
import {
  connectSongEndBackend,
  createSleepTimer,
  createSleepTimerBackend,
  createSongEndState,
  selectSleepPreset,
  SONG_FINISHED_EVENT,
  SONG_STATE_EVENT,
} from './timer';

export type SleepTimerPluginConfig = {
  enabled: boolean;
  /** Epoch ms at which playback pauses, or null when no timer runs. */
  deadline: number | null;
};

const PRESET_MINUTES = [15, 30, 60];
const PAUSE_EVENT = 'peard:sleep-timer-pause';

const sleepBackend = createSleepTimerBackend();
const songState = createSongEndState();
let removeBackendListeners: (() => void) | undefined;
let songRenderer: ReturnType<typeof createSongEndRenderer> | undefined;
// Native menu labels are fixed once built: rebuild once at expiry so the
// menu drops the end time and disables Cancel.
let refreshMenu: () => unknown = () => undefined;
const refreshAfterExpiry = () => {
  Promise.resolve().then(refreshMenu).catch(console.error);
};
const menuExpiry = createSleepTimer(refreshAfterExpiry);

export default createPlugin<unknown, unknown, unknown, SleepTimerPluginConfig>({
  name: () => t('plugins.sleep-timer.name'),
  description: () => t('plugins.sleep-timer.description'),
  restartNeeded: false,
  config: {
    enabled: false,
    deadline: null,
  },
  menu: async ({ getConfig, setConfig, refresh, window }) => {
    const { deadline } = await getConfig();
    const songActive = songState.current() !== 0;
    const active = songActive || (deadline !== null && deadline > Date.now());
    refreshMenu = refresh;
    menuExpiry.set(deadline);

    const select = async (preset: number | 'song' | null) => {
      await selectSleepPreset(
        songState,
        preset,
        (deadline) => setConfig({ deadline }),
        (id) => window.webContents.send(SONG_STATE_EVENT, id),
      );
      await refresh();
    };

    return [
      {
        label: songActive
          ? t('plugins.sleep-timer.menu.end-of-song')
          : deadline !== null && deadline > Date.now()
          ? t('plugins.sleep-timer.menu.stops-at', {
              time: new Date(deadline).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }),
            })
          : t('plugins.sleep-timer.menu.inactive'),
        enabled: false,
      },
      ...PRESET_MINUTES.map((minutes) => ({
        label: t('plugins.sleep-timer.menu.minutes', { minutes }),
        click: () => select(Date.now() + (minutes * 60_000)),
      })),
      {
        label: t('plugins.sleep-timer.menu.end-of-song'),
        click: () => select('song'),
      },
      {
        label: t('plugins.sleep-timer.menu.cancel'),
        enabled: active,
        click: () => select(null),
      },
    ];
  },
  backend: {
    start: ({ getConfig, setConfig, ipc, window }) => {
      removeBackendListeners?.();
      removeBackendListeners = connectSongEndBackend(
        songState,
        ipc,
        window.webContents,
        refreshAfterExpiry,
      );
      return sleepBackend.start({
        getConfig,
        setConfig,
        pause: () => ipc.send(PAUSE_EVENT),
      });
    },
    stop: ({ setConfig, ipc, window }) => {
      menuExpiry.cancel();
      const id = songState.set(false);
      removeBackendListeners?.();
      removeBackendListeners = undefined;
      if (!window.isDestroyed()) ipc.send(SONG_STATE_EVENT, id);
      return sleepBackend.stop({ setConfig });
    },
    onConfigChange: (config) => sleepBackend.onConfigChange(config.deadline),
  },
  renderer: {
    start({ ipc }) {
      songRenderer?.stop();
      ipc.removeAllListeners(PAUSE_EVENT);
      ipc.removeAllListeners(SONG_STATE_EVENT);
      songRenderer = createSongEndRenderer(document, (id) =>
        ipc.send(SONG_FINISHED_EVENT, id),
      );
      ipc.on(PAUSE_EVENT, songRenderer.pause);
      requestSongEndState(ipc, songRenderer.setState);
    },
    onPlayerApiReady(api) {
      songRenderer?.setPlayer(api);
    },
    stop({ ipc }) {
      songRenderer?.stop();
      songRenderer = undefined;
      ipc.removeAllListeners(PAUSE_EVENT);
      ipc.removeAllListeners(SONG_STATE_EVENT);
    },
  },
});
