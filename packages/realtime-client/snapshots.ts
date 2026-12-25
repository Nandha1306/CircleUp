/** Bounded in-memory validators. An account/token change invalidates every cached representation. */
export class ConditionalSnapshots {
  private readonly entries = new Map<string, { etag: string; body: unknown }>();
  private credential?: string;
  private epoch = 0;

  /** Forget everything cached, and mark requests already in flight as obsolete. */
  clear(): void {
    this.entries.clear();
    this.epoch++;
  }

  /** Fetch JSON, reusing the cached copy when the server answers 304 Not Modified. */
  async json<T>(
    url: string,
    init: RequestInit,
    transport: typeof fetch = fetch
  ): Promise<T> {
    const headers = new Headers(init.headers);
    const credential = headers.get('authorization') ?? '';

    if (credential !== this.credential) {
      this.clear();
      this.credential = credential;
    }

    const epoch = this.epoch;
    const cached = this.entries.get(url);

    if (cached) headers.set('If-None-Match', cached.etag);
    const response = await transport(url, { ...init, headers });

    if (init.signal?.aborted || epoch !== this.epoch) {
      throw new Error('Obsolete snapshot');
    }

    if (response.status === 304 && cached) return cached.body as T;

    if (!response.ok) {
      this.entries.delete(url);
      throw Object.assign(new Error('Snapshot unavailable'), { status: response.status });
    }

    const body: T = await response.json();

    if (init.signal?.aborted || epoch !== this.epoch) {
      throw new Error('Obsolete snapshot');
    }

    const etag = response.headers.get('etag');

    if (etag) {
      if (this.entries.size >= 64) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(url, { etag, body });
    } else {
      this.entries.delete(url);
    }

    return body;
  }
}
