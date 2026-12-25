import crypto from 'node:crypto';
import type {
  AbsAuthorizeResponse,
  AbsLibrary,
  AbsLibraryFilterData,
  AbsLibraryItem,
  AbsLibraryItemsResponse,
  AbsLoginResponse,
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

export interface StoredTokenSession {
  accessToken: string;
  refreshToken?: string | null;
}

/**
 * In-memory token store with single-flight deduplication so concurrent requests
 * never spam Audiobookshelf's /login or /auth/refresh rate limits.
 */
export class AbsTokenStore {
  private readonly sessions = new Map<string, StoredTokenSession>();
  private readonly inFlight = new Map<string, Promise<StoredTokenSession>>();

  get(key: string): StoredTokenSession | undefined {
    return this.sessions.get(key);
  }

  set(key: string, session: StoredTokenSession): void {
    this.sessions.set(key, session);
  }

  delete(key: string): void {
    this.sessions.delete(key);
  }

  async runSingleFlight(key: string, fn: () => Promise<StoredTokenSession>): Promise<StoredTokenSession> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }
    const promise = fn()
      .then((session) => {
        this.sessions.set(key, session);
        return session;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.sessions.clear();
    this.inFlight.clear();
  }
}

export interface AbsClientOptions {
  fetchImpl?: typeof fetch;
  cache?: TtlCache;
  tokenStore?: AbsTokenStore;
  timeoutMs?: number;
}

/**
 * Encodes a filter value for Audiobookshelf's `filter` query parameter (`${group}.${base64}`).
 * Note: URLSearchParams handles URI-encoding of `+`, `/`, and `=` once on the wire.
 */
export function encodeAbsFilter(
  group: 'genres' | 'authors' | 'series' | 'progress' | 'ebooks' | 'tracks',
  value: string,
): string {
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  return `${group}.${b64}`;
}

export interface LibraryContentSummary {
  totalItems: number;
  hasAudio: boolean;
  hasEbooks: boolean;
  sampleEbookFormat?: string;
}

function hashSecret(input: string): string {
  return crypto.createHash('sha256').update(input).digest('base64url').slice(0, 16);
}

export class AudiobookshelfClient {
  private readonly config: ResolvedAddonConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly cache: TtlCache;
  private readonly tokenStore: AbsTokenStore;
  private readonly timeoutMs: number;

  constructor(config: ResolvedAddonConfig, options: AbsClientOptions = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cache = options.cache ?? new TtlCache(60);
    this.tokenStore = options.tokenStore ?? new AbsTokenStore();
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private get sessionKey(): string {
    const identity = this.config.apiKey
      ? `key:${hashSecret(this.config.apiKey)}`
      : `user:${this.config.username ?? ''}:${hashSecret(this.config.password ?? '')}`;
    return `${this.config.absUrl}|${identity}`;
  }

  private cacheKey(path: string): string {
    return `${this.sessionKey}|${path}`;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AbsApiError(`Audiobookshelf request timed out after ${this.timeoutMs}ms`, 504);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new AbsApiError(`Failed to reach Audiobookshelf server: ${message}`, 502);
    } finally {
      clearTimeout(timer);
    }
  }

  private async performLogin(): Promise<{ session: StoredTokenSession; payload: AbsLoginResponse }> {
    const response = await this.fetchWithTimeout(`${this.config.absUrl}/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-return-tokens': 'true',
      },
      body: JSON.stringify({
        username: this.config.username,
        password: this.config.password,
      }),
    });

    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const detail = bodyText.trim().slice(0, 200);
      const message =
        response.status === 401
          ? 'Invalid Audiobookshelf username or password.'
          : `Audiobookshelf login failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`;
      throw new AbsApiError(message, response.status);
    }

    const payload = (await response.json()) as AbsLoginResponse;
    const accessToken = payload.user?.accessToken || payload.user?.token;
    if (!accessToken) {
      throw new AbsApiError('Audiobookshelf login succeeded but did not return an access token.', 502);
    }

    const session: StoredTokenSession = {
      accessToken,
      refreshToken: payload.user?.refreshToken ?? null,
    };
    return { session, payload };
  }

  private async performRefresh(refreshToken: string): Promise<StoredTokenSession | null> {
    const response = await this.fetchWithTimeout(`${this.config.absUrl}/auth/refresh`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'x-refresh-token': refreshToken,
      },
    });

    if (!response.ok) {
      return null;
    }

    const payload = (await response.json()) as AbsLoginResponse;
    const accessToken = payload.user?.accessToken || payload.user?.token;
    if (!accessToken) {
      return null;
    }

    return {
      accessToken,
      refreshToken: payload.user?.refreshToken ?? refreshToken,
    };
  }

  /**
   * Resolves a valid Bearer access token (either static API key or cached/refreshed login token).
   */
  async getAccessToken(forceRefresh = false): Promise<string> {
    if (this.config.apiKey) {
      return this.config.apiKey;
    }

    const existing = this.tokenStore.get(this.sessionKey);
    if (existing && !forceRefresh) {
      return existing.accessToken;
    }

    const session = await this.tokenStore.runSingleFlight(this.sessionKey, async () => {
      if (forceRefresh && existing?.refreshToken) {
        const refreshed = await this.performRefresh(existing.refreshToken);
        if (refreshed) {
          return refreshed;
        }
      }
      const { session: loggedIn } = await this.performLogin();
      return loggedIn;
    });

    return session.accessToken;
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

    const sendOnce = async (token: string) =>
      this.fetchWithTimeout(`${this.config.absUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      });

    let token = await this.getAccessToken(false);
    let response = await sendOnce(token);

    // For username/password sessions, retry once after refreshing/re-logging in on 401
    if (response.status === 401 && !this.config.apiKey) {
      token = await this.getAccessToken(true);
      response = await sendOnce(token);
    }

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
  }

  /**
   * Verifies credentials against Audiobookshelf:
   * - API key mode: POST /api/authorize
   * - Username/password mode: POST /login (and caches the resulting session tokens)
   */
  async authorize(): Promise<AbsAuthorizeResponse> {
    if (!this.config.apiKey) {
      const { session, payload } = await this.performLogin();
      this.tokenStore.set(this.sessionKey, session);
      return payload;
    }
    return this.request<AbsAuthorizeResponse>('/api/authorize', { method: 'POST' });
  }

  /**
   * Lists all book libraries accessible to the configured user (including native ABS audio stats),
   * filtered by config.libraryIds if set.
   */
  async getBookLibraries(): Promise<AbsLibrary[]> {
    const data = await this.request<{ libraries?: AbsLibrary[] }>('/api/libraries?include=stats', {
      cacheable: true,
    });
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
   * Determines whether a book library contains audiobooks, ebooks/comics/manga, or both.
   * Uses Audiobookshelf's native library stats (`?include=stats` / `/api/libraries/:id/stats`)
   * plus direct inspection of returned items so filter quirks can never misclassify an audiobook library.
   */
  async getLibraryContentSummary(library: AbsLibrary): Promise<LibraryContentSummary> {
    const libraryId = library.id;
    const cachePath = `/__summary__/${encodeURIComponent(libraryId)}`;
    const cKey = this.cacheKey(cachePath);
    const cached = this.cache.get<LibraryContentSummary>(cKey);
    if (cached) {
      return cached;
    }

    let stats = library.stats;
    if (!stats) {
      stats = await this.request<{
        totalItems?: number;
        numAudioFiles?: number;
        numAudioTracks?: number;
        totalDuration?: number;
        totalSize?: number;
      }>(`/api/libraries/${encodeURIComponent(libraryId)}/stats`, { cacheable: true }).catch(() => undefined);
    }

    const [sampleRes, ebookRes] = await Promise.all([
      this.getLibraryItems(libraryId, { limit: 10, page: 0 }).catch(() => ({
        results: [] as AbsLibraryItem[],
        total: 0,
        limit: 10,
        page: 0,
      })),
      this.getLibraryItems(libraryId, {
        limit: 5,
        page: 0,
        filter: encodeAbsFilter('ebooks', 'ebook'),
      }).catch(() => ({
        results: [] as AbsLibraryItem[],
        total: 0,
        limit: 5,
        page: 0,
      })),
    ]);

    const sampleItems = sampleRes.results ?? [];
    const totalItems = stats?.totalItems ?? sampleRes.total ?? sampleItems.length;

    const statsAudioFiles = stats?.numAudioFiles ?? stats?.numAudioTracks ?? 0;
    const statsDuration = stats?.totalDuration ?? 0;
    const sampleHasAudio = sampleItems.some(
      (item) =>
        (item.media?.numAudioFiles ?? 0) > 0 ||
        (item.media?.numTracks ?? 0) > 0 ||
        (item.media?.audioFiles?.length ?? 0) > 0 ||
        (item.media?.duration ?? 0) > 0,
    );
    const hasAudio = statsAudioFiles > 0 || statsDuration > 0 || sampleHasAudio;

    // Only treat a library as having ebooks if at least one returned item actually has an ebookFile/ebookFormat
    const ebookItems = [...(ebookRes.results ?? []), ...sampleItems].filter((item) =>
      Boolean(item.media?.ebookFile || item.media?.ebookFormat),
    );
    const hasEbooks = ebookItems.length > 0;
    const sampleEbook = ebookItems[0];
    const sampleEbookFormat =
      (sampleEbook?.media?.ebookFormat || sampleEbook?.media?.ebookFile?.ebookFormat || '')
        .trim()
        .toLowerCase() || undefined;

    const summary: LibraryContentSummary = {
      totalItems,
      hasAudio,
      hasEbooks,
      sampleEbookFormat,
    };
    this.cache.set(cKey, summary);
    return summary;
  }

  /**
   * Builds a cover image URL for an audiobook, ebook, comic, or manga item.
   */
  buildCoverUrl(itemId: string, width = 600): string {
    return `${this.config.absUrl}/api/items/${encodeURIComponent(itemId)}/cover?width=${width}`;
  }

  /**
   * Builds the Audiobookshelf web UI item URL (hosts the built-in EPUB/PDF/CBZ/CBR reader).
   */
  buildWebItemUrl(itemId: string): string {
    return `${this.config.absUrl}/item/${encodeURIComponent(itemId)}`;
  }

  /**
   * Builds a direct audio file stream URL for an audio file inode.
   */
  buildAudioFileUrl(itemId: string, fileIno: string, accessToken: string): string {
    const base = `${this.config.absUrl}/api/items/${encodeURIComponent(itemId)}/file/${encodeURIComponent(fileIno)}`;
    if (this.config.streamAuthMode === 'query') {
      return `${base}?token=${encodeURIComponent(accessToken)}`;
    }
    return base;
  }

  /**
   * Returns true if the configured server URL points at an `/abs` compatibility subpath
   * (e.g. https://books.example.com/abs), which typically exposes the ABS API without a web UI at /abs/item/:id.
   */
  hasAbsApiSubpath(): boolean {
    try {
      const pathname = new URL(this.config.absUrl).pathname.replace(/\/+$/, '').toLowerCase();
      return pathname === '/abs' || pathname.endsWith('/abs');
    } catch {
      return false;
    }
  }

  /**
   * Downloads the raw ebook/comic/manga file bytes using Bearer auth (with automatic 401 refresh).
   * Tries `/api/items/:id/ebook`, falling back to `/api/items/:id/ebook/:ino` and `/api/items/:id/file/:ino` on 404.
   */
  async fetchEbookFile(
    itemId: string,
    fileIno?: string,
  ): Promise<{ buffer: Buffer; contentType: string; filename?: string }> {
    const encodedId = encodeURIComponent(itemId);
    const candidatePaths = [`/api/items/${encodedId}/ebook`];
    if (fileIno) {
      const encodedIno = encodeURIComponent(fileIno);
      candidatePaths.push(`/api/items/${encodedId}/ebook/${encodedIno}`);
      candidatePaths.push(`/api/items/${encodedId}/file/${encodedIno}`);
    }

    const requestPath = async (path: string): Promise<Response> => {
      let token = await this.getAccessToken(false);
      let res = await this.fetchWithTimeout(`${this.config.absUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && !this.config.apiKey) {
        token = await this.getAccessToken(true);
        res = await this.fetchWithTimeout(`${this.config.absUrl}${path}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
        });
      }
      return res;
    };

    let lastStatus = 404;
    let lastStatusText = 'Not Found';

    for (const path of candidatePaths) {
      const res = await requestPath(path);
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        const contentType = res.headers.get('content-type') || 'application/octet-stream';
        const disposition = res.headers.get('content-disposition') || '';
        const filenameMatch =
          disposition.match(/filename\*=UTF-8''([^;]+)/i) || disposition.match(/filename="?([^";]+)"?/i);
        const filename = filenameMatch ? decodeURIComponent(filenameMatch[1].trim()) : undefined;
        return {
          buffer: Buffer.from(arrayBuf),
          contentType,
          filename,
        };
      }
      lastStatus = res.status;
      lastStatusText = res.statusText;
      if (res.status !== 404) {
        break;
      }
    }

    throw new AbsApiError(`Failed to fetch ebook file (${lastStatus} ${lastStatusText})`, lastStatus);
  }

  /**
   * Builds a direct ebook/comic/manga file URL for external reader apps or download.
   */
  buildEbookFileUrl(itemId: string, accessToken: string, fileIno?: string): string {
    const path = fileIno
      ? `/api/items/${encodeURIComponent(itemId)}/ebook/${encodeURIComponent(fileIno)}`
      : `/api/items/${encodeURIComponent(itemId)}/ebook`;
    return `${this.config.absUrl}${path}?token=${encodeURIComponent(accessToken)}`;
  }
}
