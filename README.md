# Audiobookshelf Addon for Nuvio

A Node.js + TypeScript addon (Stremio Addon Protocol) that connects your self-hosted [Audiobookshelf](https://www.audiobookshelf.org/) server to **Nuvio** (Mobile & Android TV) and Stremio.

## Features

- **Continue Listening Home Catalog**: Surfaces your in-progress audiobooks directly on Nuvio's Home screen with completion percentage and time remaining.
- **Audiobook Library Catalogs**: Automatically exposes every accessible Audiobookshelf book library with cover art (`posterShape: "square"`), pagination, and rich metadata (author, narrator, series, runtime, synopsis, and chapter preview).
- **Search, Genre & Author Filtering**: Search across your books via Nuvio Search, or filter libraries by **Genre** or **Author** (`Author: <Name>`) in Discover.
- **Direct Audio Streaming**: Streams audio files directly from Audiobookshelf via `/api/items/:id/file/:ino` with full HTTP Range seeking support. Supports `Authorization: Bearer` headers via `behaviorHints.proxyHeaders` (recommended for Nuvio) or `?token=` query fallback.
- **Flexible Configuration**:
  - **Web UI (`/configure`)**: Enter your Audiobookshelf URL & API key, test the connection, pick specific libraries, and copy your personalized `manifest.json` URL.
  - **Single-user `.env` mode**: Set `ABS_URL` and `ABS_API_KEY` in `.env` or Docker Compose and install `/manifest.json` directly.

## Self-Hosting with Docker

### Option A: Pull the pre-built image (GHCR)

Once published by GitHub Actions, run directly with Docker Compose or `docker run`:

```bash
docker run -d \
  --name nuvio-audiobookshelf-addon \
  --restart unless-stopped \
  -p 7000:7000 \
  ghcr.io/ronnie361/nuvio-audiobookshelf-addon:latest
```

To pre-configure a single default Audiobookshelf instance via environment variables, add `-e ABS_URL=https://abs.yourdomain.com -e ABS_API_KEY=your_api_key`.

### Option B: Build & run locally with Docker Compose

```bash
git clone https://github.com/Ronnie361/nuvio-audiobookshelf-addon.git
cd nuvio-audiobookshelf-addon
cp .env.example .env
# Optional: fill in ABS_URL and ABS_API_KEY in .env for default /manifest.json
docker compose up -d --build
```

### Local Development (without Docker)

```bash
cp .env.example .env
npm install
npm run dev
```

## Installing in Nuvio

1. Create an API key in Audiobookshelf under **Settings → Users → API Keys**.
2. Open your addon's `/configure` page (e.g., `https://abs-addon.yourdomain.com/configure`), test your connection, and copy the generated `manifest.json` URL.
   *(If you configured `ABS_URL` and `ABS_API_KEY` via `.env`, you can also use `https://abs-addon.yourdomain.com/manifest.json` directly.)*
3. In **Nuvio**, go to **Settings → Addons → Add Addon**, paste the manifest URL, and select **Install Addon**.

> **Note:** Nuvio requires `https://` for remote addon URLs. Put this container behind a reverse proxy (Caddy, Nginx, Traefik, or Cloudflare Tunnel) so your phone/TV can reach it over HTTPS.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `7000` | Port to listen on |
| `HOST` | `0.0.0.0` | Bind address |
| `ABS_URL` | *(empty)* | Optional default Audiobookshelf server URL |
| `ABS_API_KEY` | *(empty)* | Optional default Audiobookshelf API key |
| `ABS_LIBRARY_IDS` | *(empty)* | Optional comma-separated list of book library IDs to include |
| `ABS_INCLUDE_CONTINUE_LISTENING` | `true` | Include the Continue Listening catalog |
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
