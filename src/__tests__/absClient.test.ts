import { describe, expect, it, vi } from 'vitest';
import { AbsApiError, AudiobookshelfClient, encodeAbsFilter, TtlCache } from '../absClient.js';
import type { ResolvedAddonConfig } from '../types.js';

const baseConfig: ResolvedAddonConfig = {
  absUrl: 'https://abs.example.com',
  apiKey: 'test-token-123',
  libraryIds: [],
  includeContinueListening: true,
  streamAuthMode: 'header',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AudiobookshelfClient', () => {
  it('encodes Audiobookshelf filter values using base64 + URI component encoding', () => {
    const encoded = encodeAbsFilter('genres', 'Sci-Fi & Fantasy');
    expect(encoded).toBe(`genres.${encodeURIComponent(Buffer.from('Sci-Fi & Fantasy').toString('base64'))}`);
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
      'https://abs.example.com/api/libraries',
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
    expect(headerClient.buildAudioFileUrl('li_1', '9876543210123456')).toBe(
      'https://abs.example.com/api/items/li_1/file/9876543210123456',
    );

    const queryClient = new AudiobookshelfClient({ ...baseConfig, streamAuthMode: 'query' });
    expect(queryClient.buildAudioFileUrl('li_1', '9876543210123456')).toBe(
      'https://abs.example.com/api/items/li_1/file/9876543210123456?token=test-token-123',
    );
  });
});
