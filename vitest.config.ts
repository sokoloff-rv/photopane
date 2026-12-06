import { defineConfig } from 'vitest/config';

// Unit tests (npm test): logic that needs no screen. A test file that touches the DOM asks for it itself with
// `// @vitest-environment happy-dom` in its first line.
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify('test') },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
