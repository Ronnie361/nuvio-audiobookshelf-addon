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

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const defaultConfig = options.defaultConfig !== undefined ? options.defaultConfig : loadEnvDefaultConfig();
  const cache = new TtlCache(options.cacheTtlSeconds ?? Number(process.env.CACHE_TTL_SECONDS || 60));
  const tokenStore = new AbsTokenStore();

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
      // Authenticate first so username/password login caches the access token before listing libraries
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
      const result = await handleStream(client, config, itemId, type);
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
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

  // User-configured routes (/:config/...)
  app.get('/:config/configure', sendConfigurePage);
  app.get('/:config/manifest.json', manifestHandler);
  app.get('/:config/catalog/:type/:id', catalogHandler);
  app.get('/:config/catalog/:type/:id/:extra', catalogHandler);
  app.get('/:config/meta/:type/:id', metaHandler);
  app.get('/:config/stream/:type/:id', streamHandler);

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
