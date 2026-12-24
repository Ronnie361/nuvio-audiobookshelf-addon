import { AudiobookshelfClient, encodeAbsFilter } from './absClient.js';
import type {
  AbsAudioFile,
  AbsLibraryItem,
  AbsMediaProgress,
  ResolvedAddonConfig,
  StremioCatalogDescriptor,
  StremioCatalogExtra,
  StremioManifest,
  StremioMetaDetail,
  StremioMetaLink,
  StremioMetaPreview,
  StremioStream,
} from './types.js';

export const ADDON_ID = 'org.nuvio.audiobookshelf';
export const ADDON_VERSION = '1.0.0';
export const ADDON_NAME = 'Audiobookshelf';
export const ADDON_TYPE = 'audiobook';
export const ID_PREFIX = 'abs:';
export const CONTINUE_LISTENING_CATALOG_ID = 'abs-continue-listening';
export const LIBRARY_CATALOG_PREFIX = 'abs-lib-';
export const AUTHOR_FILTER_PREFIX = 'Author: ';
export const CATALOG_PAGE_SIZE = 50;
const MAX_FILTER_OPTIONS = 150;

export interface ParsedCatalogExtra {
  search?: string;
  genre?: string;
  skip: number;
}

/**
 * Parses a Stremio/Nuvio catalog extra segment such as:
 *   "search=dune"
 *   "genre=Author%3A%20Frank%20Herbert&skip=50"
 */
export function parseCatalogExtra(extraSegment?: string): ParsedCatalogExtra {
  const parsed: ParsedCatalogExtra = { skip: 0 };
  if (!extraSegment) return parsed;

  const params = new URLSearchParams(extraSegment);

  const search = params.get('search')?.trim();
  if (search) {
    parsed.search = search;
  }

  const genre = params.get('genre')?.trim();
  if (genre) {
    parsed.genre = genre;
  }

  const skipRaw = params.get('skip');
  if (skipRaw) {
    const num = Number.parseInt(skipRaw, 10);
    if (Number.isFinite(num) && num > 0) {
      parsed.skip = num;
    }
  }

  return parsed;
}

export function stripHtml(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatDuration(seconds?: number): string | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${Math.max(1, minutes)}m`;
}

export function formatTimestamp(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

export function formatBytes(bytes?: number): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unitIdx = 0;
  while (size >= 1024 && unitIdx < units.length - 1) {
    size /= 1024;
    unitIdx++;
  }
  return `${size.toFixed(unitIdx === 0 ? 0 : 1)} ${units[unitIdx]}`;
}

export function extractItemId(rawId: string): string | null {
  const decoded = decodeURIComponent(rawId);
  if (!decoded.startsWith(ID_PREFIX)) {
    return null;
  }
  const itemId = decoded.slice(ID_PREFIX.length).trim();
  return itemId.length > 0 ? itemId : null;
}

function getAuthors(item: AbsLibraryItem): string[] {
  const meta = item.media?.metadata;
  if (!meta) return [];
  if (Array.isArray(meta.authors) && meta.authors.length > 0) {
    return meta.authors.map((a) => a.name).filter(Boolean);
  }
  if (meta.authorName) {
    return meta.authorName
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function getNarrators(item: AbsLibraryItem): string[] {
  const meta = item.media?.metadata;
  if (!meta) return [];
  if (Array.isArray(meta.narrators) && meta.narrators.length > 0) {
    return meta.narrators.map((n) => n.trim()).filter(Boolean);
  }
  if (meta.narratorName) {
    return meta.narratorName
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function getSeriesLabel(item: AbsLibraryItem): string | undefined {
  const meta = item.media?.metadata;
  if (!meta) return undefined;
  if (Array.isArray(meta.series) && meta.series.length > 0) {
    return meta.series
      .map((s) => (s.sequence ? `${s.name} #${s.sequence}` : s.name))
      .join(', ');
  }
  return meta.seriesName || undefined;
}

function formatProgressLine(progress?: AbsMediaProgress | null, totalDuration?: number): string | undefined {
  if (!progress) return undefined;
  const pct = Math.min(100, Math.max(0, Math.round((progress.progress ?? 0) * 100)));
  if (progress.isFinished || pct >= 100) {
    return 'Progress: Finished (100%)';
  }
  const duration = progress.duration || totalDuration || 0;
  const remainingSec = duration > 0 ? Math.max(0, duration - (progress.currentTime ?? 0)) : 0;
  const remainingText = formatDuration(remainingSec);
  const currentText = formatTimestamp(progress.currentTime ?? 0);
  return remainingText
    ? `Progress: ${pct}% (${currentText} • ${remainingText} left)`
    : `Progress: ${pct}% (${currentText})`;
}

export function buildUnconfiguredManifest(logoUrl?: string): StremioManifest {
  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description:
      'Browse and stream your Audiobookshelf libraries in Nuvio. Open the configuration page to connect your Audiobookshelf server.',
    ...(logoUrl ? { logo: logoUrl } : {}),
    resources: [
      { name: 'catalog', types: [ADDON_TYPE] },
      { name: 'meta', types: [ADDON_TYPE], idPrefixes: [ID_PREFIX] },
      { name: 'stream', types: [ADDON_TYPE], idPrefixes: [ID_PREFIX] },
    ],
    types: [ADDON_TYPE],
    idPrefixes: [ID_PREFIX],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: true,
    },
  };
}

export async function buildManifest(
  client: AudiobookshelfClient,
  config: ResolvedAddonConfig,
  logoUrl?: string,
): Promise<StremioManifest> {
  const libraries = await client.getBookLibraries();
  const catalogs: StremioCatalogDescriptor[] = [];

  if (config.includeContinueListening) {
    catalogs.push({
      type: ADDON_TYPE,
      id: CONTINUE_LISTENING_CATALOG_ID,
      name: 'Continue Listening',
      extra: [{ name: 'skip', isRequired: false }],
    });
  }

  const filterResults = await Promise.all(
    libraries.map(async (library) => {
      try {
        const filterData = await client.getLibraryFilterData(library.id);
        return { library, filterData };
      } catch {
        return { library, filterData: { authors: [], genres: [] } };
      }
    }),
  );

  for (const { library, filterData } of filterResults) {
    const genres = Array.from(new Set(filterData.genres.map((g) => g.trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b),
    );
    const authors = Array.from(
      new Set(filterData.authors.map((a) => a.name.trim()).filter(Boolean)),
    )
      .sort((a, b) => a.localeCompare(b))
      .map((name) => `${AUTHOR_FILTER_PREFIX}${name}`);

    const combinedOptions = [...genres, ...authors].slice(0, MAX_FILTER_OPTIONS);

    const extra: StremioCatalogExtra[] = [{ name: 'search', isRequired: false }];
    if (combinedOptions.length > 0) {
      extra.push({
        name: 'genre',
        isRequired: false,
        options: combinedOptions,
      });
    }
    extra.push({ name: 'skip', isRequired: false });

    catalogs.push({
      type: ADDON_TYPE,
      id: `${LIBRARY_CATALOG_PREFIX}${library.id}`,
      name: library.name,
      extra,
    });
  }

  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description: 'Browse, search, and stream your Audiobookshelf audiobook libraries in Nuvio.',
    ...(logoUrl ? { logo: logoUrl } : {}),
    resources: [
      { name: 'catalog', types: [ADDON_TYPE] },
      { name: 'meta', types: [ADDON_TYPE], idPrefixes: [ID_PREFIX] },
      { name: 'stream', types: [ADDON_TYPE], idPrefixes: [ID_PREFIX] },
    ],
    types: [ADDON_TYPE],
    idPrefixes: [ID_PREFIX],
    catalogs,
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
    },
  };
}

export function mapItemToMetaPreview(
  item: AbsLibraryItem,
  client: AudiobookshelfClient,
): StremioMetaPreview {
  const metadata = item.media?.metadata ?? {};
  const authors = getAuthors(item);
  const narrators = getNarrators(item);
  const seriesLabel = getSeriesLabel(item);
  const coverUrl = client.buildCoverUrl(item.id, 600);
  const runtime = formatDuration(item.media?.duration);

  const summaryParts: string[] = [];
  if (authors.length > 0) summaryParts.push(`By ${authors.join(', ')}`);
  if (seriesLabel) summaryParts.push(seriesLabel);
  const progressLine = formatProgressLine(item.userMediaProgress, item.media?.duration);
  if (progressLine) summaryParts.push(progressLine);

  const rawDesc = metadata.descriptionPlain || (metadata.description ? stripHtml(metadata.description) : '');
  const description = [summaryParts.join(' • '), rawDesc].filter(Boolean).join('\n\n') || undefined;

  return {
    id: `${ID_PREFIX}${item.id}`,
    type: ADDON_TYPE,
    name: metadata.title || 'Untitled Audiobook',
    poster: coverUrl,
    posterShape: 'square',
    background: client.buildCoverUrl(item.id, 1000),
    description,
    releaseInfo: metadata.publishedYear || undefined,
    genres: Array.isArray(metadata.genres) && metadata.genres.length > 0 ? metadata.genres : undefined,
    runtime,
    writer: authors.length > 0 ? authors : undefined,
    cast: narrators.length > 0 ? narrators : undefined,
  };
}

export async function handleCatalog(
  client: AudiobookshelfClient,
  catalogId: string,
  extra: ParsedCatalogExtra,
): Promise<{ metas: StremioMetaPreview[] }> {
  if (catalogId === CONTINUE_LISTENING_CATALOG_ID) {
    const items = await client.getItemsInProgress(50);
    const paged = extra.skip > 0 ? items.slice(extra.skip, extra.skip + CATALOG_PAGE_SIZE) : items;
    return {
      metas: paged.map((item) => mapItemToMetaPreview(item, client)),
    };
  }

  if (!catalogId.startsWith(LIBRARY_CATALOG_PREFIX)) {
    return { metas: [] };
  }

  const libraryId = catalogId.slice(LIBRARY_CATALOG_PREFIX.length);
  if (!libraryId) {
    return { metas: [] };
  }

  if (extra.search) {
    const matchedItems = await client.searchLibrary(libraryId, extra.search, CATALOG_PAGE_SIZE);
    const paged = extra.skip > 0 ? matchedItems.slice(extra.skip, extra.skip + CATALOG_PAGE_SIZE) : matchedItems;
    return {
      metas: paged.map((item) => mapItemToMetaPreview(item, client)),
    };
  }

  const page = Math.floor(extra.skip / CATALOG_PAGE_SIZE);
  let filter: string | undefined;

  if (extra.genre) {
    if (extra.genre.startsWith(AUTHOR_FILTER_PREFIX)) {
      const targetAuthorName = extra.genre.slice(AUTHOR_FILTER_PREFIX.length).trim().toLowerCase();
      const filterData = await client.getLibraryFilterData(libraryId);
      const author = filterData.authors.find((a) => a.name.trim().toLowerCase() === targetAuthorName);
      if (!author) {
        return { metas: [] };
      }
      filter = encodeAbsFilter('authors', author.id);
    } else {
      filter = encodeAbsFilter('genres', extra.genre);
    }
  }

  const response = await client.getLibraryItems(libraryId, {
    limit: CATALOG_PAGE_SIZE,
    page,
    sort: 'media.metadata.title',
    desc: false,
    filter,
  });

  return {
    metas: (response.results ?? []).map((item) => mapItemToMetaPreview(item, client)),
  };
}

export async function handleMeta(
  client: AudiobookshelfClient,
  rawId: string,
): Promise<{ meta: StremioMetaDetail | null }> {
  const itemId = extractItemId(rawId);
  if (!itemId) {
    return { meta: null };
  }

  const [item, progress] = await Promise.all([
    client.getItem(itemId),
    client.getItemProgress(itemId).catch(() => null),
  ]);

  const metadata = item.media?.metadata ?? {};
  const authors = getAuthors(item);
  const narrators = getNarrators(item);
  const seriesLabel = getSeriesLabel(item);
  const runtime = formatDuration(item.media?.duration);

  const headerLines: string[] = [];
  if (authors.length > 0) headerLines.push(`Author: ${authors.join(', ')}`);
  if (narrators.length > 0) headerLines.push(`Narrator: ${narrators.join(', ')}`);
  if (seriesLabel) headerLines.push(`Series: ${seriesLabel}`);
  if (runtime) headerLines.push(`Length: ${runtime}`);
  const progressLine = formatProgressLine(progress ?? item.userMediaProgress, item.media?.duration);
  if (progressLine) headerLines.push(progressLine);

  const bodyText = metadata.descriptionPlain || (metadata.description ? stripHtml(metadata.description) : '');

  const chapters = item.media?.chapters ?? [];
  let chapterSection = '';
  if (chapters.length > 0) {
    const previewChapters = chapters.slice(0, 15).map((ch) => `• ${formatTimestamp(ch.start)} — ${ch.title}`);
    if (chapters.length > 15) {
      previewChapters.push(`… and ${chapters.length - 15} more chapters`);
    }
    chapterSection = `Chapters (${chapters.length}):\n${previewChapters.join('\n')}`;
  }

  const description = [headerLines.join('\n'), bodyText, chapterSection].filter(Boolean).join('\n\n') || undefined;

  const links: StremioMetaLink[] = [];
  const libraryCatalogId = `${LIBRARY_CATALOG_PREFIX}${item.libraryId}`;
  for (const genre of metadata.genres ?? []) {
    links.push({
      name: genre,
      category: 'Genres',
      url: `stremio:///discover/${encodeURIComponent(ADDON_TYPE)}/${encodeURIComponent(libraryCatalogId)}?genre=${encodeURIComponent(genre)}`,
    });
  }
  for (const author of authors) {
    links.push({
      name: author,
      category: 'Authors',
      url: `stremio:///discover/${encodeURIComponent(ADDON_TYPE)}/${encodeURIComponent(libraryCatalogId)}?genre=${encodeURIComponent(`${AUTHOR_FILTER_PREFIX}${author}`)}`,
    });
  }

  const title = metadata.subtitle ? `${metadata.title || 'Untitled Audiobook'}: ${metadata.subtitle}` : metadata.title || 'Untitled Audiobook';

  const meta: StremioMetaDetail = {
    id: `${ID_PREFIX}${item.id}`,
    type: ADDON_TYPE,
    name: title,
    poster: client.buildCoverUrl(item.id, 600),
    posterShape: 'square',
    background: client.buildCoverUrl(item.id, 1200),
    description,
    releaseInfo: metadata.publishedYear || undefined,
    runtime,
    genres: Array.isArray(metadata.genres) && metadata.genres.length > 0 ? metadata.genres : undefined,
    writer: authors.length > 0 ? authors : undefined,
    cast: narrators.length > 0 ? narrators : undefined,
    language: metadata.language || undefined,
    links: links.length > 0 ? links : undefined,
  };

  return { meta };
}

function buildStreamEntry(
  item: AbsLibraryItem,
  file: AbsAudioFile,
  index: number,
  total: number,
  client: AudiobookshelfClient,
  config: ResolvedAddonConfig,
  accessToken: string,
): StremioStream {
  const url = client.buildAudioFileUrl(item.id, String(file.ino), accessToken);
  const filename = file.metadata?.filename || `Track ${index + 1}`;
  const cleanTitle = file.metaTags?.tagTitle || filename.replace(/\.[^.]+$/, '');
  const codec = file.codec ? file.codec.toUpperCase() : file.metadata?.ext?.replace(/^\./, '').toUpperCase();
  const bitrate = file.bitRate ? `${Math.round(file.bitRate / 1000)} kbps` : undefined;
  const duration = formatDuration(file.duration);
  const size = formatBytes(file.metadata?.size);

  const metaLine = [codec, bitrate, duration, size].filter(Boolean).join(' • ');
  const streamTitle = metaLine ? `${cleanTitle}\n${metaLine}` : cleanTitle;
  const streamName = total > 1 ? `ABS • Track ${index + 1}/${total}` : 'Audiobookshelf';

  const behaviorHints: NonNullable<StremioStream['behaviorHints']> = {
    bingeGroup: `abs-${item.id}`,
    filename,
    ...(file.metadata?.size ? { videoSize: file.metadata.size } : {}),
  };

  if (config.streamAuthMode === 'header') {
    behaviorHints.notWebReady = true;
    behaviorHints.proxyHeaders = {
      request: {
        Authorization: `Bearer ${accessToken}`,
      },
    };
  }

  return {
    name: streamName,
    title: streamTitle,
    description: streamTitle,
    url,
    behaviorHints,
  };
}

export async function handleStream(
  client: AudiobookshelfClient,
  config: ResolvedAddonConfig,
  rawId: string,
): Promise<{ streams: StremioStream[] }> {
  const itemId = extractItemId(rawId);
  if (!itemId) {
    return { streams: [] };
  }

  const item = await client.getItem(itemId);
  const accessToken = await client.getAccessToken();
  const audioFiles = [...(item.media?.audioFiles ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const streams = audioFiles
    .filter((file) => Boolean(file.ino))
    .map((file, idx) => buildStreamEntry(item, file, idx, audioFiles.length, client, config, accessToken));

  return { streams };
}
