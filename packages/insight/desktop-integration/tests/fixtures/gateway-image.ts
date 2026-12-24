/** A small durable image shared by gateway and session tests. */
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, ImageVariantId, type AttachmentStore, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'

/** Mount the read-only subset of the attachment store used for model requests. */
export function installGatewayImage(ctx: Context): { png: Buffer; attachment: ImageAttachmentRef } {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64')
  const attachment: ImageAttachmentRef = {
    attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: png.length, width: 1, height: 1,
  }
  const store: Pick<AttachmentStore, 'imageHostPath' | 'readImageRequest'> = {
    imageHostPath: () => undefined,
    readImageRequest: async ref => ({
      variantId: ImageVariantId(`sha256:${'b'.repeat(64)}`), attachment: ref, data: png,
      mediaType: ref.mediaType, bytes: png.length, width: 1, height: 1, depth: 'uchar', space: 'srgb', hasAlpha: true,
    }),
  }
  ctx.provide('attachments', store as AttachmentStore)
  return { png, attachment }
}
