/** Size limits apply to decoded responses including chunked transfers. */
import { ShareFailure } from './failure.ts'

/** Read one bounded HTTP 200 body and release the stream on failure.
 * @param response - Untrusted upstream response.
 * @param maxBytes - Maximum decoded body length.
 * @returns Complete bytes for validation by the caller.
 */
export async function readBytes(response: Response, maxBytes: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new ShareFailure('site_unavailable')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    if (response.status !== 200 || Number(response.headers.get('content-length')) > maxBytes) throw new ShareFailure('site_unavailable')
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new ShareFailure('site_unavailable')
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } finally {
    await reader.cancel()
  }
}
