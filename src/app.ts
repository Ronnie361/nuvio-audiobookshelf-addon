import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { AbsApiError, AbsTokenStore, AudiobookshelfClient, TtlCache } from './absClient.js';
import {
  buildManifest,
  buildUnconfiguredManifest,
  handleCatalog,
  handleMeta,
  handleStream,
  isSupportedMediaType,
  parseCatalogExtra,
} from './addon.js';
import { ConfigError, decodeConfig, encodeConfig, loadEnvDefaultConfig, normalizeConfig } from './config.js';
import {
  detectFormat,
  guessMimeType,
  parseCbzBuffer,
  parseEpubBuffer,
  ReaderArchiveCache,
  renderReaderHtml,
  type ParsedCbz,
  type ParsedEpub,
} from './reader.js';
import type { ResolvedAddonConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export interface CreateAppOptions {
  defaultConfig?: ResolvedAddonConfig | null;
  fetchImpl?: typeof fetch;
  cacheTtlSeconds?: number;
}

function getBaseUrl(req: Request): string {
  const forwardedProto = req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'http';
  const host = req.header('x-forwarded-host')?.split(',')[0]?.trim() || req.get('host') || 'localhost:7000';
  return `${proto}://${host}`;
}

function stripJsonExtension(value: string): string {
  return value.endsWith('.json') ? value.slice(0, -5) : value;
}

function sanitizeFilename(name: string): string {
  return name.replace(/["\\\r\n/]/g, '_').trim() || 'book';
}

function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const cleaned = sanitizeFilename(filename);
  const asciiName = cleaned.replace(/[^\x20-\x7E]/g, '_').replace(/["\\;]/g, '_').trim() || 'book';
  const encodedName = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const defaultConfig = options.defaultConfig !== undefined ? options.defaultConfig : loadEnvDefaultConfig();
  const cache = new TtlCache(options.cacheTtlSeconds ?? Number(process.env.CACHE_TTL_SECONDS || 60));
  const tokenStore = new AbsTokenStore();
  const archiveCache = new ReaderArchiveCache(4, 300);

  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '64kb' }));

  // Stremio & Nuvio require permissive CORS on every addon endpoint
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const makeClient = (config: ResolvedAddonConfig) =>
    new AudiobookshelfClient(config, {
      fetchImpl: options.fetchImpl,
      cache,
      tokenStore,
    });

  // Healthcheck
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      defaultConfigured: Boolean(defaultConfig),
    });
  });

  // SVG logo for Nuvio addon list
  app.get('/logo.svg', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">` +
        `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
        `<stop offset="0%" stop-color="#b47b39"/><stop offset="100%" stop-color="#6b3e17"/>` +
        `</linearGradient></defs>` +
        `<rect width="128" height="128" rx="28" fill="url(#g)"/>` +
        `<path d="M36 92V40c0-4.4 3.6-8 8-8h40c4.4 0 8 3.6 8 8v52c-10-6-20-6-28 0-8-6-18-6-28 0z" fill="none" stroke="#fff7ed" stroke-width="7" stroke-linejoin="round"/>` +
        `<path d="M64 36v56" stroke="#fff7ed" stroke-width="6" stroke-linecap="round"/>` +
        `<circle cx="90" cy="90" r="20" fill="#18181b" stroke="#fff7ed" stroke-width="5"/>` +
        `<polygon points="85,81 101,90 85,99" fill="#f59e0b"/>` +
        `</svg>`,
    );
  });

  // Configuration UI routes
  const sendConfigurePage = (_req: Request, res: Response) => {
    res.sendFile(path.join(PUBLIC_DIR, 'configure.html'));
  };

  app.get('/', (_req: Request, res: Response) => {
    res.redirect('/configure');
  });
  app.get('/configure', sendConfigurePage);

  // Configuration helper APIs (used by /configure UI)
  app.get('/api/status', (_req: Request, res: Response) => {
    res.json({
      defaultConfigured: Boolean(defaultConfig),
      defaultAbsUrl: defaultConfig?.absUrl ?? null,
    });
  });

  app.post('/api/test-connection', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const config = normalizeConfig({
        absUrl: String(body.absUrl ?? ''),
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        username: typeof body.username === 'string' ? body.username : undefined,
        password: typeof body.password === 'string' ? body.password : undefined,
      });
      const client = makeClient(config);
      const auth = await client.authorize();
      const libraries = await client.getBookLibraries();
      res.json({
        ok: true,
        username: auth.user?.username ?? config.username ?? 'Connected',
        serverVersion: auth.serverSettings?.version ?? null,
        libraries: libraries.map((lib) => ({
          id: lib.id,
          name: lib.name,
          mediaType: lib.mediaType,
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/encode-config', (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const token = encodeConfig({
        absUrl: String(body.absUrl ?? ''),
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        username: typeof body.username === 'string' ? body.username : undefined,
        password: typeof body.password === 'string' ? body.password : undefined,
        libraryIds: Array.isArray(body.libraryIds) ? body.libraryIds.map(String) : undefined,
        includeContinueListening:
          typeof body.includeContinueListening === 'boolean' ? body.includeContinueListening : true,
        includeEbooks: typeof body.includeEbooks === 'boolean' ? body.includeEbooks : true,
        streamAuthMode: body.streamAuthMode === 'query' ? 'query' : 'header',
      });
      const baseUrl = getBaseUrl(req);
      const manifestUrl = `${baseUrl}/${token}/manifest.json`;
      res.json({
        token,
        manifestUrl,
        stremioUrl: manifestUrl.replace(/^https?:\/\//, 'stremio://'),
      });
    } catch (error) {
      next(error);
    }
  });

  // --- Shared Addon Route Handlers ---

  const resolveRequestConfig = (req: Request): ResolvedAddonConfig | null => {
    const configParam = req.params.config;
    if (typeof configParam === 'string' && configParam.length > 0) {
      return decodeConfig(configParam);
    }
    return defaultConfig;
  };

  const getConfigPrefix = (req: Request): string => {
    const configParam = req.params.config;
    return typeof configParam === 'string' && configParam.length > 0 ? `/${encodeURIComponent(configParam)}` : '';
  };

  const manifestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const logoUrl = `${getBaseUrl(req)}/logo.svg`;
      const config = resolveRequestConfig(req);
      if (!config) {
        res.setHeader('Cache-Control', 'no-store');
        res.json(buildUnconfiguredManifest(logoUrl));
        return;
      }
      const client = makeClient(config);
      const manifest = await buildManifest(client, config, logoUrl);
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(manifest);
    } catch (error) {
      next(error);
    }
  };

  const catalogHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.json({ metas: [] });
        return;
      }
      const type = String(req.params.type ?? '');
      if (!isSupportedMediaType(type)) {
        res.json({ metas: [] });
        return;
      }
      const catalogId = stripJsonExtension(String(req.params.id ?? ''));
      const extraSegment = typeof req.params.extra === 'string' ? stripJsonExtension(req.params.extra) : undefined;
      const extra = parseCatalogExtra(extraSegment);

      const client = makeClient(config);
      const result = await handleCatalog(client, catalogId, extra, type);
      res.setHeader('Cache-Control', 'no-cache');
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  const metaHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.json({ meta: null });
        return;
      }
      const type = String(req.params.type ?? '');
      if (!isSupportedMediaType(type)) {
        res.json({ meta: null });
        return;
      }
      const itemId = stripJsonExtension(String(req.params.id ?? ''));
      const client = makeClient(config);
      const result = await handleMeta(client, itemId, type);
      res.setHeader('Cache-Control', 'no-cache');
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  const streamHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.json({ streams: [] });
        return;
      }
      const type = String(req.params.type ?? '');
      if (!isSupportedMediaType(type)) {
        res.json({ streams: [] });
        return;
      }
      const itemId = stripJsonExtension(String(req.params.id ?? ''));
      const client = makeClient(config);
      const result = await handleStream(client, config, itemId, type, {
        addonBaseUrl: getBaseUrl(req),
        configPrefix: getConfigPrefix(req),
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      next(error);
    }
  };

  // --- Built-in Ebook / Comic / Manga Reader & Bearer-Proxied File Handlers ---

  const loadParsedCbz = async (
    config: ResolvedAddonConfig,
    client: AudiobookshelfClient,
    itemId: string,
    fileIno?: string,
  ): Promise<ParsedCbz> => {
    const key = `cbz|${config.absUrl}|${itemId}`;
    const cached = archiveCache.get<ParsedCbz>(key);
    if (cached) return cached;
    const { buffer } = await client.fetchEbookFile(itemId, fileIno);
    const parsed = parseCbzBuffer(buffer);
    archiveCache.set(key, parsed);
    return parsed;
  };

  const loadParsedEpub = async (
    config: ResolvedAddonConfig,
    client: AudiobookshelfClient,
    itemId: string,
    assetBaseUrl: string,
    fileIno?: string,
  ): Promise<ParsedEpub> => {
    const key = `epub|${config.absUrl}|${itemId}|${assetBaseUrl}`;
    const cached = archiveCache.get<ParsedEpub>(key);
    if (cached) return cached;
    const { buffer } = await client.fetchEbookFile(itemId, fileIno);
    const parsed = parseEpubBuffer(buffer, assetBaseUrl);
    archiveCache.set(key, parsed);
    return parsed;
  };

  const readerHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.status(400).send('Addon is not configured.');
        return;
      }
      const mediaType = String(req.params.type ?? 'ebook');
      const itemId = String(req.params.itemId ?? '');
      const client = makeClient(config);
      const item = await client.getItem(itemId);

      const prefix = getConfigPrefix(req);
      const encodedItemId = encodeURIComponent(itemId);
      const ebookFile = item.media?.ebookFile;
      const format = detectFormat(
        ebookFile?.ebookFormat ?? item.media?.ebookFormat,
        ebookFile?.metadata?.filename,
      );
      const title = item.media?.metadata?.title || 'Untitled Book';
      const author =
        item.media?.metadata?.authors?.map((a) => a.name).filter(Boolean).join(', ') ||
        item.media?.metadata?.authorName ||
        undefined;

      const downloadUrl = `${prefix}/ebook/${encodedItemId}`;
      const inlineUrl = `${prefix}/ebook/${encodedItemId}?inline=1`;

      let pageBaseUrl: string | undefined;
      let pageCount: number | undefined;
      let chapters: Array<{ index: number; title: string }> | undefined;
      let chapterBaseUrl: string | undefined;

      if (format === 'cbz') {
        const parsed = await loadParsedCbz(config, client, itemId, ebookFile?.ino);
        pageBaseUrl = `${prefix}/ebook-page/${encodedItemId}`;
        pageCount = parsed.pages.length;
      } else if (format === 'epub') {
        const assetBaseUrl = `${prefix}/ebook-asset/${encodedItemId}`;
        const parsed = await loadParsedEpub(config, client, itemId, assetBaseUrl, ebookFile?.ino);
        chapterBaseUrl = `${prefix}/ebook-chapter/${encodedItemId}`;
        chapters = parsed.chapters.map((ch) => ({ index: ch.index, title: ch.title }));
      }

      const html = renderReaderHtml({
        itemId,
        title,
        author,
        mediaType,
        format,
        downloadUrl,
        inlineUrl,
        pageBaseUrl,
        pageCount,
        chapters,
        chapterBaseUrl,
      });

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(html);
    } catch (error) {
      next(error);
    }
  };

  const ebookDownloadHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.status(400).json({ error: 'Addon is not configured.' });
        return;
      }
      const itemId = String(req.params.itemId ?? '');
      const client = makeClient(config);
      const item = await client.getItem(itemId);
      const ebookFile = item.media?.ebookFile;
      const { buffer, contentType, filename: upstreamFilename } = await client.fetchEbookFile(
        itemId,
        ebookFile?.ino,
      );

      const format = detectFormat(
        ebookFile?.ebookFormat ?? item.media?.ebookFormat,
        ebookFile?.metadata?.filename ?? upstreamFilename,
      );
      const rawName =
        ebookFile?.metadata?.filename ||
        upstreamFilename ||
        `${item.media?.metadata?.title || 'book'}.${format}`;
      const filename = sanitizeFilename(rawName);
      const mime =
        contentType && contentType !== 'application/octet-stream'
          ? contentType
          : guessMimeType(filename, 'application/octet-stream');

      const inline = req.query.inline === '1' || req.query.inline === 'true';
      const disposition = inline ? 'inline' : 'attachment';
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', buildContentDisposition(disposition, filename));
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  };

  const ebookPageHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.status(400).end();
        return;
      }
      const itemId = String(req.params.itemId ?? '');
      const pageIdx = Number.parseInt(String(req.params.pageIndex ?? '0'), 10);
      const client = makeClient(config);
      const item = await client.getItem(itemId);
      const parsed = await loadParsedCbz(config, client, itemId, item.media?.ebookFile?.ino);
      const page = Number.isFinite(pageIdx) && pageIdx >= 0 ? parsed.pages[pageIdx] : undefined;
      if (!page) {
        res.status(404).send('Page not found');
        return;
      }
      res.setHeader('Content-Type', page.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(page.data.buffer, page.data.byteOffset, page.data.byteLength));
    } catch (error) {
      next(error);
    }
  };

  const ebookChapterHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.status(400).end();
        return;
      }
      const itemId = String(req.params.itemId ?? '');
      const chapterIdx = Number.parseInt(String(req.params.chapterIndex ?? '0'), 10);
      const client = makeClient(config);
      const item = await client.getItem(itemId);
      const assetBaseUrl = `${getConfigPrefix(req)}/ebook-asset/${encodeURIComponent(itemId)}`;
      const parsed = await loadParsedEpub(config, client, itemId, assetBaseUrl, item.media?.ebookFile?.ino);
      const chapter =
        Number.isFinite(chapterIdx) && chapterIdx >= 0 ? parsed.chapters[chapterIdx] : undefined;
      if (!chapter) {
        res.status(404).send('Chapter not found');
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(chapter.bodyHtml);
    } catch (error) {
      next(error);
    }
  };

  const ebookAssetHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = resolveRequestConfig(req);
      if (!config) {
        res.status(400).end();
        return;
      }
      const itemId = String(req.params.itemId ?? '');
      const assetPath = String(req.query.path ?? '').replace(/^\/+/, '');
      if (!assetPath || assetPath.includes('..')) {
        res.status(400).send('Invalid asset path');
        return;
      }
      const client = makeClient(config);
      const item = await client.getItem(itemId);
      const assetBaseUrl = `${getConfigPrefix(req)}/ebook-asset/${encodeURIComponent(itemId)}`;
      const parsed = await loadParsedEpub(config, client, itemId, assetBaseUrl, item.media?.ebookFile?.ino);
      const data =
        parsed.files[assetPath] ??
        parsed.files[
          Object.keys(parsed.files).find((k) => k.toLowerCase() === assetPath.toLowerCase()) ?? ''
        ];
      if (!data) {
        res.status(404).send('Asset not found');
        return;
      }
      res.setHeader('Content-Type', guessMimeType(assetPath));
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } catch (error) {
      next(error);
    }
  };

  // Unprefixed routes (uses .env defaults if configured; otherwise returns configurationRequired manifest)
  app.get('/manifest.json', manifestHandler);
  app.get('/catalog/:type/:id', catalogHandler);
  app.get('/catalog/:type/:id/:extra', catalogHandler);
  app.get('/meta/:type/:id', metaHandler);
  app.get('/stream/:type/:id', streamHandler);
  app.get('/read/:type/:itemId', readerHandler);
  app.get('/ebook/:itemId', ebookDownloadHandler);
  app.get('/ebook-page/:itemId/:pageIndex', ebookPageHandler);
  app.get('/ebook-chapter/:itemId/:chapterIndex', ebookChapterHandler);
  app.get('/ebook-asset/:itemId', ebookAssetHandler);

  // User-configured routes (/:config/...)
  app.get('/:config/configure', sendConfigurePage);
  app.get('/:config/manifest.json', manifestHandler);
  app.get('/:config/catalog/:type/:id', catalogHandler);
  app.get('/:config/catalog/:type/:id/:extra', catalogHandler);
  app.get('/:config/meta/:type/:id', metaHandler);
  app.get('/:config/stream/:type/:id', streamHandler);
  app.get('/:config/read/:type/:itemId', readerHandler);
  app.get('/:config/ebook/:itemId', ebookDownloadHandler);
  app.get('/:config/ebook-page/:itemId/:pageIndex', ebookPageHandler);
  app.get('/:config/ebook-chapter/:itemId/:chapterIndex', ebookChapterHandler);
  app.get('/:config/ebook-asset/:itemId', ebookAssetHandler);

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ConfigError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof AbsApiError) {
      const status = err.status === 401 || err.status === 403 ? 401 : err.status >= 400 ? err.status : 502;
      res.status(status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  return app;
}
