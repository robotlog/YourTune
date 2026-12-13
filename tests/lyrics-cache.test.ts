import { expect, test } from '@playwright/test';

import {
  pruneCache,
  touchCache,
} from '../src/plugins/synced-lyrics/renderer/prune-cache';

test('prunes oldest completed songs while preserving loading and current songs', () => {
  const cache = new Map([
    ['loading', { state: 'loading' as const }],
    ['current', { state: 'done' as const }],
    ['old', { state: 'done' as const }],
    ['new', { state: 'done' as const }],
  ]);

  pruneCache(cache, 3, 'current');
  expect([...cache.keys()]).toEqual(['loading', 'current', 'new']);
  pruneCache(cache, 1, 'current');
  expect([...cache.keys()]).toEqual(['loading', 'current']);
  cache.set('loading', { state: 'done' });
  pruneCache(cache, 1, 'current');
  expect([...cache.keys()]).toEqual(['current']);
});

test('keeps every entry when all are current or loading', () => {
  const cache = new Map<string, { state: 'loading' | 'done' }>(
    Array.from({ length: 60 }, (_, i) => [`s${i}`, { state: 'loading' }]),
  );
  cache.set('current', { state: 'done' });

  pruneCache(cache, 50, 'current');
  expect(cache.size).toBe(61);
});

test('evicts least recently used first', () => {
  const cache = new Map([
    ['a', { state: 'done' as const }],
    ['b', { state: 'done' as const }],
    ['c', { state: 'done' as const }],
  ]);

  touchCache(cache, 'a');
  pruneCache(cache, 2, 'c');
  expect([...cache.keys()]).toEqual(['c', 'a']);
});
