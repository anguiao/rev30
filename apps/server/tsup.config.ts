import { defineConfig } from 'tsup'

export default defineConfig({
  // Bundled CommonJS dependencies may require Node built-ins at runtime.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)",
  },
  // The artifact builder replaces the previous index after validating its staged output.
  clean: ['!icon-search/**'],
  define: {
    __PACKAGED_ICON_SEARCH_CONCEPTS_DIR__: JSON.stringify('concepts'),
    __PACKAGED_BUILTIN_ICON_WORKER__: JSON.stringify('./builtin-worker.js'),
  },
  entry: { index: 'src/index.ts', 'builtin-worker': 'src/modules/icons/builtin-worker.ts' },
  format: ['esm'],
  noExternal: ['@rev30/contracts', '@rev30/rich-text', '@rev30/utils'],
  outDir: 'dist',
  platform: 'node',
  target: 'node24',
})
