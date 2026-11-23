import { defineConfig } from 'vitest/config';

// One Vitest run covers every workspace package (see `projects`).
export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/server', 'apps/web'],
  },
});
