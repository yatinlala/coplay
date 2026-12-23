import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: 'src/static',
  build: {
    outDir: 'build/extension',
    rolldownOptions: {
      input: ['src/extension/content.ts', 'src/extension/page.ts', 'src/ui/popup.ts', 'src/ui/pair.ts'],
      output: { entryFileNames: '[name].js' },
    },
  },
});
