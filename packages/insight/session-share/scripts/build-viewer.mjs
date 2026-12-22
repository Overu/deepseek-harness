/** Build isolated local and production sites. Only public read settings enter the viewer. */
import { copyFile, cp, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from '../src/config/test.json' with { type: 'json' }
import production from '../src/config/production.json' with { type: 'json' }

const root = new URL('../', import.meta.url)
const marked = new URL(import.meta.resolve('marked'))

async function build(directory, dataBaseUrl, dataPath) {
  const viewer = new URL(directory, root)
  await cp(new URL('share-viewer/', root), viewer, { recursive: true })
  await copyFile(marked, new URL('marked.js', viewer))
  await copyFile(new URL('../LICENSE', marked), new URL('marked.LICENSE', viewer))
  if (dataBaseUrl) {
    if (!/^https:\/\/[a-z0-9.-]+\/(?:[A-Za-z0-9_-]+\/)*$/u.test(dataBaseUrl)) throw new Error('Invalid dataBaseUrl')
    const index = new URL('index.html', viewer)
    const html = await readFile(index, 'utf8')
    const policy = "connect-src 'self'"
    if (!html.includes(policy)) throw new Error('Missing viewer connect-src directive')
    await writeFile(index, html.replace(policy, policy + ' ' + new URL(dataBaseUrl).origin))
  }
  if (dataPath) {
    const config = { version: 1, dataPath, dataBaseUrl: dataBaseUrl || undefined }
    await writeFile(new URL('share-config.json', viewer), JSON.stringify(config) + '\n')
  }
  console.log(fileURLToPath(viewer))
}

await build('dist/viewer-local/')
await build('dist/viewer-test/', test.dataBaseUrl, test.expectedDataPath)
await build('dist/viewer/', production.dataBaseUrl, production.expectedDataPath)
