import { describe, expect, it, vi } from 'vitest';
import { AbsApiError, AudiobookshelfClient, encodeAbsFilter, TtlCache } from '../absClient.js';
import type { ResolvedAddonConfig } from '../types.js';

const baseConfig: ResolvedAddonConfig = {
  absUrl: 'https://abs.example.com',
  apiKey: 'test-token-123',
  libraryIds: [],
  includeContinueListening: true,
  includeEbooks: true,
  streamAuthMode: 'header',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AudiobookshelfClient', () => {
  it('encodes Audiobookshelf filter values using base64 (URI-encoded once by URLSearchParams)', () => {
    const encoded = encodeAbsFilter('genres', 'Sci-Fi & Fantasy');
    expect(encoded).toBe(`genres.${Buffer.from('Sci-Fi & Fantasy').toString('base64')}`);
  });

  it('filters libraries to mediaType === "book" and respects configured libraryIds', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        libraries: [
          { id: 'lib_books_1', name: 'Audiobooks', mediaType: 'book' },
          { id: 'lib_podcasts', name: 'Podcasts', mediaType: 'podcast' },
          { id: 'lib_books_2', name: 'Non-Fiction', mediaType: 'book' },
        ],
      }),
    );

    const client = new AudiobookshelfClient(
      { ...baseConfig, libraryIds: ['lib_books_2'] },
      { fetchImpl: fetchMock, cache: new TtlCache(0) },
    );

    const libs = await client.getBookLibraries();
    expect(libs).toEqual([{ id: 'lib_books_2', name: 'Non-Fiction', mediaType: 'book' }]);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://abs.example.com/api/libraries?include=stats',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer test-token-123' }),
      }),
    );
  });

  it('returns null from getItemProgress on 404 and throws AbsApiError on 401', async () => {
    const fetch404 = vi.fn<typeof fetch>().mockResolvedValue(new Response('Not found', { status: 404 }));
    const client404 = new AudiobookshelfClient(baseConfig, { fetchImpl: fetch404 });
    expect(await client404.getItemProgress('li_unstarted')).toBeNull();

    const fetch401 = vi.fn<typeof fetch>().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    const client401 = new AudiobookshelfClient(baseConfig, { fetchImpl: fetch401 });
    await expect(client401.getItemProgress('li_unstarted')).rejects.toThrow(AbsApiError);
  });

  it('builds direct audio URLs according to streamAuthMode', () => {
    const headerClient = new AudiobookshelfClient({ ...baseConfig, streamAuthMode: 'header' });
    expect(headerClient.buildAudioFileUrl('li_1', '9876543210123456', 'test-token-123')).toBe(
      'https://abs.example.com/api/items/li_1/file/9876543210123456',
    );

    const queryClient = new AudiobookshelfClient({ ...baseConfig, streamAuthMode: 'query' });
    expect(queryClient.buildAudioFileUrl('li_1', '9876543210123456', 'test-token-123')).toBe(
      'https://abs.example.com/api/items/li_1/file/9876543210123456?token=test-token-123',
    );
  });

  it('logs in with username/password and refreshes expired access tokens via /auth/refresh', async () => {
    let librariesAttempts = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url.pathname === '/login') {
        expect(headers['x-return-tokens']).toBe('true');
        return jsonResponse({
          user: {
            id: 'u_1',
            username: 'alice',
            accessToken: 'access-v1',
            refreshToken: 'refresh-v1',
          },
        });
      }

      if (url.pathname === '/auth/refresh') {
        expect(headers['x-refresh-token']).toBe('refresh-v1');
        return jsonResponse({
          user: {
            id: 'u_1',
            username: 'alice',
            accessToken: 'access-v2',
            refreshToken: 'refresh-v2',
          },
        });
      }

      if (url.pathname === '/api/libraries') {
        librariesAttempts++;
        if (headers.Authorization === 'Bearer access-v1') {
          return new Response('Token expired', { status: 401 });
        }
        expect(headers.Authorization).toBe('Bearer access-v2');
        return jsonResponse({
          libraries: [{ id: 'lib_1', name: 'My Books', mediaType: 'book' }],
        });
      }

      return new Response('Not Found', { status: 404 });
    });

    const client = new AudiobookshelfClient(
      {
        absUrl: 'https://abs.example.com',
        username: 'alice',
        password: 'pw',
        libraryIds: [],
        includeContinueListening: true,
        includeEbooks: true,
        streamAuthMode: 'header',
      },
      { fetchImpl: fetchMock, cache: new TtlCache(0) },
    );

    const libs = await client.getBookLibraries();
    expect(libs).toHaveLength(1);
    expect(librariesAttempts).toBe(2);
    expect(await client.getAccessToken()).toBe('access-v2');
    expect(client.buildWebItemUrl('li_ebook')).toBe('https://abs.example.com/item/li_ebook');
    expect(client.buildEbookFileUrl('li_ebook', 'access-v2', '42')).toBe(
      'https://abs.example.com/api/items/li_ebook/ebook/42?token=access-v2',
    );
  });
});
