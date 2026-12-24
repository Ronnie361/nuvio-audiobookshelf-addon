import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { encodeAbsFilter } from '../absClient.js';
import { createApp } from '../app.js';
import { encodeConfig } from '../config.js';
import type { AbsLibraryItem } from '../types.js';

const sampleBook1: AbsLibraryItem = {
  id: 'li_dune',
  libraryId: 'lib_books',
  mediaType: 'book',
  media: {
    duration: 75600,
    metadata: {
      title: 'Dune',
      subtitle: 'Book One',
      authors: [{ id: 'auth_herbert', name: 'Frank Herbert' }],
      narrators: ['Scott Brick', 'Orlagh Cassidy'],
      series: [{ id: 'ser_dune', name: 'Dune Chronicles', sequence: '1' }],
      genres: ['Sci-Fi', 'Classic'],
      publishedYear: '1965',
      language: 'English',
      description: '<p>Set on the desert planet <b>Arrakis</b>.</p>',
    },
    chapters: [
      { id: 0, start: 0, end: 1800, title: 'Chapter 1' },
      { id: 1, start: 1800, end: 3600, title: 'Chapter 2' },
    ],
    audioFiles: [
      {
        index: 2,
        ino: '2000000000000002',
        duration: 37800,
        bitRate: 128000,
        codec: 'aac',
        metadata: { filename: 'Dune - Part 2.m4b', size: 604800000 },
      },
      {
        index: 1,
        ino: '2000000000000001',
        duration: 37800,
        bitRate: 128000,
        codec: 'aac',
        metadata: { filename: 'Dune - Part 1.m4b', size: 604800000 },
      },
    ],
  },
  userMediaProgress: {
    libraryItemId: 'li_dune',
    duration: 75600,
    currentTime: 18900,
    progress: 0.25,
    isFinished: false,
  },
};

const sampleBook2: AbsLibraryItem = {
  id: 'li_hobbit',
  libraryId: 'lib_books',
  mediaType: 'book',
  media: {
    duration: 39600,
    metadata: {
      title: 'The Hobbit',
      authorName: 'J.R.R. Tolkien',
      genres: ['Fantasy'],
      publishedYear: '1937',
      descriptionPlain: 'In a hole in the ground there lived a hobbit.',
    },
    audioFiles: [
      {
        index: 1,
        ino: '3000000000000001',
        duration: 39600,
        bitRate: 64000,
        codec: 'mp3',
        metadata: { filename: 'The Hobbit.mp3', size: 316800000 },
      },
    ],
  },
};

function createMockFetch() {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    const pathname = url.pathname;

    if (pathname === '/login') {
      return new Response(
        JSON.stringify({
          user: {
            id: 'u_1',
            username: 'reader',
            accessToken: 'session-jwt-token',
            refreshToken: 'session-refresh-token',
          },
          serverSettings: { version: '2.26.0' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/authorize') {
      return new Response(
        JSON.stringify({
          user: { id: 'u_1', username: 'reader' },
          serverSettings: { version: '2.20.0' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries') {
      return new Response(
        JSON.stringify({
          libraries: [
            { id: 'lib_books', name: 'Audiobooks', mediaType: 'book' },
            { id: 'lib_pods', name: 'Podcasts', mediaType: 'podcast' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_books/filterdata') {
      return new Response(
        JSON.stringify({
          genres: ['Sci-Fi', 'Fantasy', 'Classic'],
          authors: [
            { id: 'auth_herbert', name: 'Frank Herbert' },
            { id: 'auth_tolkien', name: 'J.R.R. Tolkien' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/me/items-in-progress') {
      return new Response(
        JSON.stringify({
          libraryItems: [sampleBook1],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_books/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const matched = [sampleBook1, sampleBook2].filter((b) =>
        `${b.media.metadata.title} ${b.media.metadata.authorName ?? ''} ${(b.media.metadata.authors ?? []).map((a) => a.name).join(' ')}`
          .toLowerCase()
          .includes(q),
      );
      return new Response(
        JSON.stringify({
          book: matched.map((libraryItem) => ({ libraryItem })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_books/items') {
      const filter = url.searchParams.get('filter');
      let results = [sampleBook1, sampleBook2];
      if (filter === encodeAbsFilter('genres', 'Sci-Fi') || filter === encodeAbsFilter('authors', 'auth_herbert')) {
        results = [sampleBook1];
      } else if (filter === encodeAbsFilter('genres', 'Fantasy')) {
        results = [sampleBook2];
      }
      return new Response(
        JSON.stringify({
          results,
          total: results.length,
          limit: 50,
          page: Number(url.searchParams.get('page') ?? 0),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/items/li_dune') {
      return new Response(JSON.stringify(sampleBook1), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (pathname === '/api/me/progress/li_dune') {
      return new Response(JSON.stringify(sampleBook1.userMediaProgress), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Not Found', { status: 404 });
  });
}

describe('Nuvio Audiobookshelf Addon HTTP API', () => {
  it('returns configurationRequired manifest when no .env defaults exist', async () => {
    const app = createApp({ defaultConfig: null, fetchImpl: createMockFetch() });
    const res = await request(app).get('/manifest.json');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.body.behaviorHints).toEqual({
      configurable: true,
      configurationRequired: true,
    });
    expect(res.body.catalogs).toEqual([]);
  });

  it('serves dynamic manifest with Continue Listening + book libraries + genres & authors', async () => {
    const mockFetch = createMockFetch();
    const app = createApp({ defaultConfig: null, fetchImpl: mockFetch });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'my-secret' });

    const res = await request(app).get(`/${token}/manifest.json`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('org.nuvio.audiobookshelf');
    expect(res.body.types).toEqual(['audiobook']);
    expect(res.body.behaviorHints).toEqual({
      configurable: true,
      configurationRequired: false,
    });
    expect(res.body.catalogs).toHaveLength(2);
    expect(res.body.catalogs[0]).toMatchObject({
      id: 'abs-continue-listening',
      type: 'audiobook',
      name: 'Continue Listening',
    });
    expect(res.body.catalogs[1]).toMatchObject({
      id: 'abs-lib-lib_books',
      type: 'audiobook',
      name: 'Audiobooks',
    });

    const genreExtra = res.body.catalogs[1].extra.find((e: { name: string }) => e.name === 'genre');
    expect(genreExtra.options).toEqual([
      'Classic',
      'Fantasy',
      'Sci-Fi',
      'Author: Frank Herbert',
      'Author: J.R.R. Tolkien',
    ]);
  });

  it('serves Continue Listening, library listing, search (including dots), genre filter, and author filter', async () => {
    const mockFetch = createMockFetch();
    const app = createApp({ defaultConfig: null, fetchImpl: mockFetch });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'my-secret' });

    // Continue Listening
    const contRes = await request(app).get(`/${token}/catalog/audiobook/abs-continue-listening.json`);
    expect(contRes.status).toBe(200);
    expect(contRes.body.metas).toHaveLength(1);
    expect(contRes.body.metas[0]).toMatchObject({
      id: 'abs:li_dune',
      type: 'audiobook',
      name: 'Dune',
      posterShape: 'square',
      runtime: '21h',
    });
    expect(contRes.body.metas[0].description).toContain('Progress: 25%');

    // Full library
    const listRes = await request(app).get(`/${token}/catalog/audiobook/abs-lib-lib_books.json`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.metas).toHaveLength(2);

    // Search with dots in query (verifies Express 5 route parsing)
    const searchRes = await request(app).get(
      `/${token}/catalog/audiobook/abs-lib-lib_books/search=${encodeURIComponent('J.R.R. Tolkien')}.json`,
    );
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.metas.map((m: { id: string }) => m.id)).toEqual(['abs:li_hobbit']);

    // Genre filter
    const genreRes = await request(app).get(`/${token}/catalog/audiobook/abs-lib-lib_books/genre=Sci-Fi.json`);
    expect(genreRes.status).toBe(200);
    expect(genreRes.body.metas.map((m: { id: string }) => m.id)).toEqual(['abs:li_dune']);

    // Author filter
    const authorRes = await request(app).get(
      `/${token}/catalog/audiobook/abs-lib-lib_books/genre=${encodeURIComponent('Author: Frank Herbert')}.json`,
    );
    expect(authorRes.status).toBe(200);
    expect(authorRes.body.metas.map((m: { id: string }) => m.id)).toEqual(['abs:li_dune']);
  });

  it('serves rich audiobook meta details including progress, chapters, and links', async () => {
    const app = createApp({ defaultConfig: null, fetchImpl: createMockFetch() });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'my-secret' });

    const res = await request(app).get(`/${token}/meta/audiobook/${encodeURIComponent('abs:li_dune')}.json`);
    expect(res.status).toBe(200);
    expect(res.body.meta).toMatchObject({
      id: 'abs:li_dune',
      type: 'audiobook',
      name: 'Dune: Book One',
      posterShape: 'square',
      releaseInfo: '1965',
      runtime: '21h',
      writer: ['Frank Herbert'],
      cast: ['Scott Brick', 'Orlagh Cassidy'],
      language: 'English',
    });
    expect(res.body.meta.description).toContain('Set on the desert planet Arrakis.');
    expect(res.body.meta.description).toContain('Chapters (2):');
    expect(res.body.meta.description).toContain('Progress: 25%');
    expect(res.body.meta.links.length).toBeGreaterThanOrEqual(3);
  });

  it('serves ordered direct audio streams with proxyHeaders in header mode and ?token= in query mode', async () => {
    const app = createApp({ defaultConfig: null, fetchImpl: createMockFetch() });

    const headerToken = encodeConfig({
      absUrl: 'https://abs.example.com',
      apiKey: 'my-secret',
      streamAuthMode: 'header',
    });
    const headerRes = await request(app).get(`/${headerToken}/stream/audiobook/${encodeURIComponent('abs:li_dune')}.json`);

    expect(headerRes.status).toBe(200);
    expect(headerRes.body.streams).toHaveLength(2);
    // Audio files were out-of-order in mock response; verify index ascending sort
    expect(headerRes.body.streams[0]).toMatchObject({
      name: 'ABS • Track 1/2',
      url: 'https://abs.example.com/api/items/li_dune/file/2000000000000001',
      behaviorHints: {
        notWebReady: true,
        filename: 'Dune - Part 1.m4b',
        proxyHeaders: {
          request: {
            Authorization: 'Bearer my-secret',
          },
        },
      },
    });
    expect(headerRes.body.streams[1].name).toBe('ABS • Track 2/2');

    const queryToken = encodeConfig({
      absUrl: 'https://abs.example.com',
      apiKey: 'my-secret',
      streamAuthMode: 'query',
    });
    const queryRes = await request(app).get(`/${queryToken}/stream/audiobook/${encodeURIComponent('abs:li_dune')}.json`);
    expect(queryRes.status).toBe(200);
    expect(queryRes.body.streams[0].url).toBe(
      'https://abs.example.com/api/items/li_dune/file/2000000000000001?token=my-secret',
    );
    expect(queryRes.body.streams[0].behaviorHints.proxyHeaders).toBeUndefined();
  });

  it('supports .env default configuration directly on /manifest.json and /api/test-connection', async () => {
    const app = createApp({
      defaultConfig: {
        absUrl: 'https://abs.example.com',
        apiKey: 'env-secret',
        libraryIds: [],
        includeContinueListening: true,
        streamAuthMode: 'header',
      },
      fetchImpl: createMockFetch(),
    });

    const manifestRes = await request(app).get('/manifest.json');
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.body.behaviorHints.configurationRequired).toBe(false);
    expect(manifestRes.body.catalogs).toHaveLength(2);

    const testRes = await request(app)
      .post('/api/test-connection')
      .send({ absUrl: 'https://abs.example.com', apiKey: 'env-secret' });
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({
      ok: true,
      username: 'reader',
      serverVersion: '2.20.0',
      libraries: [{ id: 'lib_books', name: 'Audiobooks', mediaType: 'book' }],
    });

    const configPage = await request(app).get('/configure');
    expect(configPage.status).toBe(200);
    expect(configPage.text).toContain('Audiobookshelf for Nuvio');
  });

  it('supports username + password authentication without an API key across test-connection, manifest, and stream', async () => {
    const app = createApp({ defaultConfig: null, fetchImpl: createMockFetch() });

    const testRes = await request(app)
      .post('/api/test-connection')
      .send({ absUrl: 'https://abs.example.com', username: 'reader', password: 'my-password' });
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({
      ok: true,
      username: 'reader',
      serverVersion: '2.26.0',
      libraries: [{ id: 'lib_books', name: 'Audiobooks', mediaType: 'book' }],
    });

    const encodeRes = await request(app)
      .post('/api/encode-config')
      .send({ absUrl: 'https://abs.example.com', username: 'reader', password: 'my-password' });
    expect(encodeRes.status).toBe(200);
    const token = encodeRes.body.token as string;

    const manifestRes = await request(app).get(`/${token}/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.body.catalogs).toHaveLength(2);

    const streamRes = await request(app).get(`/${token}/stream/audiobook/${encodeURIComponent('abs:li_dune')}.json`);
    expect(streamRes.status).toBe(200);
    expect(streamRes.body.streams[0].behaviorHints.proxyHeaders.request.Authorization).toBe(
      'Bearer session-jwt-token',
    );
  });
});
