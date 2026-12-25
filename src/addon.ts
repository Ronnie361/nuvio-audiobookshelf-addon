import { AudiobookshelfClient, encodeAbsFilter, type LibraryContentSummary } from './absClient.js';
import type {
  AbsAudioFile,
  AbsLibrary,
  AbsLibraryFilterData,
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
export const ADDON_VERSION = '1.2.1';
export const ADDON_NAME = 'Audiobookshelf';
export const ADDON_TYPE = 'audiobook';
export const EBOOK_TYPE = 'ebook';
export const COMIC_TYPE = 'comic';
export const MANGA_TYPE = 'manga';
export const SUPPORTED_TYPES = [ADDON_TYPE, EBOOK_TYPE, COMIC_TYPE, MANGA_TYPE] as const;
export type SupportedMediaType = (typeof SUPPORTED_TYPES)[number];
export type ReadingMediaType = typeof EBOOK_TYPE | typeof COMIC_TYPE | typeof MANGA_TYPE;

export const ID_PREFIX = 'abs:';
export const CONTINUE_LISTENING_CATALOG_ID = 'abs-continue-listening';
export const CONTINUE_READING_CATALOG_ID = 'abs-continue-reading';
export const LIBRARY_CATALOG_PREFIX = 'abs-lib-';
export const EBOOK_LIBRARY_CATALOG_PREFIX = 'abs-ebook-lib-';
export const COMIC_LIBRARY_CATALOG_PREFIX = 'abs-comic-lib-';
export const MANGA_LIBRARY_CATALOG_PREFIX = 'abs-manga-lib-';
export const AUTHOR_FILTER_PREFIX = 'Author: ';
export const SERIES_FILTER_PREFIX = 'Series: ';
export const CATALOG_PAGE_SIZE = 50;
const MAX_FILTER_OPTIONS = 150;

const MANGA_NAME_RE = /\b(manga|manhwa|manhua|webtoons?)\b/i;
const COMIC_NAME_RE = /\b(comics?|graphic\s*novels?|bande\s*dessin[eé]e)\b/i;
const EBOOK_NAME_RE = /\b(e-?books?|books?|reading|novels?|light\s*novels?)\b/i;
const COMIC_FORMATS = new Set(['cbz', 'cbr']);

export interface ParsedCatalogExtra {
  search?: string;
  genre?: string;
  skip: number;
}

export function isSupportedMediaType(type: string): type is SupportedMediaType {
  return (SUPPORTED_TYPES as readonly string[]).includes(type);
}

export function isReadingType(type: string): type is ReadingMediaType {
  return type === EBOOK_TYPE || type === COMIC_TYPE || type === MANGA_TYPE;
}

/**
 * Classifies the reading media type for an ebook/comic/manga library based on
 * its name and sample file format (e.g. CBZ/CBR).
 */
export function classifyReadingLibraryType(
  libraryName: string,
  sampleEbookFormat?: string,
): ReadingMediaType {
  if (MANGA_NAME_RE.test(libraryName)) {
    return MANGA_TYPE;
  }
  if (COMIC_NAME_RE.test(libraryName)) {
    return COMIC_TYPE;
  }
  if (sampleEbookFormat && COMIC_FORMATS.has(sampleEbookFormat.toLowerCase())) {
    return COMIC_TYPE;
  }
  return EBOOK_TYPE;
}

function catalogPrefixForType(type: SupportedMediaType): string {
  switch (type) {
    case MANGA_TYPE:
      return MANGA_LIBRARY_CATALOG_PREFIX;
    case COMIC_TYPE:
      return COMIC_LIBRARY_CATALOG_PREFIX;
    case EBOOK_TYPE:
      return EBOOK_LIBRARY_CATALOG_PREFIX;
    default:
      return LIBRARY_CATALOG_PREFIX;
  }
}

export function parseLibraryCatalogId(
  catalogId: string,
): { libraryId: string; mode: 'audiobook' | ReadingMediaType } | null {
  if (catalogId.startsWith(MANGA_LIBRARY_CATALOG_PREFIX)) {
    const libraryId = catalogId.slice(MANGA_LIBRARY_CATALOG_PREFIX.length);
    return libraryId ? { libraryId, mode: MANGA_TYPE } : null;
  }
  if (catalogId.startsWith(COMIC_LIBRARY_CATALOG_PREFIX)) {
    const libraryId = catalogId.slice(COMIC_LIBRARY_CATALOG_PREFIX.length);
    return libraryId ? { libraryId, mode: COMIC_TYPE } : null;
  }
  if (catalogId.startsWith(EBOOK_LIBRARY_CATALOG_PREFIX)) {
    const libraryId = catalogId.slice(EBOOK_LIBRARY_CATALOG_PREFIX.length);
    return libraryId ? { libraryId, mode: EBOOK_TYPE } : null;
  }
  if (catalogId.startsWith(LIBRARY_CATALOG_PREFIX)) {
    const libraryId = catalogId.slice(LIBRARY_CATALOG_PREFIX.length);
    return libraryId ? { libraryId, mode: ADDON_TYPE } : null;
  }
  return null;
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

export function itemHasAudio(item: AbsLibraryItem): boolean {
  if ((item.media?.numAudioFiles ?? 0) > 0) return true;
  if ((item.media?.numTracks ?? 0) > 0) return true;
  if (Array.isArray(item.media?.audioFiles) && item.media.audioFiles.length > 0) return true;
  return (item.media?.duration ?? 0) > 0;
}

export function itemHasEbook(item: AbsLibraryItem): boolean {
  return Boolean(item.media?.ebookFile || item.media?.ebookFormat);
}

function getEbookFormat(item: AbsLibraryItem): string | undefined {
  const raw = item.media?.ebookFile?.ebookFormat || item.media?.ebookFormat || item.media?.ebookFile?.metadata?.ext;
  if (!raw) return undefined;
  return raw.replace(/^\./, '').trim().toUpperCase() || undefined;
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

function formatProgressLine(
  progress?: AbsMediaProgress | null,
  totalDuration?: number,
  readingMode = false,
): string | undefined {
  if (!progress) return undefined;

  if (readingMode) {
    const rawRatio = typeof progress.ebookProgress === 'number' && progress.ebookProgress > 0
      ? progress.ebookProgress
      : progress.progress ?? 0;
    const pct = Math.min(100, Math.max(0, Math.round(rawRatio * 100)));
    if (progress.isFinished || pct >= 100) {
      return 'Reading Progress: Finished (100%)';
    }
    if (pct > 0) {
      return `Reading Progress: ${pct}%`;
    }
    return undefined;
  }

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

function buildFilterOptions(filterData: AbsLibraryFilterData, includeSeries: boolean): string[] {
  const genres = Array.from(new Set(filterData.genres.map((g) => g.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
  const series = includeSeries
    ? Array.from(new Set((filterData.series ?? []).map((s) => s.name.trim()).filter(Boolean)))
        .sort((a, b) => a.localeCompare(b))
        .map((name) => `${SERIES_FILTER_PREFIX}${name}`)
    : [];
  const authors = Array.from(new Set(filterData.authors.map((a) => a.name.trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => `${AUTHOR_FILTER_PREFIX}${name}`);

  return [...genres, ...series, ...authors].slice(0, MAX_FILTER_OPTIONS);
}

function buildLibraryCatalogExtra(options: string[]): StremioCatalogExtra[] {
  const extra: StremioCatalogExtra[] = [{ name: 'search', isRequired: false }];
  if (options.length > 0) {
    extra.push({
      name: 'genre',
      isRequired: false,
      options,
    });
  }
  extra.push({ name: 'skip', isRequired: false });
  return extra;
}

export function buildUnconfiguredManifest(logoUrl?: string): StremioManifest {
  const types = [...SUPPORTED_TYPES];
  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description:
      'Browse and stream your Audiobookshelf audiobooks, ebooks, comics, and manga in Nuvio. Open the configuration page to connect your server.',
    ...(logoUrl ? { logo: logoUrl } : {}),
    resources: [
      { name: 'catalog', types },
      { name: 'meta', types, idPrefixes: [ID_PREFIX] },
      { name: 'stream', types, idPrefixes: [ID_PREFIX] },
    ],
    types,
    idPrefixes: [ID_PREFIX],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: true,
    },
  };
}

interface InspectedLibrary {
  library: AbsLibrary;
  filterData: AbsLibraryFilterData;
  summary: LibraryContentSummary;
}

export async function buildManifest(
  client: AudiobookshelfClient,
  config: ResolvedAddonConfig,
  logoUrl?: string,
): Promise<StremioManifest> {
  const libraries = await client.getBookLibraries();

  const inspected: InspectedLibrary[] = await Promise.all(
    libraries.map(async (library) => {
      const [filterData, summary] = await Promise.all([
        client
          .getLibraryFilterData(library.id)
          .catch((): AbsLibraryFilterData => ({ authors: [], genres: [], series: [] })),
        config.includeEbooks
          ? client.getLibraryContentSummary(library).catch(
              (): LibraryContentSummary => ({
                totalItems: 1,
                hasAudio: true,
                hasEbooks: false,
              }),
            )
          : Promise.resolve<LibraryContentSummary>({ totalItems: 1, hasAudio: true, hasEbooks: false }),
      ]);
      return { library, filterData, summary };
    }),
  );

  const audioCatalogs: StremioCatalogDescriptor[] = [];
  const readingCatalogs: StremioCatalogDescriptor[] = [];
  const activeTypes = new Set<SupportedMediaType>();

  for (const { library, filterData, summary } of inspected) {
    const audioOptions = buildFilterOptions(filterData, false);
    const readingOptions = buildFilterOptions(filterData, true);

    const isEmptyLibrary = summary.totalItems === 0;
    const emptyReadingGuess =
      isEmptyLibrary &&
      config.includeEbooks &&
      (MANGA_NAME_RE.test(library.name) || COMIC_NAME_RE.test(library.name) || EBOOK_NAME_RE.test(library.name));

    const hasAudio = summary.hasAudio || (isEmptyLibrary && !emptyReadingGuess) || (!summary.hasEbooks && !emptyReadingGuess);
    const hasEbooks = config.includeEbooks && (summary.hasEbooks || emptyReadingGuess);

    if (hasAudio) {
      activeTypes.add(ADDON_TYPE);
      audioCatalogs.push({
        type: ADDON_TYPE,
        id: `${LIBRARY_CATALOG_PREFIX}${library.id}`,
        name: library.name,
        extra: buildLibraryCatalogExtra(audioOptions),
      });
    }

    if (hasEbooks) {
      const readingType = classifyReadingLibraryType(library.name, summary.sampleEbookFormat);
      activeTypes.add(readingType);
      const prefix = catalogPrefixForType(readingType);
      const catalogName = hasAudio ? `${library.name} (Ebooks)` : library.name;
      readingCatalogs.push({
        type: readingType,
        id: `${prefix}${library.id}`,
        name: catalogName,
        extra: buildLibraryCatalogExtra(readingOptions),
      });
    }
  }

  const catalogs: StremioCatalogDescriptor[] = [];

  if (config.includeContinueListening && (activeTypes.has(ADDON_TYPE) || audioCatalogs.length > 0)) {
    activeTypes.add(ADDON_TYPE);
    catalogs.push({
      type: ADDON_TYPE,
      id: CONTINUE_LISTENING_CATALOG_ID,
      name: 'Continue Listening',
      extra: [{ name: 'skip', isRequired: false }],
    });
  }

  catalogs.push(...audioCatalogs);

  if (config.includeContinueListening && config.includeEbooks && readingCatalogs.length > 0) {
    activeTypes.add(EBOOK_TYPE);
    catalogs.push({
      type: EBOOK_TYPE,
      id: CONTINUE_READING_CATALOG_ID,
      name: 'Continue Reading',
      extra: [{ name: 'skip', isRequired: false }],
    });
  }

  catalogs.push(...readingCatalogs);

  if (activeTypes.size === 0) {
    activeTypes.add(ADDON_TYPE);
  }

  const orderedTypes = SUPPORTED_TYPES.filter((t) => activeTypes.has(t));

  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: ADDON_NAME,
    description:
      'Browse, search, and stream your Audiobookshelf audiobooks, ebooks, comics, and manga in Nuvio.',
    ...(logoUrl ? { logo: logoUrl } : {}),
    resources: [
      { name: 'catalog', types: orderedTypes },
      { name: 'meta', types: orderedTypes, idPrefixes: [ID_PREFIX] },
      { name: 'stream', types: orderedTypes, idPrefixes: [ID_PREFIX] },
    ],
    types: orderedTypes,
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
  mediaType: SupportedMediaType = ADDON_TYPE,
): StremioMetaPreview {
  const metadata = item.media?.metadata ?? {};
  const authors = getAuthors(item);
  const narrators = getNarrators(item);
  const seriesLabel = getSeriesLabel(item);
  const coverUrl = client.buildCoverUrl(item.id, 600);
  const readingMode = isReadingType(mediaType);
  const ebookFormat = getEbookFormat(item);
  const runtime = readingMode ? ebookFormat : formatDuration(item.media?.duration);

  const summaryParts: string[] = [];
  if (authors.length > 0) summaryParts.push(`By ${authors.join(', ')}`);
  if (seriesLabel) summaryParts.push(seriesLabel);
  if (readingMode && ebookFormat) summaryParts.push(ebookFormat);
  const progressLine = formatProgressLine(item.userMediaProgress, item.media?.duration, readingMode);
  if (progressLine) summaryParts.push(progressLine);

  const rawDesc = metadata.descriptionPlain || (metadata.description ? stripHtml(metadata.description) : '');
  const description = [summaryParts.join(' • '), rawDesc].filter(Boolean).join('\n\n') || undefined;

  return {
    id: `${ID_PREFIX}${item.id}`,
    type: mediaType,
    name: metadata.title || (readingMode ? 'Untitled Book' : 'Untitled Audiobook'),
    poster: coverUrl,
    posterShape: readingMode ? 'poster' : 'square',
    background: client.buildCoverUrl(item.id, 1000),
    description,
    releaseInfo: metadata.publishedYear || undefined,
    genres: Array.isArray(metadata.genres) && metadata.genres.length > 0 ? metadata.genres : undefined,
    runtime,
    writer: authors.length > 0 ? authors : undefined,
    cast: !readingMode && narrators.length > 0 ? narrators : undefined,
  };
}

export async function handleCatalog(
  client: AudiobookshelfClient,
  catalogId: string,
  extra: ParsedCatalogExtra,
  requestedType: SupportedMediaType = ADDON_TYPE,
): Promise<{ metas: StremioMetaPreview[] }> {
  if (catalogId === CONTINUE_LISTENING_CATALOG_ID) {
    const items = (await client.getItemsInProgress(50)).filter((item) => itemHasAudio(item));
    const paged = extra.skip > 0 ? items.slice(extra.skip, extra.skip + CATALOG_PAGE_SIZE) : items;
    return {
      metas: paged.map((item) => mapItemToMetaPreview(item, client, ADDON_TYPE)),
    };
  }

  if (catalogId === CONTINUE_READING_CATALOG_ID) {
    const items = (await client.getItemsInProgress(50)).filter(
      (item) => itemHasEbook(item) || (item.userMediaProgress?.ebookProgress ?? 0) > 0,
    );
    const paged = extra.skip > 0 ? items.slice(extra.skip, extra.skip + CATALOG_PAGE_SIZE) : items;
    return {
      metas: paged.map((item) => mapItemToMetaPreview(item, client, EBOOK_TYPE)),
    };
  }

  const parsedCatalog = parseLibraryCatalogId(catalogId);
  if (!parsedCatalog) {
    return { metas: [] };
  }

  const { libraryId, mode } = parsedCatalog;
  const readingMode = isReadingType(mode);
  const itemMediaType: SupportedMediaType = readingMode ? mode : requestedType;

  if (extra.search) {
    let matchedItems = await client.searchLibrary(libraryId, extra.search, CATALOG_PAGE_SIZE);
    if (readingMode) {
      matchedItems = matchedItems.filter((item) => itemHasEbook(item));
    } else {
      matchedItems = matchedItems.filter((item) => itemHasAudio(item));
    }
    const paged = extra.skip > 0 ? matchedItems.slice(extra.skip, extra.skip + CATALOG_PAGE_SIZE) : matchedItems;
    return {
      metas: paged.map((item) => mapItemToMetaPreview(item, client, itemMediaType)),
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
    } else if (extra.genre.startsWith(SERIES_FILTER_PREFIX)) {
      const targetSeriesName = extra.genre.slice(SERIES_FILTER_PREFIX.length).trim().toLowerCase();
      const filterData = await client.getLibraryFilterData(libraryId);
      const series = (filterData.series ?? []).find((s) => s.name.trim().toLowerCase() === targetSeriesName);
      if (!series) {
        return { metas: [] };
      }
      filter = encodeAbsFilter('series', series.id);
    } else {
      filter = encodeAbsFilter('genres', extra.genre);
    }
  } else if (readingMode) {
    // When listing a reading catalog without another ABS filter, fetch only ebook/comic/manga items server-side
    filter = encodeAbsFilter('ebooks', 'ebook');
  }

  const response = await client.getLibraryItems(libraryId, {
    limit: CATALOG_PAGE_SIZE,
    page,
    sort: 'media.metadata.title',
    desc: false,
    filter,
  });

  let results = response.results ?? [];
  if (readingMode) {
    results = results.filter((item) => itemHasEbook(item));
  } else {
    results = results.filter((item) => itemHasAudio(item));
  }

  return {
    metas: results.map((item) => mapItemToMetaPreview(item, client, itemMediaType)),
  };
}

export async function handleMeta(
  client: AudiobookshelfClient,
  rawId: string,
  requestedType: SupportedMediaType = ADDON_TYPE,
): Promise<{ meta: StremioMetaDetail | null }> {
  const itemId = extractItemId(rawId);
  if (!itemId) {
    return { meta: null };
  }

  const [item, progress] = await Promise.all([
    client.getItem(itemId),
    client.getItemProgress(itemId).catch(() => null),
  ]);

  const readingMode = isReadingType(requestedType);
  const metadata = item.media?.metadata ?? {};
  const authors = getAuthors(item);
  const narrators = getNarrators(item);
  const seriesLabel = getSeriesLabel(item);
  const ebookFormat = getEbookFormat(item);
  const ebookSize = formatBytes(item.media?.ebookFile?.metadata?.size);
  const runtime = readingMode ? ebookFormat : formatDuration(item.media?.duration);

  const headerLines: string[] = [];
  if (authors.length > 0) headerLines.push(`Author: ${authors.join(', ')}`);
  if (!readingMode && narrators.length > 0) headerLines.push(`Narrator: ${narrators.join(', ')}`);
  if (seriesLabel) headerLines.push(`Series: ${seriesLabel}`);
  if (readingMode && ebookFormat) {
    headerLines.push(ebookSize ? `Format: ${ebookFormat} (${ebookSize})` : `Format: ${ebookFormat}`);
  } else if (runtime) {
    headerLines.push(`Length: ${runtime}`);
  }
  const progressLine = formatProgressLine(progress ?? item.userMediaProgress, item.media?.duration, readingMode);
  if (progressLine) headerLines.push(progressLine);

  const bodyText = metadata.descriptionPlain || (metadata.description ? stripHtml(metadata.description) : '');

  const chapters = !readingMode ? item.media?.chapters ?? [] : [];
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
  const libraryCatalogId = `${catalogPrefixForType(requestedType)}${item.libraryId}`;
  for (const genre of metadata.genres ?? []) {
    links.push({
      name: genre,
      category: 'Genres',
      url: `stremio:///discover/${encodeURIComponent(requestedType)}/${encodeURIComponent(libraryCatalogId)}?genre=${encodeURIComponent(genre)}`,
    });
  }
  for (const author of authors) {
    links.push({
      name: author,
      category: 'Authors',
      url: `stremio:///discover/${encodeURIComponent(requestedType)}/${encodeURIComponent(libraryCatalogId)}?genre=${encodeURIComponent(`${AUTHOR_FILTER_PREFIX}${author}`)}`,
    });
  }

  const baseTitle = metadata.title || (readingMode ? 'Untitled Book' : 'Untitled Audiobook');
  const title = metadata.subtitle ? `${baseTitle}: ${metadata.subtitle}` : baseTitle;

  const meta: StremioMetaDetail = {
    id: `${ID_PREFIX}${item.id}`,
    type: requestedType,
    name: title,
    poster: client.buildCoverUrl(item.id, 600),
    posterShape: readingMode ? 'poster' : 'square',
    background: client.buildCoverUrl(item.id, 1200),
    description,
    releaseInfo: metadata.publishedYear || undefined,
    runtime,
    genres: Array.isArray(metadata.genres) && metadata.genres.length > 0 ? metadata.genres : undefined,
    writer: authors.length > 0 ? authors : undefined,
    cast: !readingMode && narrators.length > 0 ? narrators : undefined,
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

export interface StreamReaderContext {
  addonBaseUrl: string;
  configPrefix: string; // '' for .env default mode, or `/${configToken}`
}

function buildEbookExternalStreams(
  item: AbsLibraryItem,
  client: AudiobookshelfClient,
  accessToken: string,
  mediaType: SupportedMediaType,
  readerContext?: StreamReaderContext,
): StremioStream[] {
  const ebookFile = item.media?.ebookFile;
  const format = getEbookFormat(item) ?? 'EBOOK';
  const filename =
    ebookFile?.metadata?.filename || `${item.media?.metadata?.title || 'Book'}.${format.toLowerCase()}`;
  const size = formatBytes(ebookFile?.metadata?.size);
  const detailLine = [filename, size].filter(Boolean).join(' • ');

  const streams: StremioStream[] = [];
  const encodedItemId = encodeURIComponent(item.id);
  const effectiveReadType = isReadingType(mediaType) ? mediaType : EBOOK_TYPE;

  if (readerContext?.addonBaseUrl) {
    const base = `${readerContext.addonBaseUrl}${readerContext.configPrefix}`;
    const readerDesc = `Read in built-in browser reader\n${detailLine}`;
    const downloadDesc = `Open or download ${format} in external reader app\n${detailLine}`;

    streams.push(
      {
        name: `Read in Browser • ${format}`,
        title: readerDesc,
        description: readerDesc,
        externalUrl: `${base}/read/${encodeURIComponent(effectiveReadType)}/${encodedItemId}`,
      },
      {
        name: `Download / App • ${format}`,
        title: downloadDesc,
        description: downloadDesc,
        externalUrl: `${base}/ebook/${encodedItemId}`,
      },
    );

    // Only offer the upstream ABS web UI link when the server URL is not an `/abs` API-only compatibility subpath
    if (!client.hasAbsApiSubpath()) {
      const absWebDesc = `Open in Audiobookshelf Web UI (syncs progress)\n${detailLine}`;
      streams.push({
        name: `ABS Web UI • ${format}`,
        title: absWebDesc,
        description: absWebDesc,
        externalUrl: client.buildWebItemUrl(item.id),
      });
    }
    return streams;
  }

  // Fallback when invoked without an addon base URL
  const downloadDesc = `Open or download ${format} in external reader app\n${detailLine}`;
  if (!client.hasAbsApiSubpath()) {
    const absWebDesc = `Open in Audiobookshelf Web UI\n${detailLine}`;
    streams.push({
      name: `ABS Web UI • ${format}`,
      title: absWebDesc,
      description: absWebDesc,
      externalUrl: client.buildWebItemUrl(item.id),
    });
  }
  streams.push({
    name: `Download • ${format}`,
    title: downloadDesc,
    description: downloadDesc,
    externalUrl: client.buildEbookFileUrl(item.id, accessToken, ebookFile?.ino),
  });
  return streams;
}

export async function handleStream(
  client: AudiobookshelfClient,
  config: ResolvedAddonConfig,
  rawId: string,
  requestedType: SupportedMediaType = ADDON_TYPE,
  readerContext?: StreamReaderContext,
): Promise<{ streams: StremioStream[] }> {
  const itemId = extractItemId(rawId);
  if (!itemId) {
    return { streams: [] };
  }

  const item = await client.getItem(itemId);
  const accessToken = await client.getAccessToken();

  if (isReadingType(requestedType)) {
    if (!itemHasEbook(item)) {
      return { streams: [] };
    }
    return {
      streams: buildEbookExternalStreams(item, client, accessToken, requestedType, readerContext),
    };
  }

  const audioFiles = [...(item.media?.audioFiles ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const streams = audioFiles
    .filter((file) => Boolean(file.ino))
    .map((file, idx) => buildStreamEntry(item, file, idx, audioFiles.length, client, config, accessToken));

  // If an audiobook also has a companion ebook, surface reader links alongside audio tracks
  if (config.includeEbooks && itemHasEbook(item)) {
    streams.push(...buildEbookExternalStreams(item, client, accessToken, EBOOK_TYPE, readerContext));
  }

  return { streams };
}
