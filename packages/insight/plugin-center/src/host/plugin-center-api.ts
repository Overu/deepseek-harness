/** Account-scoped requests for the one enterprise plugin that Desktop installs itself. */
import { createHash } from 'node:crypto'
import { addAbortSignal } from 'node:stream'
import { createGunzip } from 'node:zlib'
import semver from 'semver'
import { z } from 'zod'

/** Reserved Harness business ID and DSH package name. */
export const CENTER_NAME = 'dsh-insight-plugin-center'

/** Compressed TGZ size accepted for both online center releases and their recovery records. */
export const centerArchiveSize = z.number().int().positive().max(100 * 1024 * 1024)

/** Account identity already validated by the Desktop Main credential channel. */
export interface CenterAccountProfile {
  readonly userId: string
  readonly environment: 'test' | 'production'
}

/** Desktop owns credentials and the fixed Harness endpoints for both environments. */
export interface CenterAccess {
  readonly account: {
    getProfile(signal: AbortSignal): Promise<CenterAccountProfile>
    getAccessToken(signal: AbortSignal): Promise<string>
  }
  readonly serviceBaseUrls: Readonly<Record<CenterAccountProfile['environment'], string>>
}

/** Only these facts may outlive the authenticated request. */
export interface CenterCandidate {
  versionId: string
  pluginVersion: string
  sha256: string
  fileSize: number
  dshVersion: string
}

/** Host-only operations for one account and running DSH version. */
export interface CenterApi {
  /** Resolve the currently authorized recommendation for the running kernel. */
  recommended(signal: AbortSignal): Promise<CenterCandidate>
  /** Recheck authorization and the selected recommendation before fetching its verified TGZ. */
  download(candidate: CenterCandidate, signal: AbortSignal): Promise<Uint8Array>
}

/** Safe to show in the workspace. Never include a token, signed URL or upstream diagnostic. */
export class CenterApiError extends Error {
  /**
   * @param message - Localized recovery advice.
   * @param countFailure - True only for invalid package bytes that should stop repeated repair attempts.
   */
  constructor(message: string, readonly countFailure = false) {
    super(message)
    this.name = 'CenterApiError'
  }
}

const ossOrigin = 'https://insight-dsh-plugin.oss-cn-shenzhen.aliyuncs.com'
const envelope = z.object({ code: z.number(), data: z.unknown().optional() })
const candidateFields = z.object({
  versionId: z.string().regex(/^[1-9]\d{0,18}$/u),
  pluginVersion: z.string().max(128).regex(/^\d/u).refine(value => value.trim() === value && semver.valid(value) !== null),
  sha256: z.string().regex(/^[a-f\d]{64}$/iu).toLowerCase(),
  fileSize: centerArchiveSize,
  dshVersion: z.string(),
})
const recommendation = candidateFields.extend({
  pluginId: z.literal(CENTER_NAME),
  packageName: z.literal(CENTER_NAME),
  source: z.literal('INSIGHT'),
  versionSource: z.literal('AUTO'),
  dshVersionSource: z.enum(['AUTO', 'MATCHED']),
  packageFormat: z.literal('tgz'),
  isRecommended: z.literal(true),
})
const ticket = z.object({
  releaseId: z.string().regex(/^[a-f\d]{32}$/u),
  downloadMode: z.enum(['public', 'private']),
  url: z.string().max(8192),
})

function requireSuccess(status: number): void {
  if (status === 200) return
  if (status === 401) throw new CenterApiError('登录已失效，请重新登录因赛 AI。')
  if (status === 403 || status === 404) {
    throw new CenterApiError('当前账号无权安装插件中心，或当前内核暂无可用推荐版。请联系管理员。')
  }
  if (status === 409) throw new CenterApiError('插件中心推荐版已变化，请重新检查。')
  throw new CenterApiError('插件中心发布服务暂时不可用，请稍后重试。')
}

async function readBounded(response: Response, limit: number, signal: AbortSignal, archive: boolean): Promise<Buffer> {
  const tooLarge = () => archive
    ? new CenterApiError('插件中心安装包超出发布时的大小，已停止安装。', true)
    : new CenterApiError('插件中心发布信息过大，请联系管理员。')
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw tooLarge()
  }
  if (!response.body) throw new CenterApiError('插件中心服务返回空响应，请稍后重试。')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    signal.throwIfAborted()
    size += chunk.byteLength
    if (size > limit) throw tooLarge()
    chunks.push(chunk)
  }
  signal.throwIfAborted()
  return Buffer.concat(chunks, size)
}

function validSignature(url: URL): boolean {
  const field = (key: string) => {
    const values = url.searchParams.getAll('x-oss-' + key)
    return values.length === 1 ? values[0] ?? '' : ''
  }
  const date = field('date')
  const expires = field('expires')
  const [keyId, ...scope] = field('credential').split('/')
  return field('signature-version') === 'OSS4-HMAC-SHA256' && /^[a-f\d]{64}$/u.test(field('signature'))
    && /^\d{8}T\d{6}Z$/u.test(date) && /^[1-9]\d?$/u.test(expires) && Number(expires) <= 60
    && !!keyId && scope.join('/') === date.slice(0, 8) + '/cn-shenzhen/oss/aliyun_v4_request'
}

function downloadUrl(data: unknown, profile: CenterAccountProfile, candidate: CenterCandidate): URL {
  const issued = ticket.safeParse(data)
  const invalid = new CenterApiError('插件中心下载地址或签名无效，请联系管理员检查发布配置。')
  if (!issued.success) throw invalid
  const { releaseId, url, downloadMode } = issued.data
  const directory = profile.environment === 'test' ? 'test' : 'prod'
  const path = [ossOrigin, 'dsh-plugins', directory, 'releases', CENTER_NAME,
    encodeURIComponent(candidate.pluginVersion), releaseId, candidate.sha256 + '.tgz'].join('/')
  // Check the raw spelling first. URL parsing can remove path segments and empty delimiters.
  if (downloadMode === 'public') {
    if (url !== path) throw invalid
    return new URL(path)
  }
  if (!url.startsWith(path + '?') || url.includes('#')) throw invalid
  const parsed = new URL(url)
  if (parsed.href !== url || !validSignature(parsed)) throw invalid
  return parsed
}

async function verifyArchive(bytes: Buffer, candidate: CenterCandidate, signal: AbortSignal): Promise<void> {
  if (bytes.length !== candidate.fileSize || createHash('sha256').update(bytes).digest('hex') !== candidate.sha256) {
    throw new CenterApiError('插件中心安装包长度或 SHA-256 校验失败，已停止安装。', true)
  }
  // Apply the DSH expansion limit without extracting files. installBundle checks the actual bundle and expected version.
  let expanded = 0
  try {
    const stream: AsyncIterable<Buffer> = addAbortSignal(signal, createGunzip()).end(bytes)
    for await (const chunk of stream) {
      expanded += chunk.length
      if (expanded > bytes.length * 20) throw new CenterApiError('插件中心安装包的解压比例超出内核限制。', true)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof CenterApiError) throw error
    throw new CenterApiError('插件中心 TGZ 安装包损坏，已停止安装。', true)
  }
  if (expanded === 0 || expanded % 512 !== 0) throw new CenterApiError('插件中心 TGZ 安装包不完整，已停止安装。', true)
}

function requestError(error: unknown, parent: AbortSignal, signal: AbortSignal): CenterApiError {
  if (parent.aborted) return new CenterApiError('插件中心操作已取消。')
  if (signal.aborted) return new CenterApiError('插件中心请求超时，请检查网络后重试。')
  if (error instanceof CenterApiError) return error
  if (error instanceof Error && 'reason' in error && error.reason === 'expired') {
    return new CenterApiError('登录已失效，请重新登录因赛 AI。')
  }
  return new CenterApiError('无法连接插件中心服务，请检查网络后重试。')
}

/**
 * Keep the gateway, account identity and kernel fixed across discovery and download.
 * @param access - Account service and fixed Harness endpoints supplied by this Host.
 * @param dshVersion - Version read from the running profile's installation manifest.
 * @returns A client that never exposes gateway credentials or OSS URLs.
 */
export function createCenterApi(access: CenterAccess, dshVersion: string): CenterApi {
  const { account, serviceBaseUrls } = access
  let initial: CenterAccountProfile | undefined

  async function request(parent: AbortSignal, selected?: CenterCandidate) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(20_000)])
    try {
      signal.throwIfAborted()
      const profile = await account.getProfile(signal)
      // Main's IPC parser has already validated the user ID and environment.
      initial ??= { ...profile }
      if (profile.environment !== initial.environment || profile.userId !== initial.userId) {
        throw new CenterApiError('登录账号已变更，请重新打开插件中心。')
      }
      const token = await account.getAccessToken(signal)
      if (!token) throw new CenterApiError('请重新登录因赛 AI。')
      const endpoint = selected ? `versions/${selected.versionId}/download` : CENTER_NAME
      const url = new URL(`${serviceBaseUrls[profile.environment]}/api/desktop/plugins/${endpoint}`)
      url.searchParams.set('dshVersion', dshVersion)
      signal.throwIfAborted()
      const response = await fetch(url, {
        method: selected ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', signal,
        headers: { token, accept: 'application/json', extinfo: '{"client_type":"Desktop"}' },
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        requireSuccess(response.status)
      }
      const bytes = await readBounded(response, 4 * 1024 * 1024, signal, false)
      const payload = envelope.safeParse(JSON.parse(bytes.toString('utf8')))
      if (!payload.success) throw new CenterApiError('插件中心发布信息无效，请联系管理员。')
      requireSuccess(payload.data.code)
      const row = recommendation.safeParse(payload.data.data)
      if (!row.success || row.data.dshVersion !== dshVersion) {
        throw new CenterApiError('插件中心推荐版无效或与当前内核不匹配，请重新检查。')
      }
      const candidate = candidateFields.parse(row.data)
      if (selected && (candidate.versionId !== selected.versionId || candidate.pluginVersion !== selected.pluginVersion
        || candidate.sha256 !== selected.sha256 || candidate.fileSize !== selected.fileSize
        || candidate.dshVersion !== selected.dshVersion)) {
        throw new CenterApiError('插件中心推荐版已变化，请重新检查。')
      }
      return { candidate, data: payload.data.data, profile }
    } catch (error) {
      throw requestError(error, parent, signal)
    }
  }

  return {
    async recommended(signal) {
      return (await request(signal)).candidate
    },
    async download(candidate, parent) {
      const selected = candidateFields.safeParse(candidate)
      if (!selected.success || selected.data.dshVersion !== dshVersion) throw new CenterApiError('请重新检查插件中心推荐版。')
      const { data, profile } = await request(parent, selected.data)
      const signal = AbortSignal.any([parent, AbortSignal.timeout(120_000)])
      try {
        signal.throwIfAborted()
        const url = downloadUrl(data, profile, selected.data)
        const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal })
        if (response.status !== 200) {
          await response.body?.cancel()
          throw new CenterApiError('无法下载插件中心安装包，请重试或联系管理员检查 OSS 权限。')
        }
        const bytes = await readBounded(response, selected.data.fileSize, signal, true)
        await verifyArchive(bytes, selected.data, signal)
        signal.throwIfAborted()
        return bytes
      } catch (error) {
        throw requestError(error, parent, signal)
      }
    },
  }
}
