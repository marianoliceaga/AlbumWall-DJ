/** The subset of `fetch` the clients use, so tests can serve recorded responses. */
export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface HttpClientOptions {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Minimum gap between requests to the same client. */
  minIntervalMs?: number;
  maxRetries?: number;
  timeoutMs?: number;
  userAgent?: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(status === 0 ? `Network error for ${url}` : `HTTP ${status} for ${url}`, options);
  }
}

const RETRYABLE = (status: number) => status === 429 || status >= 500;

/**
 * Sequential JSON client: spaces requests out, retries 429 and 5xx (honouring Retry-After) and
 * network failures with exponential backoff.
 */
export class HttpClient {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  private nextAt = 0;

  constructor(options: HttpClientOptions = {}) {
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.minIntervalMs = options.minIntervalMs ?? 150;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.headers = {
      'user-agent':
        options.userAgent ?? 'AlbumWall-DJ/0.1 (+https://github.com/marianoliceaga/batidj)',
    };
  }

  private async throttle(): Promise<void> {
    const wait = this.nextAt - this.now();
    if (wait > 0) await this.sleep(wait);
    this.nextAt = this.now() + this.minIntervalMs;
  }

  private backoffMs(attempt: number): number {
    return 500 * 2 ** attempt;
  }

  async getJson<T>(url: string): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await this.fetchImpl(url, {
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: this.headers,
        });
      } catch (error) {
        if (attempt < this.maxRetries) {
          await this.sleep(this.backoffMs(attempt));
          continue;
        }
        throw new HttpError(0, url, { cause: error });
      }
      if (res.ok) return (await res.json()) as T;
      if (RETRYABLE(res.status) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await this.sleep(retryAfter > 0 ? retryAfter * 1000 : this.backoffMs(attempt));
        continue;
      }
      throw new HttpError(res.status, url);
    }
  }
}
