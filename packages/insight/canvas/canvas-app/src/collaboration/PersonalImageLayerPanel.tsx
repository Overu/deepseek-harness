import { useMemo, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { collaborationMessage } from './error-message'
import { useQuery } from '@tanstack/react-query'
import { request } from '../request'
import SendButton from '@/components/canvasFlow/components/promptControl/SendButton'
import LayerPromptEditor, { type LayerPromptEditorHandle } from './imageLayerControls/LayerPromptEditor'
import {
  getImageLayeringInput, IMAGE_LAYERING_MAX_PROMPT_LENGTH, serializeImageLayeringPrompt,
  type ImageLayeringInputSnapshot, type ImageLayeringSource, type LayerPromptDoc,
} from './imageLayerControls/imageLayoutParams'

interface Props {
  actor: { userId: string; environment: string }
  source: ImageLayeringSource
  doc: LayerPromptDoc
  editor: RefObject<LayerPromptEditorHandle | null>
  disabled: boolean
  running: boolean
  activeRegionId: string | null
  onActiveRegionChange(id: string | null): void
  onDocChange(doc: LayerPromptDoc, base?: LayerPromptDoc | null): boolean | void
  onRun(snapshot: ImageLayeringInputSnapshot, prompt: string): Promise<void>
}

/** Edit and price a personal image-layering request for the prepared source image. */
export function PersonalImageLayerPanel({ actor, source, doc, editor, disabled, running, activeRegionId,
  onActiveRegionChange, onDocChange, onRun }: Props) {
  const snapshot = useMemo(() => getImageLayeringInput(source), [source])
  const active = useRef({ source, disabled, running })
  active.current = { source, disabled, running }
  const quote = useQuery({
    queryKey: ['externalTaskCost', actor.environment, actor.userId, 'IMAGE_LAYERING', snapshot?.mode, snapshot?.modelId, snapshot?.numLayers, snapshot?.resolution],
    queryFn: async ({ signal }) => {
      if (!snapshot) return null
      const response = await request<number>('order-server/api/cost/externalTask', {
        type: 'IMAGE_LAYERING', modelId: snapshot.modelId, numLayers: snapshot.numLayers, resolution: snapshot.resolution,
      }, { signal, silentError: true, headers: { 'x-canvas-actor': actor.userId, 'x-canvas-environment': actor.environment } })
      const result = response.data
      return response.code === 'SUCCESS' && typeof result === 'number' && Number.isFinite(result) && result > 0 ? result : null
    },
    enabled: !disabled && !running && !!snapshot,
    staleTime: 300_000,
    gcTime: 1_800_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  const points = quote.data
  const send = async () => {
    const instance = editor.current
    if (!instance || !snapshot || disabled || running || !points || quote.isFetching || quote.isError) return
    if (!await instance.flush() || editor.current !== instance) return
    const current = active.current
    if (current.disabled || current.running || current.source.sourceImage !== snapshot.sourceImage ||
        current.source.width !== source.width || current.source.height !== source.height) return
    const prompt = serializeImageLayeringPrompt(instance.getDoc())
    if (prompt.length > IMAGE_LAYERING_MAX_PROMPT_LENGTH) {
      toast.error('分层提示词过长，请精简后重试')
      return
    }
    await onRun(snapshot, prompt)
  }
  return <>
    <LayerPromptEditor ref={editor} doc={doc} sourceImage={source.sourceImage} sourceDimensions={source}
      previewEnabled disabled={disabled || running} activeRegionId={activeRegionId}
      onActiveRegionChange={onActiveRegionChange} onDocChange={onDocChange} hasStoredPrompt />
    {quote.isError || (quote.isSuccess && points == null) ? <p role='alert'>无法获取赛点报价 <button type='button' onClick={() => void quote.refetch()}>重试</button></p> : null}
    <div className='flex justify-end'><SendButton isExcute={running}
      allowSend={!disabled && !running && !!snapshot && !!points && !quote.isFetching && !quote.isError}
      caculatePoint={points ?? 0} pointLoading={quote.isFetching}
      onClick={() => void send().catch(error => toast.error(collaborationMessage(error)))} /></div>
  </>
}
