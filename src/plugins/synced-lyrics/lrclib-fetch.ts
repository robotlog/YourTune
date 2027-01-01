import {
  readLyricsBody,
  requestLyrics,
  validateLyricsRequest,
  type LyricsResponse,
} from './lyrics-fetch';

// Transient: rate limit and server-side overload. Anything else (400, 404...) won't change on retry.
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;
// Longest single wait, jitter included. Decline longer Retry-After hints instead of retrying early.
const MAX_DELAY_MS = 10_000;
// Total sleeping for one lookup, shared by its fallback queries.
const MAX_TOTAL_WAIT_MS = 15_000;

// Retry-After is either delta-seconds or an HTTP date. Zero, negative and past values give 0.
const parseRetryAfter = (value: string | null) => {
  const raw = value?.trim();
  if (!raw) return undefined;
  const ms = Number.isFinite(Number(raw))
    ? Number(raw) * 1000
    : Date.parse(raw) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
};

class InvalidResponse extends Error {}

const fetchResults = async (
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  budget: { waited: number },
  byId: boolean,
): Promise<LyricsResponse> => {
  for (let attempt = 1; ; attempt++) {
    let failure: unknown;
    let status: number | undefined;
    let retryAfter: number | undefined;
    try {
      const response = await requestLyrics(fetcher, url);
      if (response.ok) {
        const text = await readLyricsBody(response);
        let data: unknown;
        try {
          data = JSON.parse(text);
        } catch {
          throw new InvalidResponse('Invalid JSON response');
        }
        if (byId ? !data || typeof data !== 'object' || Array.isArray(data) : !Array.isArray(data)) {
          throw new InvalidResponse(
            `Expected ${byId ? 'an object' : 'an array'}, instead got ${typeof data}`,
          );
        }
        return { status: response.status, ok: true, body: text };
      }

      if (byId) status = response.status;
      await response.body?.cancel();
      status ??= response.status;
      if (byId && status === 404) return { status, ok: false, body: '' };
      retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      if (!RETRYABLE_STATUSES.has(status)) {
        throw new Error(`bad HTTPStatus(${status})`);
      }
    } catch (error) {
      if (error instanceof InvalidResponse) throw error;
      if (status !== undefined && !RETRYABLE_STATUSES.has(status)) throw error;
      failure = error;
    }

    // A valid hint is a lower bound; zero, negative or past hints fall back to the backoff.
    const factor = 2 ** (attempt - 1);
    const backoff = Math.min(factor * 1000, 8000);
    const base = Math.max(backoff, retryAfter ?? 0);
    const jitter = Math.random() * 0.3;
    const delay = Math.min(Math.round(base * (1 + jitter)), MAX_DELAY_MS);
    if (
      attempt >= MAX_ATTEMPTS ||
      base > MAX_DELAY_MS ||
      budget.waited + delay > MAX_TOTAL_WAIT_MS
    ) {
      // statusText is empty over HTTP/2, so report the numeric status.
      if (status !== undefined) throw new Error(`bad HTTPStatus(${status})`);
      throw failure;
    }

    budget.waited += delay;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
};

// Keep Retry-After and the lookup-wide fallback budget in main without exposing headers over IPC.
export async function fetchLRCLib(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  urls: string[],
): Promise<LyricsResponse> {
  if (!Array.isArray(urls) || urls.length < 1 || urls.length > 3) {
    throw new Error('Invalid LRCLib queries');
  }
  let byId = false;
  for (const url of urls) {
    const target = new URL(validateLyricsRequest(url).url);
    byId = urls.length === 1 && /^\/api\/get\/[1-9]\d*$/.test(target.pathname)
      && !target.search && !target.hash;
    if (target.hostname !== 'lrclib.net' || (!byId && target.pathname !== '/api/search')) {
      throw new Error('Disallowed LRCLib query');
    }
  }
  const budget = { waited: 0 };
  let result: LyricsResponse = { status: 200, ok: true, body: '[]' };
  for (const url of urls) {
    result = await fetchResults(fetcher, url, budget, byId);
    if (byId) break;
    const data: unknown = JSON.parse(result.body);
    if (Array.isArray(data) && data.length > 0) break;
  }
  return result;
}
