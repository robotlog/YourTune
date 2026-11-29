import fs from 'node:fs/promises';

import { dialog, net } from 'electron';

import { createBackend } from '@/utils';

import { fetchLRCLib } from './lrclib-fetch';
import {
  electronLyricsFetch,
  fetchLyricsResponse,
  readLyricsBody,
  type LyricsRequest,
} from './lyrics-fetch';

import type { LyricResult } from './types';

function formatTime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((ms % 1000) / 10);
  return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}.${centiseconds.toString().padStart(2, '0')}`;
}

function formatAsLRC(
  data: LyricResult,
  title: string,
  artist: string,
): string {
  let lrc = '';
  if (title) lrc += `[ti:${title}]\n`;
  if (artist) lrc += `[ar:${artist}]\n`;
  lrc += '[al:]\n';
  lrc += '[by:YourTune]\n\n';

  if (data.lines && Array.isArray(data.lines)) {
    for (const line of data.lines) {
      const time = formatTime(line.timeInMs);
      lrc += `[${time}]${line.text}\n`;
    }
  } else if (data.lyrics && typeof data.lyrics === 'string') {
    // If only plain lyrics are available, add them without timestamps
    lrc += `${data.lyrics}\n`;
  }

  return lrc;
}

const providerRequest = (url: string, init: RequestInit) =>
  electronLyricsFetch((options) => net.request(options), url, init);

const handlers = {
  // Note: This will only be used for Forbidden headers, e.g. User-Agent, Authority, Cookie, etc.
  // See: https://developer.mozilla.org/en-US/docs/Glossary/Forbidden_request_header
  async fetch(
    url: string,
    init: RequestInit,
  ): Promise<[number, string, Record<string, string>]> {
    const target = new URL(url);
    if (
      target.protocol !== 'https:' ||
      target.hostname !== 'apic-desktop.musixmatch.com' ||
      target.username ||
      target.password ||
      target.port
    ) {
      throw new Error('Disallowed MusixMatch URL');
    }
    if (init?.method !== undefined && init.method !== 'GET') {
      throw new Error('Disallowed MusixMatch method');
    }
    const headers = new Headers(init?.headers);
    for (const name of headers.keys()) {
      if (name !== 'cookie' && name !== 'authority') {
        throw new Error('Disallowed MusixMatch header');
      }
    }
    const res = await net.fetch(url, {
      method: 'GET',
      headers,
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return [
      res.status,
      await readLyricsBody(res),
      Object.fromEntries(res.headers.entries()),
    ];
  },

  async save(
    lyricsData: LyricResult,
    videoId: string,
    title: string,
    artist: string,
  ): Promise<string> {
    const lrcContent = formatAsLRC(lyricsData, title, artist);
    // a slash in a name (AC/DC) would make the dialog read it as a folder
    const fileName = `${title || videoId} - ${artist || 'Unknown'}.lrc`.replaceAll(
      /[/\\:*?"<>|]/g,
      '_',
    );

    try {
      const result = await dialog.showSaveDialog({
        defaultPath: fileName,
        filters: [
          { name: 'LRC Files', extensions: ['lrc'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });

      if (result.canceled || !result.filePath) {
        throw new Error('Save operation cancelled');
      }

      await fs.writeFile(result.filePath, lrcContent, 'utf-8');
      return result.filePath;
    } catch (error) {
      throw new Error(`Failed to save lyrics: ${(error as Error).message}`, {
        cause: error,
      });
    }
  },
};

export const backend = createBackend({
  start(ctx) {
    ctx.ipc.handle('synced-lyrics:lrclib-fetch', (urls: string[]) =>
      fetchLRCLib(providerRequest, urls),
    );
    ctx.ipc.handle(
      'synced-lyrics:provider-fetch',
      (url: string, init?: LyricsRequest) =>
        fetchLyricsResponse(
          providerRequest,
          url,
          init,
        ),
    );
    ctx.ipc.handle('synced-lyrics:fetch', (url: string, init: RequestInit) =>
      handlers.fetch(url, init),
    );
    ctx.ipc.handle(
      'synced-lyrics:save',
      (payload: {
        lyrics: LyricResult;
        videoId: string;
        title: string;
        artist: string;
      }) => {
        if (!payload || typeof payload !== 'object') {
          throw new Error('Missing lyrics payload');
        }

        return handlers.save(
          payload.lyrics,
          payload.videoId,
          payload.title,
          payload.artist,
        );
      },
    );
  },
  stop(ctx) {
    ctx.ipc.removeHandler('synced-lyrics:lrclib-fetch');
    ctx.ipc.removeHandler('synced-lyrics:provider-fetch');
    ctx.ipc.removeHandler('synced-lyrics:fetch');
    ctx.ipc.removeHandler('synced-lyrics:save');
  },
});
