import { expect, test } from '@playwright/test';

import { lineStatus, lyricsTime, offsetKey, readOffset, saveOffset, scrollLineIndex, seekTime, stepOffset } from './offset';

test('steps exactly and clamps', () => {
  expect(stepOffset(stepOffset(stepOffset(0, 1), 1), 1)).toBe(300);
  expect(stepOffset(10000, 1)).toBe(10000);
  expect(stepOffset(-10000, -1)).toBe(-10000);
});

test('reset removes the song and provider entry', () => {
  const entries = new Map<string, string>();
  const storage = {
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  const key = offsetKey('song', 'provider');
  saveOffset(storage, key, 300);
  expect(entries.get(key)).toBe('300');
  saveOffset(storage, key, 0);
  expect(entries.has(key)).toBe(false);
});

test('offset changes line choice and seek target', () => {
  expect(lineStatus(lyricsTime(1100, 200), 1000, 1000)).toBe('upcoming');
  expect(lineStatus(lyricsTime(1100, -200), 1000, 1000)).toBe('current');
  expect(seekTime(1000, 200)).toBe(1200);
  expect(seekTime(1000, -200)).toBe(800);
});

test('does not apply an offset before playback starts', () => {
  expect(lyricsTime(-1, -300)).toBe(-1);
  expect(lineStatus(lyricsTime(-1, -300), 0, 1000)).toBe('upcoming');
  expect(lyricsTime(-1, 300)).toBe(-1);
  expect(lyricsTime(0, -300)).toBe(300);
});

test('ignores invalid stored offsets', () => {
  for (const value of [null, '', 'NaN', 'Infinity', '100.5', '101', '10100', '1e3']) {
    expect(readOffset(value)).toBe(0);
  }
  expect(readOffset('-300')).toBe(-300);
});

test('a line is current at its start, including the empty first line', () => {
  expect(lineStatus(1000, 1000, 500)).toBe('current');
  expect(lineStatus(0, 0, 500)).toBe('current');
  expect(lineStatus(999, 1000, 500)).toBe('upcoming');
});

test('scroll resets before the first line but keeps position in gaps', () => {
  expect(scrollLineIndex(['upcoming', 'upcoming'])).toBe(0);
  expect(scrollLineIndex(['previous', 'upcoming'])).toBeUndefined();
  expect(scrollLineIndex(['previous', 'current'])).toBe(1);
  expect(scrollLineIndex([])).toBeUndefined();
});
