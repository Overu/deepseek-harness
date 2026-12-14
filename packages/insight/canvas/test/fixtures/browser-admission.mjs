/** Adapt one fixture's rejection decision to the current Peer admission protocol. */
export function admitBrowser(rejection = () => undefined, signal = new AbortController().signal) {
  return request => {
    const status = rejection(request)
    if (status !== undefined) return { rejection: status }
    return { peer: { signal, principal: { kind: 'owner' } } }
  }
}
