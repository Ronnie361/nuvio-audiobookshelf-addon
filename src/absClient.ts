import type {
  AbsAuthorizeResponse,
  AbsLibrary,
  AbsLibraryFilterData,
  AbsLibraryItem,
  AbsLibraryItemsResponse,
  AbsMediaProgress,
  AbsSearchResponse,
  ResolvedAddonConfig,
} from './types.js';

export class AbsApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'AbsApiError';
    this.status = status;
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly defaultTtlMs: number;

  constructor(defaultTtlSeconds = 60) {
    this.defaultTtlMs = Math.max(0, defaultTtlSeconds) * 1000;
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    if (ttlMs <= 0) return;
    if (this.store.size > 500) {
      const now = Date.now();
      for (const [k, v] of this.store.entries()) {
        if (now > v.expiresAt) {
          this.store.delete(k);
        }
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  clear(): void {
    this.store.clear();
  }
}

export interface AbsClientOptions {
  fetchImpl?: typeof fetch;
  cache?: TtlCache;
  timeoutMs?: number;
}

/**
 * Encodes a filter value the way Audiobookshelf's libraryFilters.decode() expects:
 * `${group}.${encodeURIComponent(base64(value))}`
 */
export function encodeAbsFilter(group: 'genres' | 'authors' | 'series' | 'progress', value: string): string {
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  return `${group}.${encodeURIComponent(b64)}`;
}

export class AudiobookshelfClient {
  private readonly config: ResolvedAddonConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: TtlCache;
  private readonly timeoutMs: number;

  constructor(config: ResolvedAddonConfig, options: AbsClientOptions = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cache = options.cache ?? new TtlCache(60);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private cacheKey(path: string): string {
    // Key by server URL + first/last chars of token hash to avoid cross-user leaks while keeping keys compact
    const keyFingerprint = Buffer.from(this.config.apiKey).toString('base64url').slice(0, 16);
    return `${this.config.absUrl}|${keyFingerprint}|${path}`;
  }

  private async request<T>(
    path: string,
    init: { method?: 'GET' | 'POST'; cacheable?: boolean } = {},
  ): Promise<T> {
    const method = init.method ?? 'GET';
    const cacheable = init.cacheable === true && method === 'GET';
    const cKey = cacheable ? this.cacheKey(path) : '';

    if (cacheable) {
      const cached = this.cache.get<T>(cKey);
      if (cached !== undefined) {
        return cached;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.config.absUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        const detail = bodyText.trim().slice(0, 200);
        throw new AbsApiError(
          `Audiobookshelf request failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`,
          response.status,
        );
      }

      const data = (await response.json()) as T;
      if (cacheable) {
        this.cache.set(cKey, data);
      }
      return data;
    } catch (error) {
      if (error instanceof AbsApiError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AbsApiError(`Audiobookshelf request timed out after ${this.timeoutMs}ms`, 504);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new AbsApiError(`Failed to reach Audiobookshelf server: ${message}`, 502);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Verifies credentials against Audiobookshelf via POST /api/authorize.
   */
  async authorize(): Promise<AbsAuthorizeResponse> {
    return this.request<AbsAuthorizeResponse>('/api/authorize', { method: 'POST' });
  }

  /**
   * Lists all book libraries accessible to the configured user, filtered by config.libraryIds if set.
   */
  async getBookLibraries(): Promise<AbsLibrary[]> {
    const data = await this.request<{ libraries?: AbsLibrary[] }>('/api/libraries', { cacheable: true });
    const allBooks = (data.libraries ?? []).filter((lib) => lib.mediaType === 'book');

    if (this.config.libraryIds.length === 0) {
      return allBooks;
    }

    const allowed = new Set(this.config.libraryIds);
    return allBooks.filter((lib) => allowed.has(lib.id));
  }

  /**
   * Fetches genres, authors, series, narrators, and languages for a book library.
   */
  async getLibraryFilterData(libraryId: string): Promise<AbsLibraryFilterData> {
    const data = await this.request<Partial<AbsLibraryFilterData>>(
      `/api/libraries/${encodeURIComponent(libraryId)}/filterdata`,
      { cacheable: true },
    );
    return {
      authors: Array.isArray(data.authors) ? data.authors : [],
      genres: Array.isArray(data.genres) ? data.genres : [],
      tags: Array.isArray(data.tags) ? data.tags : [],
      series: Array.isArray(data.series) ? data.series : [],
      narrators: Array.isArray(data.narrators) ? data.narrators : [],
      languages: Array.isArray(data.languages) ? data.languages : [],
    };
  }

  /**
   * Lists items in a book library with pagination and optional genre/author filter.
   */
  async getLibraryItems(
    libraryId: string,
    options: {
      limit?: number;
      page?: number;
      sort?: string;
      desc?: boolean;
      filter?: string;
    } = {},
  ): Promise<AbsLibraryItemsResponse> {
    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 50));
    params.set('page', String(options.page ?? 0));
    params.set('sort', options.sort ?? 'media.metadata.title');
    params.set('desc', options.desc ? '1' : '0');
    if (options.filter) {
      params.set('filter', options.filter);
    }

    return this.request<AbsLibraryItemsResponse>(
      `/api/libraries/${encodeURIComponent(libraryId)}/items?${params.toString()}`,
    );
  }

  /**
   * Searches books within a library.
   */
  async searchLibrary(libraryId: string, query: string, limit = 25): Promise<AbsLibraryItem[]> {
    const params = new URLSearchParams({
      q: query,
      limit: String(limit),
    });

    const data = await this.request<AbsSearchResponse>(
      `/api/libraries/${encodeURIComponent(libraryId)}/search?${params.toString()}`,
    );

    const seen = new Set<string>();
    const results: AbsLibraryItem[] = [];

    for (const entry of data.book ?? []) {
      if (entry.libraryItem && !seen.has(entry.libraryItem.id)) {
        seen.add(entry.libraryItem.id);
        results.push(entry.libraryItem);
      }
    }

    // Also include books matched via series search if not already listed
    for (const seriesMatch of data.series ?? []) {
      for (const item of seriesMatch.books ?? []) {
        if (item && !seen.has(item.id)) {
          seen.add(item.id);
          results.push(item);
        }
      }
    }

    return results;
  }

  /**
   * Lists the current user's in-progress audiobook items across libraries.
   */
  async getItemsInProgress(limit = 25): Promise<AbsLibraryItem[]> {
    const params = new URLSearchParams({ limit: String(limit) });
    const data = await this.request<{ libraryItems?: AbsLibraryItem[] }>(
      `/api/me/items-in-progress?${params.toString()}`,
    );

    const allowedLibraries = this.config.libraryIds.length > 0 ? new Set(this.config.libraryIds) : null;

    return (data.libraryItems ?? []).filter((item) => {
      if (item.mediaType !== 'book') return false;
      if (allowedLibraries && !allowedLibraries.has(item.libraryId)) return false;
      return true;
    });
  }

  /**
   * Fetches full expanded details for a library item (including audioFiles and chapters).
   */
  async getItem(itemId: string): Promise<AbsLibraryItem> {
    return this.request<AbsLibraryItem>(`/api/items/${encodeURIComponent(itemId)}?expanded=1`);
  }

  /**
   * Fetches user progress for a specific item. Returns null if the user has not started it (404).
   */
  async getItemProgress(itemId: string): Promise<AbsMediaProgress | null> {
    try {
      return await this.request<AbsMediaProgress>(`/api/me/progress/${encodeURIComponent(itemId)}`);
    } catch (error) {
      if (error instanceof AbsApiError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Builds a cover image URL for an audiobook item.
   */
  buildCoverUrl(itemId: string, width = 600): string {
    return `${this.config.absUrl}/api/items/${encodeURIComponent(itemId)}/cover?width=${width}`;
  }

  /**
   * Builds a direct audio file stream URL for an audio file inode.
   */
  buildAudioFileUrl(itemId: string, fileIno: string): string {
    const base = `${this.config.absUrl}/api/items/${encodeURIComponent(itemId)}/file/${encodeURIComponent(fileIno)}`;
    if (this.config.streamAuthMode === 'query') {
      return `${base}?token=${encodeURIComponent(this.config.apiKey)}`;
    }
    return base;
  }
}
