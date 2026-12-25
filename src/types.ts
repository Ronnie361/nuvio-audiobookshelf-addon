export type StreamAuthMode = 'header' | 'query';

export interface AddonUserConfig {
  /** Base URL of the Audiobookshelf server (e.g. https://abs.example.com) */
  absUrl: string;
  /** Audiobookshelf API key / token (optional if username + password provided) */
  apiKey?: string;
  /** Audiobookshelf username (optional if apiKey provided) */
  username?: string;
  /** Audiobookshelf password (optional if apiKey provided) */
  password?: string;
  /** Optional subset of book library IDs to include; empty = all accessible book libraries */
  libraryIds?: string[];
  /** Whether to include the "Continue Listening" / "Continue Reading" Home catalogs (default: true) */
  includeContinueListening?: boolean;
  /** Whether to expose separate Ebook, Comic, and Manga catalogs & externalUrl reader links (default: true) */
  includeEbooks?: boolean;
  /** How stream auth is attached to audio URLs (default: 'header') */
  streamAuthMode?: StreamAuthMode;
}

export interface ResolvedAddonConfig {
  absUrl: string;
  apiKey?: string;
  username?: string;
  password?: string;
  libraryIds: string[];
  includeContinueListening: boolean;
  includeEbooks: boolean;
  streamAuthMode: StreamAuthMode;
}

// --- Audiobookshelf API types ---

export interface AbsLibraryStats {
  totalItems?: number;
  numAudioFiles?: number;
  numAudioTracks?: number;
  totalDuration?: number;
  totalSize?: number;
}

export interface AbsLibrary {
  id: string;
  name: string;
  mediaType: 'book' | 'podcast' | string;
  displayOrder?: number;
  icon?: string;
  stats?: AbsLibraryStats;
}

export interface AbsFilterAuthor {
  id: string;
  name: string;
}

export interface AbsFilterSeries {
  id: string;
  name: string;
}

export interface AbsLibraryFilterData {
  authors: AbsFilterAuthor[];
  genres: string[];
  tags?: string[];
  series?: AbsFilterSeries[];
  narrators?: string[];
  languages?: string[];
}

export interface AbsAuthor {
  id?: string;
  name: string;
}

export interface AbsSeriesEntry {
  id?: string;
  name: string;
  sequence?: string | null;
}

export interface AbsBookMetadata {
  title?: string;
  subtitle?: string | null;
  authorName?: string | null;
  narratorName?: string | null;
  seriesName?: string | null;
  authors?: AbsAuthor[];
  narrators?: string[];
  series?: AbsSeriesEntry[];
  genres?: string[];
  publishedYear?: string | null;
  publishedDate?: string | null;
  publisher?: string | null;
  description?: string | null;
  descriptionPlain?: string | null;
  isbn?: string | null;
  asin?: string | null;
  language?: string | null;
  explicit?: boolean;
  abridged?: boolean;
}

export interface AbsFileMetadata {
  filename: string;
  ext?: string;
  path?: string;
  relPath?: string;
  size?: number;
}

export interface AbsAudioFile {
  index: number;
  ino: string;
  metadata: AbsFileMetadata;
  duration?: number;
  bitRate?: number;
  codec?: string;
  mimeType?: string;
  channels?: number;
  format?: string;
  metaTags?: {
    tagTitle?: string;
    tagTrack?: string;
  };
}

export interface AbsEBookFile {
  ino: string;
  ebookFormat?: string;
  addedAt?: number;
  updatedAt?: number;
  metadata?: AbsFileMetadata;
}

export interface AbsChapter {
  id: number;
  start: number;
  end: number;
  title: string;
}

export interface AbsBookMedia {
  id?: string;
  metadata: AbsBookMetadata;
  coverPath?: string | null;
  tags?: string[];
  numTracks?: number;
  numAudioFiles?: number;
  numChapters?: number;
  duration?: number;
  size?: number;
  audioFiles?: AbsAudioFile[];
  chapters?: AbsChapter[];
  ebookFile?: AbsEBookFile | null;
  ebookFormat?: string | null;
}

export interface AbsMediaProgress {
  id?: string;
  libraryItemId: string;
  duration?: number;
  progress: number;
  currentTime: number;
  ebookProgress?: number;
  ebookLocation?: string | null;
  isFinished?: boolean;
  lastUpdate?: number;
}

export interface AbsLibraryItem {
  id: string;
  ino?: string;
  libraryId: string;
  mediaType: 'book' | 'podcast' | string;
  media: AbsBookMedia;
  addedAt?: number;
  updatedAt?: number;
  progressLastUpdate?: number;
  userMediaProgress?: AbsMediaProgress;
}

export interface AbsLibraryItemsResponse {
  results: AbsLibraryItem[];
  total: number;
  limit: number;
  page: number;
}

export interface AbsSearchBookResult {
  libraryItem: AbsLibraryItem;
  matchKey?: string;
  matchText?: string;
}

export interface AbsSearchResponse {
  book?: AbsSearchBookResult[];
  narrators?: Array<{ name: string; numBooks?: number }>;
  authors?: Array<{ id: string; name: string }>;
  series?: Array<{ series: AbsFilterSeries; books: AbsLibraryItem[] }>;
}

export interface AbsAuthorizeResponse {
  user: {
    id: string;
    username: string;
    type?: string;
    token?: string;
    accessToken?: string;
    refreshToken?: string | null;
  };
  serverSettings?: {
    version?: string;
  };
}

export type AbsLoginResponse = AbsAuthorizeResponse;

// --- Nuvio / Stremio Addon Protocol types ---

export interface StremioCatalogExtra {
  name: 'search' | 'genre' | 'skip' | string;
  isRequired?: boolean;
  options?: string[];
  optionsLimit?: number;
}

export interface StremioCatalogDescriptor {
  type: string;
  id: string;
  name: string;
  extra?: StremioCatalogExtra[];
}

export interface StremioResourceDescriptor {
  name: 'catalog' | 'meta' | 'stream' | 'subtitles' | string;
  types: string[];
  idPrefixes?: string[];
}

export interface StremioManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo?: string;
  resources: Array<string | StremioResourceDescriptor>;
  types: string[];
  idPrefixes?: string[];
  catalogs: StremioCatalogDescriptor[];
  behaviorHints?: {
    configurable?: boolean;
    configurationRequired?: boolean;
    adult?: boolean;
    p2p?: boolean;
  };
}

export interface StremioMetaLink {
  name: string;
  category: string;
  url: string;
}

export interface StremioMetaPreview {
  id: string;
  type: string;
  name: string;
  poster?: string;
  posterShape?: 'square' | 'poster' | 'landscape';
  background?: string;
  description?: string;
  releaseInfo?: string;
  genres?: string[];
  runtime?: string;
  writer?: string[];
  cast?: string[];
  links?: StremioMetaLink[];
}

export interface StremioMetaDetail extends StremioMetaPreview {
  language?: string;
  website?: string;
  behaviorHints?: {
    defaultVideoId?: string;
  };
}

export interface StremioStream {
  name?: string;
  title?: string;
  description?: string;
  url?: string;
  externalUrl?: string;
  behaviorHints?: {
    notWebReady?: boolean;
    bingeGroup?: string;
    filename?: string;
    videoSize?: number;
    proxyHeaders?: {
      request?: Record<string, string>;
      response?: Record<string, string>;
    };
  };
}
