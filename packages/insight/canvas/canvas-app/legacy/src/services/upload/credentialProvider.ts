import { getStsToken, type GetStsTokenResponse, type StsCredentialData } from '@/api/upload'
import { UPLOAD_LIBRARY_ID, UPLOAD_TYPE } from '../../../../../src/shared/upload/constants.ts'
import { UploadError } from '../../../../../src/shared/upload/errors.ts'
import type { UploadCredentials } from '../../../../../src/shared/upload/types.ts'

const REQUIRED_NON_EMPTY_CREDENTIAL_FIELDS: (keyof StsCredentialData)[] = ['accessKeyId', 'accessKeySecret', 'securityToken', 'expiration', 'region', 'bucket']

const isValidCredentialData = (data: StsCredentialData | undefined): data is StsCredentialData => {
  if (!data) return false
  return (
    typeof data.dir === 'string' &&
    ((typeof data.userId === 'number' && Number.isSafeInteger(data.userId) && data.userId > 0) ||
      (typeof data.userId === 'string' && /^[1-9][0-9]{0,18}$/.test(data.userId) && BigInt(data.userId) <= 9223372036854775807n)) &&
    REQUIRED_NON_EMPTY_CREDENTIAL_FIELDS.every(field => typeof data[field] === 'string' && String(data[field]).length > 0)
  )
}

const toUploadCredentials = (data: StsCredentialData): UploadCredentials => ({
  accessKeyId: data.accessKeyId,
  accessKeySecret: data.accessKeySecret,
  expiration: data.expiration,
  securityToken: data.securityToken,
  region: data.region,
  bucket: data.bucket,
  dir: data.dir,
  userId: String(data.userId),
})

// The Host resolves the desktop user for every request; iframe credentials must not survive an account change.
export async function getUploadCredentials(
  fileName: string,
  actorUserId?: string,
  canvasId?: string,
  canvasOwnerId?: string,
  actorEnvironment?: string,
): Promise<UploadCredentials> {
  const validId = (value: string) => /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n
  if ((canvasId !== undefined && (!validId(canvasId) || !actorUserId || !validId(actorUserId))) ||
      (canvasOwnerId !== undefined && (!canvasId || !validId(canvasOwnerId)))) {
    throw new UploadError('INVALID_STS_RESPONSE', '画布上传信息无效')
  }
  let response: GetStsTokenResponse
  try {
    response = await getStsToken({
      fileName,
      libraryId: UPLOAD_LIBRARY_ID,
      type: UPLOAD_TYPE,
      ...(canvasId === undefined ? {} : { canvasId }),
    }, actorUserId, actorEnvironment)
  } catch (error) {
    throw new UploadError('STS_REQUEST_FAILED', '获取上传凭证失败，请重试', { retryable: true, cause: error })
  }

  if (response.code !== 'SUCCESS' || !isValidCredentialData(response.data)) {
    throw new UploadError('INVALID_STS_RESPONSE', '上传凭证返回格式不正确')
  }

  if (actorUserId !== undefined && String(response.data.userId) !== actorUserId) {
    throw new UploadError('INVALID_STS_RESPONSE', '上传期间用户已切换，请重新上传')
  }

  if (canvasId !== undefined) {
    const expected = canvasOwnerId === undefined ? new RegExp(`^[1-9][0-9]{0,18}/canvas/${canvasId}/$`) : `${canvasOwnerId}/canvas/${canvasId}/`
    if (typeof expected === 'string' ? response.data.dir !== expected : !expected.test(response.data.dir)) {
      throw new UploadError('INVALID_STS_RESPONSE', '画布上传目录无效')
    }
  }

  const expiration = Date.parse(response.data.expiration)
  if (!Number.isFinite(expiration) || expiration <= Date.now()) {
    throw new UploadError('STS_EXPIRED', '上传凭证已过期，请重试', { retryable: true })
  }

  return toUploadCredentials(response.data)
}
