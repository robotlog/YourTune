import { Readable } from 'node:stream';

const PROVIDER_HOSTS = new Set([
  'lrclib.net',
  'genius.com',
  'ytmbrowseproxy.zvz.be',
  'b-ytmbrowseproxy.zvz.be',
  'www.megalobiz.com',
]);

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;

export type LyricsRequest = {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
};

export type LyricsResponse = {
  status: number;
  ok: boolean;
  body: string;
};

export function validateLyricsRequest(input: string, init: LyricsRequest = {}) {
  if (typeof input !== 'string') throw new Error('Invalid lyrics URL');
  const url = new URL(input);
  if (
    url.protocol !== 'https:' ||
    !PROVIDER_HOSTS.has(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new Error('Disallowed lyrics URL');
  }
  if (!init || typeof init !== 'object') {
    throw new Error('Invalid lyrics request');
  }
  const method = init.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    throw new Error('Disallowed lyrics method');
  }
  const headers = new Headers(init.headers);
  for (const name of headers.keys()) {
    if (name !== 'accept' && name !== 'content-type') {
      throw new Error('Disallowed lyrics header');
    }
  }
  if (
    init.body !== undefined &&
    (method !== 'POST' ||
      typeof init.body !== 'string' ||
      new TextEncoder().encode(init.body).byteLength > MAX_REQUEST_BYTES)
  ) {
    throw new Error('Invalid lyrics body');
  }
  if (url.hostname === 'lrclib.net') {
    headers.set(
      'Lrclib-Client',
      'YourTune (https://github.com/robotlog/YourTune)',
    );
  }

  // Do not spread renderer input: credentials, redirect policy and timeout belong to main.
  return {
    url: url.href,
    init: {
      method,
      headers,
      body: init.body,
      credentials: 'omit',
      redirect: 'manual',
    } satisfies RequestInit,
  };
}

export async function requestLyrics(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init?: LyricsRequest,
): Promise<Response> {
  let request = validateLyricsRequest(url, init);
  const signal = AbortSignal.timeout(10_000);
  for (let hops = 0; ; hops++) {
    signal.throwIfAborted();
    const response = await fetcher(request.url, { ...request.init, signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) throw new Error('Missing lyrics redirect location');
    if (hops >= 3) throw new Error('Too many lyrics redirects');
    const headers = new Headers(request.init.headers);
    headers.delete('lrclib-client');
    const switchToGet =
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) &&
        request.init.method === 'POST');
    if (switchToGet) headers.delete('content-type');
    request = validateLyricsRequest(new URL(location, request.url).href, {
      method: switchToGet ? 'GET' : request.init.method,
      headers: Object.fromEntries(headers),
      body: switchToGet ? undefined : request.init.body,
    });
  }
}

// Electron 45 net.fetch cancels manual redirects without returning a Response.
// net.request exposes the redirect event; abort that request before validating the next hop.
export function electronLyricsFetch(
  createRequest: (options: Electron.ClientRequestConstructorOptions) => Electron.ClientRequest,
  url: string,
  init: RequestInit,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = createRequest({
      url,
      method: init.method,
      headers: Object.fromEntries(new Headers(init.headers)),
      credentials: 'omit',
      redirect: 'manual',
    });
    const cleanup = () => init.signal?.removeEventListener('abort', abort);
    const abort = () => {
      request.abort();
      cleanup();
      reject(new Error('Lyrics request aborted', { cause: init.signal?.reason }));
    };
    request.on('error', (error) => {
      cleanup();
      reject(error);
    });
    request.on('redirect', (status, _method, location) => {
      cleanup();
      resolve(new Response(null, { status, headers: { location } }));
      request.abort();
    });
    request.on('response', (response) => {
      response.on('end', cleanup);
      response.on('error', cleanup);
      const stream = response as unknown as Readable;
      stream.once('close', cleanup);
      const headers = new Headers();
      const retryAfter = response.headers['retry-after'];
      if (retryAfter) headers.set('retry-after', String(retryAfter));
      const body = [204, 205, 304].includes(response.statusCode)
        ? null
        : Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
      if (!body) stream.resume();
      resolve(new Response(body, { status: response.statusCode, headers }));
    });
    if (init.signal?.aborted) {
      abort();
      return;
    }
    init.signal?.addEventListener('abort', abort, { once: true });
    if (typeof init.body === 'string') request.write(init.body);
    request.end();
  });
}

export async function readLyricsBody(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Lyrics response too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function fetchLyricsResponse(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init?: LyricsRequest,
): Promise<LyricsResponse> {
  const response = await requestLyrics(fetcher, url, init);
  return {
    status: response.status,
    ok: response.ok,
    body: await readLyricsBody(response),
  };
}
