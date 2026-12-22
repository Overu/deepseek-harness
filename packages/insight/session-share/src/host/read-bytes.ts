/** Size limits apply to decoded responses including chunked transfers. */
import { ShareFailure } from './failure.ts'

/** Read one bounded HTTP 200 body and release the stream on failure.
 * @param response - Untrusted upstream response.
 * @param maxBytes - Maximum decoded body length.
 * @param overflow - Failure code when the response exceeds the limit.
 * @returns Complete bytes for validation by the caller.
 */
export async function readBytes(response: Response, maxBytes: number, overflow: 'site_unavailable' | 'too_large' = 'site_unavailable') {
  const reader = response.body?.getReader()
  if (!reader) throw new ShareFailure('site_unavailable')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    if (response.status !== 200) throw new ShareFailure('site_unavailable')
    if (Number(response.headers.get('content-length')) > maxBytes) throw new ShareFailure(overflow)
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new ShareFailure(overflow)
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  } finally {
    await reader.cancel()
  }
}
