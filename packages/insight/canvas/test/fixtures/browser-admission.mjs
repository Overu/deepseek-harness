/** Adapt one fixture's rejection decision to the current Peer admission protocol. */
export function admitBrowser(rejection = () => undefined, signal = new AbortController().signal) {
  return request => {
    const status = rejection(request)
    if (status !== undefined) return { rejection: status }
    return { peer: { signal, principal: { kind: 'owner' } } }
  }
}

/** Exercise a route through a fixture carrier that supplies an admitted Peer. */
export function withBrowserAdmission(factory) {
  return (connection, ...args) => {
    const handler = factory(...args)
    const wrapped = (request, response) => {
      const admission = connection.admit(request)
      if ('rejection' in admission) {
        response.writeHead(admission.rejection)
        response.end(JSON.stringify({ error: 'browser session required' }))
        return
      }
      return handler(request, response, admission.peer)
    }
    if (handler.close) wrapped.close = () => handler.close()
    return wrapped
  }
}
