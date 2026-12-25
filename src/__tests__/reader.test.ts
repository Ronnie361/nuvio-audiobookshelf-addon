import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseCbzBuffer, parseEpubBuffer, renderReaderHtml } from '../reader.js';

describe('reader engine', () => {
  it('parses CBZ archives with natural numeric page ordering and skips macOS metadata files', () => {
    const cbz = Buffer.from(
      zipSync({
        '__MACOSX/._page_1.jpg': new Uint8Array([1, 2]),
        'ch1/page_10.jpg': new Uint8Array([10]),
        'ch1/page_2.jpg': new Uint8Array([2]),
        'ch1/page_1.png': new Uint8Array([1]),
        'ch1/ComicInfo.xml': strToU8('<ComicInfo/>'),
      }),
    );

    const parsed = parseCbzBuffer(cbz);
    expect(parsed.pages.map((p) => p.name)).toEqual([
      'ch1/page_1.png',
      'ch1/page_2.jpg',
      'ch1/page_10.jpg',
    ]);
    expect(parsed.pages[0].mimeType).toBe('image/png');
    expect(parsed.pages[1].mimeType).toBe('image/jpeg');
  });

  it('parses EPUB archives, resolves TOC chapter titles, strips scripts, and rewrites image asset URLs', () => {
    const epub = Buffer.from(
      zipSync({
        'META-INF/container.xml': strToU8(
          `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
        ),
        'OEBPS/content.opf': strToU8(
          `<package><manifest>` +
            `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>` +
            `<item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>` +
            `<item id="img1" href="images/fig1.png" media-type="image/png"/>` +
            `</manifest><spine><itemref idref="ch1"/></spine></package>`,
        ),
        'OEBPS/toc.ncx': strToU8(
          `<ncx><navMap><navPoint id="n1"><navLabel><text>Chapter One</text></navLabel><content src="text/ch1.xhtml"/></navPoint></navMap></ncx>`,
        ),
        'OEBPS/text/ch1.xhtml': strToU8(
          `<html><body><h1>Ignored Heading</h1><script>alert(1)</script><p>Hello!</p><img src="../images/fig1.png"/></body></html>`,
        ),
        'OEBPS/images/fig1.png': new Uint8Array([137, 80, 78, 71]),
      }),
    );

    const parsed = parseEpubBuffer(epub, '/ebook-asset/li_1');
    expect(parsed.chapters).toHaveLength(1);
    expect(parsed.chapters[0].title).toBe('Chapter One');
    expect(parsed.chapters[0].bodyHtml).not.toContain('<script>');
    expect(parsed.chapters[0].bodyHtml).toContain('/ebook-asset/li_1?path=OEBPS%2Fimages%2Ffig1.png');
  });

  it('defaults Manga CBZ reader to RTL mode and Comic CBZ reader to vertical scroll', () => {
    const mangaHtml = renderReaderHtml({
      itemId: 'li_manga',
      title: 'One Piece',
      mediaType: 'manga',
      format: 'cbz',
      downloadUrl: '/ebook/li_manga',
      inlineUrl: '/ebook/li_manga?inline=1',
      pageBaseUrl: '/ebook-page/li_manga',
      pageCount: 20,
    });
    expect(mangaHtml).toContain('"defaultMode":"rtl"');

    const comicHtml = renderReaderHtml({
      itemId: 'li_comic',
      title: 'Saga',
      mediaType: 'comic',
      format: 'cbz',
      downloadUrl: '/ebook/li_comic',
      inlineUrl: '/ebook/li_comic?inline=1',
      pageBaseUrl: '/ebook-page/li_comic',
      pageCount: 20,
    });
    expect(comicHtml).toContain('"defaultMode":"vertical"');
  });
});
