/** One upload-center STS grant per encrypted session snapshot. */
import { InsightHttpClient, InsightRequestNotSentError, uploadCenterServiceBaseUrl } from '@insight-ai/desktop-integration/host'
import { ShareFailure } from './failure.ts'
import { readBytes } from './read-bytes.ts'
import type { resolveSite } from './site.ts'

type Target = Extract<ReturnType<typeof resolveSite>, { kind: 'oss' }>

/** A confirmed share remains bound to the initiating desktop account. */
export interface OssAuthority {
  check(): void
  getAccessToken(signal?: AbortSignal): Promise<string>
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ShareFailure('authorization_failed')
  return value as Record<string, unknown>
}

function credential(value: unknown): string {
  if (typeof value !== 'string' || !value || /\s/u.test(value)) throw new ShareFailure('authorization_failed')
  return value
}

async function authorize(target: Target, fileName: string, authority: OssAuthority, signal: AbortSignal) {
  const http = new InsightHttpClient({
    baseUrl: uploadCenterServiceBaseUrl(target.serviceEnvironment),
    getAccessToken: requestSignal => authority.getAccessToken(requestSignal),
  })
  const response = await http.request('/upload/sts/token', {
    method: 'POST', signal, cache: 'no-store', credentials: 'omit',
    headers: { accept: 'application/json', 'accept-language': 'zh_CN', 'content-type': 'application/json' },
    body: JSON.stringify({ libraryId: '1002', type: 1, fileType: 'file', fileName }),
  })
  const envelope = record(JSON.parse((await readBytes(response, 131_072)).toString('utf8')))
  const data = record(envelope.data)
  const { bucket, region } = data
  if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(bucket)
    || typeof region !== 'string' || !/^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(region)) {
    throw new ShareFailure('authorization_failed')
  }
  const host = region + '.aliyuncs.com'
  const expires = typeof data.expiration === 'string' ? Date.parse(data.expiration) : NaN
  if (envelope.code !== 'SUCCESS'
    || (data.endPoint !== host && data.endPoint !== 'https://' + host)
    || data.dir !== target.prefix || data.fileName !== fileName || data.fileType !== 'file'
    || data.durationSeconds !== 900 || !Number.isFinite(expires)
    || expires > Date.now() + data.durationSeconds * 1000 + 60_000) {
    throw new ShareFailure('authorization_failed')
  }
  if (expires <= Date.now() + target.requestTimeoutMs) return undefined
  return {
    objectKey: data.dir + data.fileName,
    options: {
      bucket, region,
      accessKeyId: credential(data.accessKeyId),
      accessKeySecret: credential(data.accessKeySecret),
      stsToken: credential(data.securityToken),
    },
  }
}

/** Sign a single encrypted object PUT and bind the transport to the share lifetime.
 * @param target - Validated destination and desktop service environment.
 * @param filename - Host-generated snapshot filename.
 * @param bytes - Encrypted viewer payload.
 * @param authority - Account that confirmed this share.
 * @param signal - Shared deadline and cancellation signal.
 * @returns After an OSS HTTP 200. Public readback is still required.
 */
export async function putSnapshot(target: Target, filename: string, bytes: Uint8Array<ArrayBuffer>,
  authority: OssAuthority, signal: AbortSignal): Promise<void> {
  authority.check()
  let grant
  try {
    grant = await authorize(target, filename, authority, signal)
    if (!grant) {
      // Refresh a stale grant once, before any PUT can have reached OSS.
      authority.check()
      signal.throwIfAborted()
      grant = await authorize(target, filename, authority, signal)
      if (!grant) throw new ShareFailure('authorization_failed')
    }
  } catch (error) {
    authority.check()
    if (error instanceof InsightRequestNotSentError) throw new ShareFailure('forbidden')
    throw new ShareFailure('authorization_failed')
  }
  authority.check()
  const headers = {
    'content-type': 'application/octet-stream',
    'cache-control': 'no-store',
    'x-oss-forbid-overwrite': 'true',
  }
  try {
    const { default: OSS } = await import('ali-oss')
    const client = new OSS({ ...grant.options, secure: true, authorizationV4: true })
    const url = await client.signatureUrlV4('PUT', Math.ceil(target.requestTimeoutMs / 1000),
      { headers }, grant.objectKey, ['cache-control'])
    authority.check()
    signal.throwIfAborted()
    const response = await fetch(url, { method: 'PUT', headers, body: bytes, signal, redirect: 'error', credentials: 'omit' })
    await response.body?.cancel()
    if (response.status !== 200) throw new ShareFailure('upload_failed')
  } catch {
    // SDK and transport errors can contain the full signed URL.
    authority.check()
    throw new ShareFailure('upload_failed')
  }
}
