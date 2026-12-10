import { defineConfig } from 'vite';
import pkg from './package.json';
import { webPages } from './vite-webpage';

// Прокси для облачных сервисов (обход CORS при работе в браузере).
const proxy = {
  '/api/stability': {
    target: 'https://api.stability.ai',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/stability/, ''),
  },
  '/api/topaz': {
    target: 'https://api.topazlabs.com',
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api\/topaz/, ''),
  },
};

/**
 * A test build: a "Desktop builds" run started by hand (.github/workflows/desktop.yml) sets PHOTOPANE_BETA (the
 * release it leads to, 0.9.0), PHOTOPANE_BUILD (the run's number) and PHOTOPANE_SHA (the commit), and the app shows
 * them (src/version.ts). null without them: a release, the web version on the site, the dev server.
 */
function testBuild() {
  const { PHOTOPANE_BETA: beta = '', PHOTOPANE_BUILD: number = '', PHOTOPANE_SHA: sha = '' } = process.env;
  if (!beta) return null;
  // (they go into the report page's address and the window's title: plain values only)
  if (!/^\d+\.\d+\.\d+$/.test(beta) || !/^\d+$/.test(number) || !/^[0-9a-f]{7,40}$/.test(sha)) {
    throw new Error(`Test build: PHOTOPANE_BETA, PHOTOPANE_BUILD or PHOTOPANE_SHA is not valid (${beta}, ${number}, ${sha})`);
  }
  return { beta, number: Number(number), sha: sha.slice(0, 7) };
}

export default defineConfig({
  server: { port: 5178, strictPort: true, proxy },
  preview: { port: 5178, proxy },
  build: { target: 'es2022' },
  worker: { format: 'es' },
  // the web version's two pages (/ and /ru/), its app manifest, robots.txt and sitemap.xml; nothing in the desktop app
  plugins: [webPages()],
  // shown in Help > About
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __BUILD__: JSON.stringify(testBuild()) },
});
