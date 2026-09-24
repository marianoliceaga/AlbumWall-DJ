import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // apps/web joins once it has tests (phase 3).
    projects: ['packages/*', 'apps/cli', 'apps/server'],
  },
});
