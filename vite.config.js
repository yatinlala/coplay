import { defineConfig } from 'vite';

// A content script and a sandboxed page cannot import modules. Scripts that share code are therefore
// built separately, and `--mode connection` builds the offscreen document, its frame and its worker.
const inputs = {
  production: ['src/extension/content.ts', 'src/extension/page.ts', 'src/ui/popup.ts', 'src/ui/pair.ts'],
  connection: ['src/extension/offscreen.ts', 'src/extension/connection.ts', 'src/extension/worker.ts'],
};

export default defineConfig(({mode}) => ({
  publicDir: mode === 'production' && 'src/static',
  build: {
    outDir: 'build/extension',
    emptyOutDir: mode === 'production',
    rolldownOptions: {
      input: inputs[mode],
      output: { entryFileNames: '[name].js' },
    },
  },
}));
