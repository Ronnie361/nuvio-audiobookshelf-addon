import 'dotenv/config';
import { createApp } from './app.js';
import { loadEnvDefaultConfig } from './config.js';

const port = Number(process.env.PORT || 7000);
const host = process.env.HOST || '0.0.0.0';

const defaultConfig = loadEnvDefaultConfig();
const app = createApp({ defaultConfig });

app.listen(port, host, () => {
  console.log(`Audiobookshelf Nuvio Addon listening on http://${host}:${port}`);
  console.log(`  Configure UI : http://localhost:${port}/configure`);
  console.log(`  Manifest URL : http://localhost:${port}/manifest.json`);
  if (defaultConfig) {
    console.log(`  Default ABS  : ${defaultConfig.absUrl} (from .env)`);
  } else {
    console.log('  Default ABS  : not set (configure via /configure or set ABS_URL & ABS_API_KEY)');
  }
});
