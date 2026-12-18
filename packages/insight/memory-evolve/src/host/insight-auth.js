/** Restrict Memory HTTP work to the live owner Peer admitted by WebServer. */
export function authorizeMemoryRequest(peer, res) {
  if (!peer || peer.signal.aborted) {
    res.writeHead(401)
    res.end()
    return false
  }
  if (peer.principal.kind !== 'owner') {
    res.writeHead(403)
    res.end()
    return false
  }
  const signal = peer.signal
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
