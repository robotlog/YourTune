export const offsetKey = (videoId: string, provider: string) =>
  `ytmd-sl-offset-${videoId}-${provider}`;

export const readOffset = (value: string | null) => {
  if (value === null || !/^-?\d+$/.test(value)) return 0;
  const offset = Number(value);
  return Number.isSafeInteger(offset) && Math.abs(offset) <= 10000 && offset % 100 === 0
    ? offset
    : 0;
};

export const stepOffset = (offset: number, step: number) =>
  Math.max(-10000, Math.min(10000, offset + (step * 100)));

export const saveOffset = (storage: Pick<Storage, 'removeItem' | 'setItem'>, key: string, offset: number) => {
  if (offset === 0) storage.removeItem(key);
  else storage.setItem(key, String(offset));
};

export const lyricsTime = (time: number, offset: number) => time < 0 ? time : time - offset;
export const seekTime = (time: number, offset: number) => time + offset;
export const lineStatus = (time: number, start: number, duration: number) => {
  if (start > time) return 'upcoming';
  if (time - start >= duration) return 'previous';
  return 'current';
};

export const scrollLineIndex = (statuses: ('previous' | 'current' | 'upcoming')[]) => {
  const current = statuses.indexOf('current');
  if (current !== -1) return current;
  if (statuses[0] === 'upcoming') return 0;
  return undefined;
};
