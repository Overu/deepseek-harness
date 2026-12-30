import type { CanvasContextInfo, CanvasServiceRuntimeBase } from '../shared/canvas-service-runtime.ts'

/** Select a failed context that has never loaded a trusted canvas version.
 * @param info - Current canvas context, if one exists.
 * @returns The failed context when safe to consider for reopening.
 */
export function failedInvitationContext(info: CanvasContextInfo | null): CanvasContextInfo | undefined {
  if (!info || info.readiness.phase !== 'failed' || info.readiness.capabilities.read || info.readiness.version !== null) return
  return info
}

/** Release only the same failed context after its view has unmounted.
 * @param runtime - Existing canvas runtime.
 * @param canvasId - Accepted invitation target.
 * @param contextId - Context observed before releasing the view.
 * @returns Whether the failed context was released.
 */
export async function closeFailedInvitationContext(runtime: CanvasServiceRuntimeBase,
  canvasId: string, contextId: string): Promise<boolean> {
  const current = failedInvitationContext(runtime.getContextInfo(canvasId))
  if (!current || current.contextId !== contextId) return false
  return runtime.closeFailedInvitationContext?.(canvasId, contextId) ?? false
}
