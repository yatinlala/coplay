import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rolldownOptions: {
      input: ['src/content.ts', 'src/popup.ts', 'src/pair.ts'],
      output: { entryFileNames: '[name].js' },
    },
  },
});
