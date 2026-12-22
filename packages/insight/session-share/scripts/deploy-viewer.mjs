/** Interactive OSS deployment. Only the viewer assets are replaced, with index.html last. */
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import OSS from 'ali-oss'

const files = {
  'marked.LICENSE': 'text/plain',
  'marked.js': 'text/javascript',
  'style.css': 'text/css',
  'viewer.js': 'text/javascript',
  'share-config.json': 'application/json',
  'index.html': 'text/html',
}

async function promptDeployment() {
  let hidden = false
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk)
      done()
    },
  })
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  rl.on('SIGINT', () => { rl.close(); process.exit(130) })

  async function secret(label) {
    process.stdout.write(label + '（输入隐藏）: ')
    hidden = true
    try {
      return (await rl.question('')).trim()
    } finally {
      hidden = false
      process.stdout.write('\n')
    }
  }

  try {
    const bucket = (await rl.question('Viewer Bucket 名称: ')).trim()
    const area = (await rl.question('Region（例如 oss-cn-guangzhou）: ')).trim()
    const region = area.startsWith('oss-') ? area : 'oss-' + area
    const directory = (await rl.question('目标目录 [share/]，桶根目录请输入 / : ')).trim() || 'share/'
    const path = directory.replace(/^\/+|\/+$/gu, '')
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket)
      || !/^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region)
      || (path && !/^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*$/u.test(path))
      || path.split('/').some(part => part === '.' || part === '..')) {
      console.error('Bucket、Region 或目标目录格式有误。')
      process.exitCode = 1
      return
    }
    const prefix = path ? path + '/' : ''
    const accessKeyId = await secret('AccessKey ID')
    const accessKeySecret = await secret('AccessKey Secret')
    if (!accessKeyId || !accessKeySecret) {
      console.error('AccessKey ID 和 Secret 不能为空。')
      process.exitCode = 1
      return
    }
    console.log('目标 oss://' + bucket + '/' + prefix + '  (' + region + ')')
    const answer = await rl.question('上传并覆盖同名 Viewer 文件？[y/N] ')
    if (!/^y(es)?$/iu.test(answer.trim())) return
    return { bucket, region, accessKeyId, accessKeySecret, prefix }
  } finally {
    rl.close()
  }
}

async function deploy() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('请在交互式终端中运行部署脚本。')
    process.exitCode = 1
    return
  }
  const target = await promptDeployment()
  if (!target) return
  await import('./build-viewer.mjs')
  const { prefix, ...options } = target
  const client = new OSS({ ...options, secure: true, authorizationV4: true })
  for (const [file, mime] of Object.entries(files)) {
    const key = prefix + file
    const source = fileURLToPath(new URL('../dist/viewer/' + file, import.meta.url))
    const { res } = await client.put(key, source, {
      mime, headers: { 'Cache-Control': file === 'share-config.json' ? 'no-store' : 'no-cache' },
    })
    if (res.status !== 200) throw new Error('OSS upload failed')
    console.log('已上传 ' + key)
  }
  console.log('已部署到 oss://' + options.bucket + '/' + prefix + '，请通过 Viewer 的 HTTPS 域名访问。')
}

try {
  await deploy()
} catch (error) {
  // SDK errors can include signed request details.
  console.error('部署失败，请检查 OSS 权限、目标地域和网络。', error.status ?? '', error.code ?? '')
  process.exitCode = 1
}
