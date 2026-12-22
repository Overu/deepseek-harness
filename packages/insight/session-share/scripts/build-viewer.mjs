/** Bundle the read-only Desktop views once, then pin each site's public object origin. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import test from '../src/config/test.json' with { type: 'json' }
import production from '../src/config/production.json' with { type: 'json' }
import local from '../share-viewer/share-config.json' with { type: 'json' }

const root = new URL('../', import.meta.url)
const source = new URL('share-viewer/', root)
const workspace = fileURLToPath(new URL('../../../', root))
const bundle = await build({
  root: workspace, configFile: false, publicDir: false, base: './',
  plugins: [
    {
      name: 'session-share-chat-images',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id === '@deepseek-ai/dsh-client-ui-primitives/client' && importer?.includes('/ui-chat/')) {
          return fileURLToPath(new URL('chat-images.jsx', source))
        }
      },
    },
    tsconfigPaths({ root: workspace, projects: ['tsconfig.base.json'], loose: true }),
  ],
  resolve: { dedupe: ['react', 'react-dom'] },
  build: {
    write: false, target: 'es2023', cssCodeSplit: false, assetsInlineLimit: () => true,
    rolldownOptions: {
      input: fileURLToPath(new URL('viewer.js', source)),
      output: { codeSplitting: false, entryFileNames: 'viewer.js', assetFileNames: 'style[extname]' },
    },
  },
})
const index = await readFile(new URL('index.html', source), 'utf8')
async function emit(directory, { dataBaseUrl, expectedDataPath }) {
  const viewer = new URL(directory, root)
  await mkdir(viewer, { recursive: true })
  if (!/^(?:[A-Za-z0-9_-]+\/)+$/u.test(expectedDataPath)) throw new Error('Invalid data path')
  let html = index
  if (dataBaseUrl) {
    if (!/^https:\/\/[a-z0-9.-]+\/(?:[A-Za-z0-9_-]+\/)*$/u.test(dataBaseUrl)) throw new Error('Invalid dataBaseUrl')
    const policy = "connect-src 'self'"
    if (!html.includes(policy)) throw new Error('Missing viewer connect-src directive')
    html = html.replace(policy, policy + ' ' + new URL(dataBaseUrl).origin)
  }
  html = html.replace('data-source=""', 'data-source="' + (dataBaseUrl ?? '') + expectedDataPath + '"')
  for (const file of bundle.output) {
    await writeFile(new URL(file.fileName, viewer), file.type === 'asset' ? file.source : file.code)
  }
  const config = { version: 1, dataPath: expectedDataPath, dataBaseUrl: dataBaseUrl || undefined }
  await writeFile(new URL('share-config.json', viewer), JSON.stringify(config) + '\n')
  await writeFile(new URL('index.html', viewer), html)
  console.log(fileURLToPath(viewer))
}
await emit('dist/viewer-local/', { expectedDataPath: local.dataPath })
await emit('dist/viewer-test/', test)
await emit('dist/viewer/', production)
