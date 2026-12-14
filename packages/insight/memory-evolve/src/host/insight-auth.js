/** Admit Memory HTTP work under Connection's current source and credential policy. */
export function authorizeMemoryRequest(ctx, req, res) {
  const connection = ctx.get('connection')
  const admission = connection?.admit(req) ?? { rejection: 503 }
  if ('rejection' in admission || admission.peer.signal.aborted) {
    const status = 'rejection' in admission ? admission.rejection : 401
    res.writeHead(status)
    res.end()
    return false
  }
  if (admission.peer.principal.kind !== 'owner') {
    res.writeHead(403)
    res.end()
    return false
  }
  const signal = admission.peer.signal
  const revoke = () => { res.destroy() }
  const cleanup = () => {
    signal.removeEventListener('abort', revoke)
    res.off('close', cleanup)
    res.off('finish', cleanup)
  }
  res.once('close', cleanup)
  res.once('finish', cleanup)
  signal.addEventListener('abort', revoke, { once: true })
  if (signal.aborted) revoke()
  return !signal.aborted
}
