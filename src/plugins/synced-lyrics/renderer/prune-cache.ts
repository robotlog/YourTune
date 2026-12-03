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
