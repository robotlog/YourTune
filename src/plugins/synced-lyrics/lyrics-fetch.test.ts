import { expect, test } from '@playwright/test';

import { fetchLRCLib } from './lrclib-fetch';
import {
  fetchLyricsResponse,
  readLyricsBody,
  validateLyricsRequest,
  type LyricsRequest,
} from './lyrics-fetch';

for (const host of [
  'lrclib.net',
  'genius.com',
  'ytmbrowseproxy.zvz.be',
  'www.megalobiz.com',
]) {
  test(`allows HTTPS ${host}`, () => {
    expect(validateLyricsRequest(`https://${host}/`).url).toBe(
      `https://${host}/`,
    );
  });
}

for (const url of [
  'https://example.com/',
  'https://lrclib.net.evil.example/',
  'https://sub.lrclib.net/',
  'http://lrclib.net/',
  'file:///etc/passwd',
  'data:text/plain,lyrics',
  'https://user:password@lrclib.net/',
  'https://user@lrclib.net/',
  'https://lrclib.net:8443/',
]) {
  test(`rejects ${url}`, () => {
    expect(() => validateLyricsRequest(url)).toThrow();
  });
}

test('allows default HTTPS port and GET/POST only', () => {
  expect(validateLyricsRequest('https://lrclib.net:443/').init.method).toBe(
    'GET',
  );
  expect(
    validateLyricsRequest('https://ytmbrowseproxy.zvz.be/', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: '{}',
    }).init.method,
  ).toBe('POST');
  expect(() =>
    validateLyricsRequest('https://lrclib.net/', {
      method: 'PUT',
    } as unknown as LyricsRequest),
  ).toThrow('Disallowed lyrics method');
});

for (const name of [
  'Cookie',
  'Authorization',
  'Host',
  'Origin',
  'Lrclib-Client',
]) {
  test(`rejects renderer header ${name}`, () => {
    expect(() =>
      validateLyricsRequest('https://lrclib.net/', {
        headers: { [name]: 'untrusted' },
      }),
    ).toThrow('Disallowed lyrics header');
  });
}

test('rejects oversized and GET request bodies', () => {
  expect(() =>
    validateLyricsRequest('https://genius.com/', { body: 'data' }),
  ).toThrow('Invalid lyrics body');
  expect(() =>
    validateLyricsRequest('https://genius.com/', {
      method: 'POST',
      body: 'x'.repeat(65_537),
    }),
  ).toThrow('Invalid lyrics body');
});

test('fixes credential, redirect and timeout policy; returns no response headers', async () => {
  const result = await fetchLyricsResponse(
    (url, init) => {
      expect(url).toBe('https://lrclib.net/');
      expect(init.credentials).toBe('omit');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get('Lrclib-Client')).toContain(
        'YourTune',
      );
      expect(new Headers(init.headers).has('cookie')).toBe(false);
      return Promise.resolve(
        new Response('lyrics ♪', {
          status: 200,
          headers: { 'set-cookie': 'secret' },
        }),
      );
    },
    'https://lrclib.net/',
    { credentials: 'include', redirect: 'follow' } as unknown as LyricsRequest,
  );
  expect(result).toEqual({ status: 200, ok: true, body: 'lyrics ♪' });
});

test('checks streamed bytes, not the declared content length, and cancels overflow', async () => {
  let cancelled = false;
  let chunks = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks++;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { 'content-length': '1' } },
  );
  await expect(readLyricsBody(response)).rejects.toThrow(
    'Lyrics response too large',
  );
  expect(cancelled).toBe(true);
  expect(chunks).toBeLessThanOrEqual(7);
});

test('decodes split UTF-8 chunks and empty responses', async () => {
  const bytes = new TextEncoder().encode('♪');
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 1));
        controller.enqueue(bytes.subarray(1));
        controller.close();
      },
    }),
  );
  expect(await readLyricsBody(response)).toBe('♪');
  expect(await readLyricsBody(new Response(null, { status: 204 }))).toBe('');
});

test('does not fetch invalid renderer input', async () => {
  let fetched = false;
  await expect(
    fetchLyricsResponse(() => {
      fetched = true;
      return Promise.resolve(new Response('unexpected'));
    }, 'https://localhost/'),
  ).rejects.toThrow('Disallowed lyrics URL');
  expect(fetched).toBe(false);
});

test('validates the entire bounded LRCLib query list before fetching', async () => {
  let fetched = false;
  const fetcher = () => {
    fetched = true;
    return Promise.resolve(new Response('[]'));
  };
  for (const urls of [
    [],
    Array<string>(4).fill('https://lrclib.net/api/search'),
    ['https://genius.com/api/search'],
    ['https://lrclib.net/other'],
    ['https://lrclib.net/api/search', 'https://localhost/api/search'],
  ]) {
    await expect(fetchLRCLib(fetcher, urls)).rejects.toThrow();
  }
  expect(fetched).toBe(false);
});
