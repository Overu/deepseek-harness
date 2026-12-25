import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { getCanvasViewBinding } from '../../../../../../src/canvas-service-binding'
import { collaborationMessage } from '../../../../../../src/collaboration/error-message'
import { canEditNativePrompt } from '../../../../../../src/collaboration/nativePromptPermission'
import { nodeOperationsFor } from '@/store/nodeOperations'

const subscribeEmpty = () => () => {}
type Product = { value: string }

/** Keep the selected result first in the preview without rewriting server-owned products.
 * @param id - Media node in the current view.
 * @param current - Currently displayed URL.
 * @param product - Result records from the node.
 * @param contentType - Uploaded and tool-owned records cannot switch results.
 * @param saveLocal - Personal canvas update with the selected result moved to the front.
 * @returns Preview order, alternate thumbnails and the guarded selection handler.
 */
export function useMediaResults(id: string, current: string | undefined, product: Product[], contentType: string | undefined,
  saveLocal: (value: string, results: Product[]) => void) {
  const view = getCanvasViewBinding()?.collaboration
  const permitted = useSyncExternalStore(view?.subscribe ?? subscribeEmpty, () =>
    !view || (contentType !== 'tool' && contentType !== 'upload' && !!view.graph && canEditNativePrompt(view.getState(), id)))
  const results = useMemo(() => {
    const valid = Array.isArray(product) ? product.filter(item => typeof item?.value === 'string' && item.value) : []
    const otherProduct = valid.filter(item => item.value !== current)
    const previewUrls = [...new Set([...(current ? [current] : []), ...otherProduct.map(item => item.value)])]
    return { otherProduct, previewUrls }
  }, [current, product])

  const handleSet = async (url: string) => {
    if (!permitted || current === url) return
    const chosen = results.otherProduct.find(item => item.value === url)
    if (!chosen) return
    if (!view) {
      saveLocal(url, [chosen, ...product.filter(item => item !== chosen)])
      return
    }
    try {
      await view.graph?.flushParameters?.(id)
      await nodeOperationsFor(view).edit(id).save({ type: 'selectResult', id, url })
    } catch (error) {
      toast.error(collaborationMessage(error))
    }
  }
  return { ...results, handleSet, canSet: permitted }
}
