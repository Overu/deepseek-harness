/** Canvas-specific destinations paired with the Desktop-selected gateway. */
import { desktopServiceEnvironment, InsightHttpClient, type InsightHttpClientOptions } from '@insight-ai/desktop-integration/host'

const PROFILES = {
  test: {
    matting: 'https://test-api-upload.idealead.com',
    web: 'https://dynsight-test.insight-aigc.com',
    modelParams: 'https://game-ai-admin-test-cdn.idealead.com/model_node_setting/model_params_with_sort.json',
  },
  production: {
    matting: 'https://api-upload.idealead.com',
    web: 'https://dynsight.insight-aigc.com',
    modelParams: 'https://game-ai-admin-prod-cdn.idealead.com/model_node_setting/model_params_with_sort.json',
  },
} as const

/**
 * Resolve Canvas destinations for the environment selected by Desktop Main.
 * @returns The shared gateway origin and Canvas-specific destinations.
 * @throws If the Host has no valid Insight service environment.
 */
export function desktopServiceProfile() {
  const environment = process.env.DSH_INSIGHT_SERVICE_ENVIRONMENT
  if (environment !== 'test' && environment !== 'production') throw new Error('invalid desktop service environment')
  return { ...PROFILES[environment], api: desktopServiceEnvironment(environment).gatewayOrigin }
}

/**
 * Bind Canvas JSON requests to the selected service and its paired web origin.
 * @param profile - Fixed API base and web origin for this operation.
 * @param getAccessToken - Current account source or the identity pinned for a multi-step upload.
 * @param transport - Host HTTP transport.
 * @returns A client that supplies the Canvas origin and referrer on each request.
 */
export function canvasHttpClient(
  profile: { api: string; web: string },
  getAccessToken: InsightHttpClientOptions['getAccessToken'],
  transport: typeof fetch,
): InsightHttpClient {
  return new InsightHttpClient({
    baseUrl: profile.api, getAccessToken, transport,
    prepareHeaders(headers) {
      headers.set('accept', 'application/json')
      headers.set('origin', profile.web)
      headers.set('referer', `${profile.web}/`)
    },
  })
}
