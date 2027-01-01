import {
  createSongEndTracker,
  pauseIfPlaying,
  SONG_STATE_EVENT,
  SONG_STATE_REQUEST,
} from './timer';

import { nextTrack, togglePlay } from '../../providers/player-ui';

import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

type SongPlayer = Pick<
  MusicPlayer,
  'getAdState' | 'getVideoData' | 'getCurrentTime' | 'getDuration'
>;

let songEndArmed = false;
let cancelNextPlay: (() => void) | undefined;
export const allowExplicitPlayback = () => cancelNextPlay?.();
export const nextTrackFromIpc = (source: unknown, root = document) => {
  if (source !== 'automatic') allowExplicitPlayback();
  nextTrack(root);
};
export const togglePlaybackFromIpc = (root = document) =>
  togglePlay(root, allowExplicitPlayback);
export const canCrossfadeAutomatically = (source: { paused: boolean }) =>
  !songEndArmed && !cancelNextPlay && !source.paused;

const NEXT_PLAY_WINDOW_MS = 10_000;

export const createSongEndRenderer = (
  document: Document,
  finish: (id: number) => void,
  now = Date.now,
) => {
  let api: SongPlayer | undefined;
  let id = 0;
  let tracker = createSongEndTracker();
  let seeking = false;
  let nextPlayTimeout: ReturnType<typeof setTimeout> | undefined;
  let nextPlayDeadline = 0;

  const currentVideo = () =>
    document.querySelector<HTMLVideoElement>('#movie_player video');
  const pause = () =>
    pauseIfPlaying(currentVideo() ?? document.querySelector('video'));
  const isAd = () => {
    if (document.querySelector('#movie_player.ad-showing')) return true;
    try {
      return api?.getAdState() === 1;
    } catch {
      return false;
    }
  };
  const sample = (player: SongPlayer) => ({
    videoId: player.getVideoData()?.video_id,
    currentTime: player.getCurrentTime(),
    duration: player.getDuration(),
  });
  const clearNextPlay = () => {
    clearTimeout(nextPlayTimeout);
    cancelNextPlay = undefined;
    document.removeEventListener('playing', pauseNextPlay, true);
    document.removeEventListener('pointerdown', cancelForInput, true);
    document.removeEventListener('keydown', cancelForInput, true);
  };
  const cancelForInput = (event: Event) => {
    if (event.isTrusted) clearNextPlay();
  };
  const pauseNextPlay = (event: Event) => {
    if (event.target !== currentVideo()) return;
    if (now() < nextPlayDeadline) pause();
    else clearNextPlay();
  };
  const events = ['timeupdate', 'ended', 'seeking', 'seeked'] as const;
  const unlisten = () => {
    for (const event of events) {
      document.removeEventListener(event, onMedia, true);
    }
  };
  const onMedia = (event: Event) => {
    const video = currentVideo();
    if (!id || !api || !video || event.target !== video || isAd()) return;
    if (event.type === 'seeking') {
      seeking = true;
      return;
    }
    const wasSeeking = seeking || video.seeking;
    if (event.type === 'seeked') seeking = false;
    const ended = event.type === 'ended';
    if (!ended && video.paused && event.type !== 'seeked') return;
    const stop = tracker(
      ended
        ? { type: 'ended' }
        : {
            type: 'sample',
            song: sample(api),
            seeking: wasSeeking,
            paused: video.paused,
          },
    );
    if (!stop) return;
    const finished = id;
    pause();
    setState(0);
    cancelNextPlay = clearNextPlay;
    nextPlayDeadline = now() + NEXT_PLAY_WINDOW_MS;
    document.addEventListener('playing', pauseNextPlay, true);
    document.addEventListener('pointerdown', cancelForInput, true);
    document.addEventListener('keydown', cancelForInput, true);
    nextPlayTimeout = setTimeout(clearNextPlay, NEXT_PLAY_WINDOW_MS);
    finish(finished);
  };
  const setState = (preset: number) => {
    unlisten();
    clearNextPlay();
    id = preset;
    songEndArmed = !!id;
    seeking = false;
    if (!id || !api) return;
    tracker = createSongEndTracker(isAd() ? undefined : sample(api), now);
    for (const event of events) document.addEventListener(event, onMedia, true);
  };

  return {
    pause,
    setState,
    setPlayer(player: SongPlayer) {
      api = player;
      setState(id);
    },
    stop() {
      setState(0);
      api = undefined;
    },
  };
};

export const requestSongEndState = (
  ipc: Pick<RendererContext<{ enabled: boolean }>['ipc'], 'on' | 'send'>,
  setState: (id: number) => void,
) => {
  ipc.on(SONG_STATE_EVENT, setState);
  ipc.send(SONG_STATE_REQUEST);
};
