// The server of the browser tests (started by playwright.config.ts): builds the app with the test access switched on
// (VITE_TEST_HOOKS=1, see src/testhooks.ts) into node_modules/.cache/pp-test-<port> and serves it, both in this one
// process.
//   node tests/e2e/serve.mjs <port>
import { build, preview } from 'vite';

process.env.VITE_TEST_HOOKS = '1';
const port = Number(process.argv[2]) || 5394;
// (not under dist/: a build with the test access must never be taken for the app's own and copied out with it; a folder
// of its own for each port, so that runs side by side on other ports, from copies of the project that share
// node_modules, do not overwrite each other's build)
const outDir = `node_modules/.cache/pp-test-${port}`;

await build({ logLevel: 'error', build: { outDir, emptyOutDir: true } });
const server = await preview({ logLevel: 'error', build: { outDir }, preview: { port, strictPort: true, open: false } });
console.log(`PhotoPane test build served at http://localhost:${server.config.preview.port}/`);
