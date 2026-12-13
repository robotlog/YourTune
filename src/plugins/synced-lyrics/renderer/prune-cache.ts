// Moves a cache hit to the end of the Map, so eviction is least-recently-used first.
export const touchCache = <T>(cache: Map<string, T>, key: string) => {
  const entry = cache.get(key);
  if (entry === undefined) return;
  cache.delete(key);
  cache.set(key, entry);
};

// The cap can be exceeded temporarily: the current song and loading entries are never evicted.
export const pruneCache = <T extends { state: 'loading' | 'done' }>(
  cache: Map<string, T>,
  max: number,
  current: string,
) => {
  for (const [key, entry] of cache) {
    if (cache.size <= max) break;
    if (key !== current && entry.state !== 'loading') cache.delete(key);
  }
};
