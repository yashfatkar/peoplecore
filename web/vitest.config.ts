import { defineConfig } from 'vitest/config';

export default defineConfig({ resolve: { alias: { '@': import.meta.dirname } }, test: { environment: 'jsdom', globals: true, include: ['test/**/*.test.tsx'] } });
