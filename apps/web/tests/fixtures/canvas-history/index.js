/** Web replay account seam. Canvas history rendering never requests this token. */
export function apply(ctx) {
  ctx.provide('insightAccount', {
    getAccessToken: async () => 'fixture-canvas-history-token',
    getProfile: async () => ({ userId: '1001', environment: 'test', platform: 'web' }),
  })
}
