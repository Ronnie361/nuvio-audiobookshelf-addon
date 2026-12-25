import type { AddonUserConfig, ResolvedAddonConfig, StreamAuthMode } from './types.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Normalizes an Audiobookshelf server URL: trims whitespace, validates http/https scheme,
 * and removes any trailing slashes.
 */
export function normalizeAbsUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ConfigError('Audiobookshelf server URL is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigError(`Invalid Audiobookshelf server URL: "${trimmed}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError('Audiobookshelf server URL must start with http:// or https://.');
  }

  // Strip trailing slashes from pathname while preserving any reverse-proxy subpath (e.g. /audiobookshelf)
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

export function normalizeStreamAuthMode(value: unknown): StreamAuthMode {
  return value === 'query' ? 'query' : 'header';
}

export function normalizeConfig(input: AddonUserConfig): ResolvedAddonConfig {
  const absUrl = normalizeAbsUrl(input.absUrl ?? '');
  const apiKey = (input.apiKey ?? '').trim() || undefined;
  const username = (input.username ?? '').trim() || undefined;
  // Passwords may intentionally have leading/trailing spaces; only treat empty string as missing
  const password = typeof input.password === 'string' && input.password.length > 0 ? input.password : undefined;

  if (!apiKey && (!username || !password)) {
    throw new ConfigError('Provide either your Audiobookshelf username & password or an API key.');
  }

  const libraryIds = Array.isArray(input.libraryIds)
    ? Array.from(new Set(input.libraryIds.map((id) => String(id).trim()).filter(Boolean)))
    : [];

  return {
    absUrl,
    ...(apiKey ? { apiKey } : { username, password }),
    libraryIds,
    includeContinueListening: input.includeContinueListening !== false,
    includeEbooks: input.includeEbooks !== false,
    streamAuthMode: normalizeStreamAuthMode(input.streamAuthMode),
  };
}

/**
 * Encodes an AddonUserConfig into a URL-safe base64url token suitable for /:config/manifest.json.
 */
export function encodeConfig(input: AddonUserConfig): string {
  const normalized = normalizeConfig(input);
  const compact: Record<string, unknown> = {
    u: normalized.absUrl,
  };
  if (normalized.apiKey) {
    compact.k = normalized.apiKey;
  } else {
    compact.un = normalized.username;
    compact.pw = normalized.password;
  }
  if (normalized.libraryIds.length > 0) {
    compact.l = normalized.libraryIds;
  }
  if (!normalized.includeContinueListening) {
    compact.c = false;
  }
  if (!normalized.includeEbooks) {
    compact.e = false;
  }
  if (normalized.streamAuthMode !== 'header') {
    compact.a = normalized.streamAuthMode;
  }
  return Buffer.from(JSON.stringify(compact), 'utf8').toString('base64url');
}

/**
 * Decodes a base64url config token from a request path.
 * Supports both compact keys (u, k, un, pw, l, c, e, a) and full property names.
 */
export function decodeConfig(token: string): ResolvedAddonConfig {
  if (!token || typeof token !== 'string') {
    throw new ConfigError('Missing configuration token.');
  }

  let parsed: unknown;
  try {
    const jsonText = Buffer.from(token, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch {
    throw new ConfigError('Malformed configuration token.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError('Invalid configuration payload.');
  }

  const record = parsed as Record<string, unknown>;
  const absUrl = typeof record.u === 'string' ? record.u : typeof record.absUrl === 'string' ? record.absUrl : '';
  const apiKey = typeof record.k === 'string' ? record.k : typeof record.apiKey === 'string' ? record.apiKey : undefined;
  const username =
    typeof record.un === 'string' ? record.un : typeof record.username === 'string' ? record.username : undefined;
  const password =
    typeof record.pw === 'string' ? record.pw : typeof record.password === 'string' ? record.password : undefined;
  const rawLibraries = Array.isArray(record.l)
    ? record.l
    : Array.isArray(record.libraryIds)
      ? record.libraryIds
      : [];
  const includeContinueListening =
    typeof record.c === 'boolean'
      ? record.c
      : typeof record.includeContinueListening === 'boolean'
        ? record.includeContinueListening
        : true;
  const includeEbooks =
    typeof record.e === 'boolean'
      ? record.e
      : typeof record.includeEbooks === 'boolean'
        ? record.includeEbooks
        : true;
  const streamAuthMode = normalizeStreamAuthMode(record.a ?? record.streamAuthMode);

  return normalizeConfig({
    absUrl,
    apiKey,
    username,
    password,
    libraryIds: rawLibraries.map(String),
    includeContinueListening,
    includeEbooks,
    streamAuthMode,
  });
}

/**
 * Reads optional default configuration from environment variables.
 * Supports either ABS_API_KEY or ABS_USERNAME + ABS_PASSWORD.
 * Returns null if ABS_URL or credentials are not configured.
 */
export function loadEnvDefaultConfig(env: NodeJS.ProcessEnv = process.env): ResolvedAddonConfig | null {
  const absUrl = env.ABS_URL?.trim();
  const apiKey = env.ABS_API_KEY?.trim() || undefined;
  const username = env.ABS_USERNAME?.trim() || undefined;
  const password = env.ABS_PASSWORD && env.ABS_PASSWORD.length > 0 ? env.ABS_PASSWORD : undefined;

  if (!absUrl || (!apiKey && (!username || !password))) {
    return null;
  }

  const libraryIds = (env.ABS_LIBRARY_IDS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const includeContinueListening =
    (env.ABS_INCLUDE_CONTINUE_LISTENING ?? 'true').trim().toLowerCase() !== 'false';

  const includeEbooks = (env.ABS_INCLUDE_EBOOKS ?? 'true').trim().toLowerCase() !== 'false';

  const streamAuthMode = normalizeStreamAuthMode(env.ABS_STREAM_AUTH_MODE?.trim().toLowerCase());

  return normalizeConfig({
    absUrl,
    apiKey,
    username,
    password,
    libraryIds,
    includeContinueListening,
    includeEbooks,
    streamAuthMode,
  });
}
