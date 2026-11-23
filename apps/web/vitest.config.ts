import react from '@vitejs/plugin-react';
import { defineProject } from 'vitest/config';

export default defineProject({
  plugins: [react()],
  resolve: { conditions: ['source'] },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    // Dexie (offline outbox) needs IndexedDB, which jsdom lacks.
    setupFiles: ['fake-indexeddb/auto'],
  },
});
