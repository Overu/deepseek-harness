import { defineConfig } from 'tsdown'

/** The account Host loads the Node entry. Desktop bundles the emitted browser modules with its own client. */
export default defineConfig(({ env }) => env?.DSH_BUILD_FACE === 'client' ? [{ entry: '' }] : [{
  entry: ['lib/types/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
}])
