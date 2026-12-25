import path from 'node:path';
import { unzipSync, type Unzipped } from 'fflate';

const naturalCompare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

const MIME_BY_EXT: Record<string, string> = {
  ...IMAGE_MIME_BY_EXT,
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.cbz': 'application/vnd.comicbook+zip',
  '.cbr': 'application/vnd.comicbook-rar',
  '.mobi': 'application/x-mobipocket-ebook',
  '.azw3': 'application/vnd.amazon.ebook',
  '.css': 'text/css; charset=utf-8',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

export function guessMimeType(filename: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? fallback;
}

export function detectFormat(formatHint?: string | null, filename?: string): string {
  const fromHint = (formatHint ?? '').replace(/^\./, '').trim().toLowerCase();
  if (fromHint) return fromHint;
  if (filename) {
    const ext = path.extname(filename).replace(/^\./, '').trim().toLowerCase();
    if (ext) return ext;
  }
  return 'ebook';
}

export interface ParsedCbz {
  pages: Array<{ name: string; mimeType: string; data: Uint8Array }>;
}

export interface ParsedEpubChapter {
  index: number;
  href: string;
  title: string;
  bodyHtml: string;
}

export interface ParsedEpub {
  chapters: ParsedEpubChapter[];
  files: Unzipped;
}

function isIgnoredZipPath(name: string): boolean {
  const normalized = name.replace(/\\/g, '/');
  if (normalized.endsWith('/')) return true;
  if (normalized.startsWith('__MACOSX/')) return true;
  const base = normalized.split('/').pop() ?? '';
  if (base.startsWith('._') || base === '.DS_Store' || base === 'Thumbs.db') return true;
  return false;
}

/**
 * Unzips a CBZ archive and returns naturally-sorted comic/manga image pages.
 */
export function parseCbzBuffer(buffer: Buffer): ParsedCbz {
  const entries = unzipSync(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
  const imageNames = Object.keys(entries)
    .filter((name) => {
      if (isIgnoredZipPath(name)) return false;
      const ext = path.extname(name).toLowerCase();
      return Boolean(IMAGE_MIME_BY_EXT[ext]);
    })
    .sort(naturalCompare);

  const pages = imageNames.map((name) => ({
    name,
    mimeType: IMAGE_MIME_BY_EXT[path.extname(name).toLowerCase()] ?? 'image/jpeg',
    data: entries[name],
  }));

  return { pages };
}

function decodeUtf8(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
}

function parseXmlAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(tag)) !== null) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

function normalizeZipPath(baseDir: string, relativeHref: string): string {
  const cleanHref = decodeURIComponent(relativeHref.split('#')[0].split('?')[0]);
  const joined = baseDir ? path.posix.join(baseDir, cleanHref) : cleanHref;
  return path.posix.normalize(joined).replace(/^\/+/, '');
}

function lookupZipFile(files: Unzipped, targetPath: string): { key: string; data: Uint8Array } | null {
  if (files[targetPath]) {
    return { key: targetPath, data: files[targetPath] };
  }
  const lower = targetPath.toLowerCase();
  for (const key of Object.keys(files)) {
    if (key.toLowerCase() === lower) {
      return { key, data: files[key] };
    }
  }
  return null;
}

function extractBodyAndRewriteAssets(
  xhtml: string,
  chapterPath: string,
  assetBaseUrl: string,
): string {
  const bodyMatch = xhtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  let html = bodyMatch ? bodyMatch[1] : xhtml;

  // Strip scripts, iframes, and inline event handlers for safety
  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  const chapterDir = path.posix.dirname(chapterPath);
  const effectiveDir = chapterDir === '.' ? '' : chapterDir;

  const rewriteUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('mailto:')
    ) {
      return rawUrl;
    }
    const resolved = normalizeZipPath(effectiveDir, trimmed);
    return `${assetBaseUrl}?path=${encodeURIComponent(resolved)}`;
  };

  // Rewrite img src & SVG image href/xlink:href
  html = html.replace(
    /(<(?:img|image)\b[^>]*?\s(?:src|xlink:href|href)\s*=\s*)(["'])([^"']+)\2/gi,
    (_full, prefix: string, quote: string, val: string) => `${prefix}${quote}${rewriteUrl(val)}${quote}`,
  );

  return html.trim();
}

function parseTocTitles(files: Unzipped, opfDir: string, manifestById: Map<string, { href: string; mediaType: string }>): Map<string, string> {
  const titlesByPath = new Map<string, string>();

  // Try NCX first
  for (const item of manifestById.values()) {
    if (item.mediaType.includes('ncx') || item.href.toLowerCase().endsWith('.ncx')) {
      const ncxPath = normalizeZipPath(opfDir, item.href);
      const found = lookupZipFile(files, ncxPath);
      if (!found) continue;
      const ncxDir = path.posix.dirname(found.key);
      const effectiveNcxDir = ncxDir === '.' ? '' : ncxDir;
      const xml = decodeUtf8(found.data);
      const navRe = /<navPoint\b[\s\S]*?<text>([\s\S]*?)<\/text>[\s\S]*?<content\b[^>]*src=["']([^"']+)["'][^>]*>/gi;
      let match: RegExpExecArray | null;
      while ((match = navRe.exec(xml)) !== null) {
        const label = match[1].replace(/<[^>]+>/g, '').trim();
        const src = normalizeZipPath(effectiveNcxDir, match[2]);
        if (label && src && !titlesByPath.has(src)) {
          titlesByPath.set(src, label);
        }
      }
      break;
    }
  }

  return titlesByPath;
}

/**
 * Unzips an EPUB archive and extracts ordered spine chapters with asset URLs rewritten to `assetBaseUrl`.
 */
export function parseEpubBuffer(buffer: Buffer, assetBaseUrl: string): ParsedEpub {
  const files = unzipSync(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));

  const containerEntry = lookupZipFile(files, 'META-INF/container.xml');
  let opfPath = '';
  if (containerEntry) {
    const containerXml = decodeUtf8(containerEntry.data);
    const rootMatch = containerXml.match(/<rootfile\b[^>]*full-path=["']([^"']+)["']/i);
    if (rootMatch) {
      opfPath = rootMatch[1].replace(/^\/+/, '');
    }
  }
  if (!opfPath) {
    opfPath = Object.keys(files).find((k) => k.toLowerCase().endsWith('.opf')) ?? '';
  }

  const manifestById = new Map<string, { href: string; mediaType: string }>();
  const spineIds: string[] = [];
  const opfEntry = opfPath ? lookupZipFile(files, opfPath) : null;
  const opfDir = opfEntry ? (path.posix.dirname(opfEntry.key) === '.' ? '' : path.posix.dirname(opfEntry.key)) : '';

  if (opfEntry) {
    const opfXml = decodeUtf8(opfEntry.data);
    const itemRe = /<item\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRe.exec(opfXml)) !== null) {
      const attrs = parseXmlAttrs(m[0]);
      if (attrs.id && attrs.href) {
        manifestById.set(attrs.id, {
          href: attrs.href,
          mediaType: attrs['media-type'] ?? '',
        });
      }
    }

    const itemrefRe = /<itemref\b[^>]*>/gi;
    while ((m = itemrefRe.exec(opfXml)) !== null) {
      const attrs = parseXmlAttrs(m[0]);
      if (attrs.idref) {
        spineIds.push(attrs.idref);
      }
    }
  }

  const tocTitles = parseTocTitles(files, opfDir, manifestById);
  const chapters: ParsedEpubChapter[] = [];

  if (spineIds.length > 0) {
    for (const idref of spineIds) {
      const entry = manifestById.get(idref);
      if (!entry) continue;
      const chapterPath = normalizeZipPath(opfDir, entry.href);
      const found = lookupZipFile(files, chapterPath);
      if (!found) continue;
      const xhtml = decodeUtf8(found.data);
      const bodyHtml = extractBodyAndRewriteAssets(xhtml, found.key, assetBaseUrl);
      const headingMatch = bodyHtml.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
      const headingText = headingMatch ? headingMatch[1].replace(/<[^>]+>/g, '').trim() : '';
      const title =
        tocTitles.get(found.key) ||
        tocTitles.get(chapterPath) ||
        headingText ||
        `Section ${chapters.length + 1}`;

      chapters.push({
        index: chapters.length,
        href: found.key,
        title,
        bodyHtml,
      });
    }
  } else {
    // Fallback if OPF spine is missing: sort all html/xhtml files naturally
    const htmlKeys = Object.keys(files)
      .filter((k) => !isIgnoredZipPath(k) && /\.(xhtml|html|htm)$/i.test(k))
      .sort(naturalCompare);
    for (const key of htmlKeys) {
      const xhtml = decodeUtf8(files[key]);
      chapters.push({
        index: chapters.length,
        href: key,
        title: `Section ${chapters.length + 1}`,
        bodyHtml: extractBodyAndRewriteAssets(xhtml, key, assetBaseUrl),
      });
    }
  }

  return { chapters, files };
}

interface ArchiveCacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Small bounded LRU cache so page/chapter turns don't re-download the book from ABS on every request.
 */
export class ReaderArchiveCache {
  private readonly store = new Map<string, ArchiveCacheEntry<unknown>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(maxEntries = 4, ttlSeconds = 300) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlSeconds * 1000;
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value as T;
  }

  set<T>(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface RenderReaderParams {
  itemId: string;
  title: string;
  author?: string;
  mediaType: string;
  format: string;
  downloadUrl: string;
  inlineUrl: string;
  pageBaseUrl?: string;
  pageCount?: number;
  chapters?: Array<{ index: number; title: string }>;
  chapterBaseUrl?: string;
}

export function renderReaderHtml(params: RenderReaderParams): string {
  const safeTitle = escapeHtml(params.title);
  const safeAuthor = params.author ? escapeHtml(params.author) : '';
  const fmt = params.format.toUpperCase();
  const isManga = params.mediaType === 'manga';

  if (params.format === 'cbz' && params.pageBaseUrl && (params.pageCount ?? 0) > 0) {
    const defaultMode = isManga ? 'rtl' : 'vertical';
    const configJson = JSON.stringify({
      itemId: params.itemId,
      pageBaseUrl: params.pageBaseUrl,
      pageCount: params.pageCount,
      defaultMode,
    });

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0" />
  <title>${safeTitle} — Reader</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #090a0d; color: #f4f4f6; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
    .topbar, .bottombar {
      position: fixed; left: 0; right: 0; z-index: 20;
      background: rgba(12, 13, 18, 0.92); backdrop-filter: blur(10px);
      border-color: rgba(255,255,255,0.1);
      display: flex; align-items: center; gap: 10px; padding: 10px 14px;
      transition: transform 0.2s ease, opacity 0.2s ease;
    }
    .topbar { top: 0; border-bottom: 1px solid rgba(255,255,255,0.1); justify-content: space-between; }
    .bottombar { bottom: 0; border-top: 1px solid rgba(255,255,255,0.1); justify-content: center; flex-wrap: wrap; }
    body.chrome-hidden .topbar { transform: translateY(-100%); opacity: 0; pointer-events: none; }
    body.chrome-hidden .bottombar { transform: translateY(100%); opacity: 0; pointer-events: none; }
    .title-wrap { min-width: 0; flex: 1; }
    .title { font-size: 0.95rem; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 0.76rem; color: #9ca3af; }
    .btn, select {
      background: #1b1e28; color: #f4f4f6; border: 1px solid rgba(255,255,255,0.14);
      border-radius: 8px; padding: 7px 11px; font-size: 0.84rem; font-weight: 600; cursor: pointer; text-decoration: none;
    }
    .btn-accent { background: #f59e0b; color: #161107; border-color: transparent; }
    .stage-single {
      min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 58px 0 64px; position: relative; user-select: none;
    }
    .stage-single img { max-width: 100vw; max-height: calc(100vh - 12px); object-fit: contain; display: block; }
    .stage-vertical { padding: 56px 0 72px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .stage-vertical img { width: 100%; max-width: 920px; height: auto; display: block; background: #14161d; min-height: 200px; }
    .range { width: 170px; accent-color: #f59e0b; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="title-wrap">
      <div class="title">${safeTitle}</div>
      <div class="meta">${safeAuthor ? `${safeAuthor} • ` : ''}${fmt} • <span id="pageLabel">1 / ${params.pageCount}</span></div>
    </div>
    <select id="modeSelect" aria-label="Reading mode">
      <option value="vertical">Vertical Scroll</option>
      <option value="rtl">Manga (RTL)</option>
      <option value="ltr">Comic (LTR)</option>
    </select>
    <a class="btn btn-accent" href="${escapeHtml(params.downloadUrl)}">Download</a>
  </header>

  <main id="singleStage" class="stage-single hidden">
    <img id="singleImg" alt="Page" />
  </main>

  <main id="verticalStage" class="stage-vertical hidden"></main>

  <footer class="bottombar">
    <button type="button" id="prevBtn" class="btn">Prev</button>
    <input type="range" id="pageSlider" class="range" min="1" max="${params.pageCount}" value="1" />
    <button type="button" id="nextBtn" class="btn">Next</button>
  </footer>

  <script>
    const cfg = ${configJson};
    const storageKey = 'abs-nuvio-cbz:' + cfg.itemId;
    const modeKey = 'abs-nuvio-cbz-mode:' + cfg.defaultMode;
    const singleStage = document.getElementById('singleStage');
    const singleImg = document.getElementById('singleImg');
    const verticalStage = document.getElementById('verticalStage');
    const modeSelect = document.getElementById('modeSelect');
    const pageSlider = document.getElementById('pageSlider');
    const pageLabel = document.getElementById('pageLabel');
    const prevBtn = document.getElementById('prevBtn');
    const nextBtn = document.getElementById('nextBtn');

    let currentPage = Math.min(cfg.pageCount, Math.max(1, parseInt(localStorage.getItem(storageKey) || '1', 10) || 1));
    let mode = localStorage.getItem(modeKey) || cfg.defaultMode;
    modeSelect.value = mode;
    let verticalBuilt = false;

    function pageUrl(num) { return cfg.pageBaseUrl + '/' + (num - 1); }

    function updateIndicator() {
      pageLabel.textContent = currentPage + ' / ' + cfg.pageCount;
      pageSlider.value = String(currentPage);
      localStorage.setItem(storageKey, String(currentPage));
    }

    function preloadAround(num) {
      for (const offset of [1, 2]) {
        if (num + offset <= cfg.pageCount) {
          const im = new Image();
          im.src = pageUrl(num + offset);
        }
      }
    }

    function showPage(num) {
      currentPage = Math.min(cfg.pageCount, Math.max(1, num));
      updateIndicator();
      if (mode === 'vertical') {
        const target = document.getElementById('vpage-' + currentPage);
        if (target) target.scrollIntoView({ behavior: 'instant', block: 'start' });
      } else {
        singleImg.src = pageUrl(currentPage);
        preloadAround(currentPage);
        window.scrollTo(0, 0);
      }
    }

    function buildVertical() {
      if (verticalBuilt) return;
      verticalBuilt = true;
      const frag = document.createDocumentFragment();
      for (let i = 1; i <= cfg.pageCount; i++) {
        const img = document.createElement('img');
        img.id = 'vpage-' + i;
        img.loading = 'lazy';
        img.alt = 'Page ' + i;
        img.src = pageUrl(i);
        frag.appendChild(img);
      }
      verticalStage.appendChild(frag);

      const observer = new IntersectionObserver((entries) => {
        if (mode !== 'vertical') return;
        for (const e of entries) {
          if (e.isIntersecting) {
            const idx = parseInt(e.target.id.replace('vpage-', ''), 10);
            if (idx && idx !== currentPage) {
              currentPage = idx;
              updateIndicator();
            }
          }
        }
      }, { threshold: 0.35 });
      verticalStage.querySelectorAll('img').forEach((el) => observer.observe(el));
    }

    function applyMode() {
      localStorage.setItem(modeKey, mode);
      if (mode === 'vertical') {
        singleStage.classList.add('hidden');
        verticalStage.classList.remove('hidden');
        buildVertical();
        showPage(currentPage);
      } else {
        verticalStage.classList.add('hidden');
        singleStage.classList.remove('hidden');
        showPage(currentPage);
      }
    }

    modeSelect.addEventListener('change', () => { mode = modeSelect.value; applyMode(); });
    pageSlider.addEventListener('input', () => showPage(parseInt(pageSlider.value, 10)));
    prevBtn.addEventListener('click', () => showPage(currentPage - 1));
    nextBtn.addEventListener('click', () => showPage(currentPage + 1));

    singleStage.addEventListener('click', (e) => {
      const ratio = e.clientX / window.innerWidth;
      if (ratio < 0.3) {
        showPage(mode === 'rtl' ? currentPage + 1 : currentPage - 1);
      } else if (ratio > 0.7) {
        showPage(mode === 'rtl' ? currentPage - 1 : currentPage + 1);
      } else {
        document.body.classList.toggle('chrome-hidden');
      }
    });

    verticalStage.addEventListener('click', () => {
      document.body.classList.toggle('chrome-hidden');
    });

    window.addEventListener('keydown', (e) => {
      if (mode === 'vertical') return;
      if (e.key === 'ArrowRight') showPage(mode === 'rtl' ? currentPage - 1 : currentPage + 1);
      if (e.key === 'ArrowLeft') showPage(mode === 'rtl' ? currentPage + 1 : currentPage - 1);
    });

    applyMode();
  </script>
</body>
</html>`;
  }

  if (params.format === 'epub' && params.chapterBaseUrl && params.chapters && params.chapters.length > 0) {
    const configJson = JSON.stringify({
      itemId: params.itemId,
      chapterBaseUrl: params.chapterBaseUrl,
      chapters: params.chapters,
    });
    const optionsHtml = params.chapters
      .map((ch) => `<option value="${ch.index}">${escapeHtml(ch.title)}</option>`)
      .join('');

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — Reader</title>
  <style>
    :root { --bg: #0f1116; --surface: #171a22; --text: #e6e7ec; --muted: #9ca3af; --border: rgba(255,255,255,0.1); }
    body.theme-sepia { --bg: #f4ecd8; --surface: #eadfc4; --text: #382a19; --muted: #765f44; --border: rgba(56,42,25,0.16); }
    body.theme-light { --bg: #ffffff; --surface: #f3f4f6; --text: #18181b; --muted: #6b7280; --border: rgba(0,0,0,0.1); }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font-family: Georgia, 'Times New Roman', serif; line-height: 1.72; }
    .bar {
      position: sticky; top: 0; z-index: 10; background: var(--surface); border-bottom: 1px solid var(--border);
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 14px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif;
    }
    .title { font-weight: 700; font-size: 0.92rem; margin-right: auto; max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .btn, select {
      background: transparent; color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 6px 10px; font-size: 0.82rem; font-weight: 600; cursor: pointer; text-decoration: none;
    }
    .btn-accent { background: #f59e0b; color: #161107; border-color: transparent; }
    #chapterSelect { max-width: 180px; }
    .content { max-width: 720px; margin: 0 auto; padding: 28px 18px 80px; font-size: var(--font-size, 18px); }
    .content img, .content svg { max-width: 100%; height: auto; display: block; margin: 16px auto; }
    .content a { color: #f59e0b; }
    .footer-nav {
      max-width: 720px; margin: 0 auto 60px; padding: 0 18px;
      display: flex; justify-content: space-between; gap: 12px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif;
    }
  </style>
</head>
<body>
  <header class="bar">
    <div class="title" title="${safeTitle}">${safeTitle}</div>
    <select id="chapterSelect" aria-label="Chapter">${optionsHtml}</select>
    <button type="button" id="fontDown" class="btn">A-</button>
    <button type="button" id="fontUp" class="btn">A+</button>
    <select id="themeSelect" aria-label="Theme">
      <option value="dark">Dark</option>
      <option value="sepia">Sepia</option>
      <option value="light">Light</option>
    </select>
    <a class="btn btn-accent" href="${escapeHtml(params.downloadUrl)}">Download</a>
  </header>

  <article id="readerBody" class="content">Loading chapter…</article>

  <nav class="footer-nav">
    <button type="button" id="prevChapter" class="btn">← Previous</button>
    <button type="button" id="nextChapter" class="btn">Next →</button>
  </nav>

  <script>
    const cfg = ${configJson};
    const chapterKey = 'abs-nuvio-epub-ch:' + cfg.itemId;
    const themeKey = 'abs-nuvio-epub-theme';
    const fontKey = 'abs-nuvio-epub-font';
    const readerBody = document.getElementById('readerBody');
    const chapterSelect = document.getElementById('chapterSelect');
    const themeSelect = document.getElementById('themeSelect');
    const prevChapter = document.getElementById('prevChapter');
    const nextChapter = document.getElementById('nextChapter');

    let currentIdx = Math.min(cfg.chapters.length - 1, Math.max(0, parseInt(localStorage.getItem(chapterKey) || '0', 10) || 0));
    let fontSize = Math.min(28, Math.max(13, parseInt(localStorage.getItem(fontKey) || '18', 10) || 18));
    let theme = localStorage.getItem(themeKey) || 'dark';

    function applyPrefs() {
      document.body.className = theme === 'dark' ? '' : 'theme-' + theme;
      readerBody.style.setProperty('--font-size', fontSize + 'px');
      themeSelect.value = theme;
      localStorage.setItem(themeKey, theme);
      localStorage.setItem(fontKey, String(fontSize));
    }

    async function loadChapter(idx) {
      currentIdx = Math.min(cfg.chapters.length - 1, Math.max(0, idx));
      chapterSelect.value = String(currentIdx);
      localStorage.setItem(chapterKey, String(currentIdx));
      prevChapter.disabled = currentIdx === 0;
      nextChapter.disabled = currentIdx >= cfg.chapters.length - 1;
      readerBody.innerHTML = '<p style="opacity:0.6">Loading…</p>';
      try {
        const res = await fetch(cfg.chapterBaseUrl + '/' + currentIdx);
        if (!res.ok) throw new Error('Failed to load chapter');
        readerBody.innerHTML = await res.text();
        window.scrollTo(0, 0);
      } catch (err) {
        readerBody.innerHTML = '<p>Could not load chapter. Try downloading the EPUB instead.</p>';
      }
    }

    chapterSelect.addEventListener('change', () => loadChapter(parseInt(chapterSelect.value, 10)));
    prevChapter.addEventListener('click', () => loadChapter(currentIdx - 1));
    nextChapter.addEventListener('click', () => loadChapter(currentIdx + 1));
    themeSelect.addEventListener('change', () => { theme = themeSelect.value; applyPrefs(); });
    document.getElementById('fontDown').addEventListener('click', () => { fontSize = Math.max(13, fontSize - 2); applyPrefs(); });
    document.getElementById('fontUp').addEventListener('click', () => { fontSize = Math.min(28, fontSize + 2); applyPrefs(); });

    applyPrefs();
    loadChapter(currentIdx);
  </script>
</body>
</html>`;
  }

  if (params.format === 'pdf') {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle} — PDF Reader</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: #0c0d10; color: #f4f4f6; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; display: flex; flex-direction: column; }
    .bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px; background: #15171e; border-bottom: 1px solid rgba(255,255,255,0.1); }
    .title { font-weight: 700; font-size: 0.94rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .btn { background: #f59e0b; color: #161107; border-radius: 8px; padding: 8px 13px; font-size: 0.84rem; font-weight: 700; text-decoration: none; white-space: nowrap; }
    iframe { flex: 1; width: 100%; border: none; background: #1f222c; }
  </style>
</head>
<body>
  <header class="bar">
    <div class="title">${safeTitle}</div>
    <a class="btn" href="${escapeHtml(params.downloadUrl)}">Download / Open in App</a>
  </header>
  <iframe src="${escapeHtml(params.inlineUrl)}" title="${safeTitle}"></iframe>
</body>
</html>`;
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #0c0d10; color: #f4f4f6; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, sans-serif; }
    .card { max-width: 440px; width: 100%; background: #15171e; border: 1px solid rgba(255,255,255,0.1); border-radius: 16px; padding: 26px; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p { color: #9ca3af; font-size: 0.92rem; margin: 0 0 20px; }
    .btn { display: inline-block; background: #f59e0b; color: #161107; font-weight: 700; text-decoration: none; padding: 12px 20px; border-radius: 10px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeAuthor ? `${safeAuthor} • ` : ''}${fmt} files open best in a dedicated reader app on your device.</p>
    <a class="btn" href="${escapeHtml(params.downloadUrl)}">Download / Open ${fmt}</a>
  </div>
</body>
</html>`;
}
