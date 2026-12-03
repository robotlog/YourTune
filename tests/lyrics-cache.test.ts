import { expect, test } from '@playwright/test';

import { pruneCache } from '../src/plugins/synced-lyrics/renderer/prune-cache';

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
