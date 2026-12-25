# Audiobookshelf Addon for Nuvio

A Node.js + TypeScript addon (Stremio Addon Protocol) that connects your self-hosted [Audiobookshelf](https://www.audiobookshelf.org/) server to **Nuvio** (Mobile & Android TV) and Stremio.

## Features

- **Simple Login — No API Key Required**: Connect using just your **Audiobookshelf URL + username & password** (with automatic `/login` & `/auth/refresh` token management), or optionally use an API key.
- **Continue Listening & Continue Reading**: Surfaces in-progress audiobooks and in-progress ebooks/comics/manga separately on Nuvio's Home screen.
- **Separate Audiobook, Ebook, Comic & Manga Catalogs**:
  - Automatically classifies your Audiobookshelf libraries into distinct Nuvio content types (`audiobook`, `ebook`, `comic`, and `manga`) with matching cover shapes (`square` for audiobooks, `poster` for ebooks/comics/manga).
  - Splits mixed audiobook + ebook libraries into separate catalogs automatically.
  - Supports **Search**, **Genre**, **Author**, and **Series** filtering (great for manga & comic series).
- **Direct Audio Streaming & External E-Reader Links**:
  - Streams audiobooks directly from Audiobookshelf (`/api/items/:id/file/:ino`) with HTTP Range seeking and `Authorization: Bearer` header support.
  - Opens ebooks, comics, and manga (EPUB, PDF, CBZ, CBR) via Nuvio `externalUrl` links — either in **Audiobookshelf's built-in Web Reader** (with progress sync) or directly in your device's external reader app (ReadEra, Moon+ Reader, KOReader, Mihon, Kuro Reader, Apple Books, etc.).
- **Flexible Configuration**:
  - **Web UI (`/configure`)**: Enter your Audiobookshelf URL & username/password (or API key), sign in to pick specific libraries, and copy your personalized `manifest.json` URL.
  - **Single-user `.env` mode**: Set `ABS_URL`, `ABS_USERNAME`, and `ABS_PASSWORD` (or `ABS_API_KEY`) in `.env` or Docker Compose and install `/manifest.json` directly with zero credentials in the URL.

## Self-Hosting with Docker

### Option A: Pull the pre-built image (GHCR)

```bash
docker run -d \
  --name nuvio-audiobookshelf-addon \
  --restart unless-stopped \
  -p 7000:7000 \
  -e ABS_URL=https://abs.yourdomain.com \
  -e ABS_USERNAME=your_username \
  -e ABS_PASSWORD=your_password \
  ghcr.io/ronnie361/nuvio-audiobookshelf-addon:latest
```

*(Omit `ABS_URL` / `ABS_USERNAME` / `ABS_PASSWORD` if you prefer configuring per-user via `/configure`.)*

### Option B: Build & run locally with Docker Compose

```bash
git clone https://github.com/Ronnie361/nuvio-audiobookshelf-addon.git
cd nuvio-audiobookshelf-addon
cp .env.example .env
# Optional: fill in ABS_URL, ABS_USERNAME, and ABS_PASSWORD in .env
docker compose up -d --build
```

### Local Development (without Docker)

```bash
cp .env.example .env
npm install
npm run dev
```

## Installing in Nuvio

1. Open your addon's `/configure` page (e.g., `https://abs-addon.yourdomain.com/configure`), enter your Audiobookshelf URL + username & password (or API key), click **Sign In & Load Libraries**, and copy the generated `manifest.json` URL.
   *(If you configured credentials in `.env`, you can install `https://abs-addon.yourdomain.com/manifest.json` directly.)*
2. In **Nuvio**, go to **Settings → Addons → Add Addon**, paste the manifest URL, and select **Install Addon**.

> **Note:** Nuvio requires `https://` for remote addon URLs. Put this container behind a reverse proxy (Caddy, Nginx, Traefik, or Cloudflare Tunnel) so your phone/TV can reach it over HTTPS.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `7000` | Port to listen on |
| `HOST` | `0.0.0.0` | Bind address |
| `ABS_URL` | *(empty)* | Optional default Audiobookshelf server URL |
| `ABS_USERNAME` | *(empty)* | Optional default Audiobookshelf username |
| `ABS_PASSWORD` | *(empty)* | Optional default Audiobookshelf password |
| `ABS_API_KEY` | *(empty)* | Optional API key alternative to username/password |
| `ABS_LIBRARY_IDS` | *(empty)* | Optional comma-separated list of book library IDs to include |
| `ABS_INCLUDE_CONTINUE_LISTENING` | `true` | Include Continue Listening & Continue Reading catalogs |
| `ABS_INCLUDE_EBOOKS` | `true` | Include separate Ebook, Comic & Manga catalogs (`externalUrl` reader links) |
| `ABS_STREAM_AUTH_MODE` | `header` | `header` (`proxyHeaders` Bearer token) or `query` (`?token=`) |
| `CACHE_TTL_SECONDS` | `60` | Cache TTL for library list & filter metadata |

## Scripts

```bash
npm run dev        # Run with hot reload (tsx)
npm run build      # Compile TypeScript to dist/
npm start          # Run compiled server
npm run typecheck  # Type-check without emitting
npm test           # Run unit & integration tests (Vitest)
```
