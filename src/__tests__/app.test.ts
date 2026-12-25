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
    numAudioFiles: 2,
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
    numAudioFiles: 1,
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

const sampleEbook: AbsLibraryItem = {
  id: 'li_neuromancer',
  libraryId: 'lib_ebooks',
  mediaType: 'book',
  media: {
    numAudioFiles: 0,
    ebookFormat: 'epub',
    ebookFile: {
      ino: '4000000000000001',
      ebookFormat: 'epub',
      metadata: { filename: 'Neuromancer.epub', size: 2450000 },
    },
    metadata: {
      title: 'Neuromancer',
      authors: [{ id: 'auth_gibson', name: 'William Gibson' }],
      genres: ['Cyberpunk'],
      publishedYear: '1984',
      descriptionPlain: 'The sky above the port was the color of television.',
    },
  },
  userMediaProgress: {
    libraryItemId: 'li_neuromancer',
    progress: 0.4,
    currentTime: 0,
    ebookProgress: 0.4,
    isFinished: false,
  },
};

const sampleComic: AbsLibraryItem = {
  id: 'li_saga_1',
  libraryId: 'lib_comics',
  mediaType: 'book',
  media: {
    numAudioFiles: 0,
    ebookFormat: 'cbz',
    ebookFile: {
      ino: '5000000000000001',
      ebookFormat: 'cbz',
      metadata: { filename: 'Saga Vol 01.cbz', size: 84000000 },
    },
    metadata: {
      title: 'Saga Vol. 1',
      authors: [{ id: 'auth_vaughan', name: 'Brian K. Vaughan' }],
      series: [{ id: 'ser_saga', name: 'Saga', sequence: '1' }],
      genres: ['Sci-Fi'],
      publishedYear: '2012',
    },
  },
};

const sampleManga: AbsLibraryItem = {
  id: 'li_onepiece_1',
  libraryId: 'lib_manga',
  mediaType: 'book',
  media: {
    numAudioFiles: 0,
    ebookFormat: 'cbz',
    ebookFile: {
      ino: '6000000000000001',
      ebookFormat: 'cbz',
      metadata: { filename: 'One Piece Vol 01.cbz', size: 52000000 },
    },
    metadata: {
      title: 'One Piece Vol. 1',
      authors: [{ id: 'auth_oda', name: 'Eiichiro Oda' }],
      series: [{ id: 'ser_onepiece', name: 'One Piece', sequence: '1' }],
      genres: ['Shonen', 'Adventure'],
      publishedYear: '1997',
    },
  },
};

const itemsByLibrary: Record<string, AbsLibraryItem[]> = {
  lib_books: [sampleBook1, sampleBook2],
  lib_ebooks: [sampleEbook],
  lib_comics: [sampleComic],
  lib_manga: [sampleManga],
};

const itemsById: Record<string, AbsLibraryItem> = {
  li_dune: sampleBook1,
  li_hobbit: sampleBook2,
  li_neuromancer: sampleEbook,
  li_saga_1: sampleComic,
  li_onepiece_1: sampleManga,
};

function createMockFetch(
  options: { includeReadingLibraries?: boolean; ignoreEbooksFilter?: boolean } = {},
) {
  const includeReading = options.includeReadingLibraries === true;
  const ignoreEbooksFilter = options.ignoreEbooksFilter === true;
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
      const libraries = [
        {
          id: 'lib_books',
          name: 'Audiobooks',
          mediaType: 'book',
          stats: { totalItems: 2, numAudioFiles: 3, totalDuration: 115200 },
        },
        { id: 'lib_pods', name: 'Podcasts', mediaType: 'podcast' },
      ];
      if (includeReading) {
        libraries.push(
          {
            id: 'lib_ebooks',
            name: 'Ebooks',
            mediaType: 'book',
            stats: { totalItems: 1, numAudioFiles: 0, totalDuration: 0 },
          },
          {
            id: 'lib_comics',
            name: 'Comics',
            mediaType: 'book',
            stats: { totalItems: 1, numAudioFiles: 0, totalDuration: 0 },
          },
          {
            id: 'lib_manga',
            name: 'Manga',
            mediaType: 'book',
            stats: { totalItems: 1, numAudioFiles: 0, totalDuration: 0 },
          },
        );
      }
      return new Response(JSON.stringify({ libraries }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (pathname === '/api/libraries/lib_books/filterdata') {
      return new Response(
        JSON.stringify({
          genres: ['Sci-Fi', 'Fantasy', 'Classic'],
          authors: [
            { id: 'auth_herbert', name: 'Frank Herbert' },
            { id: 'auth_tolkien', name: 'J.R.R. Tolkien' },
          ],
          series: [{ id: 'ser_dune', name: 'Dune Chronicles' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_ebooks/filterdata') {
      return new Response(
        JSON.stringify({
          genres: ['Cyberpunk'],
          authors: [{ id: 'auth_gibson', name: 'William Gibson' }],
          series: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_comics/filterdata') {
      return new Response(
        JSON.stringify({
          genres: ['Sci-Fi'],
          authors: [{ id: 'auth_vaughan', name: 'Brian K. Vaughan' }],
          series: [{ id: 'ser_saga', name: 'Saga' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/libraries/lib_manga/filterdata') {
      return new Response(
        JSON.stringify({
          genres: ['Adventure', 'Shonen'],
          authors: [{ id: 'auth_oda', name: 'Eiichiro Oda' }],
          series: [{ id: 'ser_onepiece', name: 'One Piece' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (pathname === '/api/me/items-in-progress') {
      const libraryItems = includeReading ? [sampleBook1, sampleEbook] : [sampleBook1];
      return new Response(JSON.stringify({ libraryItems }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const searchMatch = pathname.match(/^\/api\/libraries\/([^/]+)\/search$/);
    if (searchMatch) {
      const libId = searchMatch[1];
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const matched = (itemsByLibrary[libId] ?? []).filter((b) =>
        `${b.media.metadata.title} ${b.media.metadata.authorName ?? ''} ${(b.media.metadata.authors ?? []).map((a) => a.name).join(' ')}`
          .toLowerCase()
          .includes(q),
      );
      return new Response(JSON.stringify({ book: matched.map((libraryItem) => ({ libraryItem })) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const itemsMatch = pathname.match(/^\/api\/libraries\/([^/]+)\/items$/);
    if (itemsMatch) {
      const libId = itemsMatch[1];
      const filter = url.searchParams.get('filter');
      let results = [...(itemsByLibrary[libId] ?? [])];

      if (filter === encodeAbsFilter('ebooks', 'ebook')) {
        if (!ignoreEbooksFilter) {
          results = results.filter((item) => Boolean(item.media.ebookFile || item.media.ebookFormat));
        }
      } else if (filter === encodeAbsFilter('tracks', 'none')) {
        results = results.filter((item) => (item.media.numAudioFiles ?? item.media.audioFiles?.length ?? 0) === 0);
      } else if (filter === encodeAbsFilter('genres', 'Sci-Fi') || filter === encodeAbsFilter('authors', 'auth_herbert')) {
        results = results.filter((item) => item.id === 'li_dune');
      } else if (filter === encodeAbsFilter('genres', 'Fantasy')) {
        results = results.filter((item) => item.id === 'li_hobbit');
      } else if (filter === encodeAbsFilter('series', 'ser_onepiece')) {
        results = results.filter((item) => item.id === 'li_onepiece_1');
      }

      const limit = Number(url.searchParams.get('limit') ?? 50);
      return new Response(
        JSON.stringify({
          results: results.slice(0, limit),
          total: results.length,
          limit,
          page: Number(url.searchParams.get('page') ?? 0),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
    if (itemMatch && itemsById[itemMatch[1]]) {
      return new Response(JSON.stringify(itemsById[itemMatch[1]]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const progressMatch = pathname.match(/^\/api\/me\/progress\/([^/]+)$/);
    if (progressMatch) {
      const item = itemsById[progressMatch[1]];
      if (item?.userMediaProgress) {
        return new Response(JSON.stringify(item.userMediaProgress), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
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

  it('serves separate Audiobook, Ebook, Comic, and Manga catalogs with Continue Reading & externalUrl streams', async () => {
    const app = createApp({
      defaultConfig: null,
      fetchImpl: createMockFetch({ includeReadingLibraries: true }),
    });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'my-secret' });

    const manifestRes = await request(app).get(`/${token}/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.body.types).toEqual(['audiobook', 'ebook', 'comic', 'manga']);
    expect(manifestRes.body.catalogs.map((c: { id: string; type: string; name: string }) => ({ id: c.id, type: c.type, name: c.name }))).toEqual([
      { id: 'abs-continue-listening', type: 'audiobook', name: 'Continue Listening' },
      { id: 'abs-lib-lib_books', type: 'audiobook', name: 'Audiobooks' },
      { id: 'abs-continue-reading', type: 'ebook', name: 'Continue Reading' },
      { id: 'abs-ebook-lib-lib_ebooks', type: 'ebook', name: 'Ebooks' },
      { id: 'abs-comic-lib-lib_comics', type: 'comic', name: 'Comics' },
      { id: 'abs-manga-lib-lib_manga', type: 'manga', name: 'Manga' },
    ]);

    // Continue Reading only returns ebook items with posterShape: 'poster'
    const contReadingRes = await request(app).get(`/${token}/catalog/ebook/abs-continue-reading.json`);
    expect(contReadingRes.status).toBe(200);
    expect(contReadingRes.body.metas).toHaveLength(1);
    expect(contReadingRes.body.metas[0]).toMatchObject({
      id: 'abs:li_neuromancer',
      type: 'ebook',
      posterShape: 'poster',
      runtime: 'EPUB',
    });

    // Manga catalog with Series filter
    const mangaSeriesRes = await request(app).get(
      `/${token}/catalog/manga/abs-manga-lib-lib_manga/genre=${encodeURIComponent('Series: One Piece')}.json`,
    );
    expect(mangaSeriesRes.status).toBe(200);
    expect(mangaSeriesRes.body.metas).toHaveLength(1);
    expect(mangaSeriesRes.body.metas[0]).toMatchObject({
      id: 'abs:li_onepiece_1',
      type: 'manga',
      name: 'One Piece Vol. 1',
      posterShape: 'poster',
      runtime: 'CBZ',
    });

    // Comic meta details
    const comicMetaRes = await request(app).get(`/${token}/meta/comic/${encodeURIComponent('abs:li_saga_1')}.json`);
    expect(comicMetaRes.status).toBe(200);
    expect(comicMetaRes.body.meta).toMatchObject({
      id: 'abs:li_saga_1',
      type: 'comic',
      posterShape: 'poster',
      runtime: 'CBZ',
    });
    expect(comicMetaRes.body.meta.description).toContain('Format: CBZ');

    // Manga externalUrl streams (Built-in Browser Reader + Proxied Download + ABS Web UI on non-/abs server)
    const mangaStreamRes = await request(app).get(
      `/${token}/stream/manga/${encodeURIComponent('abs:li_onepiece_1')}.json`,
    );
    expect(mangaStreamRes.status).toBe(200);
    expect(mangaStreamRes.body.streams).toHaveLength(3);
    expect(mangaStreamRes.body.streams[0].name).toBe('Read in Browser • CBZ');
    expect(mangaStreamRes.body.streams[0].externalUrl).toMatch(
      new RegExp(`/${token}/read/manga/li_onepiece_1$`),
    );
    expect(mangaStreamRes.body.streams[1].name).toBe('Download / App • CBZ');
    expect(mangaStreamRes.body.streams[1].externalUrl).toMatch(
      new RegExp(`/${token}/ebook/li_onepiece_1$`),
    );
    expect(mangaStreamRes.body.streams[2]).toMatchObject({
      name: 'ABS Web UI • CBZ',
      externalUrl: 'https://abs.example.com/item/li_onepiece_1',
    });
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
        includeEbooks: true,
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

  it('never misclassifies an audio-only library as ebook even if the ebooks filter returns unfiltered audio items', async () => {
    const app = createApp({
      defaultConfig: null,
      fetchImpl: createMockFetch({ includeReadingLibraries: false, ignoreEbooksFilter: true }),
    });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'my-secret' });

    const manifestRes = await request(app).get(`/${token}/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.body.types).toEqual(['audiobook']);
    expect(manifestRes.body.catalogs.map((c: { id: string; type: string }) => ({ id: c.id, type: c.type }))).toEqual([
      { id: 'abs-continue-listening', type: 'audiobook' },
      { id: 'abs-lib-lib_books', type: 'audiobook' },
    ]);
  });

  it('omits broken /abs/item links for /abs API providers and serves built-in CBZ reader + Bearer-proxied download', async () => {
    const { zipSync } = await import('fflate');
    const cbzBytes = Buffer.from(
      zipSync({
        'page_01.png': new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        'page_02.jpg': new Uint8Array([255, 216, 255, 224]),
      }),
    );

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.pathname === '/abs/api/items/li_onepiece_1') {
        return new Response(JSON.stringify(sampleManga), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/abs/api/items/li_onepiece_1/ebook') {
        expect(headers.Authorization).toBe('Bearer sub-secret');
        return new Response(cbzBytes, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.comicbook+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const app = createApp({ defaultConfig: null, fetchImpl: mockFetch });
    const token = encodeConfig({ absUrl: 'https://books.example.com/abs', apiKey: 'sub-secret' });

    // Stream list omits /abs/item/... and offers Read in Browser + Download / App
    const streamRes = await request(app).get(
      `/${token}/stream/manga/${encodeURIComponent('abs:li_onepiece_1')}.json`,
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.body.streams).toHaveLength(2);
    expect(streamRes.body.streams.map((s: { name: string }) => s.name)).toEqual([
      'Read in Browser • CBZ',
      'Download / App • CBZ',
    ]);
    expect(JSON.stringify(streamRes.body)).not.toContain('/abs/item/');

    // Built-in CBZ reader renders HTML with RTL default & page count
    const readerRes = await request(app).get(`/${token}/read/manga/li_onepiece_1`);
    expect(readerRes.status).toBe(200);
    expect(readerRes.headers['content-type']).toContain('text/html');
    expect(readerRes.text).toContain('One Piece Vol. 1');
    expect(readerRes.text).toContain('"pageCount":2');
    expect(readerRes.text).toContain('"defaultMode":"rtl"');

    // Individual CBZ page image endpoint works from cached archive
    const pageRes = await request(app).get(`/${token}/ebook-page/li_onepiece_1/0`);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers['content-type']).toContain('image/png');

    // Bearer-proxied download endpoint returns attachment with ASCII fallback and RFC 5987 filename*
    const dlRes = await request(app).get(`/${token}/ebook/li_onepiece_1`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-disposition']).toBe(
      'attachment; filename="One Piece Vol 01.cbz"; filename*=UTF-8\'\'One%20Piece%20Vol%2001.cbz',
    );
  });

  it('safely encodes Unicode and punctuation ebook filenames in Content-Disposition (RFC 5987)', async () => {
    const unicodeFilename = 'One Piece — Vol. 1 ‘Romance Dawn’ (ワンピース).cbz';
    const unicodeBook: AbsLibraryItem = {
      ...sampleManga,
      id: 'li_unicode',
      media: {
        ...sampleManga.media,
        ebookFile: {
          ino: '7000000000000001',
          ebookFormat: 'cbz',
          metadata: { filename: unicodeFilename, size: 16 },
        },
      },
    };

    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/items/li_unicode') {
        return new Response(JSON.stringify(unicodeBook), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.pathname === '/api/items/li_unicode/ebook') {
        return new Response(new Uint8Array([80, 75, 5, 6]), {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.comicbook+zip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const app = createApp({ defaultConfig: null, fetchImpl: mockFetch });
    const token = encodeConfig({ absUrl: 'https://abs.example.com', apiKey: 'secret' });

    const res = await request(app).get(`/${token}/ebook/li_unicode`);
    expect(res.status).toBe(200);
    const cd = res.headers['content-disposition'];
    expect(cd).toContain('attachment; filename="One Piece _ Vol. 1 _Romance Dawn_ (_____).cbz"');
    expect(cd).toContain(`filename*=UTF-8''${encodeURIComponent(unicodeFilename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
  });
});
