/** App version from package.json (vite.config.ts `define`). */
declare const __APP_VERSION__: string;
/**
 * A test build's label (vite.config.ts `define`, from a "Desktop builds" run started by hand): the release it leads
 * to, the run's number, the commit's short hash. null in a release, the web version and on the dev server.
 */
declare const __BUILD__: { beta: string; number: number; sha: string } | null;
