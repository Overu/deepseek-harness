import { assertUploadFile } from '../../../../../src/shared/upload/policies.ts'
import { getUploadCredentials } from './credentialProvider'
import { uploadToAliyunOss } from './providers/aliyunOssProvider'
import { UploadError } from '../../../../../src/shared/upload/errors.ts'
import { getMediaDurationSeconds } from './mediaMetadata'
import type { UploadOptions, UploadResult } from '../../../../../src/shared/upload/types.ts'
import { createStoredFileName } from '../../../../../src/shared/upload/url.ts'

// The OSS SDK checks instanceof against the service window, while editors create files in an iframe.
function localUploadFile(source: File): File {
  const { name, type, lastModified } = source
  if (source instanceof File) return source
  try {
    return new File([source], name, { type, lastModified })
  } catch (cause) {
    throw new UploadError('INVALID_FILE', '无法读取上传文件，请重新选择或导出', { cause })
  }
}

/** Upload an editor or user file with credentials scoped to the current operation.
 * @param source - File from the canvas view or the service window.
 * @param options - Validation, identity and upload settings.
 * @returns The stored object and available media metadata.
 */
export async function uploadFile(source: File, options: UploadOptions = {}): Promise<UploadResult> {
  assertUploadFile(source, options.policy)
  if (options.signal?.aborted) {
    throw new UploadError('CANCELLED', '已取消上传')
  }
  const file = localUploadFile(source)
  const durationPromise = getMediaDurationSeconds(file)
  const credentials = await getUploadCredentials(file.name, options.actorUserId,
    options.canvasId, options.canvasOwnerId, options.actorEnvironment)
  if (options.signal?.aborted) {
    throw new UploadError('CANCELLED', '已取消上传')
  }
  const result = await uploadToAliyunOss(file, credentials, createStoredFileName(file.name), options)
  const duration = await durationPromise
  return duration === undefined ? result : { ...result, duration }
}
