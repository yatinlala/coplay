import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rolldownOptions: {
      input: ['src/extension/content.ts', 'src/ui/popup.ts', 'src/ui/pair.ts'],
      output: { entryFileNames: '[name].js' },
    },
  },
});
