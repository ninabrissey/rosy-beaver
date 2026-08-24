import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '#lib': new URL('./src/lib/', import.meta.url).pathname,
      '#sources': new URL('./src/sources/', import.meta.url).pathname,
      '#pipeline': new URL('./src/pipeline/', import.meta.url).pathname,
      '#output': new URL('./src/output/', import.meta.url).pathname,
    },
  },
});
