import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
      '@kurumadiag/diagnostic-core': path.resolve(
        __dirname,
        'packages/diagnostic-core/src/index.ts'
      ),
      '@kurumadiag/vehicle-data': path.resolve(
        __dirname,
        'packages/vehicle-data/src/index.ts'
      ),
      '@kurumadiag/adapter-interface': path.resolve(
        __dirname,
        'packages/adapter-interface/src/index.ts'
      ),
      '@kurumadiag/simulator': path.resolve(
        __dirname,
        'packages/simulator/src/index.ts'
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'src/**/*.test.ts'],
  },
});
