import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  decodeConfig,
  encodeConfig,
  loadEnvDefaultConfig,
  normalizeAbsUrl,
} from '../config.js';

describe('config', () => {
  it('normalizes Audiobookshelf URLs and strips trailing slashes while keeping subpaths', () => {
    expect(normalizeAbsUrl('https://abs.example.com/')).toBe('https://abs.example.com');
    expect(normalizeAbsUrl('  http://192.168.1.50:13378///  ')).toBe('http://192.168.1.50:13378');
    expect(normalizeAbsUrl('https://media.example.com/audiobookshelf/')).toBe(
      'https://media.example.com/audiobookshelf',
    );
  });

  it('rejects missing or non-http URLs', () => {
    expect(() => normalizeAbsUrl('')).toThrow(ConfigError);
    expect(() => normalizeAbsUrl('ftp://abs.example.com')).toThrow(ConfigError);
    expect(() => normalizeAbsUrl('not-a-url')).toThrow(ConfigError);
  });

  it('encodes and decodes full user configuration round-trip', () => {
    const token = encodeConfig({
      absUrl: 'https://abs.example.com/',
      apiKey: 'secret-api-key',
      libraryIds: ['lib_1', 'lib_2', 'lib_1'],
      includeContinueListening: false,
      includeEbooks: false,
      streamAuthMode: 'query',
    });

    const decoded = decodeConfig(token);
    expect(decoded).toEqual({
      absUrl: 'https://abs.example.com',
      apiKey: 'secret-api-key',
      libraryIds: ['lib_1', 'lib_2'],
      includeContinueListening: false,
      includeEbooks: false,
      streamAuthMode: 'query',
    });
  });

  it('uses sensible defaults when optional flags are omitted', () => {
    const token = encodeConfig({
      absUrl: 'https://abs.example.com',
      apiKey: 'my-key',
    });
    expect(decodeConfig(token)).toEqual({
      absUrl: 'https://abs.example.com',
      apiKey: 'my-key',
      libraryIds: [],
      includeContinueListening: true,
      includeEbooks: true,
      streamAuthMode: 'header',
    });
  });

  it('encodes and decodes username + password configuration round-trip', () => {
    const token = encodeConfig({
      absUrl: 'https://abs.example.com/',
      username: 'alice',
      password: ' my secret pass ',
    });

    expect(decodeConfig(token)).toEqual({
      absUrl: 'https://abs.example.com',
      username: 'alice',
      password: ' my secret pass ',
      libraryIds: [],
      includeContinueListening: true,
      includeEbooks: true,
      streamAuthMode: 'header',
    });
  });

  it('throws ConfigError on malformed config tokens', () => {
    expect(() => decodeConfig('!!!invalid!!!')).toThrow(ConfigError);
    expect(() => decodeConfig(Buffer.from('{}').toString('base64url'))).toThrow(ConfigError);
  });

  it('loads default config from environment variables using API key or username/password', () => {
    expect(loadEnvDefaultConfig({})).toBeNull();
    expect(
      loadEnvDefaultConfig({
        ABS_URL: 'https://abs.local/',
        ABS_API_KEY: 'env-token',
        ABS_LIBRARY_IDS: 'lib_a, lib_b',
        ABS_INCLUDE_CONTINUE_LISTENING: 'false',
        ABS_INCLUDE_EBOOKS: 'false',
        ABS_STREAM_AUTH_MODE: 'query',
      }),
    ).toEqual({
      absUrl: 'https://abs.local',
      apiKey: 'env-token',
      libraryIds: ['lib_a', 'lib_b'],
      includeContinueListening: false,
      includeEbooks: false,
      streamAuthMode: 'query',
    });

    expect(
      loadEnvDefaultConfig({
        ABS_URL: 'https://abs.local',
        ABS_USERNAME: 'reader',
        ABS_PASSWORD: 'secret-password',
      }),
    ).toEqual({
      absUrl: 'https://abs.local',
      username: 'reader',
      password: 'secret-password',
      libraryIds: [],
      includeContinueListening: true,
      includeEbooks: true,
      streamAuthMode: 'header',
    });
  });
});
