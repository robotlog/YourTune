const PROVIDER_HOSTS = new Set([
  'lrclib.net',
  'genius.com',
  'ytmbrowseproxy.zvz.be',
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
      redirect: 'error',
    } satisfies RequestInit,
  };
}

export function requestLyrics(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init?: LyricsRequest,
): Promise<Response> {
  const request = validateLyricsRequest(url, init);
  return fetcher(request.url, {
    ...request.init,
    signal: AbortSignal.timeout(10_000),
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
