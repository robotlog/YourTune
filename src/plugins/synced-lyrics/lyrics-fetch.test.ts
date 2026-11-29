import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { expect, test } from '@playwright/test';

import { fetchLRCLib } from './lrclib-fetch';
import {
  electronLyricsFetch,
  fetchLyricsResponse,
  readLyricsBody,
  validateLyricsRequest,
  type LyricsRequest,
} from './lyrics-fetch';

for (const host of [
  'lrclib.net',
  'genius.com',
  'ytmbrowseproxy.zvz.be',
  'b-ytmbrowseproxy.zvz.be',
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
      expect(init.redirect).toBe('manual');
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

test('follows the measured proxy 307 with the original POST and one deadline', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const result = await fetchLyricsResponse((url, init) => {
    calls.push({ url, init });
    return Promise.resolve(calls.length === 1
      ? new Response(null, {
        status: 307,
        headers: { location: 'https://b-ytmbrowseproxy.zvz.be/browse?prettyPrint=false' },
      })
      : new Response('lyrics'));
  }, 'https://ytmbrowseproxy.zvz.be/browse?prettyPrint=false', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"browseId":"lyrics"}',
  });
  expect(result.body).toBe('lyrics');
  expect(calls.map((call) => call.url)).toEqual([
    'https://ytmbrowseproxy.zvz.be/browse?prettyPrint=false',
    'https://b-ytmbrowseproxy.zvz.be/browse?prettyPrint=false',
  ]);
  expect(calls[1].init.signal).toBe(calls[0].init.signal);
  for (const { init } of calls) {
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"browseId":"lyrics"}');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('manual');
  }
});

for (const location of [
  'https://evil.example/lyrics',
  'http://genius.com/lyrics',
  'file:///etc/passwd',
  'https://user:password@genius.com/lyrics',
  'https://genius.com:8443/lyrics',
]) {
  test(`rejects redirect ${location} before requesting it`, async () => {
    let calls = 0;
    await expect(fetchLyricsResponse(() => {
      calls++;
      return Promise.resolve(new Response(null, {
        status: 302, headers: { location },
      }));
    }, 'https://genius.com/')).rejects.toThrow('Disallowed lyrics URL');
    expect(calls).toBe(1);
  });
}

for (const status of [301, 302, 303, 307, 308]) {
  test(`POST ${status} preserves fetch method semantics and resolves relative Location`, async () => {
    let calls = 0;
    await fetchLyricsResponse((url, init) => {
      calls++;
      if (calls === 1) {
        return Promise.resolve(new Response('discard', {
          status, headers: { location: '/lyrics' },
        }));
      }
      expect(url).toBe('https://genius.com/lyrics');
      const switched = [301, 302, 303].includes(status);
      expect(init.method).toBe(switched ? 'GET' : 'POST');
      expect(init.body).toBe(switched ? undefined : '{}');
      expect(new Headers(init.headers).get('content-type')).toBe(switched ? null : 'application/json');
      return Promise.resolve(new Response('lyrics'));
    }, 'https://genius.com/search', {
      method: 'POST', body: '{}', headers: { 'content-type': 'application/json' },
    });
    expect(calls).toBe(2);
  });
}

test('allows three redirect hops, but never follows a fourth', async () => {
  for (const redirects of [3, 4]) {
    let calls = 0;
    const result = fetchLyricsResponse(() => {
      calls++;
      return Promise.resolve(calls <= redirects
        ? new Response(null, { status: 302, headers: { location: '/again' } })
        : new Response('lyrics'));
    }, 'https://genius.com/');
    if (redirects === 3) expect((await result).body).toBe('lyrics');
    else await expect(result).rejects.toThrow('Too many lyrics redirects');
    expect(calls).toBe(4);
  }
});

test('does not renew the deadline when a redirect arrives after timeout', async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const controller = new AbortController();
  AbortSignal.timeout = () => controller.signal;
  let calls = 0;
  try {
    await expect(fetchLyricsResponse(() => {
      calls++;
      controller.abort(new Error('expired deadline'));
      return Promise.resolve(new Response(null, {
        status: 302, headers: { location: '/lyrics' },
      }));
    }, 'https://genius.com/')).rejects.toThrow('expired deadline');
  } finally {
    AbortSignal.timeout = timeout;
  }
  expect(calls).toBe(1);
});

test('Electron adapter exposes redirect events without following them natively', async () => {
  let aborted = false;
  let written = '';
  const request = Object.assign(new EventEmitter(), {
    abort() { aborted = true; },
    write(body: string) { written += body; },
    end() {
      request.emit('redirect', 307, 'POST', 'https://b-ytmbrowseproxy.zvz.be/browse', {});
      request.emit('error', new Error('Redirect was cancelled'));
    },
  });
  const result = await electronLyricsFetch((options) => {
    expect(options.redirect).toBe('manual');
    expect(options.credentials).toBe('omit');
    return request as unknown as Electron.ClientRequest;
  }, 'https://ytmbrowseproxy.zvz.be/browse', { method: 'POST', body: '{}' });
  expect(result.status).toBe(307);
  expect(result.headers.get('location')).toBe('https://b-ytmbrowseproxy.zvz.be/browse');
  expect(aborted).toBe(true);
  expect(written).toBe('{}');
});

test('Electron adapter streams the response and aborts a body on the shared deadline', async () => {
  const controller = new AbortController();
  const response = Object.assign(new Readable({ read() {} }), {
    statusCode: 200,
    headers: { 'set-cookie': 'secret' },
  });
  let aborted = false;
  const request = Object.assign(new EventEmitter(), {
    abort() {
      aborted = true;
      response.destroy(new Error('expired deadline'));
    },
    end() { request.emit('response', response); },
  });
  const result = await electronLyricsFetch(
    () => request as unknown as Electron.ClientRequest,
    'https://genius.com/',
    { signal: controller.signal },
  );
  expect(result.headers.has('set-cookie')).toBe(false);
  const body = readLyricsBody(result);
  controller.abort(new Error('expired deadline'));
  await expect(body).rejects.toThrow('expired deadline');
  expect(aborted).toBe(true);
});
