import { jaroWinkler } from '@skyra/jaro-winkler';
import * as z from 'zod';

import { LRC } from '../parsers/lrc';
import { lrclibFetch } from '../renderer';
import { config } from '../renderer/renderer';

import type { LyricProvider, LyricResult, SearchSongInfo } from '../types';

const entrySchema = z.object({
  id: z.int().positive(),
  trackName: z.string(),
  artistName: z.string(),
  albumName: z.string().nullish(),
  duration: z.number().nonnegative(),
  instrumental: z.boolean(),
  plainLyrics: z.string().nullish(),
  syncedLyrics: z.string().nullish(),
});

type LRCLibEntry = z.infer<typeof entrySchema>;
type LRCLibResult = LyricResult & { lrclibId: number };
export type LRCLibVersion = {
  artist: string;
  album: string;
  duration: number;
  lyrics: LRCLibResult;
};

export const lrclibChoiceKey = (videoId: string) => `ytmd-sl-lrclib-${videoId}`;

export const readLRCLibChoice = (storage: Pick<Storage, 'getItem'>, videoId: string) => {
  const value = storage.getItem(lrclibChoiceKey(videoId));
  if (!value || !/^[1-9]\d*$/.test(value)) return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
};

const toResult = (entry: LRCLibEntry, strict = false): LRCLibResult | null => {
  if (entry.instrumental) return null;
  const rawLines = entry.syncedLyrics
    ? LRC.parse(entry.syncedLyrics).lines
    : undefined;
  const lines = strict && !rawLines?.some((line) => line.text) ? undefined : rawLines;
  const lyrics = strict && !entry.plainLyrics?.trim() ? undefined : entry.plainLyrics;
  if (strict ? !lines && !lyrics : !entry.syncedLyrics && !entry.plainLyrics) return null;

  return {
    lrclibId: entry.id,
    title: entry.trackName,
    artists: entry.artistName.split(/[&,]/g),
    lines: lines?.map((line) => ({ ...line, status: 'upcoming' as const })),
    lyrics: lyrics ?? undefined,
  };
};

export class LRCLib implements LyricProvider {
  name = 'LRCLib';
  baseUrl = 'https://lrclib.net';

  async search(song: SearchSongInfo): Promise<LRCLibResult | null> {
    const id = readLRCLibChoice(localStorage, song.videoId);
    if (id !== undefined) {
      const response = await lrclibFetch([`${this.baseUrl}/api/get/${id}`]);
      if (response.status !== 404) {
        const entry = entrySchema.safeParse(JSON.parse(response.body));
        if (entry.success && entry.data.id === id) {
          const lyrics = toResult(entry.data, true);
          if (lyrics) return lyrics;
        }
      }
    }
    return this.searchAutomatic(song);
  }

  private async searchEntries({
    title,
    alternativeTitle,
    artist,
    album,
  }: SearchSongInfo, text?: string): Promise<LRCLibEntry[]> {
    let query = new URLSearchParams({
      artist_name: artist,
      track_name: title,
    });

    query.set('album_name', album!);
    if (query.get('album_name') === 'undefined') {
      query.delete('album_name');
    }

    const urls = [`${this.baseUrl}/api/search?${query.toString()}`];
    if (config()?.showLyricsEvenIfInexact) {
      const trackName = alternativeTitle || title;
      query = new URLSearchParams({ q: `${trackName}` });
      urls.push(`${this.baseUrl}/api/search?${query.toString()}`);
      if (alternativeTitle) {
        query = new URLSearchParams({ q: title });
        urls.push(`${this.baseUrl}/api/search?${query.toString()}`);
      }
    }
    const response = await lrclibFetch(text === undefined
      ? urls
      : [`${this.baseUrl}/api/search?${new URLSearchParams({ q: text })}`]);
    return JSON.parse(response.body) as LRCLibEntry[];
  }

  async searchVersions(song: SearchSongInfo, text?: string): Promise<LRCLibVersion[]> {
    const data = await this.searchEntries(song, text);
    const ranked = data.flatMap((item) => {
      const entry = entrySchema.safeParse(item);
      if (!entry.success || entry.data.instrumental) return [];
      const { plainLyrics, syncedLyrics } = entry.data;
      return plainLyrics?.trim() || syncedLyrics?.trim() ? [entry.data] : [];
    }).sort((a, b) => Number(!!b.syncedLyrics?.trim()) - Number(!!a.syncedLyrics?.trim())
      || (Math.abs(a.duration - song.songDuration) - Math.abs(b.duration - song.songDuration)),
    );
    const versions: LRCLibVersion[] = [];
    for (const entry of ranked) {
      const lyrics = toResult(entry, true);
      if (!lyrics) continue;
      versions.push({
        artist: entry.artistName,
        album: entry.albumName ?? '',
        duration: entry.duration,
        lyrics,
      });
      if (versions.length === 20) break;
    }
    return versions;
  }

  async searchAutomatic(song: SearchSongInfo): Promise<LRCLibResult | null> {
    const { artist, songDuration, tags } = song;
    const data = await this.searchEntries(song);

    const filteredResults = [];
    for (const item of data) {
      const { artistName } = item;

      const artists = artist.split(/[&,]/g).map((i) => i.trim());
      const itemArtists = artistName.split(/[&,]/g).map((i) => i.trim());

      // Try to match using artist name first
      const permutations = [];
      for (const artistA of artists) {
        for (const artistB of itemArtists) {
          permutations.push([artistA.toLowerCase(), artistB.toLowerCase()]);
        }
      }

      for (const artistA of itemArtists) {
        for (const artistB of artists) {
          permutations.push([artistA.toLowerCase(), artistB.toLowerCase()]);
        }
      }

      let ratio = Math.max(...permutations.map(([x, y]) => jaroWinkler(x, y)));

      // If direct artist match is below threshold and we have tags, try matching with tags
      if (ratio <= 0.9 && tags && tags.length > 0) {
        // Filter out the artist from tags to avoid duplicate comparisons
        const filteredTags = tags.filter(
          (tag) => tag.toLowerCase() !== artist.toLowerCase(),
        );

        const tagPermutations = [];
        // Compare each tag with each item artist
        for (const tag of filteredTags) {
          for (const itemArtist of itemArtists) {
            tagPermutations.push([tag.toLowerCase(), itemArtist.toLowerCase()]);
          }
        }

        // Compare each item artist with each tag
        for (const itemArtist of itemArtists) {
          for (const tag of filteredTags) {
            tagPermutations.push([itemArtist.toLowerCase(), tag.toLowerCase()]);
          }
        }

        if (tagPermutations.length > 0) {
          const tagRatio = Math.max(
            ...tagPermutations.map(([x, y]) => jaroWinkler(x, y)),
          );

          // Use the best match ratio between direct artist match and tag match
          ratio = Math.max(ratio, tagRatio);
        }
      }

      if (ratio <= 0.9) continue;
      filteredResults.push(item);
    }

    filteredResults.sort(({ duration: durationA }, { duration: durationB }) => {
      const left = Math.abs(durationA - songDuration);
      const right = Math.abs(durationB - songDuration);

      return left - right;
    });

    const closestResult = filteredResults[0];
    if (!closestResult) {
      return null;
    }

    if (Math.abs(closestResult.duration - songDuration) > 15) {
      return null;
    }

    return toResult(closestResult);
  }
}
