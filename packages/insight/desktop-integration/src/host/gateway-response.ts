/** Track the gateway's model permission signal for a single pi-ai request. */
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'

type Profiles = ReadonlyMap<string, ResolvedPiAiProviderProfile>

/**
 * Keep response state local to one stream, including any retries made by pi-ai.
 * @param profiles - Shared profiles for the requested gateway model.
 * @returns Request-local profiles and whether the last response explicitly denied model access.
 */
export function trackGatewayResponse(profiles: Profiles | undefined): {
  profiles: Profiles | undefined
  denied(): boolean
} {
  let denied = false
  if (profiles === undefined) return { profiles, denied: () => false }
  const scoped = new Map(profiles)
  for (const [id, profile] of profiles) {
    const provider = profile.piProvider
    if (provider === undefined) continue
    scoped.set(id, {
      ...profile,
      piProvider: {
        ...provider,
        streamSimple(model, context, options) {
          return provider.streamSimple(model, context, {
            ...options,
            onResponse(response, requestModel) {
              denied = response.status === 403 && new Headers(response.headers).get('x-insight-model-access') === 'denied'
              return options?.onResponse?.(response, requestModel)
            },
          })
        },
      },
    })
  }
  return { profiles: scoped, denied: () => denied }
}
